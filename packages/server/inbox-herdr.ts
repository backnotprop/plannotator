/**
 * Herdr Core (herdr.dev, github.com/herdrdev/herdr-core): where a new agent starts when Settings → Agents' "Start new
 * agents in" says Herdr. Herdr Core runs programs in terminals that keep running; the Herdr app shows each terminal
 * labelled `herdr.space` as a tab of that space, without moving focus, and shows it when the window next opens if it
 * is closed now. So the Inbox needs only the core's socket, never the app's.
 *
 * The protocol is the core's documented one (herdr-core schema/README.md): JSON-RPC 2.0, one message per line, on a
 * Unix socket; errors carry `data.kind`. The Inbox makes one short connection per call and calls only `hello`,
 * `terminal.run`, `terminal.get` and `terminal.kill`. It never starts a core (only Herdr's own `hc` does), never
 * stops or restarts one, and never changes a terminal it did not start. Every call is bounded by a timeout, and every
 * failure is an answer (never a throw, never a hang), so nothing here can hold the launch path.
 */
import { createConnection } from "node:net";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { INBOX_HERDR_MIN_VERSION } from "@plannotator/core/inbox-launch-choice";

/** `hello` for Settings → Agents and before a start: a core that answers at all answers at once. */
export const INBOX_HERDR_HELLO_TIMEOUT_MS = 800;
/** `terminal.run`, `terminal.get`, `terminal.kill`. */
export const INBOX_HERDR_CALL_TIMEOUT_MS = 5_000;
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
 * Herdr Core's socket on this computer, by its own rules (herdr-core crates/herdr-core/src/paths.rs, platform/unix.rs):
 * `HC_SOCKET`; else `<XDG_RUNTIME_DIR>/herdr-core/<session>.sock`; else `/run/user/<uid>/herdr-core/<session>.sock`
 * where that folder exists (Linux); else `<XDG_STATE_HOME or ~/.local/state>/herdr-core/<session>/<session>.sock` (a
 * Mac: `~/.local/state/herdr-core/default/default.sock`). The session is `HC_SESSION`, else `default`. The core's own
 * config.toml `socket` is not read. Null on Windows (a named pipe) and for a session name the core refuses.
 */
