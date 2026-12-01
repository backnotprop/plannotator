/**
 * The PATH of an Inbox the login item started (#4176), on injected envs, runners and fake shells (never this
 * computer's shell, plist or systemd). What each test guards: only a start the login item marked reads a shell, once,
 * and drops the mark; the shell's folders come first and the Inbox's own stay, none twice; a PATH set on the login
 * item itself is never touched and no shell is read for it; a shell that fails, hangs or waits on input leaves PATH as
 * it was within the time limit; each outcome writes one line with no folder names; a sandboxed test Inbox reads none.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyLoginItemPath, applyLoginItemPathAtStart, loginItemSetsPath, mergeLoginItemPath, readLoginShellEnv } from "./inbox-login-item-path";
import { execLoginCommand, INBOX_LOGIN_ITEM_ENV, inboxLoginItem, type LoginRunner } from "./inbox-scheduled-login";

const LAUNCHD_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-login-path-"));
  roots.push(dir);
  return dir;
};

/** A start with fakes: what was asked, and the lines logged. */
function start(o: { env: Record<string, string | undefined>; platform?: NodeJS.Platform; sets?: boolean | null | Error; login?: Record<string, string> | null | Error }) {
  const asked: string[] = [];
  const logs: string[] = [];
  const run = () =>
    applyLoginItemPath({
      env: o.env,
      platform: o.platform ?? "darwin",
      itemSetsPath: async () => {
        asked.push("itemSetsPath");
        if (o.sets instanceof Error) throw o.sets;
        return o.sets === undefined ? false : o.sets;
      },
      readLogin: async () => {
        asked.push("readLogin");
        if (o.login instanceof Error) throw o.login;
        return o.login === undefined ? { PATH: "/opt/homebrew/bin:/usr/bin:/bin" } : o.login;
      },
      log: (line) => logs.push(line),
    });
  return { asked, logs, run };
}

test("the shell's folders first, then the Inbox's own the shell lacks, none twice", () => {
  expect(mergeLoginItemPath("/opt/homebrew/bin:/Users/charlie/.local/bin:/usr/bin:/bin", LAUNCHD_PATH, "darwin")).toBe(
    "/opt/homebrew/bin:/Users/charlie/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
  );
  expect(mergeLoginItemPath("/home/bob/.local/bin::/usr/bin:/home/bob/.local/bin", "/usr/local/bin:/usr/bin", "linux")).toBe("/home/bob/.local/bin:/usr/bin:/usr/local/bin");
});

test("a start the login item did not mark reads no shell and changes nothing", async () => {
  const env = { PATH: LAUNCHD_PATH, HOME: "/Users/charlie" };
  const s = start({ env });
  expect(await s.run()).toBe("skipped");
  expect(s.asked).toEqual([]);
  expect(env).toEqual({ PATH: LAUNCHD_PATH, HOME: "/Users/charlie" });
  expect(s.logs).toEqual([]);
});

test("the login item's start reads the shell once, takes its PATH ahead of its own, and drops the mark so a restart reads none", async () => {
  for (const platform of ["darwin", "linux"] as const) {
    const env: Record<string, string | undefined> = { PATH: LAUNCHD_PATH, HOME: "/Users/charlie", [INBOX_LOGIN_ITEM_ENV]: "1" };
    const s = start({ env, platform, login: { PATH: "/opt/homebrew/bin:/Users/charlie/.local/bin:/usr/bin:/bin", HOME: "/Users/charlie", GH_TOKEN: "not-taken" } });
    expect(await s.run(), platform).toBe("applied");
    expect(s.asked, platform).toEqual(["itemSetsPath", "readLogin"]);
    expect(env, platform).toEqual({ PATH: "/opt/homebrew/bin:/Users/charlie/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin", HOME: "/Users/charlie" });
    // One line, a count only: no folder can carry a name into the log.
    expect(s.logs, platform).toEqual(["Inbox login item: PATH from the login shell, 2 more folders."]);
    // What a restart this Inbox starts inherits: no mark, so it reads nothing.
    const again = start({ env, platform });
    expect(await again.run(), platform).toBe("skipped");
    expect(again.asked, platform).toEqual([]);
  }
});

