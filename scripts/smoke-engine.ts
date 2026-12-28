/**
 * Release smoke (build job, Linux x64): the compiled CLI's embedded diagram
 * engine, sem-diff parsers and code-file prerender work. They are stored
 * zstd-compressed in the binary (build/compress-embedded.ts), so a broken embed
 * would only show when someone opens a diagram, a semantic diff or a code file;
 * this fails the release instead.
 *
 * `plannotator review` runs on a scratch repo; from what it serves:
 * - every engine and wasm file equals the built one in <dist> (byte for byte);
 * - Graphviz renders a graph to SVG;
 * - sem-jiff, given only the served runtime and grammars, finds the added
 *   function in a TypeScript and a C# change (a small and the largest grammar).
 *
 * `plannotator annotate` runs beside it: a TypeScript file from /api/doc comes
 * highlighted (without the prerender the page still draws it, only later).
 *
 * usage: bun scripts/smoke-engine.ts <binary> <apps/hook/dist>
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { NO_BROWSER } from "../tests/helpers/no-browser";

const [binaryArg, distArg] = process.argv.slice(2);
if (!binaryArg || !distArg) throw new Error("usage: bun scripts/smoke-engine.ts <binary> <apps/hook/dist>");
const binary = resolve(binaryArg);
// sem-jiff is a dependency of packages/shared, not of the repository root.
const { configure, languageForPath, semanticDiffFile } = await import(Bun.resolveSync("@plannotator/sem-jiff", resolve(import.meta.dir, "../packages/shared")));
const dist = resolve(distArg);
const port = 19590;
const base = `http://127.0.0.1:${port}`;

let failures = 0;
const ok = (msg: string) => console.log(`OK: ${msg}`);
const fail = (msg: string) => {
  failures++;
  console.error(`FAIL: ${msg}`);
};
const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

const sandbox = mkdtempSync(join(tmpdir(), "plannotator-smoke-engine-"));
const repo = join(sandbox, "repo");
mkdirSync(repo, { recursive: true });
mkdirSync(join(sandbox, "home"), { recursive: true });
const git = (...args: string[]) => {
  const r = spawnSync("git", ["-c", "user.name=smoke", "-c", "user.email=smoke@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
};
git("init", "-q");
writeFileSync(join(repo, "a.ts"), "export const a = 1;\n");
writeFileSync(join(repo, "notes.md"), "# Notes\n");
git("add", ".");
git("commit", "-q", "-m", "init");
writeFileSync(join(repo, "a.ts"), "export const a = 2;\n");

let log = "";
function start(args: string[], onPort: number): ChildProcess {
  const started = spawn(binary, args, {
    cwd: repo,
    env: {
      ...process.env,
      HOME: join(sandbox, "home"),
      PLANNOTATOR_DATA_DIR: join(sandbox, "data"),
      PLANNOTATOR_PORT: String(onPort),
      PLANNOTATOR_BROWSER: NO_BROWSER,
      NO_BROWSER,
      PLANNOTATOR_UPDATE_CHECK: "0",
      PLANNOTATOR_INBOX_CONNECT: "0",
      NO_ANON_PING: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  started.stdout?.on("data", (c) => (log += c));
  started.stderr?.on("data", (c) => (log += c));
  return started;
}
const child = start(["review"], port);
const annotate = start(["annotate", join(repo, "notes.md")], port + 1);

async function fetchBytes(path: string): Promise<Uint8Array> {
  const res = await fetch(base + path);
  if (res.status !== 200) throw new Error(`${path}: status ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function diffAdvert(): Promise<{ diagramEngine?: Record<string, string>; semDiff?: { runtime: string; grammars: Record<string, string> } }> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`review exited with ${child.exitCode}`);
    try {
      const res = await fetch(`${base}/api/diff`);
      if (res.status === 200) return await res.json();
    } catch {}
    await Bun.sleep(250);
  }
  throw new Error("no /api/diff within 90 s");
}

async function codeFile(path: string): Promise<{ codeFile?: boolean; prerenderedHTML?: string }> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (annotate.exitCode !== null) throw new Error(`annotate exited with ${annotate.exitCode}`);
    try {
      const res = await fetch(`http://127.0.0.1:${port + 1}/api/doc?path=${encodeURIComponent(path)}`);
      if (res.status === 200) return await res.json();
    } catch {}
    await Bun.sleep(250);
  }
  throw new Error("no /api/doc within 90 s");
}

function same(label: string, served: Uint8Array, built: string): void {
  if (sha256(served) === sha256(readFileSync(built))) ok(`${label}: the built file, ${served.byteLength} bytes`);
  else fail(`${label}: served ${served.byteLength} bytes differ from ${built}`);
}

try {
  const advert = await diffAdvert();

  const engine = advert.diagramEngine;
  if (!engine) fail("/api/diff advertises no diagram engine");
  else {
    for (const name of ["engine", "mermaid", "graphviz"]) same(`diagram engine ${name}.js`, await fetchBytes(engine[name]!), join(dist, "diagram-engine", `${name}.js`));
    const file = join(sandbox, "graphviz.mjs");
    writeFileSync(file, await fetchBytes(engine.graphviz!));
    const { instance } = await import(file);
    const svg: string = (await instance()).renderString("digraph { smoke -> engine }", { format: "svg", engine: "dot" });
    if (svg.includes("<svg") && svg.includes("smoke")) ok(`Graphviz from the served engine drew a graph (${svg.length} chars of SVG)`);
    else fail("Graphviz from the served engine drew no SVG");
  }

  const semDiff = advert.semDiff;
  if (!semDiff) fail("/api/diff advertises no semantic diff");
  else {
    const runtime = await fetchBytes(semDiff.runtime);
    same("sem-diff web-tree-sitter.wasm", runtime, join(dist, "sem-diff", "web-tree-sitter.wasm"));
    const runtimeFile = join(sandbox, "web-tree-sitter.wasm");
    writeFileSync(runtimeFile, runtime);
    for (const [name, path] of Object.entries(semDiff.grammars)) same(`sem-diff ${name}`, await fetchBytes(path), join(dist, "sem-diff", name));
    configure({
      locateRuntime: () => runtimeFile,
      locateGrammar: (file: string) => {
        const served = semDiff.grammars[file.split("/").pop() ?? file];
        if (!served) throw new Error(`no grammar served for ${file}`);
        return fetchBytes(served);
      },
    });
    const cases = [
      ["smoke.ts", "export const a = 1;\n", "export const a = 1;\nexport function added(x: number) {\n  return x + 1;\n}\n"],
      ["Smoke.cs", "class Smoke {\n  int A() { return 1; }\n}\n", "class Smoke {\n  int A() { return 1; }\n  int Added(int x) { return x + 1; }\n}\n"],
    ] as const;
    for (const [path, before, after] of cases) {
      const language = languageForPath(path);
      if (!language) {
        fail(`${path}: no language`);
        continue;
      }
      const result = await semanticDiffFile(language, before, after, path);
      const found = JSON.stringify(result.semanticOperations);
      if (/added/i.test(found)) ok(`semantic diff (${language}) from the served parsers: ${result.semanticOperations.length} operation(s)`);
      else fail(`semantic diff (${language}) found no added function: ${found.slice(0, 300)}`);
    }
  }

  const doc = await codeFile(join(repo, "a.ts"));
  const colors = new Set(doc.prerenderedHTML?.match(/--diffs-token-dark:\s*#\w+/g));
  if (colors.size > 1) ok(`a TypeScript file comes highlighted from the embedded prerender (${colors.size} colors)`);
  else fail(`a TypeScript file came without highlighting: ${JSON.stringify(doc).slice(0, 300)}`);
} catch (error) {
  fail(`${error instanceof Error ? error.message : String(error)}\n${log}`);
} finally {
  for (const { pid } of [child, annotate]) {
    try {
      process.kill(-pid!, "SIGKILL");
    } catch {}
  }
}

if (failures > 0) {
  console.error(`${failures} failure(s)`);
  process.exit(1);
}
console.log("embedded diagram engine, sem-diff parsers and code-file prerender work");
process.exit(0);
