/**
 * The Inbox in the person's login session on macOS (the routine on a linked Mac that read "Claude Code isn't signed
 * in" while it was).
 *
 * A process started from an SSH login lives outside the person's GUI session (launchd's `gui/<uid>` domain, the
 * "Aqua" session) and cannot open the login Keychain, where Claude Code keeps its sign-in and `gh` its token. Every
 * restart the Inbox starts itself is its child, so one SSH start kept every later Inbox (the window's Restart, Update
 * from a linked computer) outside the session for good.
 *
 * The rule: where the login item is installed (`~/Library/LaunchAgents/ai.plannotator.inbox.plist` for this data
 * dir, inbox-scheduled-login.ts), every start Plannotator makes goes through launchd in `gui/<uid>`: `kickstart -k`
 * when the job is loaded, else `bootstrap` (the plist's `RunAtLoad` starts it). Where launchd refuses (nobody logged
 * in at the screen, or a context it does not take the call from) the start is what it was: a detached child.
 *
 * The hand-over keeps the start lock's one-writer rule. The starter, holding the lock, writes an offer
 * (`inbox/launchd-offer.json`) before it asks launchd; the Inbox launchd starts (marked by the plist's
 * `PLANNOTATOR_INBOX_LOGIN_ITEM=1`) takes it by renaming it, joins the starter's lock and starts as a detached start
 * does (no agents connected; `--tailscale` carried in the offer). An offer nobody takes within `LAUNCHD_TAKE_MS` is
 * withdrawn the same way, so exactly one of the two goes on: the starter falls back only when its rename wins.
 *
 * Every `launchctl` call goes through one `LaunchctlRun`, so tests pass a recorder. Nothing here touches the Keychain.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { INBOX_START_LOCK, inboxStartLockStale } from "@plannotator/shared/inbox/registry";
import { inboxDir } from "@plannotator/shared/inbox/schema";
import { INBOX_LOGIN_LABEL, inboxLoginItemEnv, type LoginRunner } from "./inbox-scheduled-login";

/** One `launchctl` run: its exit code and what it printed (stdout, then stderr). */
export type LaunchctlRun = (args: readonly string[]) => Promise<{ code: number; out: string }>;

/**
 * The real `launchctl`, bounded so a sandbox that hangs it never holds a start. Its own process group: a
 * `kickstart -k` that ends this process (the job's own Restart) never takes launchctl down with it.
 */