test("a PATH set on the login item itself is kept exactly, with no shell read; so is one that can't be told apart", async () => {
  const cases: [boolean | null | Error, string][] = [
    [true, "Inbox login item: the login item sets PATH; keeping it as it is."],
    [null, "Inbox login item: could not tell whether the login item sets PATH; keeping PATH as it is."],
    [new Error("plutil gone"), "Inbox login item: could not tell whether the login item sets PATH; keeping PATH as it is."],
  ];
  for (const [sets, line] of cases) {
    const env: Record<string, string | undefined> = { PATH: "/opt/custom/bin:/usr/bin", [INBOX_LOGIN_ITEM_ENV]: "1" };
    const s = start({ env, sets });
    expect(await s.run()).toBe("kept");
    expect(s.asked).toEqual(["itemSetsPath"]);
    expect(env).toEqual({ PATH: "/opt/custom/bin:/usr/bin" });
    expect(s.logs).toEqual([line]);
  }
});

test("a shell that failed, threw or gave no PATH leaves PATH as it was, with one line", async () => {
  for (const login of [null, new Error("spawn failed"), { HOME: "/Users/charlie" }, { PATH: "" }]) {
    const env: Record<string, string | undefined> = { PATH: LAUNCHD_PATH, [INBOX_LOGIN_ITEM_ENV]: "1" };
    const s = start({ env, login });
    expect(await s.run()).toBe("failed");
    expect(env).toEqual({ PATH: LAUNCHD_PATH });
    expect(s.logs).toEqual(["Inbox login item: could not read the login shell's PATH; keeping PATH as it is."]);
  }
});

test("Windows (no login item there): nothing is read", async () => {
  const env: Record<string, string | undefined> = { PATH: "C:\\Windows\\System32", [INBOX_LOGIN_ITEM_ENV]: "1" };
  const s = start({ env, platform: "win32" });
  expect(await s.run()).toBe("skipped");
  expect(s.asked).toEqual([]);
  expect(env.PATH).toBe("C:\\Windows\\System32");
});

