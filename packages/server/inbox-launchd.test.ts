/**
 * The Inbox in the person's login session on macOS (inbox-launchd.ts). launchctl never runs here: every call goes to
 * a recorder, plutil to a stub, and the data dir and home are temp folders.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireInboxStartLock } from "@plannotator/shared/inbox/registry";
import {
  handToLaunchd,
  inboxLaunchd,
  launchdOfferTaken,
  loadInboxLoginItem,
  offerToLaunchd,
  shouldHandToLaunchd,
  startInboxProcess,
  takeLaunchdOffer,
  type LaunchctlRun,
} from "./inbox-launchd";
import { inboxLoginItem } from "./inbox-scheduled-login";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

function box() {
  const root = mkdtempSync(join(tmpdir(), "plannotator-launchd-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const dataDir = join(root, "data");
  mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const plist = join(home, "Library", "LaunchAgents", "ai.plannotator.inbox.plist");
  return { root, home, dataDir, plist };
}

/** A launchctl that answers by its first argument and records every call. */
function recorder(answers: Record<string, { code: number; out?: string } | (() => { code: number; out?: string })> = {}) {
  const calls: string[][] = [];
  const run: LaunchctlRun = async (args) => {
    calls.push([...args]);
    const answer = answers[args[0]!];
    const value = typeof answer === "function" ? answer() : answer;
    return { code: value?.code ?? 0, out: value?.out ?? "" };
  };
  return { calls, run };
}

function launchdIn(b: ReturnType<typeof box>, o: { run: LaunchctlRun; platform?: NodeJS.Platform; env?: Record<string, string>; plistDataDir?: string | null }) {
  if (o.plistDataDir !== null) writeFileSync(b.plist, "<plist/>");
  const dir = o.plistDataDir === undefined ? b.dataDir : o.plistDataDir;
  return inboxLaunchd({
    platform: o.platform ?? "darwin",
    home: b.home,
    uid: 501,
    dataDir: b.dataDir,
    env: o.env ?? {},
    launchctl: o.run,
    plutil: async () => ({ code: 0, stdout: JSON.stringify(dir ? { PLANNOTATOR_DATA_DIR: dir, PLANNOTATOR_INBOX_LOGIN_ITEM: "1" } : {}) }),
  });
}

const noSleep = async () => {};

describe("launchd's job for the login item", () => {
  test("applies only on a Mac, outside a test, with the plist written for this data dir", async () => {
    const b = box();
    const { run } = recorder();
    expect(await launchdIn(b, { run }).applies()).toBe(true);
    expect(await launchdIn(b, { run, platform: "linux" }).applies()).toBe(false);
    expect(await launchdIn(b, { run, env: { PLANNOTATOR_TEST_SANDBOX: "1" } }).applies()).toBe(false);
    expect(await launchdIn(b, { run, env: { NODE_ENV: "test" } }).applies()).toBe(false);
    expect(await launchdIn(b, { run, plistDataDir: join(b.root, "another-setup") }).applies()).toBe(false);
    rmSync(b.plist);
    expect(await launchdIn(b, { run, plistDataDir: null }).applies()).toBe(false);
  });

  test("a loaded job is kickstarted (-k) in gui/<uid>, an unloaded one bootstrapped from the plist, a refused one said", async () => {
    const b = box();
    const loaded = recorder();
    expect(await launchdIn(b, { run: loaded.run }).start()).toEqual({ ok: true, how: "kickstart" });
    expect(loaded.calls).toEqual([["kickstart", "-k", "gui/501/ai.plannotator.inbox"]]);

    const unloaded = recorder({ kickstart: { code: 113, out: 'Could not find service "ai.plannotator.inbox" in domain for port' } });
    expect(await launchdIn(b, { run: unloaded.run }).start()).toEqual({ ok: true, how: "bootstrap" });
    expect(unloaded.calls).toEqual([
      ["kickstart", "-k", "gui/501/ai.plannotator.inbox"],
      ["bootstrap", "gui/501", b.plist],
    ]);

    const refused = recorder({ kickstart: { code: 113 }, bootstrap: { code: 125, out: "Bootstrap failed: 125: Domain does not support specified action" } });
    const answer = await launchdIn(b, { run: refused.run }).start();
    expect(answer.ok).toBe(false);
    expect(!answer.ok && answer.detail).toContain("125");
  });

  test("load: a job launchd has is left alone; one it lacks is bootstrapped", async () => {
    const b = box();
    const has = recorder();
    expect(await launchdIn(b, { run: has.run }).load()).toBe("loaded");
    expect(has.calls).toEqual([["print", "gui/501/ai.plannotator.inbox"]]);
    const lacks = recorder({ print: { code: 113 } });
    expect(await launchdIn(b, { run: lacks.run }).load()).toBe("bootstrapped");
    expect(lacks.calls.at(-1)).toEqual(["bootstrap", "gui/501", b.plist]);
  });

  test("the session is launchd's word for it: Aqua inside, anything else outside, no answer unknown", async () => {
    const b = box();
    expect(await launchdIn(b, { run: recorder({ managername: { code: 0, out: "Aqua\n" } }).run }).inLoginSession()).toBe(true);
    expect(await launchdIn(b, { run: recorder({ managername: { code: 0, out: "Background\n" } }).run }).inLoginSession()).toBe(false);
    expect(await launchdIn(b, { run: recorder({ managername: { code: 1 } }).run }).inLoginSession()).toBe(null);
    const throwing: LaunchctlRun = async () => {
      throw new Error("spawn failed");
    };
    expect(await launchdIn(b, { run: throwing }).inLoginSession()).toBe(null);
  });
});