export const execLaunchctl: LaunchctlRun = (args) =>
  new Promise((done) => {
    let out = "";
    let settled = false;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done({ code, out });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("/bin/launchctl", [...args], { detached: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      out = error instanceof Error ? error.message : String(error);
      return finish(127);
    }
    const timer = setTimeout(() => {
      out += "timed out";
      child.kill("SIGKILL");
      finish(124);
    }, LAUNCHCTL_TIMEOUT_MS);
    child.stdout?.on("data", (chunk) => (out += String(chunk)));
    child.stderr?.on("data", (chunk) => (out += String(chunk)));
    child.on("error", (error) => {
      out += error.message;
      finish(127);
    });
    child.on("close", (code) => finish(code ?? 1));
  });

const LAUNCHCTL_TIMEOUT_MS = 5_000;
/** How long a starter waits for the Inbox launchd started to take its offer before it starts one itself. */
export const LAUNCHD_TAKE_MS = 5_000;
/** An offer older than this is a leftover (its starter and the Inbox it asked for both gone): never taken. */
const OFFER_FRESH_MS = 30_000;
const OFFER_FILE = "launchd-offer.json";

/** The lines this writes to `inbox/inbox.log`: one per start at most. Logs only, never shown in the window. */
export const INBOX_LAUNCHD_LOG = {
  handed: (how: string) => `Inbox login session: started through launchd (${how}).`,
  refused: (detail: string) => `Inbox login session: launchd did not take the start (${detail}); starting it here.`,
  untaken: "Inbox login session: launchd started nothing that took the start; starting it here.",
  loadRefused: (detail: string) => `Inbox login item: launchd did not load it (${detail}); it loads at the next login.`,
} as const;

export type LaunchdStart = { ok: true; how: "kickstart" | "bootstrap" } | { ok: false; detail: string };

export interface InboxLaunchd {
  /** The login item is installed on this Mac for this data dir. False everywhere else (and under a test). */
  applies(): Promise<boolean>;
  /** This process is in the person's login session ("Aqua"), as launchd says; null when launchd did not answer. */
  inLoginSession(): Promise<boolean | null>;
  /** Start the job in `gui/<uid>`: `kickstart -k` (a running instance ends first), else `bootstrap`. */
  start(): Promise<LaunchdStart>;
  /** Load the job if it is not loaded (the plist was just written): `print`, else `bootstrap`. */
  load(): Promise<"loaded" | "bootstrapped" | { refused: string }>;
}

const short = (r: { code: number; out: string }) => `${r.code}${r.out.trim() ? ` ${r.out.trim().split(/\r?\n/).pop()!.slice(0, 160)}` : ""}`;
const failed = (error: unknown) => ({ code: 127, out: error instanceof Error ? error.message : String(error) });

export function inboxLaunchd(d: {
  platform: NodeJS.Platform;
  home: string;
  uid: number | undefined;
  dataDir: string;
  env: Readonly<Record<string, string | undefined>>;
  launchctl: LaunchctlRun;
  /** Reads the plist's `EnvironmentVariables` (`plutil`). */
  plutil: LoginRunner;
}): InboxLaunchd {
  const plist = join(d.home, "Library", "LaunchAgents", `${INBOX_LOGIN_LABEL}.plist`);
  const domain = `gui/${d.uid}`;
  const service = `${domain}/${INBOX_LOGIN_LABEL}`;
  const run = (args: string[]) => d.launchctl(args).catch(failed);
  return {
    async applies() {
      if (d.platform !== "darwin" || d.uid === undefined) return false;
      // A test's Inbox never reaches the person's launchd, whatever home it has.
      if (d.env.PLANNOTATOR_TEST_SANDBOX || d.env.NODE_ENV === "test") return false;
      if (!existsSync(plist)) return false;
      // Another data dir's login item (a second Plannotator setup) is not this Inbox's.
      const own = (await inboxLoginItemEnv(plist, d.plutil)).PLANNOTATOR_DATA_DIR;
      return !!own && resolve(own) === resolve(d.dataDir);
    },
    async inLoginSession() {
      const r = await run(["managername"]);
      const name = r.code === 0 ? r.out.trim() : "";
      return name ? name === "Aqua" : null;
    },
    async start() {
      const kick = await run(["kickstart", "-k", service]);
      if (kick.code === 0) return { ok: true, how: "kickstart" };
      const boot = await run(["bootstrap", domain, plist]);
      if (boot.code === 0) return { ok: true, how: "bootstrap" };
      return { ok: false, detail: `kickstart ${short(kick)}; bootstrap ${short(boot)}` };
    },
    async load() {
      if ((await run(["print", service])).code === 0) return "loaded";
      const boot = await run(["bootstrap", domain, plist]);
      return boot.code === 0 ? "bootstrapped" : { refused: `bootstrap ${short(boot)}` };
    },
  };
}

/** The real one for this process. */
export function inboxLaunchdHere(dataDir: string, plutil: LoginRunner): InboxLaunchd {
  return inboxLaunchd({ platform: process.platform, home: homedir(), uid: process.getuid?.(), dataDir, env: process.env, launchctl: execLaunchctl, plutil });
}

/** The login item was just written: load it where launchd has not (one log line when launchd refuses). */
export async function loadInboxLoginItem(launchd: InboxLaunchd, log: (line: string) => void): Promise<void> {
  if (!(await launchd.applies().catch(() => false))) return;
  const loaded = await launchd.load();
  if (typeof loaded === "object") log(INBOX_LAUNCHD_LOG.loadRefused(loaded.refused));
}

// ── The offer: one start handed from a starter to the Inbox launchd starts ──

export type LaunchdOffer = { at: number; tailscale: boolean };

const offerPath = (dataDir: string) => join(inboxDir(dataDir), OFFER_FILE);

/** Claim the offer by renaming it away: true for the one rename that wins (the taker's or the starter's). */
function claim(dataDir: string, as: string): LaunchdOffer | null {
  const path = offerPath(dataDir);
  const claimed = `${path}.${as}.${process.pid}`;
  try {
    renameSync(path, claimed);
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(claimed, "utf8")) as Partial<LaunchdOffer>;
    return { at: typeof parsed.at === "number" ? parsed.at : 0, tailscale: parsed.tailscale === true };
  } catch {
    return { at: 0, tailscale: false };
  } finally {
    rmSync(claimed, { force: true });
  }
}

