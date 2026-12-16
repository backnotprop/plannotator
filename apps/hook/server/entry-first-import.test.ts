/**
 * The project `.env` loader (project-env-load.ts) runs before any other module
 * of the CLI: it is the first import of the entry, and what it imports runs no
 * other Plannotator code. Otherwise a module that reads process.env at load
 * time (config, ports, the proxy bypass) would miss a setting the person keeps
 * in a project `.env`.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

const here = import.meta.dir;
const repoRoot = resolve(here, "../../..");
const transpiler = new Bun.Transpiler({ loader: "ts" });

function importsOf(file: string): string[] {
  return transpiler.scanImports(readFileSync(file, "utf8")).filter((entry) => entry.kind === "import-statement").map((entry) => entry.path);
}

function resolveLocal(from: string, spec: string): string | null {
  if (spec.startsWith("node:")) return null;
  if (spec.startsWith("@plannotator/shared/")) return resolve(repoRoot, "packages/shared", `${spec.slice("@plannotator/shared/".length)}.ts`);
  if (spec.startsWith(".")) return resolve(dirname(from), spec.endsWith(".ts") ? spec : `${spec}.ts`);
  throw new Error(`${relative(repoRoot, from)} imports ${spec}, which the loader must not pull in`);
}

describe("the CLI entry's first import", () => {
  test("is the project .env loader", () => {
    expect(importsOf(resolve(here, "index.ts"))[0]).toBe("./project-env-load");
  });

  test("the loader pulls in only Node built-ins and a few import-free shared helpers", () => {
    const seen = new Set<string>();
    const queue = [resolve(here, "project-env-load.ts")];
    while (queue.length) {
      const file = queue.shift()!;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const spec of importsOf(file)) {
        const next = resolveLocal(file, spec);
        if (next) queue.push(next);
      }
    }
    const reached = [...seen].map((file) => relative(repoRoot, file).split("\\").join("/")).slice(1);
    expect(reached.length).toBeGreaterThan(0);
    expect(reached.length).toBeLessThanOrEqual(4);
    for (const file of reached) expect(file.startsWith("packages/shared/")).toBe(true);
  });
});
