/**
 * The Inbox in the person's login session on macOS (inbox-launchd.ts). launchctl never runs here: every call goes to
 * a recorder, plutil to a stub, and the data dir and home are temp folders.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireInboxStartLock } from "@plannotator/shared/inbox/registry";
import {
  carriedLaunchdEnv,
  handToLaunchd,
  inboxLaunchd,
  LAUNCHCTL_TIMED_OUT,
  launchdOfferTaken,
  offerToLaunchd,
  shouldHandToLaunchd,
  startInboxProcess,
  takeLaunchdOffer,
  type LaunchctlRun,
} from "./inbox-launchd";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

function box() {
  const root = mkdtempSync(join(tmpdir(), "plannotator-launchd-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  // The job's file: in the data dir, never in LaunchAgents (no login item).
  const plist = join(dataDir, "inbox", "ai.plannotator.inbox.plist");
  return { root, dataDir, plist };
}

/** `out` is what launchctl printed; `stdout` its stdout alone, the same as `out` unless given. */
type Answer = { code: number; out?: string; stdout?: string };
/** A launchctl that answers by its first argument and records every call. */
function recorder(answers: Record<string, Answer | ((args: readonly string[]) => Answer)> = {}) {
  const calls: string[][] = [];
  const run: LaunchctlRun = async (args) => {
    calls.push([...args]);
    const answer = answers[args[0]!];
    const value = typeof answer === "function" ? answer(args) : answer;
    return { code: value?.code ?? 0, out: value?.out ?? "", stdout: value?.stdout ?? value?.out ?? "" };
  };
  return { calls, run, verbs: () => calls.map((c) => c[0]) };
}

/** What `launchctl print gui/<uid>/<label>` shows for a loaded job: its state and its environment. */
const printed = (state: string, dataDir: string | null) => ({
  code: 0,
  out: [
    "gui/501/ai.plannotator.inbox = {",
    "\tactive count = 0",
    "\ttype = LaunchAgent",
    `\tstate = ${state}`,
    "\tenvironment = {",
    ...(dataDir ? [`\t\tPLANNOTATOR_DATA_DIR => ${dataDir}`] : []),
    "\t\tPLANNOTATOR_INBOX_LOGIN_ITEM => 1",
    "\t}",
    "\tendpoints = {",
    "\t\tstate = active",
    "\t}",
    "}",
  ].join("\n"),
});
const notLoaded: Answer = { code: 113, out: 'Could not find service "ai.plannotator.inbox" in domain for user gui: 501' };
const outside: Answer = { code: 0, out: "Background\n" };
const inside: Answer = { code: 0, out: "Aqua\n" };

function launchdIn(b: ReturnType<typeof box>, o: { run: LaunchctlRun; platform?: NodeJS.Platform; env?: Record<string, string>; routinesOn?: boolean; kept?: Record<string, string> }) {
  return inboxLaunchd({
    platform: o.platform ?? "darwin",
    uid: 501,
    dataDir: b.dataDir,
    env: o.env ?? {},
    launchctl: o.run,
    // The job file's EnvironmentVariables as plutil reads them (the entries a person added there).
    plutil: async () => ({ code: 0, stdout: JSON.stringify(o.kept ?? {}) }),
    argv: ["/opt/plannotator/plannotator"],
    routinesOn: () => o.routinesOn ?? true,
    sleep: async () => {},
  });
}

const noSleep = async () => {};
const offerFile = (b: ReturnType<typeof box>) => join(b.dataDir, "inbox", "launchd-offer.json");
/** The Inbox launchd starts: it takes the offer as it starts. */
const takes = (b: ReturnType<typeof box>) => () => (takeLaunchdOffer(b.dataDir), { code: 0 });