export function offerToLaunchd(dataDir: string, offer: { tailscale: boolean }, now = Date.now()): void {
  const path = offerPath(dataDir);
  mkdirSync(inboxDir(dataDir), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ at: now, tailscale: offer.tailscale })}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

/** Taken by the Inbox launchd started (or withdrawn): the file is gone. */
export const launchdOfferTaken = (dataDir: string): boolean => !existsSync(offerPath(dataDir));

/** The starter takes its offer back: true when it did (nobody took it), false when the Inbox took it first. */
export const withdrawLaunchdOffer = (dataDir: string): boolean => claim(dataDir, "withdrawn") !== null;

/**
 * The Inbox launchd started takes the offer, if there is a fresh one. `joinLock`: the starter's start lock is
 * there and live, so this start runs under it (as a detached start under its starter's) instead of waiting on it.
 */
export function takeLaunchdOffer(dataDir: string, now = Date.now()): (LaunchdOffer & { joinLock: boolean }) | null {
  const offer = claim(dataDir, "taken");
  if (!offer || now - offer.at > OFFER_FRESH_MS) return null;
  let joinLock = false;
  try {
    joinLock = existsSync(join(inboxDir(dataDir), INBOX_START_LOCK)) && !inboxStartLockStale(dataDir);
  } catch {
    // Gone in between: this start takes the lock itself.
  }
  return { ...offer, joinLock };
}

/**
 * Hand one start to launchd: offer, ask, wait for the take. `handed: false` means nothing took it and the offer is
 * back with the caller, who starts the Inbox itself; never both.
 */
export async function handToLaunchd(o: {
  dataDir: string;
  launchd: Pick<InboxLaunchd, "start">;
  tailscale: boolean;
  takeWithinMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<{ handed: true; how: string } | { handed: false; why: string }> {
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  offerToLaunchd(o.dataDir, { tailscale: o.tailscale }, now());
  const started = await o.launchd.start().catch((error): LaunchdStart => ({ ok: false, detail: failed(error).out }));
  if (!started.ok) return withdrawLaunchdOffer(o.dataDir) ? { handed: false, why: INBOX_LAUNCHD_LOG.refused(started.detail) } : { handed: true, how: "login" };
  const deadline = now() + (o.takeWithinMs ?? LAUNCHD_TAKE_MS);
  while (!launchdOfferTaken(o.dataDir) && now() < deadline) await sleep(100);
  if (launchdOfferTaken(o.dataDir) || !withdrawLaunchdOffer(o.dataDir)) return { handed: true, how: started.how };
  return { handed: false, why: INBOX_LAUNCHD_LOG.untaken };
}

/**
 * A starter's start (`ensureInboxRunning`, `plannotator inbox restart`, the window's Restart, an Update): through
 * launchd where the login item applies, else (or when launchd takes nothing) `spawn`, today's detached child.
 */
export async function startInboxProcess(o: {
  dataDir: string;
  launchd: InboxLaunchd | null;
  tailscale: boolean;
  spawn: () => number | undefined;
  log: (line: string) => void;
  takeWithinMs?: number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<{ via: "launchd"; how: string } | { via: "spawn"; pid: number | undefined }> {
  if (o.launchd && (await o.launchd.applies().catch(() => false))) {
    const handed = await handToLaunchd({ dataDir: o.dataDir, launchd: o.launchd, tailscale: o.tailscale, takeWithinMs: o.takeWithinMs, sleep: o.sleep });
    if (handed.handed) {
      o.log(INBOX_LAUNCHD_LOG.handed(handed.how));
      return { via: "launchd", how: handed.how };
    }
    o.log(handed.why);
  }
  return { via: "spawn", pid: o.spawn() };
}

/**
 * At an Inbox start: whether it should hand itself to launchd. Only an Inbox launchd did not start (`fromLoginItem`
 * false, so the one it starts never asks again: no loop), on a Mac with the login item for this data dir, that
 * launchd says is outside the login session. A launchd that does not answer is not asked to take it.
 */
export async function shouldHandToLaunchd(o: { launchd: InboxLaunchd | null; fromLoginItem: boolean }): Promise<boolean> {
  if (o.fromLoginItem || !o.launchd) return false;
  if (!(await o.launchd.applies().catch(() => false))) return false;
  return (await o.launchd.inLoginSession().catch(() => null)) === false;
}
