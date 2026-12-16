/**
 * The Inbox in the person's login session on macOS (the routine on a linked Mac that read "Claude Code isn't signed
 * in" while it was).
 *
 * A process started from an SSH login lives outside the person's GUI session (launchd's `gui/<uid>` domain, the
 * "Aqua" session) and cannot open the login Keychain, where Claude Code keeps its sign-in and `gh` its token. Every
 * restart the Inbox starts itself is its child, so one SSH start kept every later Inbox (the window's Restart, Update
 * from a linked computer) outside the session for good.
 *
 * The rule: a start made OUTSIDE the session (`launchctl managername` prints exactly one of launchd's other session
 * names, such as `Background` over SSH; anything unexpected counts as no answer), where this data dir's routines are on,
 * goes through launchd in `gui/<uid>`. A start made inside the session (a GUI terminal, an agent's MCP shim, a hook, the
 * job's own Restart) is what it always was: a detached child, which is in the session because its starter is, with the
 * starter's whole environment. Where launchd refuses (nobody logged in at the screen) the start is a detached child too.
 *
 * The job's file is `<dataDir>/inbox/ai.plannotator.inbox.plist` (inbox-scheduled-login.ts's generator), written at each
 * hand-over and never in `~/Library/LaunchAgents`: launchd loads it only when asked here, never at login (the owner,
 * 2026-12-05: no login item). Entries a person added to its `EnvironmentVariables` are kept across rewrites.
 *
 * Asking launchd (`start`): a job that is not loaded is bootstrapped (its `RunAtLoad` starts it). A loaded job is
 * touched only when it is this data dir's (`launchctl print` names this `PLANNOTATOR_DATA_DIR`): running, it is
 * kickstarted (`-k`); loaded but not running (an instance that ended, or a spawn launchd holds back after an instance
 * that ran under its throttle), it is booted out and bootstrapped again, which starts it at once and reads the plist on
 * disk. A kickstart that launchctl did not finish in time is a start launchd holds back and runs later: asked, not
 * refused.
 *
 * The hand-over keeps the start lock's one-writer rule. The starter, holding the lock, writes an offer
 * (`inbox/launchd-offer.json`) just before the call that makes launchd start the job; the Inbox launchd starts (marked
 * by the plist's `PLANNOTATOR_INBOX_LOGIN_ITEM=1`) takes it by renaming it, joins the starter's lock and starts as a
 * detached start does (no agents connected; `--tailscale` and the starter's carried settings from the offer). An offer
 * nobody takes within `LAUNCHD_TAKE_MS` is withdrawn the same way, so exactly one of the two goes on: the starter falls
 * back only when its rename wins, and an instance launchd starts later finds no offer and the start lock, and ends.
 *
 * Every `launchctl` call goes through one `LaunchctlRun`, so tests pass a recorder. Nothing here touches the Keychain.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { INBOX_START_LOCK, inboxStartLockStale } from "@plannotator/shared/inbox/registry";
import { inboxDir } from "@plannotator/shared/inbox/schema";
import { INBOX_REX_SERVER_ENV, inboxRexServerSocket } from "./inbox-rex-where";
import { INBOX_LOGIN_LABEL, inboxLoginItemEnv, inboxLoginPlist, type LoginRunner } from "./inbox-scheduled-login";

/** One `launchctl` run: its exit code, what it printed (stdout, then stderr) and its stdout alone. */
export type LaunchctlRun = (args: readonly string[]) => Promise<{ code: number; out: string; stdout: string }>;

/**
 * launchd's session names other than `Aqua` (the person's GUI login session): `Background` (an SSH login, cron, a
 * user-domain agent), `LoginWindow` (the login screen), `StandardIO` and `System`. Only these, exactly, count as outside.
 */
const OUTSIDE_SESSIONS = /^(?:Background|LoginWindow|StandardIO|System)\n?$/;

/** The code `execLaunchctl` answers when it ended a launchctl that did not finish in time. */
export const LAUNCHCTL_TIMED_OUT = 124;