export function inboxHerdrSocketPath(platform: string, homeDir: string, env: Readonly<Record<string, string | undefined>>, uid: number | null, isDir: (path: string) => boolean = dirExists): string | null {
  if (platform === "win32") return null;
  if (env.HC_SOCKET) return env.HC_SOCKET;
  const session = env.HC_SESSION?.trim() || "default";
  if (session === "." || session === ".." || /[\u0000-\u001f\u007f/\\:*?"<>|]/.test(session)) return null;
  if (env.XDG_RUNTIME_DIR) return join(env.XDG_RUNTIME_DIR, "herdr-core", `${session}.sock`);
  if (uid !== null && isDir(`/run/user/${uid}`)) return join(`/run/user/${uid}`, "herdr-core", `${session}.sock`);
  return join(env.XDG_STATE_HOME || join(homeDir, ".local", "state"), "herdr-core", session, `${session}.sock`);
}

function dirExists(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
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
 * A start: `opened` with the terminal Herdr made; else nothing was made (`missing`: Herdr isn't on this computer;
 * `refused`: Herdr said no, or is too old; neither: it didn't answer `hello`), or it may have been (`sent`: the run was
 * sent and no answer came), in which case the caller starts nothing else.
 */
export type InboxHerdrOpened = { opened: true; terminal: string } | { opened: false; sent: boolean; refused?: true; missing?: true };

/** What ending a terminal came to: `closed` (Herdr ended it), `gone` (no such terminal), `refused`, `no_answer`. */
export type InboxHerdrKilled = "closed" | "gone" | "refused" | "no_answer";

export interface InboxHerdrOptions {
  /** The core's socket; null: no Herdr (tests, Windows, a sandbox that names none). */
  socketPath: string | null;
  /** Whether Herdr is installed (`inboxHerdrInstalled`); tests stand in. */
  installed: () => boolean;
  helloTimeoutMs?: number;
  callTimeoutMs?: number;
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
  const call = (method: string, params: Record<string, unknown>, timeoutMs: number) => (options.socketPath ? herdrCall(options.socketPath, method, params, timeoutMs) : Promise.reject(new HerdrUnavailable("no Herdr socket")));

  const here = async (): Promise<InboxHerdrHere> => {
    let hello: { version?: unknown; methods?: unknown } | null = null;
    try {
      hello = ((await call("hello", {}, helloMs)) ?? {}) as { version?: unknown; methods?: unknown };
    } catch {
      hello = null;
    }
    const installed = (() => {
      try {
        return options.installed();
      } catch {
        return false;
      }
    })();
    if (!hello) return { installed, open: false };
    const version = typeof hello.version === "string" ? hello.version : undefined;
    const methods = Array.isArray(hello.methods) ? hello.methods : null;
    const lacks = methods !== null && INBOX_HERDR_METHODS.some((method) => !methods.includes(method));
    const old = herdrVersionTooOld(version) === true || lacks;
    return { installed: true, open: true, ...(old ? { old: true as const } : {}), ...(version ? { version } : {}) };
  };

  return {
    here,

    /**
     * Start `command` in a new Herdr terminal in `folder`, labelled into the project's Plannotator space. It has no
     * parent and outlives one (so it outlives the Inbox, even an Inbox started inside a Herdr terminal), and Herdr
     * keeps it across a lost holder. Nothing is typed into it, and the window is never moved.
     */
    async open(request: { projectKey: string; folder: string; command: string; pathPrepend?: readonly string[] }): Promise<InboxHerdrOpened> {
      const found = await here();
      if (!found.open) return { opened: false, sent: false, ...(found.installed ? {} : { missing: true as const }) };
      if (found.old) return { opened: false, sent: false, refused: true };
      try {
        const result = (await call(
          "terminal.run",
          { line: inboxHerdrLine(request.command, request.pathPrepend ?? []), cwd: request.folder, labels: inboxHerdrSpaceLabels(request.projectKey), no_parent: true, outlive_parent: true, no_notify: true, keep: true },
          callMs,
        )) as { address?: unknown } | null;
        const terminal = typeof result?.address === "string" && result.address.length > 0 && result.address.length <= 200 ? result.address : null;
        // It answered, but named no terminal: it may run; nothing else starts.
        if (!terminal) return { opened: false, sent: true };
        return { opened: true, terminal };
      } catch (error) {
        options.log?.(`Herdr: terminal.run: ${error instanceof Error ? error.message : String(error)}`);
        if (error instanceof HerdrCallError) return { opened: false, sent: false, refused: true };
        if (error instanceof HerdrUnavailable) return { opened: false, sent: false };
        return { opened: false, sent: true };
      }
    },

    /** Whether `terminal` has ended (Herdr answered: finished, or no such terminal). False: it runs. Null: no answer. */
    async gone(terminal: string): Promise<boolean | null> {
      try {
        const result = (await call("terminal.get", { terminal }, callMs)) as { state?: unknown } | null;
        return typeof result?.state === "string" ? result.state !== "live" : null;
      } catch (error) {
        return error instanceof HerdrCallError && error.kind === "not_found" ? true : null;
      }
    },

    /** Stop: end `terminal`'s program (and what it started). Its tab stays in Herdr, showing that it ended. */
    async kill(terminal: string): Promise<InboxHerdrKilled> {
      try {
        await call("terminal.kill", { terminal }, callMs);
        return "closed";
      } catch (error) {
        if (error instanceof HerdrCallError) return error.kind === "not_found" ? "gone" : "refused";
        return "no_answer";
      }
    },
  };
}
