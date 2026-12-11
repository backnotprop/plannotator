import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// scripts/publish-by-hand.sh against a small git repo fixture and a FAKE npm on
// PATH that answers `view` from files and records every call. Nothing here
// talks to the real registry, and the fake npm never runs the real one.

const SCRIPT = join(import.meta.dir, "publish-by-hand.sh");
const root = mkdtempSync(join(tmpdir(), "publish-by-hand-test-"));
const fakeBin = join(root, "bin");
const gitIdentity = {
	GIT_AUTHOR_NAME: "Ada Novak",
	GIT_AUTHOR_EMAIL: "ada@example.com",
	GIT_COMMITTER_NAME: "Ada Novak",
	GIT_COMMITTER_EMAIL: "ada@example.com",
};
const toolPath = [fakeBin, ...["git", "node", "tar", "curl"].map((t) => dirname(Bun.which(t) ?? "/usr/bin/x")), dirname(process.execPath), "/usr/bin", "/bin"].join(":");
const baseEnv: Record<string, string> = {
	PATH: toolPath,
	HOME: process.env.HOME ?? root,
	TMPDIR: join(root, "tmp"),
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_TERMINAL_PROMPT: "0",
	...gitIdentity,
};

function sh(cwd: string, ...cmd: string[]): string {
	const r = Bun.spawnSync(cmd, { cwd, env: baseEnv, stdout: "pipe", stderr: "pipe" });
	if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed in ${cwd}:\n${r.stderr.toString()}`);
	return r.stdout.toString().trim();
}
function writeJson(file: string, value: unknown) {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

const FAKE_NPM = `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), cp = require("child_process");
const reg = process.env.FAKE_REGISTRY;
const args = process.argv.slice(2);
// A publish is logged with the name@version inside its tarball.
const packed = args[0] === "publish" ? JSON.parse(cp.execFileSync("tar", ["-xOzf", args[1], "package/package.json"], { encoding: "utf8" })) : null;
fs.appendFileSync(process.env.FAKE_NPM_LOG, JSON.stringify(packed ? [...args, packed.name + "@" + packed.version] : args) + "\\n");
const file = (n) => path.join(reg, n.replace("/", "__") + ".json");
const read = (n) => (fs.existsSync(file(n)) ? JSON.parse(fs.readFileSync(file(n), "utf8")) : null);
const [cmd, ...rest] = args;
if (cmd === "view") {
	const spec = rest[0];
	const at = spec.lastIndexOf("@");
	const name = at > 0 ? spec.slice(0, at) : spec;
	const version = at > 0 ? spec.slice(at + 1) : null;
	const versions = read(name);
	if (!versions) { console.error("npm error code E404"); process.exit(1); }
	if (rest[1] === "versions") { console.log(JSON.stringify(versions)); process.exit(0); }
	if (version) { if (versions.includes(version)) console.log(version); process.exit(0); }
	console.log(versions[versions.length - 1]);
	process.exit(0);
}
if (cmd === "whoami") { console.log("fake-user"); process.exit(0); }
if (cmd === "publish") {
	const m = packed;
	if (process.env.FAKE_NPM_FAIL === m.name) { console.error("npm error code E403"); process.exit(1); }
	const versions = read(m.name) || [];
	versions.push(m.version);
	fs.writeFileSync(file(m.name), JSON.stringify(versions));
	console.log("+ " + m.name + "@" + m.version);
	process.exit(0);
}
console.error("fake npm: unexpected " + args.join(" "));
process.exit(9);
`;

const CORE_PREPACK = `const fs = require("fs");
fs.appendFileSync(process.env.BUILD_LOG, "prepack core\\n");
fs.writeFileSync("guide-viewer-manifest.ts", 'export const GUIDE_VIEWER_MANIFEST = {\\n  js: "viewer.abc.js",\\n  css: "viewer.abc.css",\\n};\\n');
`;
const CLINE_BUILD = `require("fs").appendFileSync(process.env.BUILD_LOG, "prepublishOnly cline\\n");
require("fs").writeFileSync("dist.js", "export {};\\n");
`;

let server: ReturnType<typeof Bun.serve>;
let originDir = "";
let oldSha = "";

/** Writes the fixture's packages at one set of versions. */
function writeRepo(dir: string, v: { core: string; ui: string; cline: string }) {
	writeJson(join(dir, "package.json"), { name: "fixture-root", private: true, workspaces: ["packages/*", "apps/*"] });
	writeJson(join(dir, "packages/core/package.json"), {
		name: "@plannotator/core",
		version: v.core,
		files: ["index.js", "guide-viewer-manifest.ts"],
		scripts: { prepack: "node prepack.cjs" },
	});
	writeFileSync(join(dir, "packages/core/index.js"), "export {};\n");
	writeFileSync(join(dir, "packages/core/prepack.cjs"), CORE_PREPACK);
	writeJson(join(dir, "packages/diagrams/package.json"), { name: "@plannotator/diagrams", version: "0.1.0", files: ["index.js"] });
	writeFileSync(join(dir, "packages/diagrams/index.js"), "export {};\n");
	writeJson(join(dir, "packages/ui/package.json"), {
		name: "@plannotator/ui",
		version: v.ui,
		files: ["index.js"],
		dependencies: { "@plannotator/core": v.core, "@plannotator/diagrams": "0.1.0" },
	});
	writeFileSync(join(dir, "packages/ui/index.js"), "export {};\n");
	writeJson(join(dir, "apps/cline-plugin/package.json"), {
		name: "@plannotator/cline",
		version: v.cline,
		files: ["dist.js"],
		scripts: { build: "node build.cjs", prepublishOnly: "bun run build" },
	});
	writeFileSync(join(dir, "apps/cline-plugin/build.cjs"), CLINE_BUILD);
	// The fixture never contains the script: the owner starts it from an old branch without it.
	writeFileSync(join(dir, ".gitignore"), "node_modules\nguide-viewer-manifest.ts\ndist.js\n");
}

beforeAll(() => {
	mkdirSync(fakeBin, { recursive: true });
	mkdirSync(join(root, "tmp"), { recursive: true });
	writeFileSync(join(fakeBin, "npm"), FAKE_NPM);
	chmodSync(join(fakeBin, "npm"), 0o755);

	server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: (req) => {
			const p = new URL(req.url).pathname;
			return new Response(null, { status: p === "/v1/viewer.abc.js" || p === "/v1/viewer.abc.css" ? 200 : 404 });
		},
	});

	// Release tag v1.10.0: core 1.2.0, ui 2.0.0 (pins core 1.2.0), cline 0.9.0 (tagged v0.9.0
	// one commit earlier). One commit earlier: core 1.1.0 and ui 1.9.0, the "old checkout" a
	// person may start from. main, after v1.10.0: core 1.3.0 and ui 2.1.0.
	const src = join(root, "src");
	mkdirSync(src);
	sh(src, "git", "init", "-q", "-b", "main");
	writeRepo(src, { core: "1.1.0", ui: "1.9.0", cline: "0.9.0" });
	sh(src, "bun", "install");
	sh(src, "git", "add", "-A");
	sh(src, "git", "commit", "-q", "-m", "old versions");
	oldSha = sh(src, "git", "rev-parse", "HEAD");
	sh(src, "git", "tag", "v0.9.0");
	sh(src, "git", "tag", "v1.9.0");
	writeRepo(src, { core: "1.2.0", ui: "2.0.0", cline: "0.9.0" });
	sh(src, "bun", "install");
	sh(src, "git", "add", "-A");
	sh(src, "git", "commit", "-q", "-m", "bump core and ui");
	// The newest release tag by version order (v1.10.0 > v1.9.0, which sorts higher as text).
	sh(src, "git", "tag", "-a", "-m", "release", "v1.10.0");
	// main moves on after the release; a prerelease tag there is not a release tag.
	writeRepo(src, { core: "1.3.0", ui: "2.1.0", cline: "0.9.0" });
	sh(src, "bun", "install");
	sh(src, "git", "add", "-A");
	sh(src, "git", "commit", "-q", "-m", "after the release");
	sh(src, "git", "tag", "v2.0.0-rc.1");
	originDir = join(root, "origin.git");
	sh(root, "git", "clone", "-q", "--bare", src, originDir);
}, 60_000);

afterAll(() => {
	server?.stop(true);
	rmSync(root, { recursive: true, force: true });
});

const CANONICAL = "https://github.com/backnotprop/plannotator.git";

let worldCount = 0;
/**
 * A fresh clone at the OLD commit (its files say core 1.1.0, and it has no script),
 * with uncommitted changes, and a fresh fake registry. Its origin is configured as
 * the canonical GitHub URL, which git rewrites to the local bare repo.
 */
function world(registry: Record<string, string[]>, originUrl = CANONICAL) {
	const dir = join(root, `world-${++worldCount}`);
	mkdirSync(dir);
	const start = join(dir, "start");
	sh(dir, "git", "clone", "-q", originDir, start);
	sh(start, "git", "checkout", "-q", oldSha);
	sh(start, "git", "remote", "set-url", "origin", originUrl);
	sh(start, "git", "config", `url.${originDir}.insteadOf`, originUrl);
	writeJson(join(start, "packages/core/package.json"), { name: "@plannotator/core", version: "0.0.1-dirty" });
	writeFileSync(join(start, "untracked.txt"), "work in progress\n");
	const reg = join(dir, "registry");
	mkdirSync(reg);
	for (const [name, versions] of Object.entries(registry)) writeJson(join(reg, `${name.replace("/", "__")}.json`), versions);
	const npmLog = join(dir, "npm.log");
	const buildLog = join(dir, "build.log");
	writeFileSync(npmLog, "");
	writeFileSync(buildLog, "");
	const tmp = join(dir, "tmp");
	mkdirSync(tmp);
	return {
		start,
		tmp,
		npmCalls: () =>
			readFileSync(npmLog, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l) as string[]),
		published: () =>
			readFileSync(npmLog, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l) as string[])
				.filter((a) => a[0] === "publish"),
		registry: (name: string): string[] => {
			const f = join(reg, `${name.replace("/", "__")}.json`);
			return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : [];
		},
		builds: () => readFileSync(buildLog, "utf8").split("\n").filter(Boolean),
		env: (extra: Record<string, string> = {}) => ({
			...baseEnv,
			TMPDIR: tmp,
			FAKE_REGISTRY: reg,
			FAKE_NPM_LOG: npmLog,
			BUILD_LOG: buildLog,
			PUBLISH_BY_HAND_VIEWER_BASE: `http://127.0.0.1:${server.port}/v1/`,
			PUBLISH_BY_HAND_WAIT_SECONDS: "10",
			...extra,
		}),
	};
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Runs the script from the world's (old, dirty) start folder the way the owner does:
 * `bash <(…)` (process substitution, the default) or `bash -c "$(…)" publish-by-hand`.
 * `tty` gives it a terminal through script(1).
 */