describe("launchd's job for the sign-in repair", () => {
  test("applies only on a Mac, outside a test, with this data dir's routines on", async () => {
    const b = box();
    const { run } = recorder();
    expect(await launchdIn(b, { run }).applies()).toBe(true);
    expect(await launchdIn(b, { run, platform: "linux" }).applies()).toBe(false);
    expect(await launchdIn(b, { run, env: { PLANNOTATOR_TEST_SANDBOX: "1" } }).applies()).toBe(false);
    expect(await launchdIn(b, { run, env: { NODE_ENV: "test" } }).applies()).toBe(false);
    expect(await launchdIn(b, { run, routinesOn: false }).applies()).toBe(false);
    // Asking writes nothing: no job file, and nothing at login.
    expect(existsSync(b.plist)).toBe(false);
  });

  test("a start writes the job file in the data dir, naming it and keeping a person's entries, and asks launchd to load that file", async () => {
    const b = box();
    const rec = recorder({ print: notLoaded });
    // A job file from an earlier hand-over, where a person added an entry.
    mkdirSync(join(b.dataDir, "inbox"), { recursive: true });
    writeFileSync(b.plist, "<plist/>");
    await launchdIn(b, { run: rec.run, kept: { NO_PROXY: "corp.example" } }).start(() => {});
    const text = readFileSync(b.plist, "utf8");
    expect(text).toContain(`<key>PLANNOTATOR_DATA_DIR</key><string>${b.dataDir}</string>`);
    expect(text).toContain("<key>PLANNOTATOR_INBOX_LOGIN_ITEM</key><string>1</string>");
    expect(text).toContain("<key>NO_PROXY</key><string>corp.example</string>");
    expect(text).toContain("<string>/opt/plannotator/plannotator</string>");
    expect(rec.calls.at(-1)).toEqual(["bootstrap", "gui/501", b.plist]);
  });

  test("not loaded: offered, then bootstrapped from the plist (its RunAtLoad starts it)", async () => {
    const b = box();
    const seen: boolean[] = [];
    const rec = recorder({ print: notLoaded, bootstrap: () => (seen.push(existsSync(offerFile(b))), { code: 0 }) });
    const answer = await launchdIn(b, { run: rec.run }).start(() => offerToLaunchd(b.dataDir, { tailscale: false }));
    expect(answer).toEqual({ ok: true, how: "bootstrap" });
    expect(rec.calls).toEqual([
      ["print", "gui/501/ai.plannotator.inbox"],
      ["bootstrap", "gui/501", b.plist],
    ]);
    expect(seen).toEqual([true]);
  });

  test("loaded and not running (a spawn launchd holds back): booted out, offered only then, and bootstrapped; never kickstarted", async () => {
    const b = box();
    const seen: Record<string, boolean> = {};
    const rec = recorder({
      print: printed("spawn scheduled", b.dataDir),
      bootout: () => ((seen.bootout = existsSync(offerFile(b))), { code: 0 }),
      bootstrap: () => ((seen.bootstrap = existsSync(offerFile(b))), { code: 0 }),
    });
    const answer = await launchdIn(b, { run: rec.run }).start(() => offerToLaunchd(b.dataDir, { tailscale: false }));
    expect(answer).toEqual({ ok: true, how: "bootout and bootstrap" });
    expect(rec.verbs()).toEqual(["print", "bootout", "bootstrap"]);
    expect(rec.calls[1]).toEqual(["bootout", "gui/501/ai.plannotator.inbox"]);
    // An instance launchd starts between the print and the bootout finds no offer to take.
    expect(seen).toEqual({ bootout: false, bootstrap: true });
  });

  test("a bootstrap launchd answers 5 while the bootout is still going is tried again", async () => {
    const b = box();
    let tries = 0;
    const rec = recorder({ print: printed("not running", b.dataDir), bootstrap: () => ({ code: ++tries < 3 ? 5 : 0 }) });
    expect(await launchdIn(b, { run: rec.run }).start(() => {})).toEqual({ ok: true, how: "bootout and bootstrap" });
    expect(tries).toBe(3);
  });

  test("loaded and running: kickstart -k; a kickstart launchctl did not finish (the throttle) is asked, not refused", async () => {
    const b = box();
    const done = recorder({ print: printed("running", b.dataDir) });
    expect(await launchdIn(b, { run: done.run }).start(() => {})).toEqual({ ok: true, how: "kickstart" });
    expect(done.calls.at(-1)).toEqual(["kickstart", "-k", "gui/501/ai.plannotator.inbox"]);
    const held = recorder({ print: printed("running", b.dataDir), kickstart: { code: LAUNCHCTL_TIMED_OUT, out: "timed out" } });
    expect(await launchdIn(b, { run: held.run }).start(() => {})).toEqual({ ok: true, how: "kickstart" });
    expect(held.verbs()).toEqual(["print", "kickstart"]);
  });

  test("a loaded job of another data dir, or one whose data dir cannot be read, is never touched and nothing is offered", async () => {
    const b = box();
    for (const job of [printed("running", join(b.root, "dev-data")), printed("not running", join(b.root, "dev-data")), printed("running", null)]) {
      const rec = recorder({ print: job });
      let offered = false;
      const answer = await launchdIn(b, { run: rec.run }).start(() => void (offered = true));
      expect(answer.ok).toBe(false);
      expect(rec.verbs()).toEqual(["print"]);
      expect(offered).toBe(false);
    }
  });

  test("refused everywhere (nobody logged in at the screen): said, with launchctl's words", async () => {
    const b = box();
    const rec = recorder({ print: notLoaded, bootstrap: { code: 125, out: "Bootstrap failed: 125: Domain does not support specified action" } });
    const answer = await launchdIn(b, { run: rec.run }).start(() => {});
    expect(answer.ok).toBe(false);
    expect(!answer.ok && answer.detail).toContain("125");
  });

  test("the session is launchd's word for it: Aqua inside, a known other session outside, anything unexpected no answer", async () => {
    const b = box();
    const session = (answer: Answer) => launchdIn(b, { run: recorder({ managername: answer }).run }).inLoginSession();
    expect(await session(inside)).toBe(true);
    for (const name of ["Background", "LoginWindow", "StandardIO", "System"]) expect(await session({ code: 0, out: `${name}\n` })).toBe(false);
    // A warning on stderr does not make an Aqua starter look outside (and lose its environment to launchd).
    expect(await session({ code: 0, out: "Aqua\nlaunchctl: a warning\n", stdout: "Aqua\n" })).toBe(true);
    expect(await session({ code: 0, out: "Background\nlaunchctl: a warning\n", stdout: "Background\n" })).toBe(false);
    // No answer, so the plain detached start: a failure, nothing, extra lines on stdout, a word launchd may add later.
    expect(await session({ code: 1 })).toBe(null);
    expect(await session({ code: 1, out: "Background\n" })).toBe(null);
    expect(await session({ code: 0, out: "" })).toBe(null);
    expect(await session({ code: 0, out: "Background\nsomething else\n" })).toBe(null);
    expect(await session({ code: 0, out: "Aqua\nsomething else\n" })).toBe(null);
    expect(await session({ code: 0, out: "Unknown\n" })).toBe(null);
    expect(await session({ code: 0, out: "background\n" })).toBe(null);
    expect(await session({ code: LAUNCHCTL_TIMED_OUT, out: "timed out", stdout: "" })).toBe(null);
    expect(await session({ code: 127, out: "spawn /bin/launchctl ENOENT", stdout: "" })).toBe(null);
    const throwing: LaunchctlRun = async () => {
      throw new Error("spawn failed");
    };
    expect(await launchdIn(b, { run: throwing }).inLoginSession()).toBe(null);
  });

  test("an unexpected session answer starts the plain detached child: launchd is never asked to take it", async () => {
    const b = box();
    const rec = recorder({ managername: { code: 0, out: "Background\nlaunchctl: something new\n" }, print: notLoaded, bootstrap: takes(b) });
    expect(await shouldHandToLaunchd({ launchd: launchdIn(b, { run: rec.run }), fromLoginItem: false, placed: false })).toBe(false);
    expect(rec.verbs()).toEqual(["managername"]);
  });
});