test("a sandboxed test Inbox never reads the person's shell, even marked", async () => {
  const saved = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, mark: process.env[INBOX_LOGIN_ITEM_ENV], path: process.env.PATH };
  try {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
    process.env[INBOX_LOGIN_ITEM_ENV] = "1";
    expect(await applyLoginItemPathAtStart()).toBe("skipped");
    expect(process.env.PATH).toBe(saved.path);
  } finally {
    for (const [name, value] of [["PLANNOTATOR_TEST_SANDBOX", saved.sandbox], [INBOX_LOGIN_ITEM_ENV, saved.mark]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

/** A fake login shell: `$1` is `-ilc`, `$2` the command; `rc` runs first, as a person's profile would. */
function fakeShell(dir: string, name: string, rc: string): string {
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${rc}\nexec /bin/sh -c "$2"\n`, { mode: 0o755 });
  return file;
}
const onPosix = test.skipIf(process.platform === "win32");

onPosix("the real read: profile output around it is ignored, and a profile that waits on input does not hold the start", async () => {
  const dir = tempDir();
  const env = (shell: string) => ({ SHELL: shell, PATH: "/usr/bin:/bin", HOME: dir });
  const chatty = fakeShell(dir, "chatty", 'echo "Welcome to harbor"\nPATH="/opt/fern-api/bin:$PATH"; export PATH');
  expect((await readLoginShellEnv({ platform: process.platform, home: dir, env: () => env(chatty) })())?.PATH).toBe("/opt/fern-api/bin:/usr/bin:/bin");
  // stdin is closed: a profile's `read` gets nothing at once instead of waiting for a person who is not there.
  const asks = fakeShell(dir, "asks", 'read answer\nPATH="/opt/ledger/bin:$PATH"; export PATH');
  const began = Date.now();
  expect((await readLoginShellEnv({ platform: process.platform, home: dir, env: () => env(asks) })())?.PATH).toBe("/opt/ledger/bin:/usr/bin:/bin");
  expect(Date.now() - began).toBeLessThan(3_000);
});

onPosix("the real read: a shell that hangs is ended at the limit and PATH stays as it was", async () => {
  const dir = tempDir();
  const hangs = fakeShell(dir, "hangs", "sleep 30");
  const env: Record<string, string | undefined> = { PATH: LAUNCHD_PATH, [INBOX_LOGIN_ITEM_ENV]: "1" };
  const logs: string[] = [];
  const began = Date.now();
  const outcome = await applyLoginItemPath({
    env,
    platform: process.platform,
    itemSetsPath: async () => false,
    readLogin: readLoginShellEnv({ platform: process.platform, home: dir, env: () => ({ SHELL: hangs, PATH: "/usr/bin:/bin", HOME: dir }), timeoutMs: 300 }),
    log: (line) => logs.push(line),
  });
  expect(outcome).toBe("failed");
  expect(Date.now() - began).toBeLessThan(3_000);
  expect(env).toEqual({ PATH: LAUNCHD_PATH });
  expect(logs).toHaveLength(1);
});

test("macOS: the login item sets PATH when its plist's EnvironmentVariables has one; plutil failing can't tell", async () => {
  const home = tempDir();
  const plist = join(home, "Library", "LaunchAgents", "ai.plannotator.inbox.plist");
  const asked: string[][] = [];
  const answering = (r: { code: number; stdout?: string }): LoginRunner => async (argv) => (asked.push(argv), r);
  const sets = (run: LoginRunner) => loginItemSetsPath({ platform: "darwin", home, run });
  expect(await sets(answering({ code: 0, stdout: JSON.stringify({ PLANNOTATOR_DATA_DIR: "/d", [INBOX_LOGIN_ITEM_ENV]: "1" }) }))).toBe(false);
  expect(asked).toEqual([["/usr/bin/plutil", "-extract", "EnvironmentVariables", "json", "-o", "-", plist]]);
  expect(await sets(answering({ code: 0, stdout: JSON.stringify({ PATH: "/opt/custom/bin:/usr/bin", PLANNOTATOR_DATA_DIR: "/d" }) }))).toBe(true);
  for (const r of [{ code: 1 }, { code: 0, stdout: "" }, { code: 0, stdout: "not json" }, { code: 0, stdout: "[]" }]) expect(await sets(answering(r))).toBeNull();
  expect(await sets(async () => Promise.reject(new Error("spawn ENOENT")))).toBeNull();
});

test.skipIf(process.platform !== "darwin")("macOS, real plutil: the generated plist sets no PATH; one a person added there does", async () => {
  const home = tempDir();
  const item = inboxLoginItem({ platform: "darwin", home, argv: ["plannotator"], dataDir: join(home, "data"), run: async () => ({ code: 1 }) });
  await item.add();
  // The real plutil, on this test's temp files only.
  const real: LoginRunner = async (argv) => (argv[0] === "/usr/bin/plutil" && argv.at(-1)!.startsWith(home) ? execLoginCommand(argv) : { code: 1 });
  const sets = () => loginItemSetsPath({ platform: "darwin", home, run: real });
  expect(await sets()).toBe(false);
  writeFileSync(item.path!, readFileSync(item.path!, "utf8").replace("<key>PLANNOTATOR_DATA_DIR</key>", "<key>PATH</key><string>/opt/custom/bin:/usr/bin</string>\n    <key>PLANNOTATOR_DATA_DIR</key>"));
  expect(await sets()).toBe(true);
});

/** What `systemctl --user show plannotator-inbox.service -p Environment -p EnvironmentFiles` prints for a unit. */
const UNIT_OWN = 'PLANNOTATOR_DATA_DIR=/home/bob/.plannotator PLANNOTATOR_INBOX_LOGIN_ITEM=1';
const unitShow = (environment: string, files = "") => `Environment=${environment}\nEnvironmentFiles=${files}\n`;
/** A scripted systemctl: the unit's own settings for `show`, and a manager env with the desktop's full PATH. */
const systemctl = (asked: string[][], show: { code: number; stdout?: string } | Error): LoginRunner => async (argv) => {
  asked.push(argv);
  if (argv[2] === "show-environment") return { code: 0, stdout: "HOME=/home/bob\nPATH=/home/bob/.local/bin:/usr/local/bin:/usr/bin:/bin\n" };
  if (show instanceof Error) throw show;
  return show;
};

test("Linux: the login item sets PATH only when the unit's own Environment assigns it; an EnvironmentFile or no answer can't tell", async () => {
  const asked: string[][] = [];
  const sets = (show: { code: number; stdout?: string } | Error) => loginItemSetsPath({ platform: "linux", home: "/home/bob", run: systemctl(asked, show) });
  expect(await sets({ code: 0, stdout: unitShow(UNIT_OWN) })).toBe(false);
  expect(asked).toEqual([["systemctl", "--user", "show", "plannotator-inbox.service", "-p", "Environment", "-p", "EnvironmentFiles"]]);
  // A drop-in's PATH, bare or quoted, among several assignments.
  expect(await sets({ code: 0, stdout: unitShow(`${UNIT_OWN} PATH=/opt/custom/bin:/usr/bin`) })).toBe(true);
  expect(await sets({ code: 0, stdout: unitShow(`"PATH=/opt/my tools/bin:/usr/bin" ${UNIT_OWN}`) })).toBe(true);
  expect(await sets({ code: 0, stdout: unitShow(`${UNIT_OWN} $'PATH=/odd\\tdir:/usr/bin'`) })).toBe(true);
  // ` PATH=` inside another value's quotes, or a name that merely ends in PATH, is not a PATH assignment.
  expect(await sets({ code: 0, stdout: unitShow(`${UNIT_OWN} "NOTE=see PATH=/x" MANPATH=/usr/share/man`) })).toBe(false);
  // A hand-set PATH wins over an EnvironmentFile; otherwise an EnvironmentFile can't be told.
  expect(await sets({ code: 0, stdout: unitShow(`${UNIT_OWN} PATH=/opt/custom/bin`, "/home/bob/.config/plannotator.env (ignore_errors=no)") })).toBe(true);
  expect(await sets({ code: 0, stdout: unitShow(UNIT_OWN, "/home/bob/.config/plannotator.env (ignore_errors=yes)") })).toBeNull();
  // systemctl failing, missing, empty or printing nothing of the unit's.
  for (const r of [{ code: 1, stdout: "" }, { code: 0, stdout: "" }, { code: 0 }, { code: 0, stdout: "EnvironmentFiles=\n" }]) expect(await sets(r)).toBeNull();
  expect(await sets(new Error("spawn systemctl ENOENT"))).toBeNull();
  // The user manager's environment is never consulted.
  expect(asked.some((argv) => argv.includes("show-environment"))).toBe(false);
});

test("Linux: a desktop session that uploaded its full PATH to the user manager before the check still gets the shell's PATH", async () => {
  // GNOME (or `dbus-update-activation-environment --systemd --all`) changes the manager's PATH after the unit started:
  // the service's own short PATH no longer matches it, and comparing the two kept the short PATH as if set by hand.
  const SYSTEMD_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin";
  const asked: string[][] = [];
  const logs: string[] = [];
  const env: Record<string, string | undefined> = { PATH: SYSTEMD_PATH, [INBOX_LOGIN_ITEM_ENV]: "1" };
  const outcome = await applyLoginItemPath({
    env,
    platform: "linux",
    itemSetsPath: () => loginItemSetsPath({ platform: "linux", home: "/home/bob", run: systemctl(asked, { code: 0, stdout: unitShow(UNIT_OWN) }) }),
    readLogin: async () => ({ PATH: "/home/bob/.local/bin:/usr/local/bin:/usr/bin:/bin" }),
    log: (line) => logs.push(line),
  });
  expect(outcome).toBe("applied");
  expect(env).toEqual({ PATH: "/home/bob/.local/bin:/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin" });
  expect(logs).toHaveLength(1);
  expect(logs[0]).not.toContain("/");
});