describe("handing one start to launchd", () => {
  test("the Inbox launchd starts takes the offer, joins the starter's live lock and carries --tailscale", async () => {
    const b = box();
    const release = acquireInboxStartLock(b.dataDir)!;
    cleanup.push(release);
    let taken: ReturnType<typeof takeLaunchdOffer> = null;
    const launchd = { start: async () => ((taken = takeLaunchdOffer(b.dataDir)), { ok: true as const, how: "kickstart" as const }) };
    expect(await handToLaunchd({ dataDir: b.dataDir, launchd, tailscale: true, sleep: noSleep })).toEqual({ handed: true, how: "kickstart" });
    expect(taken).toMatchObject({ tailscale: true, joinLock: true });
    expect(launchdOfferTaken(b.dataDir)).toBe(true);
  });

  test("launchd refuses: the offer is withdrawn, so a login item start later finds none", async () => {
    const b = box();
    const launchd = { start: async () => ({ ok: false as const, detail: "kickstart 113; bootstrap 125" }) };
    const answer = await handToLaunchd({ dataDir: b.dataDir, launchd, tailscale: false, sleep: noSleep });
    expect(answer.handed).toBe(false);
    expect(takeLaunchdOffer(b.dataDir)).toBe(null);
  });

  test("launchd says yes but nothing takes it in time: the starter takes it back, and a late Inbox cannot (never both)", async () => {
    const b = box();
    let clock = 0;
    const launchd = { start: async () => ({ ok: true as const, how: "bootstrap" as const }) };
    const answer = await handToLaunchd({ dataDir: b.dataDir, launchd, tailscale: false, takeWithinMs: 5_000, now: () => clock, sleep: async (ms) => void (clock += ms) });
    expect(answer.handed).toBe(false);
    expect(clock).toBeGreaterThanOrEqual(5_000);
    expect(takeLaunchdOffer(b.dataDir)).toBe(null);
  });

  test("the Inbox took it just as the wait ran out: the withdraw loses, and the start counts as handed", async () => {
    const b = box();
    let clock = 0;
    const launchd = { start: async () => ({ ok: true as const, how: "kickstart" as const }) };
    const answer = await handToLaunchd({
      dataDir: b.dataDir,
      launchd,
      tailscale: false,
      takeWithinMs: 200,
      now: () => clock,
      // The take lands on the last poll, after the starter last looked.
      sleep: async (ms) => {
        clock += ms;
        if (clock >= 200) takeLaunchdOffer(b.dataDir);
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
});

describe("every start Plannotator makes (ensureInboxRunning, inbox restart, the window's Restart, Update)", () => {
  const ready = (b: ReturnType<typeof box>, answers: Parameters<typeof recorder>[0] = {}) => {
    const rec = recorder({
      // The Inbox launchd starts takes the offer as it starts.
      kickstart: () => (takeLaunchdOffer(b.dataDir), { code: 0 }),
      ...answers,
    });
    return rec;
  };

  test("with the login item: launchd starts it, and no detached child is spawned", async () => {
    const b = box();
    const rec = ready(b);
    let spawned = 0;
    const lines: string[] = [];
    const started = await startInboxProcess({ dataDir: b.dataDir, launchd: launchdIn(b, { run: rec.run }), tailscale: false, spawn: () => ++spawned, log: (l) => lines.push(l), sleep: noSleep });
    expect(started).toEqual({ via: "launchd", how: "kickstart" });
    expect(spawned).toBe(0);
    expect(rec.calls).toEqual([["kickstart", "-k", "gui/501/ai.plannotator.inbox"]]);
    expect(lines).toHaveLength(1);
  });

  test("the job not loaded yet (the plist written after login): bootstrapped, which starts it", async () => {
    const b = box();
    const rec = recorder({ kickstart: { code: 113 }, bootstrap: () => (takeLaunchdOffer(b.dataDir), { code: 0 }) });
    let spawned = 0;
    const started = await startInboxProcess({ dataDir: b.dataDir, launchd: launchdIn(b, { run: rec.run }), tailscale: false, spawn: () => ++spawned, log: () => {}, sleep: noSleep });
    expect(started).toEqual({ via: "launchd", how: "bootstrap" });
    expect(spawned).toBe(0);
  });

  test("no login item (or not a Mac): today's detached child, and launchctl is never run", async () => {
    const b = box();
    const rec = recorder();
    const started = await startInboxProcess({ dataDir: b.dataDir, launchd: launchdIn(b, { run: rec.run, plistDataDir: null }), tailscale: false, spawn: () => 4242, log: () => {}, sleep: noSleep });
    expect(started).toEqual({ via: "spawn", pid: 4242 });
    expect(rec.calls).toEqual([]);
    const linux = await startInboxProcess({ dataDir: b.dataDir, launchd: launchdIn(b, { run: rec.run, platform: "linux" }), tailscale: false, spawn: () => 7, log: () => {}, sleep: noSleep });
    expect(linux).toEqual({ via: "spawn", pid: 7 });
    expect(rec.calls).toEqual([]);
  });

  test("nobody logged in at the screen (launchd refuses): the detached child once, one line, and the start does not fail", async () => {
    const b = box();
    const rec = recorder({ kickstart: { code: 113 }, bootstrap: { code: 125 } });
    let spawned = 0;
    const lines: string[] = [];
    const started = await startInboxProcess({ dataDir: b.dataDir, launchd: launchdIn(b, { run: rec.run }), tailscale: false, spawn: () => ++spawned, log: (l) => lines.push(l), sleep: noSleep });
    expect(started.via).toBe("spawn");
    expect(spawned).toBe(1);
    expect(lines).toHaveLength(1);
    expect(existsSync(join(b.dataDir, "inbox", "launchd-offer.json"))).toBe(false);
  });
});

describe("an Inbox that starts outside the login session hands itself over, once", () => {
  test("started over SSH (launchd: Background) with the login item: hands over", async () => {
    const b = box();
    const rec = recorder({ managername: { code: 0, out: "Background\n" } });
    expect(await shouldHandToLaunchd({ launchd: launchdIn(b, { run: rec.run }), fromLoginItem: false })).toBe(true);
  });

  test("the Inbox launchd started never hands over, and asks launchctl nothing: no loop", async () => {
    const b = box();
    const rec = recorder({ managername: { code: 0, out: "Background\n" } });
    expect(await shouldHandToLaunchd({ launchd: launchdIn(b, { run: rec.run }), fromLoginItem: true })).toBe(false);
    expect(rec.calls).toEqual([]);
  });

  test("already in the login session, no answer from launchd, or no login item: stays as it is", async () => {
    const b = box();
    expect(await shouldHandToLaunchd({ launchd: launchdIn(b, { run: recorder({ managername: { code: 0, out: "Aqua\n" } }).run }), fromLoginItem: false })).toBe(false);
    expect(await shouldHandToLaunchd({ launchd: launchdIn(b, { run: recorder({ managername: { code: 1 } }).run }), fromLoginItem: false })).toBe(false);
    const none = recorder({ managername: { code: 0, out: "Background\n" } });
    expect(await shouldHandToLaunchd({ launchd: launchdIn(b, { run: none.run, plistDataDir: null }), fromLoginItem: false })).toBe(false);
    expect(none.calls).toEqual([]);
  });
});

describe("the login item is loaded when it is written", () => {
  test("add() writes the plist, then loads it; launchd refusing is one line and add() still answers added", async () => {
    const b = box();
    const order: string[] = [];
    const item = inboxLoginItem({
      platform: "darwin",
      home: b.home,
      argv: ["/usr/local/bin/plannotator"],
      dataDir: b.dataDir,
      run: async () => ({ code: 1 }),
      load: async () => void order.push(existsSync(b.plist) ? "load after write" : "load before write"),
    });
    expect(await item.add()).toBe("added");
    expect(order).toEqual(["load after write"]);

    const lines: string[] = [];
    await loadInboxLoginItem(launchdIn(b, { run: recorder({ print: { code: 113 }, bootstrap: { code: 125 } }).run }), (l) => lines.push(l));
    expect(lines).toHaveLength(1);
    const quiet: string[] = [];
    await loadInboxLoginItem(launchdIn(b, { run: recorder().run }), (l) => quiet.push(l));
    expect(quiet).toEqual([]);
  });
});