describe("handing one start to launchd", () => {
  test("the Inbox launchd starts takes the offer, joins the starter's live lock and carries --tailscale", async () => {
    const b = box();
    const release = acquireInboxStartLock(b.dataDir)!;
    cleanup.push(release);
    let taken: ReturnType<typeof takeLaunchdOffer> = null;
    const launchd = { start: async (offer: () => void) => (offer(), (taken = takeLaunchdOffer(b.dataDir)), { ok: true as const, how: "kickstart" as const }) };
    expect(await handToLaunchd({ dataDir: b.dataDir, launchd, tailscale: true, env: {}, sleep: noSleep })).toEqual({ handed: true, how: "kickstart" });
    expect(taken).toMatchObject({ tailscale: true, joinLock: true });
    expect(launchdOfferTaken(b.dataDir)).toBe(true);
  });

  test("launchd refuses after the offer: it is withdrawn, so a login item start later finds none", async () => {
    const b = box();
    const launchd = { start: async (offer: () => void) => (offer(), { ok: false as const, detail: "bootstrap 125" }) };
    const answer = await handToLaunchd({ dataDir: b.dataDir, launchd, tailscale: false, env: {}, sleep: noSleep });
    expect(answer.handed).toBe(false);
    expect(takeLaunchdOffer(b.dataDir)).toBe(null);
  });

  test("a start launchd holds back is waited for past its 10 s throttle, then taken: no second Inbox", async () => {
    const b = box();
    let clock = 0;
    const launchd = { start: async (offer: () => void) => (offer(), { ok: true as const, how: "kickstart" as const }) };
    const answer = await handToLaunchd({
      dataDir: b.dataDir,
      launchd,
      tailscale: false,
      env: {},
      now: () => clock,
      // launchd spawns the job 10 s later; it takes the offer then.
      sleep: async (ms) => {
        clock += ms;
        if (clock >= 10_000) takeLaunchdOffer(b.dataDir, clock);
      },
    });
    expect(answer).toEqual({ handed: true, how: "kickstart" });
  });

  test("nothing takes it in time: the starter takes it back, and an instance launchd starts later finds no offer and the starter's lock", async () => {
    const b = box();
    const release = acquireInboxStartLock(b.dataDir)!;
    cleanup.push(release);
    let clock = 0;
    const launchd = { start: async (offer: () => void) => (offer(), { ok: true as const, how: "bootstrap" as const }) };
    const answer = await handToLaunchd({ dataDir: b.dataDir, launchd, tailscale: false, env: {}, now: () => clock, sleep: async (ms) => void (clock += ms) });
    expect(answer.handed).toBe(false);
    expect(clock).toBeGreaterThanOrEqual(12_000);
    // The late instance: no offer, so not a detached start under the lock; the lock is the starter's, so it waits and ends.
    expect(takeLaunchdOffer(b.dataDir)).toBe(null);
    expect(acquireInboxStartLock(b.dataDir)).toBe(null);
  });

  test("the Inbox took it just as the wait ran out: the withdraw loses, and the start counts as handed", async () => {
    const b = box();
    let clock = 0;
    const launchd = { start: async (offer: () => void) => (offer(), { ok: true as const, how: "kickstart" as const }) };
    const answer = await handToLaunchd({
      dataDir: b.dataDir,
      launchd,
      tailscale: false,
      env: {},
      takeWithinMs: 200,
      now: () => clock,
      // The take lands on the last poll, after the starter last looked.
      sleep: async (ms) => {
        clock += ms;
        if (clock >= 200) takeLaunchdOffer(b.dataDir, clock);
      },
    });
    expect(answer).toEqual({ handed: true, how: "kickstart" });
  });

  test("a leftover offer (older than a start) is never taken, and a start whose starter is gone takes the lock itself", async () => {
    const b = box();
    offerToLaunchd(b.dataDir, { tailscale: true }, Date.now() - 60_000);
    expect(takeLaunchdOffer(b.dataDir)).toBe(null);
    offerToLaunchd(b.dataDir, { tailscale: false });
    expect(takeLaunchdOffer(b.dataDir)).toMatchObject({ joinLock: false });
  });

  test("the offer carries only the listed settings, each valid by its own rule, in a file only this account reads", async () => {
    const b = box();
    const env = {
      PLANNOTATOR_INBOX_CF_ACCESS: "0",
      PLANNOTATOR_INBOX_DEBUG: "1",
      PLANNOTATOR_INBOX_TAILSCALE: "1",
      PLANNOTATOR_INBOX_PHONES: "0",
      PLANNOTATOR_REMOTE: "false",
      PLANNOTATOR_PORT: "19432",
      PLANNOTATOR_INBOX_REX_SERVER: "/tmp/rex-501/default",
      // Never carried: not listed, secret-looking, or not valid for its name.
      HTTPS_PROXY: "http://proxy.harbor.invalid:8080",
      GH_TOKEN: "gho_example",
      PLANNOTATOR_INBOX_TOKEN: "x",
      CLAUDE_CONFIG_DIR: "/Users/ada/.claude-work",
      PATH: "/opt/homebrew/bin:/usr/bin",
    };
    offerToLaunchd(b.dataDir, { tailscale: false, env });
    expect(statSync(offerFile(b)).mode & 0o777).toBe(0o600);
    expect(takeLaunchdOffer(b.dataDir)?.env).toEqual({
      PLANNOTATOR_INBOX_CF_ACCESS: "0",
      PLANNOTATOR_INBOX_DEBUG: "1",
      PLANNOTATOR_INBOX_TAILSCALE: "1",
      PLANNOTATOR_INBOX_PHONES: "0",
      PLANNOTATOR_REMOTE: "false",
      PLANNOTATOR_PORT: "19432",
      PLANNOTATOR_INBOX_REX_SERVER: "/tmp/rex-501/default",
    });
    expect(carriedLaunchdEnv({ PLANNOTATOR_PORT: "80; rm", PLANNOTATOR_INBOX_DEBUG: "1\nX=1", PLANNOTATOR_INBOX_REX_SERVER: "relative/sock", PLANNOTATOR_INBOX_CF_ACCESS: 0 })).toEqual({});
  });

  test("an offer file someone else wrote gives only valid settings to the Inbox that takes it", async () => {
    const b = box();
    mkdirSync(join(b.dataDir, "inbox"), { recursive: true });
    writeFileSync(offerFile(b), JSON.stringify({ at: Date.now(), tailscale: "yes", env: { NODE_OPTIONS: "--require /tmp/x.js", PLANNOTATOR_INBOX_DEBUG: "1", DYLD_INSERT_LIBRARIES: "/tmp/x.dylib" } }));
    const taken = takeLaunchdOffer(b.dataDir);
    expect(taken).toMatchObject({ tailscale: false });
    expect(taken?.env).toEqual({ PLANNOTATOR_INBOX_DEBUG: "1" });
  });
});

