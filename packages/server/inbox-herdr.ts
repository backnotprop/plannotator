/**
 * Herdr Core (herdr.dev, github.com/herdrdev/herdr-core): where a new agent starts when Settings → Agents' "Start new
 * agents in" says Herdr. Herdr Core runs programs in terminals that keep running; the Herdr app shows each terminal
 * labelled `herdr.space` as a tab of that space, without moving focus, and shows it when the window next opens if it
 * is closed now. So the Inbox needs only the core's socket, never the app's.
 *
 * The protocol is the core's documented one (herdr-core schema/README.md): JSON-RPC 2.0, one message per line, on a
 * Unix socket; errors carry `data.kind`. The Inbox makes one short connection per call and calls only `hello`,
 * `terminal.run`, `terminal.get`, `terminal.kill` and `terminal.list` (to find a start that didn't answer). It never
 * starts a core (only Herdr's own `hc` does), never stops or restarts one, and never ends a terminal it can't show is
 * its own: its label and Herdr's own facts on it are checked before every `terminal.kill`. Every call is bounded by a
 * timeout, and every failure is an answer (never a throw, never a hang), so nothing here can hold the launch path.
 */
import { createConnection } from "node:net";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { INBOX_HERDR_MIN_VERSION } from "@plannotator/core/inbox-launch-choice";
import type { InboxLaunchHerdrOwn } from "@plannotator/core/inbox-types";

/** `hello` for Settings → Agents and before a start: a core that answers at all answers at once. */
export const INBOX_HERDR_HELLO_TIMEOUT_MS = 800;
/** `terminal.get`, `terminal.kill`, `terminal.list`. */
export const INBOX_HERDR_CALL_TIMEOUT_MS = 5_000;
/**
 * `terminal.run`: past Herdr's own wait for a new program (10 s, `HC_SPAWN_MS`, after it starts its holder), so a slow
 * first start still answers. The run is detached from Send: nothing waits on it but the start's own line.
 */
export const INBOX_HERDR_RUN_TIMEOUT_MS = 15_000;
/** The label naming the launch an Inbox-made terminal runs (Herdr never reads it): how the Inbox knows it is its own. */
export const INBOX_HERDR_LAUNCH_LABEL = "plannotator.launch";
/** The most an answer may hold before the connection is dropped (a terminal's record is a few KB). */
const INBOX_HERDR_MAX_ANSWER_BYTES = 4 * 1024 * 1024;
/** The methods a start, a reply's check and Stop need: a core that lacks one counts as too old. */
const INBOX_HERDR_METHODS = ["terminal.run", "terminal.get", "terminal.kill"] as const;

/** Herdr Core isn't reachable: no socket, nothing listening, or no connection in time. Nothing was sent. */
export class HerdrUnavailable extends Error {}
/** Herdr Core answered with a JSON-RPC error: it did nothing. `kind` is its stable kind (`not_found`, …). */
export class HerdrCallError extends Error {
  constructor(
    message: string,
    readonly kind: string | null,
  ) {
    super(message);
  }
}
/** The call was sent and no answer came (a hung or half-open socket, a closed connection, an answer that isn't one): it may have happened. */
export class HerdrNoAnswer extends Error {}

/**
 * One JSON-RPC call on its own connection: connect, write one line, read lines until the one answering it, close.
 * Rejects with HerdrUnavailable before anything was written, HerdrNoAnswer after, HerdrCallError on an error answer.
 */