/**
 * The real `launchctl`, bounded so a sandbox that hangs it never holds a start. Its own process group, so nothing
 * that ends the starter takes launchctl down with it.
 */
export const execLaunchctl: LaunchctlRun = (args) =>
  new Promise((done) => {
    let out = "";
    let stdout = "";
    let settled = false;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done({ code, out, stdout });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("/bin/launchctl", [...args], { detached: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      out = error instanceof Error ? error.message : String(error);
      return finish(127);
    }
    const timer = setTimeout(() => {
      out += "timed out";
      child.kill("SIGKILL");
      finish(LAUNCHCTL_TIMED_OUT);
    }, LAUNCHCTL_TIMEOUT_MS);
    child.stdout?.on("data", (chunk) => {
      out += String(chunk);
      stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk) => (out += String(chunk)));
    child.on("error", (error) => {
      out += error.message;
      finish(127);
    });
    child.on("close", (code) => finish(code ?? 1));
  });

const LAUNCHCTL_TIMEOUT_MS = 5_000;
/**
 * How long a starter waits for the Inbox launchd started to take its offer before it starts one itself: more than
 * launchd's default spawn throttle (10 s), which a plist written before `ThrottleInterval` still has until it is
 * loaded again.
 */
export const LAUNCHD_TAKE_MS = 15_000;
/** An offer older than this is a leftover (its starter and the Inbox it asked for both gone): never taken. */
const OFFER_FRESH_MS = 30_000;
const OFFER_FILE = "launchd-offer.json";
/** `bootstrap` right after `bootout` can answer 5 while launchd is still removing the job: tried again this often. */
const BOOTSTRAP_TRIES = 6;
const BOOTSTRAP_RETRY_MS = 300;
const BOOTSTRAP_BUSY = 5;

/**
 * Set on every detached child a starter spawns (inbox-command.ts `spawnDetachedInbox`): its starter already decided
 * where it runs, so it does not hand itself to launchd at start. Scrubbed at start, so its own restarts decide again.
 */
export const INBOX_LAUNCHD_PLACED_ENV = "PLANNOTATOR_INBOX_LAUNCHD_TRIED";

/** The lines this writes to `inbox/inbox.log`: one per start at most. Logs only, never shown in the window. */
export const INBOX_LAUNCHD_LOG = {
  handed: (how: string) => `Inbox login session: started through launchd (${how}).`,
  refused: (detail: string) => `Inbox login session: launchd did not take the start (${detail}); starting it here.`,
  untaken: "Inbox login session: launchd started nothing that took the start; starting it here.",
} as const;

export type LaunchdStart = { ok: true; how: "kickstart" | "bootstrap" | "bootout and bootstrap" } | { ok: false; detail: string };

export interface InboxLaunchd {
  /** A Mac where this data dir's routines are on. False everywhere else (and under a test). */
  applies(): Promise<boolean>;
  /** This process is in the person's login session ("Aqua"), as launchd says; null when launchd did not answer. */
  inLoginSession(): Promise<boolean | null>;
  /**
   * Have launchd start this data dir's job in `gui/<uid>` (see the file comment). `offer` runs just before the call
   * that starts it, and only then; a loaded job of another data dir, or one whose data dir cannot be read, is never
   * touched.
   */
  start(offer: () => void): Promise<LaunchdStart>;
}

const short = (r: { code: number; out: string }) => `${r.code}${r.out.trim() ? ` ${r.out.trim().split(/\r?\n/).pop()!.slice(0, 160)}` : ""}`;
const failed = (error: unknown) => ({ code: 127, out: error instanceof Error ? error.message : String(error), stdout: "" });

/** Every `PLANNOTATOR_DATA_DIR => …` value `launchctl print` shows for the loaded job. */
export function loadedJobDataDirs(printed: string): string[] {
  return [...printed.matchAll(/^[ \t]*PLANNOTATOR_DATA_DIR => (.*?)[ \t]*$/gm)].map((m) => m[1]!).filter(Boolean);
}

/** The loaded job's own state (`running`, `not running`, `spawn scheduled`, …): the first `state = ` line. */
export function loadedJobState(printed: string): string | null {
  return /^[ \t]*state = (.*?)[ \t]*$/m.exec(printed)?.[1] ?? null;
}

export function inboxLaunchd(d: {
  platform: NodeJS.Platform;
  uid: number | undefined;
  dataDir: string;
  env: Readonly<Record<string, string | undefined>>;
  launchctl: LaunchctlRun;
  /** Reads the job file's `EnvironmentVariables` (`plutil`), kept when it is written again. */
  plutil: LoginRunner;
  /** The argv that runs this same CLI (the job runs it with `inbox --no-open`). */
  argv: readonly string[];
  /** This data dir's routines are on (config.json `inboxScheduledThreads`). */
  routinesOn: () => boolean;
  sleep?: (ms: number) => Promise<void>;
}): InboxLaunchd {
  const plist = join(inboxDir(d.dataDir), `${INBOX_LOGIN_LABEL}.plist`);
  const writeJob = async () => {
    mkdirSync(inboxDir(d.dataDir), { recursive: true, mode: 0o700 });
    const text = inboxLoginPlist({ argv: d.argv, dataDir: d.dataDir, log: join(inboxDir(d.dataDir), "inbox.log") }, await inboxLoginItemEnv(plist, d.plutil));
    const temp = `${plist}.${process.pid}.tmp`;
    writeFileSync(temp, text, { mode: 0o644 });
    renameSync(temp, plist);
  };
  const domain = `gui/${d.uid}`;
  const service = `${domain}/${INBOX_LOGIN_LABEL}`;
  const run = (args: string[]) => d.launchctl(args).catch(failed);
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const asked = (r: { code: number }) => r.code === 0 || r.code === LAUNCHCTL_TIMED_OUT;
  const bootstrap = async (afterBootout: boolean) => {
    let boot = await run(["bootstrap", domain, plist]);
    for (let i = 1; afterBootout && boot.code === BOOTSTRAP_BUSY && i < BOOTSTRAP_TRIES; i++) {
      await sleep(BOOTSTRAP_RETRY_MS);
      boot = await run(["bootstrap", domain, plist]);
    }
    return boot;
  };
  return {
    async applies() {
      if (d.platform !== "darwin" || d.uid === undefined) return false;
      // A test's Inbox never reaches the person's launchd, whatever home it has.
      if (d.env.PLANNOTATOR_TEST_SANDBOX || d.env.NODE_ENV === "test") return false;
      return d.routinesOn();
    },
    // Inside only for exactly `Aqua`, outside only for exactly one of OUTSIDE_SESSIONS (stdout alone: a warning on
    // stderr changes nothing). Anything else (a failure, nothing, extra lines, a word launchd may add) is no answer, and
    // the start is the plain detached child it always was.
    async inLoginSession() {
      const r = await run(["managername"]);
      if (r.code !== 0) return null;
      if (/^Aqua\n?$/.test(r.stdout)) return true;
      return OUTSIDE_SESSIONS.test(r.stdout) ? false : null;
    },
    async start(offer) {
      try {
        await writeJob();
      } catch (error) {
        return { ok: false, detail: `the job file was not written (${(error as { code?: unknown })?.code ?? "error"})` };
      }
      const printed = await run(["print", service]);
      if (printed.code === 0) {
        // The job loaded under the label may be another data dir's (a second setup that rewrote the plist): never touched.
        const dirs = loadedJobDataDirs(printed.out);
        if (dirs.length === 0) return { ok: false, detail: "the loaded job names no data dir" };
        if (dirs.some((dir) => resolve(dir) !== resolve(d.dataDir))) return { ok: false, detail: "the loaded job is another data dir's" };
        if (loadedJobState(printed.out) === "running") {
          offer();
          const kick = await run(["kickstart", "-k", service]);
          return asked(kick) ? { ok: true, how: "kickstart" } : { ok: false, detail: `kickstart ${short(kick)}` };
        }
        await run(["bootout", service]);
        offer();
        const boot = await bootstrap(true);
        return asked(boot) ? { ok: true, how: "bootout and bootstrap" } : { ok: false, detail: `bootout and bootstrap ${short(boot)}` };
      }
      offer();
      const boot = await bootstrap(false);
      return asked(boot) ? { ok: true, how: "bootstrap" } : { ok: false, detail: `print ${short(printed)}; bootstrap ${short(boot)}` };
    },
  };
}

/** The real one for this process. */
export function inboxLaunchdHere(dataDir: string, o: { plutil: LoginRunner; argv: readonly string[]; routinesOn: () => boolean }): InboxLaunchd {
  return inboxLaunchd({ platform: process.platform, uid: process.getuid?.(), dataDir, env: process.env, launchctl: execLaunchctl, ...o });
}

/** A Mac where this data dir's routines are on, and this process outside the login session as launchd says. */
async function outsideWithLoginItem(launchd: InboxLaunchd): Promise<boolean> {
  if (!(await launchd.applies().catch(() => false))) return false;
  // A launchd that does not answer is not asked to take it.
  return (await launchd.inLoginSession().catch(() => null)) === false;
}

// ── The settings a start handed to launchd carries ──

/**
 * The Inbox launchd starts has launchd's environment (the plist's `EnvironmentVariables` and the login shell's PATH),
 * not its starter's. These settings of the starter's go with the start in the offer, each checked by its own rule here
 * and again when taken; nothing else does (no proxies, tokens or agent settings). A starter inside the session hands
 * nothing to launchd: its detached child has its whole environment.
 */
const SWITCH = /^[A-Za-z0-9]{0,8}$/;
const CARRIED: Readonly<Record<string, (value: string) => boolean>> = {
  [INBOX_REX_SERVER_ENV]: (value) => inboxRexServerSocket(value) === value,
  PLANNOTATOR_INBOX_CF_ACCESS: (value) => SWITCH.test(value),
  PLANNOTATOR_INBOX_TAILSCALE: (value) => SWITCH.test(value),
  PLANNOTATOR_INBOX_PHONES: (value) => SWITCH.test(value),
  PLANNOTATOR_INBOX_DEBUG: (value) => SWITCH.test(value),
  PLANNOTATOR_REMOTE: (value) => SWITCH.test(value),
  PLANNOTATOR_PORT: (value) => /^\d{1,5}$/.test(value),
  PLANNOTATOR_INBOX_PORT: (value) => /^\d{0,5}$/.test(value),
};
const SECRET_LOOKING = /TOKEN|KEY|SECRET|PASSWORD/i;

/** The carried settings of `env`, each valid by its own rule; anything else, or anything not a string, is left out. */
export function carriedLaunchdEnv(env: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!env || typeof env !== "object" || Array.isArray(env)) return out;
  for (const [name, value] of Object.entries(env)) {
    if (SECRET_LOOKING.test(name) || !Object.hasOwn(CARRIED, name) || typeof value !== "string") continue;
    if (CARRIED[name]!(value)) out[name] = value;
  }
  return out;
}