describe("every start Plannotator makes (ensureInboxRunning, inbox restart, the window's Restart, Update)", () => {
  test("a starter inside the login session spawns its detached child as before: no job touched, nothing offered", async () => {
    const b = box();
    const rec = recorder({ managername: inside, print: printed("not running", b.dataDir), bootstrap: takes(b), kickstart: takes(b) });
    let spawned = 0;
    const lines: string[] = [];
    const started = await startInboxProcess({ dataDir: b.dataDir, launchd: launchdIn(b, { run: rec.run }), tailscale: false, env: { PLANNOTATOR_INBOX_DEBUG: "1" }, spawn: () => ++spawned, log: (l) => lines.push(l), sleep: noSleep });
    expect(started).toEqual({ via: "spawn", pid: 1 });
    expect(rec.verbs()).toEqual(["managername"]);
    expect(lines).toEqual([]);
    expect(existsSync(offerFile(b))).toBe(false);
  });

  test("launchd does not say where this process is: the detached child, as inside", async () => {
    const b = box();
    const rec = recorder({ managername: { code: 1 } });
    let spawned = 0;
    await startInboxProcess({ dataDir: b.dataDir, launchd: launchdIn(b, { run: rec.run }), tailscale: false, env: {}, spawn: () => ++spawned, log: () => {}, sleep: noSleep });
    expect(spawned).toBe(1);
    expect(rec.verbs()).toEqual(["managername"]);
  });

  test("a starter outside the session (SSH): launchd starts the job and carries the starter's settings; no child", async () => {
    const b = box();
    let carried: Record<string, string> | undefined;
    const rec = recorder({ managername: outside, print: notLoaded, bootstrap: () => ((carried = takeLaunchdOffer(b.dataDir)?.env), { code: 0 }) });
    let spawned = 0;
    const lines: string[] = [];
    const started = await startInboxProcess({ dataDir: b.dataDir, launchd: launchdIn(b, { run: rec.run }), tailscale: false, env: { PLANNOTATOR_INBOX_CF_ACCESS: "0", HTTPS_PROXY: "http://p.invalid" }, spawn: () => ++spawned, log: (l) => lines.push(l), sleep: noSleep });
    expect(started).toEqual({ via: "launchd", how: "bootstrap" });
    expect(spawned).toBe(0);
    expect(carried).toEqual({ PLANNOTATOR_INBOX_CF_ACCESS: "0" });
    expect(lines).toHaveLength(1);
  });

  test("restart from outside right after an instance that ran under the throttle: bootout and bootstrap, taken, no child", async () => {
    const b = box();
    const rec = recorder({ managername: outside, print: printed("spawn scheduled", b.dataDir), bootstrap: takes(b) });
    let spawned = 0;
    const started = await startInboxProcess({ dataDir: b.dataDir, launchd: launchdIn(b, { run: rec.run }), tailscale: false, env: {}, spawn: () => ++spawned, log: () => {}, sleep: noSleep });
    expect(started).toEqual({ via: "launchd", how: "bootout and bootstrap" });
    expect(spawned).toBe(0);
    expect(rec.verbs()).not.toContain("kickstart");
  });

  test("another data dir's job loaded under the label: never kickstarted or booted out; this data dir's child", async () => {
    const b = box();
    const rec = recorder({ managername: outside, print: printed("running", join(b.root, "real-data")) });
    let spawned = 0;
    const started = await startInboxProcess({ dataDir: b.dataDir, launchd: launchdIn(b, { run: rec.run }), tailscale: false, env: {}, spawn: () => ++spawned, log: () => {}, sleep: noSleep });
    expect(started.via).toBe("spawn");
    expect(spawned).toBe(1);
    expect(rec.verbs()).toEqual(["managername", "print"]);
  });

  test("routines off (or not a Mac): the detached child, and launchctl is never run", async () => {
    const b = box();
    const rec = recorder();
    const started = await startInboxProcess({ dataDir: b.dataDir, launchd: launchdIn(b, { run: rec.run, routinesOn: false }), tailscale: false, env: {}, spawn: () => 4242, log: () => {}, sleep: noSleep });
    expect(started).toEqual({ via: "spawn", pid: 4242 });
    expect(rec.calls).toEqual([]);
    const linux = await startInboxProcess({ dataDir: b.dataDir, launchd: launchdIn(b, { run: rec.run, platform: "linux" }), tailscale: false, env: {}, spawn: () => 7, log: () => {}, sleep: noSleep });
    expect(linux).toEqual({ via: "spawn", pid: 7 });
    expect(rec.calls).toEqual([]);
  });

  test("outside, and launchd refuses (nobody logged in at the screen): the detached child once, one line, no offer left", async () => {
    const b = box();
    const rec = recorder({ managername: outside, print: notLoaded, bootstrap: { code: 125 } });
    let spawned = 0;
    const lines: string[] = [];
    const started = await startInboxProcess({ dataDir: b.dataDir, launchd: launchdIn(b, { run: rec.run }), tailscale: false, env: {}, spawn: () => ++spawned, log: (l) => lines.push(l), sleep: noSleep });
    expect(started.via).toBe("spawn");
    expect(spawned).toBe(1);
    expect(lines).toHaveLength(1);
    expect(existsSync(offerFile(b))).toBe(false);
  });
});