export function herdrCall(socketPath: string, method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let sent = false;
    let done = false;
    let buffered = "";
    const socket = createConnection({ path: socketPath });
    const end = (outcome: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      socket.destroy();
      outcome();
    };
    const lost = (why: string) => end(() => reject(sent ? new HerdrNoAnswer(why) : new HerdrUnavailable(why)));
    const deadline = setTimeout(() => lost(`no answer to ${method} in ${timeoutMs} ms`), timeoutMs);
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      sent = true;
      socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })}\n`);
    });
    socket.on("data", (chunk: string) => {
      buffered += chunk;
      if (buffered.length > INBOX_HERDR_MAX_ANSWER_BYTES) return lost("answer too long");
      let newline: number;
      while ((newline = buffered.indexOf("\n")) >= 0) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        if (!line) continue;
        let message: { id?: unknown; result?: unknown; error?: { message?: unknown; data?: { kind?: unknown } } };
        try {
          message = JSON.parse(line);
        } catch {
          return lost("an answer that isn't JSON");
        }
        // A notification (no id), or an answer to something else: not ours.
        if (!message || typeof message !== "object" || message.id !== 1) continue;
        if (message.error) {
          const kind = typeof message.error.data?.kind === "string" ? message.error.data.kind : null;
          return end(() => reject(new HerdrCallError(typeof message.error!.message === "string" ? message.error!.message : "error", kind)));
        }
        return end(() => resolve(message.result));
      }
    });
    socket.on("error", (error) => lost(error.message));
    socket.on("close", () => lost("connection closed"));
  });
}

/**
 * Herdr Core's socket on this computer, by its own rules, in its order (herdr-core crates/herdr-core/src/paths.rs,
 * config.rs, platform/unix.rs). The session is `HC_SESSION`, else `default` (one the core refuses: null). Then
 * `HC_SOCKET`; else `socket` in the core's config, `<XDG_CONFIG_HOME or ~/.config>/herdr-core/config.toml` (a config
 * that doesn't parse counts as none, as for the core); else `<XDG_RUNTIME_DIR>/herdr-core/<session>.sock`; else
 * `/run/user/<uid>/herdr-core/<session>.sock` where that folder exists (Linux); else `<XDG_STATE_HOME or
 * ~/.local/state>/herdr-core/<session>/<session>.sock` (a Mac: `~/.local/state/herdr-core/default/default.sock`).
 * Null on Windows (a named pipe), and for a config `socket` that isn't an absolute path (relative to the core's own
 * folder, which the Inbox can't know).
 */
export function inboxHerdrSocketPath(
  platform: string,
  homeDir: string,
  env: Readonly<Record<string, string | undefined>>,
  uid: number | null,
  isDir: (path: string) => boolean = dirExists,
  readText: (path: string) => string | null = textOf,
): string | null {
  if (platform === "win32") return null;
  const session = env.HC_SESSION?.trim() || "default";
  if (session === "." || session === ".." || /[\u0000-\u001f\u007f/\\:*?"<>|]/.test(session)) return null;
  if (env.HC_SOCKET) return env.HC_SOCKET;
  const configured = herdrConfigSocket(readText(join(env.XDG_CONFIG_HOME || join(homeDir, ".config"), "herdr-core", "config.toml")));
  if (configured !== undefined) return isAbsolute(configured) ? configured : null;
  if (env.XDG_RUNTIME_DIR) return join(env.XDG_RUNTIME_DIR, "herdr-core", `${session}.sock`);
  if (uid !== null && isDir(`/run/user/${uid}`)) return join(`/run/user/${uid}`, "herdr-core", `${session}.sock`);
  return join(env.XDG_STATE_HOME || join(homeDir, ".local", "state"), "herdr-core", session, `${session}.sock`);
}

/** The config's `socket`; undefined when it has none (no file, no key, a key that isn't text, or it doesn't parse: the core then ignores the file). */
function herdrConfigSocket(text: string | null): string | undefined {
  if (text === null) return undefined;
  try {
    const socket = (Bun.TOML.parse(text) as { socket?: unknown }).socket;
    return typeof socket === "string" ? socket : undefined;
  } catch {
    return undefined;
  }
}

function dirExists(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function textOf(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/**
 * Whether modern Herdr is installed here, from where its installers put it (herdr-core SKILL.md, herdr-app README):
 * `hc` in `~/.local/bin`, the core's app, or the Herdr app. The old Herdr (`herdr`, Herdr 1) is not one of them.
 */
export function inboxHerdrInstalled(homeDir: string, exists: (path: string) => boolean = existsSync): boolean {
  return [
    join(homeDir, ".local", "bin", "hc"),
    join(homeDir, ".local", "share", "herdr-core", "active", "Herdr Core.app"),
    join(homeDir, "Applications", "Herdr.app"),
    "/Applications/Herdr.app",
  ].some((path) => exists(path));
}

/** Whether a version (`0.1.22`, `v0.1.22-beta.1`) is older than INBOX_HERDR_MIN_VERSION; null when it isn't one. */
export function herdrVersionTooOld(version: unknown): boolean | null {
  const parse = (text: string) => text.match(/^v?(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number) ?? null;
  const have = typeof version === "string" ? parse(version.trim()) : null;
  const want = parse(INBOX_HERDR_MIN_VERSION)!;
  if (!have) return null;
  for (let at = 0; at < 3; at++) if (have[at] !== want[at]) return have[at]! < want[at]!;
  return false;
}

/**
 * The labels that put an Inbox-started terminal in the Herdr app: `herdr.space=<id>`, one Plannotator space per
 * project (an id the app doesn't know becomes a new space, named by Herdr; an existing one gets a new tab, not
 * selected). This is the app's contract (herdr-app defaults/AGENTS.md: "A terminal with those labels shows up there"),
 * documented since its first release but not covered by the core API's compatibility test, so it lives here alone: a
 * change to it is one edit. The id is derived from the project, so it never names a space the person made.
 */
export function inboxHerdrSpaceLabels(projectKey: string): Record<string, string> {
  return { "herdr.space": `plannotator-${createHash("sha256").update(projectKey).digest("hex").slice(0, 12)}` };
}

/** A shell word, single-quoted. */
const quoted = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/** The line Herdr runs (`sh -c`): `pathPrepend` first on its PATH, then the agent's own command. */
export function inboxHerdrLine(command: string, pathPrepend: readonly string[]): string {
  const dirs = pathPrepend.filter((dir) => dir && !dir.includes(":"));
  return dirs.length > 0 ? `PATH=${quoted(dirs.join(":"))}:"$PATH"; export PATH; ${command}` : command;
}

/** What `here` found: `installed` (or answering), `open` (the core answers `hello`), `old` (too old to start agents), its `version`. */
export interface InboxHerdrHere {
  installed: boolean;
  open: boolean;
  old?: true;
  version?: string;
}

/**
 * A start: `opened` with the terminal Herdr made and what tells it apart (`own`); else nothing was made (`missing`:
 * Herdr isn't on this computer; `refused`: Herdr said no, or is too old; neither: it didn't answer `hello`), or it may
 * have been (`sent`: the run was sent, and neither an answer nor a terminal with its label came), in which case the
 * caller starts nothing else.
 */
export type InboxHerdrOpened = { opened: true; terminal: string; own: InboxLaunchHerdrOwn } | { opened: false; sent: boolean; refused?: true; missing?: true };

/**
 * A terminal the Inbox made for a launch, as its record keeps it. `own` absent (a record from before the Inbox kept
 * it): never the Inbox's to end.
 */
export interface InboxHerdrMine {
  terminal: string;
  launch: string;
  own?: InboxLaunchHerdrOwn;
}

/** What ending a terminal came to: `closed` (Herdr ended it), `gone` (it ended, Herdr has no such terminal, or the one at that address isn't the agent's any more), `refused`, `no_answer`. */
export type InboxHerdrKilled = "closed" | "gone" | "refused" | "no_answer";

/** A terminal's record as Herdr gives it (herdr-core terminals.rs `Terminal`): the fields the Inbox reads. */
interface HerdrTerminalRecord {
  address?: unknown;
  state?: unknown;
  labels?: unknown;
  created_ms?: unknown;
  pid?: unknown;
  argv?: unknown;
  reason?: unknown;
}

/** A digest of a terminal's `argv`: Herdr sets it anew (to a shell) when it brings a kept terminal back. */
const argvDigest = (argv: unknown): string | undefined => (Array.isArray(argv) ? createHash("sha256").update(JSON.stringify(argv)).digest("hex").slice(0, 16) : undefined);

/** What tells this terminal apart, from Herdr's record of it; null when the record lacks when it was made. */
function ownOf(record: HerdrTerminalRecord, core: string | undefined): InboxLaunchHerdrOwn | null {
  if (typeof record.created_ms !== "number") return null;
  const argv = argvDigest(record.argv);
  return { ...(core ? { core } : {}), created_ms: record.created_ms, ...(typeof record.pid === "number" ? { pid: record.pid } : {}), ...(argv ? { argv } : {}) };
}

/**
 * A kept terminal whose program was lost (its holder died, the core stopped, the Mac restarted) and that Herdr has not
 * brought back yet: live, no pid, and why it ended (herdr-core terminals.rs `program_lost`). It still runs what it
 * ran (Herdr sets its new pid and argv only when it brings it back), and a kill now is final.
 */
const programLost = (record: HerdrTerminalRecord): boolean => record.state === "live" && record.pid === null && typeof record.reason === "string" && record.reason !== "spawn_pending";

/**
 * Whether the terminal at a launch's address is still the one the Inbox made for it: our label names the launch, and
 * Herdr's own facts match what its start's answer said (a pid known then must be the same now, unless Herdr is about
 * to bring back its lost program, whose argv must then still be the agent's). A record without them is never ours.
 * The core's id is checked by the caller (it takes a `hello`).
 */
function isMine(record: HerdrTerminalRecord, mine: InboxHerdrMine): boolean {
  const own = mine.own;
  if (!own || typeof own.created_ms !== "number") return false;
  const labels = record.labels && typeof record.labels === "object" ? (record.labels as Record<string, unknown>) : {};
  if (labels[INBOX_HERDR_LAUNCH_LABEL] !== mine.launch) return false;
  if (record.created_ms !== own.created_ms) return false;
  if (own.pid !== undefined && record.pid !== own.pid && !(own.argv !== undefined && programLost(record))) return false;
  if (own.argv !== undefined && argvDigest(record.argv) !== own.argv) return false;
  return true;
}

/**
 * Whether a JSON-RPC error to `terminal.run` proves nothing started: Herdr's own list (herdr-core remote/run.rs
 * `not_started`). Any other (a spawn that timed out, a save that timed out) can follow a real start.
 */
function herdrNotStarted(error: HerdrCallError): boolean {
  switch (error.kind) {
    case "invalid_params":
    case "invalid_template":
    case "config":
    case "name_taken":
    case "not_found":
    case "machine_unknown":
    case "unknown_method":
      return true;
    case "spawn_failed":
      return error.message !== "the holder did not answer";
    case "unavailable":
      return error.message === "the core is stopping" || error.message.startsWith("no holder:") || error.message === "this core has used every terminal id";
    default:
      return false;
  }
}

export interface InboxHerdrOptions {
  /** The core's socket; null: no Herdr (tests, Windows, a sandbox that names none). */
  socketPath: string | null;
  /** Whether Herdr is installed (`inboxHerdrInstalled`); tests stand in. */
  installed: () => boolean;
  helloTimeoutMs?: number;
  callTimeoutMs?: number;
  runTimeoutMs?: number;
  log?: (line: string) => void;
}

export type InboxHerdr = ReturnType<typeof createInboxHerdr>;

/**
 * This Inbox's Herdr, from its env. `bun test` (NODE_ENV=test): none. A sandboxed Inbox (PLANNOTATOR_TEST_SANDBOX):
 * only PLANNOTATOR_TEST_HERDR_SOCKET, a test's stand-in, which counts as installed while it is set; never the
 * person's socket, `HC_SOCKET` included, and never their install folders. Otherwise Herdr's own rules.
 */
export function createInboxHerdrFor(env: Readonly<Record<string, string | undefined>>, homeDir: string, platform: string, uid: number | null, log?: (line: string) => void): InboxHerdr {
  if (env.NODE_ENV === "test") return createInboxHerdr({ socketPath: null, installed: () => false, log });
  if (env.PLANNOTATOR_TEST_SANDBOX) {
    const stand = env.PLANNOTATOR_TEST_HERDR_SOCKET || null;
    return createInboxHerdr({ socketPath: stand, installed: () => stand !== null, log });
  }
  return createInboxHerdr({ socketPath: inboxHerdrSocketPath(platform, homeDir, env, uid), installed: () => inboxHerdrInstalled(homeDir), log });
}

export function createInboxHerdr(options: InboxHerdrOptions) {
  const helloMs = options.helloTimeoutMs ?? INBOX_HERDR_HELLO_TIMEOUT_MS;
  const callMs = options.callTimeoutMs ?? INBOX_HERDR_CALL_TIMEOUT_MS;
  const runMs = options.runTimeoutMs ?? INBOX_HERDR_RUN_TIMEOUT_MS;
  const call = (method: string, params: Record<string, unknown>, timeoutMs: number) => (options.socketPath ? herdrCall(options.socketPath, method, params, timeoutMs) : Promise.reject(new HerdrUnavailable("no Herdr socket")));

  type Hello = { version?: unknown; methods?: unknown; core?: { id?: unknown } };
  const hello = async (): Promise<Hello | null> => {
    try {
      return ((await call("hello", {}, helloMs)) ?? {}) as Hello;
    } catch {
      return null;
    }
  };
  /** The core's id (`hello`): undefined when it gives none, null when it doesn't answer. */
  const coreIdOf = (said: Hello | null): string | undefined | null => (said === null ? null : typeof said.core?.id === "string" && said.core.id ? said.core.id : undefined);

  /**
   * Whether the terminal at `mine.terminal` is still the agent's: true, false (ended, not there, or not the Inbox's any
   * more), or null (Herdr didn't answer). `live` is whether it runs, read from the same record.
   */
  const check = async (mine: InboxHerdrMine): Promise<{ mine: false } | { mine: true; live: boolean } | null> => {
    if (!mine.own) return { mine: false };
    // The core first, so a kill follows the terminal's read at once (Herdr has no kill that checks it).
    if (mine.own.core) {
      const core = coreIdOf(await hello());
      if (core === null) return null;
      if (core !== mine.own.core) return { mine: false };
    }
    let record: HerdrTerminalRecord | null;
    try {
      record = (await call("terminal.get", { terminal: mine.terminal }, callMs)) as HerdrTerminalRecord | null;
    } catch (error) {
      return error instanceof HerdrCallError && error.kind === "not_found" ? { mine: false } : null;
    }
    if (!record || typeof record !== "object" || typeof record.state !== "string") return null;
    if (!isMine(record, mine)) return { mine: false };
    return { mine: true, live: record.state === "live" };
  };

  /**
   * After a run that may have started without saying so (no answer in time, or an error Herdr gives after a real
   * start): the terminal carrying this launch's label that Herdr made since the run was sent, if there is one.
   */
  const lookUp = async (launch: string, sentAt: number, core: string | undefined): Promise<{ terminal: string; own: InboxLaunchHerdrOwn } | null> => {
    try {
      const listed = (await call("terminal.list", { all: true, labels: { [INBOX_HERDR_LAUNCH_LABEL]: launch } }, callMs)) as { terminals?: unknown } | null;
      const found = (Array.isArray(listed?.terminals) ? (listed.terminals as HerdrTerminalRecord[]) : [])
        .filter((record) => record && typeof record.address === "string" && !record.address.includes("/") && record.address.length <= 200)
        .filter((record) => (record.labels as Record<string, unknown> | undefined)?.[INBOX_HERDR_LAUNCH_LABEL] === launch && typeof record.created_ms === "number" && record.created_ms >= sentAt - 2_000)
        .sort((a, b) => (b.created_ms as number) - (a.created_ms as number))[0];
      const own = found ? ownOf(found, core) : null;
      return found && own ? { terminal: found.address as string, own } : null;
    } catch (error) {
      options.log?.(`Herdr: terminal.list: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };

  const here = async (): Promise<InboxHerdrHere> => (await ask()).here;
  const ask = async (): Promise<{ here: InboxHerdrHere; core?: string }> => {
    const said = await hello();
    const installed = (() => {
      try {
        return options.installed();
      } catch {
        return false;
      }
    })();
    if (!said) return { here: { installed, open: false } };
    const version = typeof said.version === "string" ? said.version : undefined;
    const methods = Array.isArray(said.methods) ? said.methods : null;
    const lacks = methods !== null && INBOX_HERDR_METHODS.some((method) => !methods.includes(method));
    const old = herdrVersionTooOld(version) === true || lacks;
    const core = coreIdOf(said) ?? undefined;
    return { here: { installed: true, open: true, ...(old ? { old: true as const } : {}), ...(version ? { version } : {}) }, ...(core ? { core } : {}) };
  };

  return {
    here,

    /**
     * Start `command` in a new Herdr terminal in `folder`, labelled into the project's Plannotator space and with the
     * launch's own label. It has no parent and outlives one (so it outlives the Inbox, even an Inbox started inside a
     * Herdr terminal), and Herdr keeps it across a lost holder. Nothing is typed into it, and the window is never moved.
     */
    async open(request: { launch: string; projectKey: string; folder: string; command: string; pathPrepend?: readonly string[] }): Promise<InboxHerdrOpened> {
      const { here: found, core } = await ask();
      if (!found.open) return { opened: false, sent: false, ...(found.installed ? {} : { missing: true as const }) };
      if (found.old) return { opened: false, sent: false, refused: true };
      const sentAt = Date.now();
      // No answer, or an answer that may follow a real start: the terminal with its label, if Herdr made one.
      const mayHaveStarted = async (): Promise<InboxHerdrOpened> => {
        const found = await lookUp(request.launch, sentAt, core);
        return found ? { opened: true, ...found } : { opened: false, sent: true };
      };
      try {
        const result = (await call(
          "terminal.run",
          {
            line: inboxHerdrLine(request.command, request.pathPrepend ?? []),
            cwd: request.folder,
            labels: { ...inboxHerdrSpaceLabels(request.projectKey), [INBOX_HERDR_LAUNCH_LABEL]: request.launch },
            no_parent: true,
            outlive_parent: true,
            no_notify: true,
            keep: true,
          },
          runMs,
        )) as HerdrTerminalRecord | null;
        const terminal = typeof result?.address === "string" && result.address.length > 0 && result.address.length <= 200 ? result.address : null;
        const own = terminal && result ? ownOf(result, core) : null;
        // It answered, but named no terminal (or none the Inbox can tell apart): it may run; nothing else starts.
        if (!terminal || !own) return await mayHaveStarted();
        return { opened: true, terminal, own };
      } catch (error) {
        options.log?.(`Herdr: terminal.run: ${error instanceof Error ? error.message : String(error)}`);
        if (error instanceof HerdrUnavailable) return { opened: false, sent: false };
        if (error instanceof HerdrCallError && herdrNotStarted(error)) return { opened: false, sent: false, refused: true };
        return await mayHaveStarted();
      }
    },

    /**
     * A start whose terminal the Inbox never learned (Herdr never answered its run, or the Inbox closed during it): the
     * terminal with this launch's label Herdr made since `since`, as after a run's timeout; null when there is none or
     * Herdr doesn't answer.
     */
    async find(launch: string, since: number): Promise<{ terminal: string; own: InboxLaunchHerdrOwn } | null> {
      const said = await hello();
      return said === null ? null : await lookUp(launch, since, coreIdOf(said) ?? undefined);
    },

    /**
     * Whether the agent's terminal has ended: true when Herdr says it finished, has no such terminal, or the terminal
     * at that address isn't the one the Inbox made any more (another one reusing the address, or a shell Herdr put in
     * place of its lost program). False: it runs. Null: no answer.
     */
    async gone(mine: InboxHerdrMine): Promise<boolean | null> {
      const found = await check(mine);
      return found === null ? null : !found.mine || !found.live;
    },

    /**
     * Stop: end the agent's terminal's program (and what it started). Herdr is asked first whether the terminal at that
     * address is still the agent's; one that isn't (or a record that can't tell) is never ended: `gone`. Its tab stays in
     * Herdr, showing that it ended.
     */
    async kill(mine: InboxHerdrMine): Promise<InboxHerdrKilled> {
      const found = await check(mine);
      if (found === null) return "no_answer";
      if (!found.mine || !found.live) return "gone";
      try {
        await call("terminal.kill", { terminal: mine.terminal }, callMs);
        return "closed";
      } catch (error) {
        if (error instanceof HerdrCallError) return error.kind === "not_found" ? "gone" : "refused";
        return "no_answer";
      }
    },
  };
}