// ── The offer: one start handed from a starter to the Inbox launchd starts ──

export type LaunchdOffer = { at: number; tailscale: boolean; env: Record<string, string> };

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
    const parsed = JSON.parse(readFileSync(claimed, "utf8")) as Partial<Record<keyof LaunchdOffer, unknown>>;
    return { at: typeof parsed.at === "number" ? parsed.at : 0, tailscale: parsed.tailscale === true, env: carriedLaunchdEnv(parsed.env) };
  } catch {
    return { at: 0, tailscale: false, env: {} };
  } finally {
    rmSync(claimed, { force: true });
  }
}

export function offerToLaunchd(dataDir: string, offer: { tailscale: boolean; env?: Readonly<Record<string, string | undefined>> }, now = Date.now()): void {
  const path = offerPath(dataDir);
  mkdirSync(inboxDir(dataDir), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ at: now, tailscale: offer.tailscale, env: carriedLaunchdEnv(offer.env ?? {}) })}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

/** Taken by the Inbox launchd started (or withdrawn): the file is gone. */
export const launchdOfferTaken = (dataDir: string): boolean => !existsSync(offerPath(dataDir));

/** The starter takes its offer back: true when it did (nobody took it), false when the Inbox took it first. */
export const withdrawLaunchdOffer = (dataDir: string): boolean => claim(dataDir, "withdrawn") !== null;