describe("an Inbox that starts outside the login session hands itself over, once", () => {
  test("started over SSH (launchd: Background) with the login item: hands over", async () => {
    const b = box();
    const rec = recorder({ managername: outside });
    expect(await shouldHandToLaunchd({ launchd: launchdIn(b, { run: rec.run }), fromLoginItem: false, placed: false })).toBe(true);
  });

  test("the Inbox launchd started, and a child a starter placed (the fallback included), never hand over and ask launchctl nothing", async () => {
    const b = box();
    const rec = recorder({ managername: outside });
    expect(await shouldHandToLaunchd({ launchd: launchdIn(b, { run: rec.run }), fromLoginItem: true, placed: false })).toBe(false);
    expect(await shouldHandToLaunchd({ launchd: launchdIn(b, { run: rec.run }), fromLoginItem: false, placed: true })).toBe(false);
    expect(rec.calls).toEqual([]);
  });

  test("already in the login session, no answer from launchd, or routines off: stays as it is", async () => {
    const b = box();
    expect(await shouldHandToLaunchd({ launchd: launchdIn(b, { run: recorder({ managername: inside }).run }), fromLoginItem: false, placed: false })).toBe(false);
    expect(await shouldHandToLaunchd({ launchd: launchdIn(b, { run: recorder({ managername: { code: 1 } }).run }), fromLoginItem: false, placed: false })).toBe(false);
    const none = recorder({ managername: outside });
    expect(await shouldHandToLaunchd({ launchd: launchdIn(b, { run: none.run, routinesOn: false }), fromLoginItem: false, placed: false })).toBe(false);
    expect(none.calls).toEqual([]);
  });
});