async function run(
	w: ReturnType<typeof world>,
	args: string[],
	opts: { tty?: boolean; env?: Record<string, string>; form?: "procsub" | "bash-c" } = {},
) {
	const cmd =
		opts.form === "bash-c"
			? ["bash", "-c", readFileSync(SCRIPT, "utf8"), "publish-by-hand", ...args]
			: ["bash", "-c", 'bash <(cat "$0") "$@"', SCRIPT, ...args];
	const argv = !opts.tty
		? cmd
		: process.platform === "darwin"
			? ["script", "-q", "/dev/null", ...cmd]
			: ["script", "-qec", cmd.map(quote).join(" "), "/dev/null"];
	const proc = Bun.spawn(argv, { cwd: w.start, env: w.env(opts.env), stdin: "ignore", stdout: "pipe", stderr: "pipe" });
	const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
	return { code, out: (out + err).replace(/\r/g, "") };
}

const T = 60_000;

describe("publish-by-hand.sh", () => {
	test("without a terminal it prints the plan from the newest release tag and publishes nothing", async () => {
		const w = world({ "@plannotator/core": ["1.1.0"], "@plannotator/diagrams": ["0.1.0"], "@plannotator/ui": ["1.9.0"] });
		const r = await run(w, []);
		expect(r.code).toBe(0);
		const tagged = sh(originDir, "git", "rev-parse", "v1.10.0^{commit}");
		expect(r.out).toContain(`Publishing from v1.10.0 (the newest release tag on origin) at ${tagged}`);
		expect(r.out).toContain("1.1.0 -> 1.2.0");
		expect(r.out).toMatch(/@plannotator\/diagrams\s+0\.1\.0 -> 0\.1\.0\s+already on npm/);
		expect(r.out).toMatch(/@plannotator\/cline\s+none -> 0\.9\.0\s+publish \(first publish\), from tag v0\.9\.0/);
		expect(r.out).toContain("Not publishing: there is no terminal");
		expect(w.published()).toEqual([]);
		expect(w.builds()).toEqual([]);
	}, T);

	test("in CI it does not publish even with a terminal", async () => {
		const w = world({ "@plannotator/core": ["1.1.0"] });
		const r = await run(w, [], { tty: true, env: { CI: "true" } });
		expect(r.code).toBe(0);
		expect(r.out).toContain("Not publishing: this is CI");
		expect(w.published()).toEqual([]);
	}, T);

	test("--dry-run builds and checks every package in order, runs prepack once, and publishes nothing", async () => {
		const w = world({ "@plannotator/core": ["1.1.0"], "@plannotator/diagrams": ["0.1.0"], "@plannotator/ui": ["1.9.0"] });
		const r = await run(w, ["--dry-run"]);
		expect(r.code).toBe(0);
		const order = [...r.out.matchAll(/^Building (\S+) (\d+\.\d+\.\d+)/gm)].map((m) => `${m[1]}@${m[2]}`);
		expect(order).toEqual(["@plannotator/core@1.2.0", "@plannotator/ui@2.0.0", "@plannotator/cline@0.9.0"]);
		expect(w.builds().sort()).toEqual(["prepack core", "prepublishOnly cline"]);
		expect(r.out).toContain("guides.show serves viewer.abc.js (200)");
		expect(w.npmCalls().every((a) => a[0] === "view")).toBe(true);
		// Its temporary checkout is gone and git no longer lists it.
		expect(readdirSync(w.tmp)).toEqual([]);
		expect(sh(w.start, "git", "worktree", "list").split("\n")).toHaveLength(1);
	}, T);

	test("publishes in order from the newest release tag, never the old folder, skipping what npm has", async () => {
		const w = world({ "@plannotator/core": ["1.1.0"], "@plannotator/diagrams": ["0.1.0"], "@plannotator/ui": ["1.9.0"] });
		const r = await run(w, [], { tty: true });
		expect(r.code).toBe(0);
		expect(w.published().map((a) => a.at(-1))).toEqual(["@plannotator/core@1.2.0", "@plannotator/ui@2.0.0", "@plannotator/cline@0.9.0"]);
		expect(w.published().map((a) => a.slice(2, -1))).toEqual([
			["--ignore-scripts", "--access", "public"],
			["--ignore-scripts", "--access", "public"],
			["--ignore-scripts", "--access", "public"],
		]);
		expect(w.registry("@plannotator/core")).toEqual(["1.1.0", "1.2.0"]);
		expect(w.registry("@plannotator/ui")).toEqual(["1.9.0", "2.0.0"]);
		expect(w.registry("@plannotator/diagrams")).toEqual(["0.1.0"]);
		expect(w.registry("@plannotator/cline")).toEqual(["0.9.0"]);
		expect(r.out).toContain("https://www.npmjs.com/package/@plannotator/cline/access");
		expect(r.out).toContain("without the release pipeline's provenance and security gate");
		// The start folder's own (dirty) files were neither read nor changed.
		expect(JSON.parse(readFileSync(join(w.start, "packages/core/package.json"), "utf8")).version).toBe("0.0.1-dirty");
		const status = sh(w.start, "git", "status", "--porcelain");
		expect(status).toContain("M packages/core/package.json");
		expect(status).toContain("?? untracked.txt");
	}, T);

	test('also works started as bash -c "$(git show …)" publish-by-hand from an old, dirty folder', async () => {
		const w = world({ "@plannotator/core": ["1.1.0"], "@plannotator/diagrams": ["0.1.0"], "@plannotator/ui": ["1.9.0"] });
		const r = await run(w, [], { tty: true, form: "bash-c" });
		expect(r.code).toBe(0);
		expect(w.published().map((a) => a.at(-1))).toEqual(["@plannotator/core@1.2.0", "@plannotator/ui@2.0.0", "@plannotator/cline@0.9.0"]);
		const help = await run(w, ["--help"], { form: "bash-c" });
		expect(help.code).toBe(0);
		expect(help.out).toContain("bash <(git show origin/main:scripts/publish-by-hand.sh)");
	}, T);

	test("refuses outside a clone, and a remote that is not github.com/backnotprop/plannotator", async () => {
		const w = world({ "@plannotator/core": ["1.1.0"] }, "https://github.com/someone-else/plannotator.git");
		const r = await run(w, ["--dry-run"]);
		expect(r.code).toBe(1);
		expect(r.out).toContain("Not publishing: remote origin is https://github.com/someone-else/plannotator.git");
		expect(w.npmCalls()).toEqual([]);

		const proc = Bun.spawn(["bash", "-c", 'bash <(cat "$0") --dry-run', SCRIPT], { cwd: w.tmp, env: w.env(), stdout: "pipe", stderr: "pipe" });
		const out = (await new Response(proc.stdout).text()) + (await new Response(proc.stderr).text());
		expect(await proc.exited).toBe(1);
		expect(out).toContain("Run this from inside a clone of backnotprop/plannotator");
	}, T);

	test("--ref must be on origin: a local-only tag or an unpushed commit is refused", async () => {
		const w = world({ "@plannotator/core": ["1.1.0"] });
		sh(w.start, "git", "tag", "v9.9.9-local");
		sh(w.start, "git", "commit", "-q", "-a", "-m", "unpushed");
		const unpushed = sh(w.start, "git", "rev-parse", "HEAD");
		for (const ref of ["v9.9.9-local", unpushed, "HEAD"]) {
			const r = await run(w, ["--dry-run", "--ref", ref]);
			expect(r.code).toBe(1);
			expect(r.out).toContain(`--ref ${ref} is not a tag, branch or pushed commit on origin`);
		}
		// A tag origin has is fine, and so is origin/main (for someone who deployed guides.show).
		const ok = await run(w, ["--dry-run", "--ref", "v0.9.0"]);
		expect(ok.out).toContain(`Publishing from v0.9.0 at ${oldSha}`);
		const main = await run(w, ["--ref", "origin/main"]);
		expect(main.code).toBe(0);
		expect(main.out).toContain(`Publishing from origin/main at ${sh(originDir, "git", "rev-parse", "main")}`);
		expect(main.out).toContain("1.1.0 -> 1.3.0");
		expect(main.out).toContain("--ref origin/main");
		expect(w.npmCalls().filter((a) => a[0] === "publish")).toEqual([]);
	}, 2 * T);

	test("refuses when npm has a higher version, before building or publishing anything", async () => {
		const w = world({ "@plannotator/core": ["1.1.0", "1.3.0"], "@plannotator/ui": ["1.9.0"] });
		const r = await run(w, ["--dry-run"]);
		expect(r.code).toBe(3);
		expect(r.out).toMatch(/@plannotator\/core\s+1\.3\.0 -> 1\.2\.0\s+REFUSED/);
		expect(w.builds()).toEqual([]);
		expect(w.published()).toEqual([]);
	}, T);

	test("stops at the first failed publish, says what went out, and a second run finishes the rest", async () => {
		const w = world({ "@plannotator/core": ["1.1.0"], "@plannotator/diagrams": ["0.1.0"], "@plannotator/ui": ["1.9.0"] });
		const first = await run(w, [], { tty: true, env: { FAKE_NPM_FAIL: "@plannotator/ui" } });
		expect(first.code).toBe(1);
		expect(first.out).toContain("Published in this run: @plannotator/core 1.2.0");
		expect(first.out).toContain("Not published: @plannotator/ui 2.0.0, @plannotator/cline 0.9.0");
		expect(w.published().map((a) => a.at(-1))).toEqual(["@plannotator/core@1.2.0", "@plannotator/ui@2.0.0"]);
		expect(w.registry("@plannotator/cline")).toEqual([]);

		const second = await run(w, [], { tty: true });
		expect(second.code).toBe(0);
		expect(second.out).toMatch(/@plannotator\/core\s+1\.2\.0 -> 1\.2\.0\s+already on npm/);
		expect(w.published().map((a) => a.at(-1))).toEqual([
			"@plannotator/core@1.2.0",
			"@plannotator/ui@2.0.0",
			"@plannotator/ui@2.0.0",
			"@plannotator/cline@0.9.0",
		]);
		expect(w.registry("@plannotator/core")).toEqual(["1.1.0", "1.2.0"]);
	}, 2 * T);

	test("--only ui refuses while the core it pins is not on npm", async () => {
		const w = world({ "@plannotator/core": ["1.1.0"], "@plannotator/diagrams": ["0.1.0"], "@plannotator/ui": ["1.9.0"] });
		const r = await run(w, ["--only", "ui"], { tty: true });
		expect(r.code).toBe(3);
		expect(r.out).toContain("pins @plannotator/core 1.2.0, which npm does not have");
		expect(w.published()).toEqual([]);
	}, T);

	test("stops before core when guides.show does not serve the viewer core pins", async () => {
		const w = world({ "@plannotator/core": ["1.1.0"], "@plannotator/diagrams": ["0.1.0"], "@plannotator/ui": ["1.9.0"] });
		const r = await run(w, [], { tty: true, env: { PUBLISH_BY_HAND_VIEWER_BASE: `http://127.0.0.1:${server.port}/missing/` } });
		expect(r.code).toBe(1);
		expect(r.out).toContain("Stopped before core");
		expect(w.published()).toEqual([]);
	}, T);
});