/**
 * The Inbox launchd started takes the offer, if there is a fresh one. `joinLock`: the starter's start lock is
 * there and live, so this start runs under it (as a detached start under its starter's) instead of waiting on it.
 * The caller puts `env` into its own environment before anything reads it.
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
 * Hand one start to launchd: ask, offering just before launchd starts the job, then wait for the take. `handed:
 * false` means nothing took it and the offer is back with the caller, who starts the Inbox itself; never both.
 */
export async function handToLaunchd(o: {
  dataDir: string;
  launchd: Pick<InboxLaunchd, "start">;
  tailscale: boolean;
  /** The starter's environment: only its carried settings go into the offer (`carriedLaunchdEnv`). */
  env: Readonly<Record<string, string | undefined>>;
  takeWithinMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<{ handed: true; how: string } | { handed: false; why: string }> {
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let offered = false;
  const offer = () => {
    offerToLaunchd(o.dataDir, { tailscale: o.tailscale, env: o.env }, now());
    offered = true;
  };
  const started = await o.launchd.start(offer).catch((error): LaunchdStart => ({ ok: false, detail: failed(error).out }));
  if (!started.ok || !offered) {
    const why = INBOX_LAUNCHD_LOG.refused(started.ok ? "nothing offered" : started.detail);
    if (!offered || withdrawLaunchdOffer(o.dataDir)) return { handed: false, why };
    return { handed: true, how: "login" };
  }
  const deadline = now() + (o.takeWithinMs ?? LAUNCHD_TAKE_MS);
  while (!launchdOfferTaken(o.dataDir) && now() < deadline) await sleep(100);
  if (launchdOfferTaken(o.dataDir) || !withdrawLaunchdOffer(o.dataDir)) return { handed: true, how: started.how };
  return { handed: false, why: INBOX_LAUNCHD_LOG.untaken };
}

/**
 * A starter's start (`ensureInboxRunning`, `plannotator inbox restart`, the window's Restart, an Update): through
 * launchd when the starter is outside the login session on a Mac where this data dir's routines are on, else (or when
 * launchd takes nothing) `spawn`, the detached child with the starter's whole environment.
 */
export async function startInboxProcess(o: {
  dataDir: string;
  launchd: InboxLaunchd | null;
  tailscale: boolean;
  env: Readonly<Record<string, string | undefined>>;
  spawn: () => number | undefined;
  log: (line: string) => void;
  takeWithinMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<{ via: "launchd"; how: string } | { via: "spawn"; pid: number | undefined }> {
  if (o.launchd && (await outsideWithLoginItem(o.launchd))) {
    const handed = await handToLaunchd({ dataDir: o.dataDir, launchd: o.launchd, tailscale: o.tailscale, env: o.env, takeWithinMs: o.takeWithinMs, sleep: o.sleep, now: o.now });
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
 * false, so the one it starts never asks again: no loop) and no starter placed (`placed`: a detached child whose
 * starter decided already), on a Mac where this data dir's routines are on, that launchd says is outside the login
 * session: a person's `plannotator inbox` over SSH, or an older Plannotator's restart started outside.
 */
export async function shouldHandToLaunchd(o: { launchd: InboxLaunchd | null; fromLoginItem: boolean; placed: boolean }): Promise<boolean> {
  if (o.fromLoginItem || o.placed || !o.launchd) return false;
  return outsideWithLoginItem(o.launchd);
}
