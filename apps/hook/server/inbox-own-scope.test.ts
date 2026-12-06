import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXPANDING_SYSTEMD_RUN, HOSTILE_WORDS } from "../hooks/mod/testing/fake-systemd-run";
import { detachedInboxArgv, inStoppableUnit } from "./inbox-own-scope";

// What /proc/self/cgroup shows (cgroup v2) in T3 Code's per-thread scope, and in a login session.
const AGENT_SCOPE = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-t3code.slice/t3code-claude-harbor.scope\n";
const LOGIN_SESSION = "0::/user.slice/user-1000.slice/session-3.scope\n";
const v1 = (unit: string) => `12:pids:/user.slice/user-1000.slice\n1:name=systemd:/user.slice/user-1000.slice/${unit}\n0::/\n`;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function waitFor(path: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!existsSync(path) && Date.now() < deadline) await Bun.sleep(25);
  expect(existsSync(path)).toBe(true);
}

describe("which start the detached Inbox takes", () => {
  test("an agent host's scope, a user service or an app's scope gets a scope of its own", () => {
    expect(inStoppableUnit(AGENT_SCOPE)).toBe(true);
    expect(inStoppableUnit("0::/user.slice/user-1000.slice/user@1000.service/app.slice/fern-api.service\n")).toBe(true);
    expect(inStoppableUnit(v1("user@1000.service/app.slice/app-t3code.slice/t3code-claude-fern.scope"))).toBe(true);
  });

  test("a login session, another OS or an unreadable cgroup keeps the plain start", () => {
    const argv = ["/opt/plannotator", "inbox", "--no-open"];
    for (const cgroup of [LOGIN_SESSION, v1("session-c2.scope"), null, ""]) {
      expect(inStoppableUnit(cgroup)).toBe(false);
      expect(detachedInboxArgv(argv, "/tmp/inbox", cgroup)).toEqual(argv);
    }
  });
});

interface Started {
  root: string;
  dir: string;
  /** The stand-in Inbox's record: its argv and any PLANNOTATOR_SCOPE_ variable left in its env. */
  record: string;
  calls: string;
  launcher: ReturnType<typeof Bun.spawn>;
}

/** Runs the scoped start of a stand-in Inbox that records itself, then waits for `release` in its root. */
function startScoped(systemdRun: "expanding" | "fails" | "fails-after-starting", words: readonly string[]): Started {
  const root = mkdtempSync(join(tmpdir(), "plannotator-inbox-scope-"));
  roots.push(root);
  const dir = join(root, "data a$$b ${HOME} $HOME", "inbox");
  mkdirSync(dir, { recursive: true });
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(root, "systemd-run.js"), EXPANDING_SYSTEMD_RUN);
  const fake = {
    expanding: 'exec "$FAKE_BUN" "$FAKE_SYSTEMD_RUN" "$@"',
    fails: 'echo called >> "$FAKE_CALLS"; exit 1',
    "fails-after-starting": '"$FAKE_BUN" "$FAKE_SYSTEMD_RUN" "$@"; exit 1',
  }[systemdRun];
  writeFileSync(join(bin, "systemd-run"), `#!/bin/sh\n${fake}\n`);
  chmodSync(join(bin, "systemd-run"), 0o755);
  const inbox = join(root, "inbox.js");
  writeFileSync(inbox, [
    "const { appendFileSync, existsSync } = require('node:fs')",
    "const leaked = Object.keys(process.env).filter((k) => k.startsWith('PLANNOTATOR_SCOPE_'))",
    "appendFileSync(process.argv[2], JSON.stringify({ argv: process.argv.slice(4), leaked }) + '\\n')",
    "const wait = () => existsSync(process.argv[3]) ? process.exit(0) : setTimeout(wait, 25)",
    "wait()",
  ].join("\n"));
  const record = join(root, "record");
  const calls = join(root, "calls");
  const argv = detachedInboxArgv([process.execPath, inbox, record, join(root, "release"), ...words], dir, AGENT_SCOPE);
  const launcher = Bun.spawn(argv, {
    cwd: dir,
    env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, FAKE_BUN: process.execPath, FAKE_SYSTEMD_RUN: join(root, "systemd-run.js"), FAKE_CALLS: calls },
    stdin: "ignore", stdout: "ignore", stderr: "ignore",
  });
  return { root, dir, record, calls, launcher };
}

const lines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);

describe.skipIf(process.platform === "win32")("the scoped start of the detached Inbox", () => {
  test("starts it through systemd-run with its words byte for byte, and returns while it runs", async () => {
    const s = startScoped("expanding", HOSTILE_WORDS);
    try {
      expect(await s.launcher.exited).toBe(0);
      await waitFor(s.record);
      expect(lines(s.calls)).toHaveLength(1);
      const runs = lines(s.record).map((l) => JSON.parse(l));
      expect(runs).toEqual([{ argv: HOSTILE_WORDS, leaked: [] }]);
      expect(existsSync(join(s.root, "pwned"))).toBe(false);
      // The marker is the start's alone: nothing is left beside the Inbox's files.
      expect(readdirSync(s.dir)).toEqual([]);
    } finally {
      writeFileSync(join(s.root, "release"), "");
    }
  }, 20_000);

  test("falls back to the plain start when systemd-run cannot start the scope", async () => {
    const s = startScoped("fails", HOSTILE_WORDS);
    await waitFor(s.record);
    writeFileSync(join(s.root, "release"), "");
    expect(await s.launcher.exited).toBe(0);
    expect(lines(s.calls)).toHaveLength(1);
    expect(lines(s.record).map((l) => JSON.parse(l))).toEqual([{ argv: HOSTILE_WORDS, leaked: [] }]);
  }, 20_000);

  test("never starts it twice when systemd-run reports an error after starting it", async () => {
    const s = startScoped("fails-after-starting", ["plain"]);
    await waitFor(s.record);
    writeFileSync(join(s.root, "release"), "");
    expect(await s.launcher.exited).toBe(0);
    await Bun.sleep(200);
    expect(lines(s.record)).toHaveLength(1);
  }, 20_000);
});

const systemd = process.platform === "linux" ? Bun.which("systemd-run") : null;
const systemctl = process.platform === "linux" ? Bun.which("systemctl") : null;
const supportsScope = !!systemd && !!systemctl && Bun.spawnSync([systemd, "--user", "--scope", "--quiet", "--collect", "--", "true"], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;

describe.skipIf(!supportsScope)("the detached Inbox inside a real systemd user scope", () => {
  test("outlives the starter's scope being stopped", async () => {
    const root = mkdtempSync(join(tmpdir(), "plannotator-inbox-scope-real-"));
    roots.push(root);
    const unit = `plannotator-inbox-test-${process.pid}-${crypto.randomUUID()}`;
    const inbox = ["/bin/sh", "-c", ': > "$1/started"; while [ ! -e "$1/release" ]; do sleep 0.05; done; echo done > "$1/done"', "inbox", root];
    const starter = Bun.spawn([systemd!, "--user", "--scope", "--quiet", "--unit", unit, "--", "/bin/sh", "-c", '"$@"; sleep 60', "starter", ...detachedInboxArgv(inbox, root, AGENT_SCOPE)], {
      stdin: "ignore", stdout: "ignore", stderr: "ignore",
    });
    try {
      await waitFor(join(root, "started"));
      expect(Bun.spawnSync([systemctl!, "--user", "stop", `${unit}.scope`], { stdout: "ignore", stderr: "ignore" }).exitCode).toBe(0);
      writeFileSync(join(root, "release"), "");
      await waitFor(join(root, "done"));
    } finally {
      writeFileSync(join(root, "release"), "");
      Bun.spawnSync([systemctl!, "--user", "stop", `${unit}.scope`], { stdout: "ignore", stderr: "ignore" });
      starter.kill();
      await starter.exited;
    }
  }, 20_000);
});
