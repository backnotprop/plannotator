/**
 * Plannotator Inbox and Rex (superlogical.com/rex), a terminal server with sessions, tabs ("windows") and panes
 * ("blocks"): where an agent lives, what its pane says it is doing, starting agents in Rex and Show in Rex
 * (backnotprop/plannotator#3303).
 *
 *  - Where it lives. A session in a Rex pane says so on its poll (INBOX_PLACE_POLL_FIELD: Rex's ids, a hint). Rex is
 *    asked whether that block exists and sits in a window of that session, and the session's and the tab's names are
 *    read then. A list never waits on Rex: `places` answers from what the last read confirmed and starts the next
 *    read in the background (`onChange` says when it brought something new). The names live in memory only, for a
 *    few seconds; a miss, no Rex, a slow Rex: nothing is shown.
 *  - What it is doing. The same read asks Rex for that confirmed block's program status (OSC 7501, the record a
 *    program in the pane reported: `block.method` `program_status`), and keeps only the root record's `state` and
 *    `kind`: its `title` and `msg` are a program's free text and are never kept. Never another block's, never a
 *    pane's contents, never an event stream (that would carry every pane of the session).
 *  - Start in Rex (the launch backend, inbox-launch.ts). A new agent's command opens in a new tab of a Rex session the
 *    Inbox made for the project, recognised by the id it recorded when it made it (`sessionsFile`), never by its name.
 *    The Inbox makes a tab in a session it did not make only when the person picked that session for that one message
 *    in New message's "Starts in" (approval "starts-in-places": `sessions` lists them when the person opens that list),
 *    and never changes the active tab of any session. The command runs through the person's
 *    login shell (Rex's own `login` option), with the Inbox's login PATH added (Rex's `path_prepend`; a real login profile puts its own first).
 *    A start never moves Rex's app: the tab is made without being selected (`focus: false`, no `session.select`).
 *  - Show in Rex. Rex's app goes to an agent's pane (`session.select`, then `session.focus_block` in a session the
 *    Inbox made: never in one it did not), on the person's click only. It is offered while Rex's app is attached here,
 *    and hidden once that app refused, failed or timed out on one (its Remote Control setting is off) until Rex is
 *    seen without that app (it quit or restarted): the only way to know is the app's own answer to an action, and
 *    nothing asks it in the background or when a menu opens.
 *  - Any system Rex runs on (`inbox-rex-where.ts`). On a Mac the app runs the server, and everything above goes
 *    through that app on this computer. Elsewhere (`headless`: Linux, FreeBSD) Rex is a server with no app beside
 *    it, and its apps attach from other computers: a start needs no app (the session and its tab are the server's,
 *    and an app that attaches later lists them), and Show in Rex asks every Rex app attached to this server, since
 *    the person's own is one of them. A click in a linked machine's window (`away`) asks the same way on a Mac too,
 *    never through the Mac's own app, and brings no app to the front there.
 *
 * What it never does: start a Rex server (no `rex` binary: only an existing socket is connected to: this user's own,
 * or the one `REX_SERVER` names), type into a pane, read a pane's contents, list the person's sessions other than when
 * they open New message's list of them, write Rex's config. On a Mac, a click in this computer's own window never acts
 * through an app that is not attached over this computer's own socket. Every failure is "no Rex", silently.
 */
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { graphemesOf } from "@plannotator/core/inbox-format";
import type { InboxPlace } from "@plannotator/shared/inbox/connection";
import type { InboxPaneNow } from "./inbox-herdr";
import { connectRex, RexCallError, RexUnavailable, type RexConnection } from "./inbox-rex-socket";
import { connectRexProgram } from "./inbox-rex-program";
import { inboxRexSocketPick, type InboxRexSocket } from "./inbox-rex-where";

/** The longest a background read (where agents live) may take, connecting included; past it nothing is shown. */
export const INBOX_REX_READ_TIMEOUT_MS = 400;
/** The longest starting in Rex may take to make its tab (it is never retried elsewhere once asked). */
export const INBOX_REX_OPEN_TIMEOUT_MS = 10_000;
/** The longest Show in Rex waits for the app. */
export const INBOX_REX_SHOW_TIMEOUT_MS = 3_000;
/** After a Rex that did not answer in time, how long nothing asks it again (what it last said stands meanwhile, until stale). */
export const INBOX_REX_SLOW_BACKOFF_MS = 5_000;
/** The longest "Starts in"'s read of Rex's sessions waits (the list, a Send's check of a pick), as its other lists. */
export const INBOX_REX_SESSIONS_READ_MS = 4_000;
/** How old the last read may be before a list starts another (it still answers from the last one at once); also how long a read's "not here" stands for New message (`attachedKnown`). */
export const INBOX_REX_FRESH_MS = 2_000;
/** A status read longer ago than this draws no mark on an icon (stale: today's icon until the next read). */
export const INBOX_REX_MARK_STALE_MS = 15_000;
/** How long Show in Rex stays hidden after the app refused one (Remote Control off), then offered again; Rex's app restarting brings it back at once. */
export const INBOX_REX_SHOW_REFUSED_MS = 60_000;
/** A read connection is closed once nothing used it this long. */
const IDLE_CLOSE_MS = 3_000;
/** The longest a name shown from Rex is, in characters. */
const NAME_MAX = 60;
const TERMINAL_FLAVOR = "com.superlogical.terminal.shell";
const SESSION_ID = /^session:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** How long Rex's word on which session holds a pane stands before it is asked again (a pane can be moved). */
const INBOX_REX_HELD_MS = 30_000;
/** The most panes whose session is remembered. */
const HOLDERS_KEPT = 5_000;

/** What closing a pane came to (`closePane`). */
export type InboxRexClosed = "closed" | "gone" | "refused" | "no_answer";

/** A program's state in its pane, as Rex keeps it (OSC 7501's root record): only `state` and `kind`, never its free text. */
export interface InboxRexStatus {
  state: "idle" | "working" | "done" | "blocked" | "error";
  /** With `blocked` only: what it waits for. */
  kind?: "permission" | "question" | "auth";
}
const STATUS_STATES = new Set<string>(["idle", "working", "done", "blocked", "error"]);
const STATUS_KINDS = new Set<string>(["permission", "question", "auth"]);

/** `program_status`'s answer: the root record's state and kind (a record with no `id`); null when none or unknown. */
export function inboxRexStatusOf(answer: unknown): InboxRexStatus | null {
  const records = answer && typeof answer === "object" && Array.isArray((answer as { records?: unknown }).records) ? ((answer as { records: unknown[] }).records as Record<string, unknown>[]) : [];
  const root = records.find((r) => r && typeof r === "object" && (r.id === undefined || r.id === null || r.id === ""));
  if (!root || typeof root.state !== "string" || !STATUS_STATES.has(root.state)) return null;
  const state = root.state as InboxRexStatus["state"];
  return state === "blocked" && typeof root.kind === "string" && STATUS_KINDS.has(root.kind) ? { state, kind: root.kind as InboxRexStatus["kind"] } : { state };
}
const statusKey = (status: InboxRexStatus | null | undefined) => (status ? `${status.state}:${status.kind ?? ""}` : "");

/** Where the Mac app's Rex server listens; null elsewhere (`inboxRexSockets` in inbox-rex-where.ts knows every system's). */
export function inboxRexSocketPath(platform: string, homeDir: string): string | null {
  return platform === "darwin" ? join(homeDir, "Library", "Application Support", "rex", "server.sock") : null;
}

/** A name from Rex as the window may draw it: no control, separator or bidi characters, one line, cut. */
function cleanName(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, " ").replace(/\s+/g, " ").trim();
  const parts = graphemesOf(text);
  return parts.length > NAME_MAX ? `${parts.slice(0, NAME_MAX - 1).join("").trimEnd()}…` : text;
}

/** "Rex · <session> / <tab>", with what Rex names. */
export function inboxRexLine(session: string, tab: string): string {
  return session && tab ? `Rex · ${session} / ${tab}` : session || tab ? `Rex · ${session || tab}` : "Rex";
}

type Resolved = { status?: unknown; target?: Record<string, unknown> | null };
const resultsOf = (answer: Record<string, unknown>): Resolved[] => (Array.isArray(answer.results) ? (answer.results as Resolved[]) : []);
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** The socket is a socket (not a link to one, not a file) and this user's own. */
export function inboxRexSocketOk(path: string, uid: number | null): boolean {
  try {
    const stat = lstatSync(path);
    return stat.isSocket() && (uid === null || stat.uid === uid);
  } catch {
    return false;
  }
}

/**
 * Rex sessions the Inbox made for agents it started in Rex, by project: their ids and the label the Inbox gave them. Only these
 * ever get a tab from it, and only while Rex still names them so: a session the person renamed is theirs now.
 */
type KeptSession = { id: string; label: string };
function sessionsKept(file: string | null) {
  let memory: Record<string, KeptSession> = {};
  if (file) {
    try {
      const read = JSON.parse(readFileSync(file, "utf8")) as { v?: unknown; sessions?: Record<string, unknown> };
      for (const [key, kept] of Object.entries(read.sessions ?? {})) {
        const { id, label } = (kept ?? {}) as { id?: unknown; label?: unknown };
        if (typeof id === "string" && SESSION_ID.test(id) && typeof label === "string") memory[key] = { id, label };
      }
    } catch {
      memory = {};
    }
  }
  const save = () => {
    if (!file) return;
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ v: 2, sessions: memory }), { mode: 0o600 });
      renameSync(tmp, file);
    } catch {
      // Memory still has it for this run.
    }
  };
  return {
    of: (project: string): KeptSession | null => memory[project] ?? null,
    /** Every session the Inbox made, by project. */
    all: (): Readonly<Record<string, KeptSession>> => memory,
    set(project: string, session: KeptSession) {
      memory = { ...memory, [project]: session };
      save();
    },
    forget(project: string) {
      if (!(project in memory)) return;
      const { [project]: _gone, ...rest } = memory;
      memory = rest;
      save();
    },
  };
}

export interface InboxRexOptions {
  /**
   * This computer's Rex socket, or the places it may be, the likeliest first (`inboxRexSockets`): the first that is a
   * socket (this user's own, unless it was named) is the one. Null or none: no Rex here.
   */
  socketPath: string | readonly InboxRexSocket[] | null;
  /**
   * Rex here is a server with no app of its own on this computer (`inboxRexHeadless`: not a Mac): a start needs no
   * app, "Rex is here" means its server answers, and Show in Rex asks every app attached to it. Default false.
   */
  headless?: boolean;
  program?: () => string | readonly string[] | null;
  /** This user's id: the socket and the app's connection must be this user's. Default: the process's own. */
  uid?: number | null;
  readTimeoutMs?: number;
  openTimeoutMs?: number;
  showTimeoutMs?: number;
  /** How long a refused Show stays hidden (INBOX_REX_SHOW_REFUSED_MS; tests shorten it). */
  showRefusedMs?: number;
  /** How long an idle read connection stays open (IDLE_CLOSE_MS; tests shorten it). */
  idleCloseMs?: number;
  now?: () => number;
  /** Said in the hello. */
  version?: string;
  /** Where the ids of the Rex sessions the Inbox made are kept, by project. Null: this run's memory only. */
  sessionsFile?: string | null;
  /** A background read changed what the list would show (a place line, the app attached or gone). */
  onChange?: () => void;
  /** Bring Rex's app (its process id) to the front after Show went to its pane. Default: `inboxRaiseApp`. */
  raiseApp?: (pid: number) => void;
}

/**
 * The `.app` bundle that holds an executable (an absolute path), or null: the outermost one, so a helper app inside
 * the main one (`Rex.app/Contents/Frameworks/Rex Helper.app/…`) is never what `open -a` gets.
 */
export function inboxAppBundleOf(executable: string): string | null {
  return /^(\/[^\n]*?\.app)\/Contents\//.exec(executable)?.[1] ?? null;
}

/**
 * Bring a Mac app to the front by its process id: the `.app` that holds its executable, opened with `open -a` (which
 * only activates an app that runs). Best effort and in the background; nothing on other systems.
 */
export function inboxRaiseApp(pid: number, platform: NodeJS.Platform = process.platform): void {
  if (platform !== "darwin") return;
  void (async () => {
    try {
      const ps = Bun.spawn(["/bin/ps", "-o", "comm=", "-p", String(pid)], { env: process.env, stdout: "pipe", stderr: "ignore", stdin: "ignore", windowsHide: true });
      const executable = (await new Response(ps.stdout).text()).trim();
      const app = inboxAppBundleOf(executable);
      if (!app) return;
      Bun.spawn(["/usr/bin/open", "-a", app], { env: process.env, stdout: "ignore", stderr: "ignore", stdin: "ignore", windowsHide: true });
    } catch {
      // Shown all the same: the app went to the pane.
    }
  })();
}

/**
 * What a start in Rex did. `sent`: the tab was asked for and no answer came (a timeout, a dropped connection), so it
 * may exist: the agent must not start elsewhere as well. `refused`: Rex answered the ask with an error, so it made
 * nothing (an option this Rex does not take, Remote Control off): the agent starts in the background. `shared`: the
 * Rex server here is another account's (named by `REX_SERVER`), and nothing was asked of it: an agent started there
 * would run as that account, with this person's folder, paths and thread name.
 */
export type InboxRexOpened = { opened: true; session: string; window: string; block: string | null; line: string } | { opened: false; sent: boolean; refused?: true; shared?: true; gone?: true };

/**
 * One Rex session New message's "Starts in" lists (`sessions`): its id and label, `inbox` when the Inbox made it (and
 * Rex still names it so), `project` when it is the Inbox's session for the project asked about (the default place).
 */
export type InboxRexListedSession = { id: string; label: string; inbox: boolean; project: boolean };

/** `open`'s ask. `place`: the person's pick for this one start, a session's id (`session:<uuid>`) or `new` (a new session). */
export type InboxRexOpenRequest = { project: string; projectKey: string; tab: string; command: string; pathPrepend?: readonly string[]; place?: string };

export type InboxRex = ReturnType<typeof createInboxRex>;

/**
 * Where the window a Show in Rex click came from is: `here`, this computer's own window; `away`, another computer's
 * (the tailnet, or a linked machine's window through the machine link). `anywhere`: from another computer's, and with
 * none of the person's apps attached from elsewhere, the one on this computer (a permission card's Continue in Rex).
 */
export type InboxRexReach = "here" | "away" | "anywhere";

/** The first block id in a Rex answer's `block_ids` (the pane a new window starts with), or null. */
function firstBlock(ids: unknown): string | null {
  const first = Array.isArray(ids) ? ids[0] : null;
  return typeof first === "string" && first.length > 0 && first.length <= 200 ? first : null;
}

export function createInboxRex(options: InboxRexOptions) {
  const now = options.now ?? Date.now;
  const uid = options.uid !== undefined ? options.uid : (process.getuid?.() ?? null);
  const program = options.program ?? null;
  const readTimeout = options.readTimeoutMs ?? (program ? 3_000 : INBOX_REX_READ_TIMEOUT_MS);
  const openTimeout = options.openTimeoutMs ?? INBOX_REX_OPEN_TIMEOUT_MS;
  const showTimeout = options.showTimeoutMs ?? INBOX_REX_SHOW_TIMEOUT_MS;
  const showRefused = options.showRefusedMs ?? INBOX_REX_SHOW_REFUSED_MS;
  const idleClose = options.idleCloseMs ?? IDLE_CLOSE_MS;
  const raiseApp = options.raiseApp ?? ((pid: number) => inboxRaiseApp(pid));
  const kept = sessionsKept(options.sessionsFile ?? null);
  const headless = options.headless === true;
  const sockets: readonly InboxRexSocket[] = typeof options.socketPath === "string" ? [{ path: options.socketPath }] : (options.socketPath ?? []);
  // A place the person named (`REX_SERVER`, such as a shared server's socket) may be another account's; one found by
  // convention is this user's own. This user's own comes first (`inboxRexSocketPick`): a shared server named in the
  // profile never hides the person's own personal server, where agents can start.
  const socketPath = () => (program ? program() : inboxRexSocketPick(sockets, inboxRexSocketOk, uid));
  const connect = (path: string | readonly string[], timeoutMs: number) => (program || typeof path !== "string" ? connectRexProgram(path, { timeoutMs }) : connectRex(path, { timeoutMs, version: options.version }));
  /**
   * The socket in use is this user's own (its owner, not who named it). Only there are agents started, and only
   * there is a tailnet login taken for this person's: another account's server (a shared one) is read, never more.
   */
  const socketOwn = () => {
    const path = socketPath();
    return path !== null && (program !== null || (typeof path === "string" && inboxRexSocketOk(path, uid)));
  };

  /** No asking before this (a Rex that did not answer in time). */
  let quietUntil = 0;
  /** What the last reads confirmed: each hinted session's place and line, and the app attached here. */
  const confirmed = new Map<string, { place: InboxPlace; line: string; status: InboxRexStatus | null; at: number }>();
  /**
   * Who a Show would ask, as the last read said (`showKey`): `here` for a click in this computer's own window, `away`
   * for one in another computer's; and whether Rex's server answered at all.
   */
  let seen: { here: string | null; away: string | null; answered: boolean; own: boolean; at: number } = { here: null, away: null, answered: false, own: false, at: 0 };
  /**
   * The apps that last refused (or failed or timed out on) a Show, and when: Show in Rex is hidden for them for
   * `showRefused`, or until they go and come back or do a Show again. A new tab or a closed pane
   * says nothing of it: those are Rex's server's, which takes them with Remote Control off too.
   */
  const refusedShow = new Map<string, number>();
  let showBack: ReturnType<typeof setTimeout> | null = null;
  const jumped = (appKey: string, ok: boolean) => {
    if (ok && refusedShow.size === 0) return;
    if (ok) refusedShow.clear();
    else refusedShow.set(appKey, now());
    if (showBack) clearTimeout(showBack);
    showBack = null;
    if (!ok) {
      // The windows hear when it is offered again (nothing else may change meanwhile).
      showBack = setTimeout(() => {
        showBack = null;
        changed();
      }, showRefused + 50);
      (showBack as { unref?: () => void }).unref?.();
    }
    changed();
  };
  /** One start at a time per project: two Sends never make two sessions for it (the second waits for the first's). */
  const opening = new Map<string, Promise<unknown>>();
  let lastRead = 0;
  /** A read has come back since the Inbox started (`attachedKnown`: before it, whether Rex is here is not known). */
  let everRead = false;
  /** When the last read that said something came back (a slow one says nothing): how fresh its "not here" is. */
  let heardAt = 0;
  let lastKey = "";
  let lastHints: ReadonlyMap<string, InboxPlace> = new Map();
  let reading: Promise<void> | null = null;
  /** Bumped whenever what the list shows from Rex changes (the delivery watch compares it). */
  let version = 0;
  const changed = () => {
    version++;
    options.onChange?.();
  };

  /**
   * Rex 0.1 (API revision 18) answers a block's methods (`program_status`) and closes a block only on a connection
   * attached to its session. `session.attach_all` with the `session` scope does that for every session without
   * joining any: no pane's output (`block_event`) comes, and the Inbox is not one of a session's clients. The older
   * server (revision 7) needs none and does not know the call: its "no" is fine.
   */
  const reachAll = async (rex: RexConnection) => {
    try {
      await rex.call("session.attach_all", { event_scope: "session" });
    } catch (error) {
      if (!(error instanceof RexCallError)) throw error;
    }
  };

  /** One read connection, reused while reads come, closed once idle. */
  let reader: Promise<RexConnection> | null = null;
  let idle: ReturnType<typeof setTimeout> | null = null;
  let activeReads = 0;
  let closed = false;
  const clearIdle = () => {
    if (idle) clearTimeout(idle);
    idle = null;
  };
  const dropReader = () => {
    const was = reader;
    reader = null;
    clearIdle();
    void was?.then((c) => c.close()).catch(() => undefined);
  };
  const readConnection = (): Promise<RexConnection> => {
    const path = socketPath();
    if (!path) return Promise.reject(new RexUnavailable("no Rex here"));
    reader ??= connect(path, readTimeout).then(async (rex) => {
      try {
        await reachAll(rex);
        return rex;
      } catch (error) {
        rex.close();
        throw error;
      }
    });
    const mine = reader;
    mine.catch(() => {
      if (reader === mine) reader = null;
    });
    return mine;
  };
  const keepReader = () => {
    if (closed || activeReads > 0 || !reader) return;
    clearIdle();
    idle = setTimeout(dropReader, idleClose);
    (idle as { unref?: () => void }).unref?.();
  };

  /** The last read that came back empty did so because Rex was slow (not because it is gone). */
  let lastLate = false;
  /**
   * Run `work` on the read connection within the read deadline; null on any failure (and a slow Rex is left alone a
   * while). `ownMs`: a read the person asked for now ("Starts in"'s list, a Send's check of a pick), with its own
   * deadline: never refused for an earlier slow read, and it leaves the background reads' state as it is (their slow
   * spell, their last lateness, their connection when it is only slow).
   */
  const read = async <T>(work: (rex: RexConnection) => Promise<T>, ownMs?: number): Promise<T | null> => {
    const own = ownMs !== undefined;
    if (!own) lastLate = false;
    if (closed || (sockets.length === 0 && !program)) return null;
    if (!own && now() < quietUntil) {
      lastLate = true;
      return null;
    }
    activeReads++;
    clearIdle();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), ownMs ?? readTimeout);
    });
    let succeeded = false;
    try {
      const answer = await Promise.race([readConnection().then(work), late]);
      if (answer === "late") {
        if (own) return null;
        lastLate = true;
        quietUntil = now() + INBOX_REX_SLOW_BACKOFF_MS;
        dropReader();
        return null;
      }
      succeeded = true;
      return answer as T;
    } catch {
      dropReader();
      return null;
    } finally {
      if (timer) clearTimeout(timer);
      activeReads--;
      if (succeeded || own) keepReader();
    }
  };

  /** A connection of its own (an action may attach to a session), closed after; `work` gets it and its deadline. */
  const act = async <T>(timeoutMs: number, work: (rex: RexConnection) => Promise<T>): Promise<T | null> => {
    const path = socketPath();
    if (!path) return null;
    let rex: RexConnection | null = null;
    try {
      rex = await connect(path, timeoutMs);
      return await work(rex);
    } catch {
      return null;
    } finally {
      rex?.close();
    }
  };

  /** A call that gives up after `ms` (the connection is closed by the caller). */
  const within = <T>(ms: number, call: Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new RexUnavailable("late")), ms);
      call.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (cause) => {
          clearTimeout(timer);
          reject(cause);
        },
      );
    });

  /**
   * Rex's app attached here: its client id. Exactly one Mac app, connected over this computer's own socket as this
   * user (`principal`: peer, unix, this uid). An app on another computer (a tailnet connection) is never one.
   */
  const appOf = async (rex: RexConnection): Promise<string | null> => appHereOf(await appsOf(rex))?.id ?? null;
  /**
   * Every Rex app connected to this server now (`client.list`), with its process id (its connection's
   * `principal.pid`) when Rex says it. `local`: a Mac app attached over this computer's own socket as this user;
   * never on a headless Rex, where no app is this computer's.
   */
  type RexApp = { id: string; pid: number | null; local: boolean; mine: boolean; label: string };
  const appsOf = async (rex: RexConnection): Promise<RexApp[]> => {
    const answer = await rex.call("client.list", { kinds: ["app"] });
    const clients = (Array.isArray(answer.clients) ? answer.clients : []) as Record<string, unknown>[];
    const out: RexApp[] = [];
    const own = socketOwn();
    for (const c of clients) {
      const info = (c.info ?? {}) as Record<string, unknown>;
      const principal = (c.principal ?? {}) as Record<string, unknown>;
      const state = c.connection_state;
      if (typeof c.client_id !== "string" || info.kind !== "app" || !(state === undefined || state === "connected")) continue;
      const local = !headless && info.platform === "macos" && principal.kind === "peer" && principal.transport === "unix" && (uid === null || principal.uid === uid);
      const pid = principal.pid;
      // Whose app it is, as Rex says (`principal`): this account's on this computer (a `peer` with this uid: the Mac's
      // own, or one that came in by ssh as this account). A tailnet login is this person's only on a server that is
      // this user's own, which lets in only its owner unless they opened it wider; on another account's server it
      // may be anyone's. An app that is not this person's is never asked anything.
      const mine = principal.kind === "peer" ? uid === null || principal.uid === uid : (principal.kind === "tailscale" || principal.kind === "windows_peer") && own;
      out.push({ id: c.client_id, pid: typeof pid === "number" && Number.isInteger(pid) && pid > 1 ? pid : null, local, mine, label: cleanName(info.label) });
    }
    return out;
  };
  /** This computer's own app: exactly one `local` one (two, and neither is acted through). */
  const appHereOf = (apps: readonly RexApp[]): RexApp | null => {
    const here = apps.filter((app) => app.local);
    return here.length === 1 ? here[0]! : null;
  };
  /**
   * The apps a Show asks. A click in this computer's own window (`here`) on a Mac: this computer's own app, alone.
   * Otherwise (a headless Rex, or a click in another computer's window, `away`): this person's apps attached from
   * elsewhere (`mine`), each of them, since Rex does not say which is in front of the person. Never another
   * person's (a colleague's on a shared server, or one let in over the tailnet).
   */
  const showApps = (apps: readonly RexApp[], reach: InboxRexReach): RexApp[] => {
    if (reach === "here" && !headless) {
      const here = appHereOf(apps);
      return here ? [here] : [];
    }
    const far = apps.filter((app) => !app.local && app.mine);
    return far.length === 0 && reach === "anywhere" ? showApps(apps, headless ? "away" : "here") : far;
  };
  /** One name for the apps a Show asks (what a refusal is kept under); null: none. */
  const showKey = (apps: readonly RexApp[]): string | null => (apps.length === 0 ? null : apps.map((app) => app.id).sort().join(","));

  /** Where `place`'s block is now: its window, when it sits in one of that session's windows; null otherwise. */
  const windowOf = async (rex: RexConnection, place: InboxPlace): Promise<string | null> => {
    const answer = await rex.call("target.resolve", { kinds: ["block"], queries: [place.block], scope: { session: place.session } });
    const result = resultsOf(answer)[0];
    const target = result?.status === "resolved" ? result.target : null;
    if (!target || target.kind !== "block" || target.block_id !== place.block || target.session_id !== place.session) return null;
    return text(target.window_id) || null;
  };

  /** The session Rex's answer about `block` places it in; "" when Rex has no such pane; null when it says neither. */
  const heldIn = (result: Resolved | undefined, block: string): string | null => {
    if (result?.status === "not_found") return "";
    const session = result?.status === "resolved" && result.target?.block_id === block ? text(result.target.session_id) : "";
    return SESSION_ID.test(session) ? session : null;
  };
  const sessionHolding = async (rex: RexConnection, block: string) => heldIn(resultsOf(await rex.call("target.resolve", { kinds: ["block"], queries: [block] }))[0], block);
  /** Each block's session as Rex last said (`heldBy`), and the looks under way. */
  const holders = new Map<string, { session: string | null; at: number }>();
  const holding = new Set<string>();
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  const lookUpHolders = () => {
    holdTimer = null;
    const blocks = [...holding];
    void read((rex) => rex.call("target.resolve", { kinds: ["block"], queries: blocks }))
      .then((answer) => {
        const results = answer ? resultsOf(answer) : [];
        let moved = false;
        blocks.forEach((block, i) => {
          const was = holders.get(block)?.session ?? null;
          // No answer (no Rex, a slow one): what it said last stands.
          const next = answer ? (heldIn(results[i], block) ?? was) || null : was;
          holders.delete(block);
          holders.set(block, { session: next, at: now() });
          if (next !== was) moved = true;
        });
        for (const block of holders.keys()) {
          if (holders.size <= HOLDERS_KEPT) break;
          holders.delete(block);
        }
        if (moved) changed();
      })
      .finally(() => blocks.forEach((block) => holding.delete(block)));
  };

  /** One read: the hinted places Rex confirms, with names, and the app attached here. */
  const readNow = async (hints: ReadonlyMap<string, InboxPlace>) => {
    const found = await read(async (rex) => {
      const bySession = new Map<string, { session: string; place: InboxPlace }[]>();
      for (const [session, place] of hints) bySession.set(place.session, [...(bySession.get(place.session) ?? []), { session, place }]);
      const rows: { session: string; place: InboxPlace; window: string }[] = [];
      const windowNames = new Map<string, string>();
      for (const [rexSession, entries] of bySession) {
        const results = resultsOf(await rex.call("target.resolve", { kinds: ["block"], queries: entries.map((e) => e.place.block), scope: { session: rexSession } }));
        const mine: typeof rows = [];
        entries.forEach((e, i) => {
          const target = results[i]?.status === "resolved" ? results[i]!.target : null;
          const window = target && target.kind === "block" && target.block_id === e.place.block && target.session_id === rexSession ? text(target.window_id) : "";
          if (window) mine.push({ ...e, window });
        });
        rows.push(...mine);
        const windows = [...new Set(mine.map((r) => r.window))];
        if (windows.length === 0) continue;
        const named = resultsOf(await rex.call("target.resolve", { kinds: ["window"], queries: windows, scope: { session: rexSession } }));
        windows.forEach((w, i) => windowNames.set(w, named[i]?.status === "resolved" ? cleanName(named[i]!.target?.label) : ""));
      }
      const sessions = [...new Set(rows.map((r) => r.place.session))];
      const named = sessions.length ? resultsOf(await rex.call("target.resolve", { kinds: ["session"], queries: sessions })) : [];
      const sessionNames = new Map(sessions.map((s, i) => [s, named[i]?.status === "resolved" && named[i]!.target?.session_id === s ? cleanName(named[i]!.target?.label) : ""]));
      // Each confirmed block's own status record, read together; one that fails is no status (never an attach).
      const statuses = await Promise.all(
        rows.map((r) =>
          rex.call("block.method", { session_id: r.place.session, block_id: r.place.block, method: "program_status" }).then(
            (answer) => inboxRexStatusOf(answer),
            () => null,
          ),
        ),
      );
      const apps = await appsOf(rex);
      return { rows, statuses, sessionNames, windowNames, here: showKey(showApps(apps, "here")), away: showKey(showApps(apps, "away")) };
    });
    const at = now();
    lastRead = at;
    // A slow read (over its deadline) says nothing either way: not known yet if it is the first.
    if (found || !lastLate) {
      everRead = true;
      heardAt = at;
    }
    let moved = false;
    if (!found && lastLate) {
      // A slow Rex (one read over its deadline): what it said last stands until it is stale, so one slow answer
      // does not blank every place and mark; the next read is soon (INBOX_REX_SLOW_BACKOFF_MS).
      for (const [session, known] of confirmed) {
        if (at - known.at > INBOX_REX_MARK_STALE_MS) {
          confirmed.delete(session);
          moved = true;
        }
      }
      if ((seen.here !== null || seen.away !== null || (headless && seen.answered)) && at - seen.at > INBOX_REX_MARK_STALE_MS) {
        seen = { here: null, away: null, answered: false, own: false, at };
        moved = true;
      }
    } else if (!found) {
      // No answer (no Rex): nothing confirmed stands, and an app that may be gone is not acted on.
      if (seen.here !== null || seen.away !== null || (headless && seen.answered) || confirmed.size > 0) moved = true;
      confirmed.clear();
      seen = { here: null, away: null, answered: false, own: false, at };
    } else {
      const lines = new Map(found.rows.map((r, i) => [r.session, { place: r.place, status: found.statuses[i] ?? null, line: inboxRexLine(found.sessionNames.get(r.place.session) ?? "", found.windowNames.get(r.window) ?? "") }]));
      for (const session of hints.keys()) {
        const next = lines.get(session);
        const was = confirmed.get(session);
        if (!next) {
          if (was) moved = true;
          confirmed.delete(session);
        } else {
          if (!was || was.line !== next.line || was.place.block !== next.place.block || statusKey(was.status) !== statusKey(next.status)) moved = true;
          // A status gone stale (no mark drawn) is fresh again: the marks come back.
          else if (next.status && at - was.at > INBOX_REX_MARK_STALE_MS) moved = true;
          confirmed.set(session, { ...next, at });
        }
      }
      if (found.here !== seen.here || found.away !== seen.away || (headless && !seen.answered)) moved = true;
      seen = { here: found.here, away: found.away, answered: true, own: socketOwn(), at };
      // Rex answered with no app, or another one (it went and came back): a Show it refused may be offered again.
      for (const refused of [...refusedShow.keys()]) if (refused !== found.here && refused !== found.away) refusedShow.delete(refused);
    }
    if (moved) changed();
  };

  /** Start a read when the last one is stale or asked about other places; never more than one at a time. */
  const refresh = (hints: ReadonlyMap<string, InboxPlace>) => {
    const key = [...hints].map(([s, p]) => `${s}=${p.session}/${p.block}`).sort().join(",");
    if (reading || (key === lastKey && now() - lastRead < INBOX_REX_FRESH_MS)) return;
    lastKey = key;
    lastHints = hints;
    reading = readNow(hints)
      .catch(() => undefined)
      .finally(() => {
        reading = null;
      });
  };

  /** `open`'s work, one project at a time. */
  const openNow = async (request: InboxRexOpenRequest): Promise<InboxRexOpened> => {
    const project = cleanName(request.project).slice(0, 128) || "Plannotator";
    const tab = cleanName(request.tab).slice(0, 128);
    let sent = false;
    // Another account's Rex server: nothing is asked of it (an agent there would run as that account).
    if (socketPath() !== null && !socketOwn()) return { opened: false, sent: false, shared: true };
    const result = await act(openTimeout, async (rex): Promise<InboxRexOpened> => {
      // On a Mac, Rex is here while its app is; a headless Rex needs none: the session and its tab are the server's.
      if (!headless && !(await within(openTimeout, appOf(rex)))) return { opened: false, sent: false };
      const layout = {
        block: {
          flavor: TERMINAL_FLAVOR,
          // The person's own shell as a login shell reads their profile; the Inbox's PATH is added (the profile's comes first).
          options: { command: program ? ["powershell.exe", "-NoLogo", "-ExecutionPolicy", "Bypass", "-Command", request.command] : ["/bin/sh", "-c", request.command], login: true, ...(request.pathPrepend?.length ? { path_prepend: [...request.pathPrepend] } : {}) },
        },
      };
      // The session the Inbox made for this project, by the id it kept (never one found by its name), while Rex
      // still names it as the Inbox did: renamed, it is the person's now, and the Inbox makes another.
      // Rex's own "no" to an ask (an error answer, not a timeout or a dropped connection): it made nothing.
      const refusedBy = (error: unknown): InboxRexOpened => {
        if (error instanceof RexCallError) return { opened: false, sent: false, refused: true };
        throw error;
      };
      const keptOne = kept.of(request.projectKey);
      let own: string | null = null;
      let ownLabel = project;
      // The session the person picked for this message ("Starts in"), theirs too, while Rex still has it. Gone by now:
      // nothing opens (`gone`), never the Inbox's own session or a new one in its place. `new`: a session of its own
      // for this one start, never kept.
      const picked = request.place && SESSION_ID.test(request.place) ? request.place : null;
      if (picked) {
        let resolved: Record<string, unknown>;
        try {
          resolved = await within(openTimeout, rex.call("target.resolve", { kinds: ["session"], queries: [picked] }));
        } catch (error) {
          return refusedBy(error);
        }
        const result = resultsOf(resolved)[0];
        if (result?.status !== "resolved" || result.target?.session_id !== picked) return { opened: false, sent: false, gone: true };
        own = picked;
        ownLabel = cleanName(result.target?.label) || project;
      }
      if (!own && keptOne && request.place !== "new") {
        let resolved: Record<string, unknown>;
        try {
          resolved = await within(openTimeout, rex.call("target.resolve", { kinds: ["session"], queries: [keptOne.id] }));
        } catch (error) {
          return refusedBy(error);
        }
        const result = resultsOf(resolved)[0];
        if (result?.status === "resolved" && result.target?.session_id === keptOne.id && result.target?.label === keptOne.label) {
          own = keptOne.id;
          ownLabel = cleanName(keptOne.label) || project;
        } else kept.forget(request.projectKey);
      }
      let session: string;
      let window: string;
      let block: string | null = null;
      if (own) {
        try {
          await within(openTimeout, rex.call("session.attach", { session_id: own }));
        } catch (error) {
          return refusedBy(error);
        }
        sent = true;
        let made: Record<string, unknown>;
        try {
          made = await within(openTimeout, rex.call("session.new_window", { session_id: own, ...(tab ? { window_label: tab } : {}), layout, focus: false }));
        } catch (error) {
          return refusedBy(error);
        }
        session = own;
        window = text(made.window_id);
        block = firstBlock(made.block_ids);
      } else {
        sent = true;
        let made: Record<string, unknown>;
        try {
          made = await within(openTimeout, rex.call("session.create", { label: project, initial_windows: [{ ...(tab ? { window_label: tab } : {}), layout }] }));
        } catch (error) {
          return refusedBy(error);
        }
        session = text(made.session_id);
        const first = (made.initial_windows as { window_id?: unknown; block_ids?: unknown }[] | undefined)?.[0];
        window = text(first?.window_id);
        block = firstBlock(first?.block_ids);
        if (SESSION_ID.test(session) && request.place !== "new") kept.set(request.projectKey, { id: session, label: project });
      }
      if (!session || !window) return { opened: false, sent: true };
      return { opened: true, session, window, block, line: inboxRexLine(ownLabel, tab) };
    });
    return result ?? { opened: false, sent };
  };

  // The last read's answer stands until the next read replaces it (a list read after a quiet spell starts that read:
  // a time limit here would drop the line for that one read).
  const appHere = () => seen.here;
  /** Rex is here, for starting agents: on a Mac its app is attached; a headless Rex's server answered and is this user's own. */
  const rexHere = () => (headless ? seen.answered && seen.own : seen.here !== null);
  /** The Rex server that answered is another account's (a shared server, and no server of this user's own): read, never started on. */
  const rexShared = () => seen.answered && !seen.own;

  return {
    /**
     * The places Rex confirmed for these hints, by session (one line each), from the last read: answered at once,
     * never waiting on Rex. A stale or different ask starts the next read in the background.
     */
    places(hints: ReadonlyMap<string, InboxPlace>): Map<string, string> {
      // Nothing to ask about: Rex is not contacted at all.
      if (hints.size === 0) return new Map();
      refresh(hints);
      const out = new Map<string, string>();
      for (const [session, place] of hints) {
        const known = confirmed.get(session);
        if (known && known.place.session === place.session && known.place.block === place.block) out.set(session, known.line);
      }
      return out;
    },

    /** What each of these sessions' confirmed panes says it is doing (its status record), from the last read; no read starts. */
    statuses(hints: ReadonlyMap<string, InboxPlace>): Map<string, InboxRexStatus> {
      const out = new Map<string, InboxRexStatus>();
      for (const [session, place] of hints) {
        const known = confirmed.get(session);
        if (known?.status && known.place.session === place.session && known.place.block === place.block) out.set(session, known.status);
      }
      return out;
    },

    /** Whether the last read found any status for the session (`statuses` says nothing of it otherwise). */
    hasStatus: (session: string): boolean => !!confirmed.get(session)?.status,

    /** Like `statuses`, but only those read in the last INBOX_REX_MARK_STALE_MS (an icon's mark is never stale). */
    freshStatuses(hints: ReadonlyMap<string, InboxPlace>): Map<string, InboxRexStatus> {
      const out = new Map<string, InboxRexStatus>();
      const cutoff = now() - INBOX_REX_MARK_STALE_MS;
      for (const [session, place] of hints) {
        const known = confirmed.get(session);
        if (known?.status && known.at >= cutoff && known.place.session === place.session && known.place.block === place.block) out.set(session, known.status);
      }
      return out;
    },

    /** Keep these places fresh while a window watches (the delivery watch's tick): a read when the last is stale. */
    watch(hints: ReadonlyMap<string, InboxPlace>): void {
      if (hints.size > 0) refresh(hints);
    },

    /** Rex here is a server with no app of its own on this computer (`InboxRexOptions.headless`). */
    headless,

    /**
     * Rex is here (as the last read said); starts a read when stale. On a Mac: its app is attached over this
     * computer's own socket. A headless Rex: its server answered.
     */
    appAttached(): boolean {
      refresh(lastHints);
      return rexHere();
    },

    /**
     * Rex is here as the last read said, starting no read: New message's "Starts in" (the launch block), so opening
     * New message never contacts Rex; Settings → Agents' read and the watches keep it current. null: not known (a Send
     * in Rex then tries Rex, as the setting does): no read has come back since the Inbox started, or the last one said
     * "not here" longer ago than INBOX_REX_FRESH_MS (Rex's app may have been opened since, and nothing read it again).
     * A "here" stays true however old: a Send in Rex tries Rex either way (and falls back if it is gone), so Rex is
     * never shown as not on this computer on an old read.
     */
    attachedKnown(): boolean | null {
      if (!everRead) return null;
      if (rexHere()) return true;
      return now() - heardAt < INBOX_REX_FRESH_MS ? false : null;
    },

    /**
     * The same, for this computer's Settings → Agents: a read older than a couple of seconds is made again first and
     * waited for (bounded by the read timeout), so the first answer after the Inbox starts is right, not the empty one.
     */
    async appAttachedNow(): Promise<boolean> {
      refresh(lastHints);
      if (reading) await reading;
      return rexHere();
    },

    /** The Rex server the last read reached is another account's (`rexShared`): Settings says so after `appAttachedNow`. */
    shared(): boolean {
      return rexShared();
    },

    /**
     * New message's "Starts in" list of sessions (approval "starts-in-places"): every Rex session, the person's own
     * too, asked only when the person opens that list. Rex's answer to `session.attach_all` (the call every read
     * connection makes), or to `session.list` when Rex refuses that call (an older Rex) or its answer names no
     * `session:<uuid>` session (its reply's shape was never seen from a real Rex: no `sessions`, another shape, or an
     * empty one), a read of its own within `timeoutMs` (never refused for the background reads' slow spell). An empty
     * `sessions` in either answer, with no sessions in the other, is Rex saying it has none. Null when Rex isn't here,
     * is another account's, didn't answer in time, or gave a `sessions` list in neither answer.
     */
    async sessions(projectKey: string, timeoutMs: number = INBOX_REX_SESSIONS_READ_MS): Promise<InboxRexListedSession[] | null> {
      if (socketPath() !== null && !socketOwn()) return null;
      // A reply's sessions; null when it has no `sessions` list, or one whose every entry lacks a `session:<uuid>` id.
      const listOf = (answer: Record<string, unknown>): InboxRexListedSession[] | null => {
        if (!Array.isArray(answer.sessions)) return null;
        const made = Object.values(kept.all());
        const mine = kept.of(projectKey);
        const all = answer.sessions as ({ session_id?: unknown; label?: unknown } | null)[];
        const listed = all.flatMap((one) => {
          const id = text(one?.session_id);
          if (!SESSION_ID.test(id)) return [];
          const label = text(one?.label);
          return [{ id, label: cleanName(label), inbox: made.some((k) => k.id === id && k.label === label), project: !!mine && mine.id === id && mine.label === label }];
        });
        return listed.length > 0 || all.length === 0 ? listed : null;
      };
      return await read(async (rex) => {
        let attached: InboxRexListedSession[] | null = null;
        try {
          attached = listOf(await rex.call("session.attach_all", { event_scope: "session" }));
          if (attached && attached.length > 0) return attached;
        } catch (error) {
          if (!(error instanceof RexCallError)) throw error;
        }
        let listed: InboxRexListedSession[] | null = null;
        try {
          listed = listOf(await rex.call("session.list", {}));
        } catch (error) {
          if (!(error instanceof RexCallError)) throw error;
        }
        // session.list's answer when it gave a list (sessions, or none); else attach_all's empty one; else unread.
        return listed ?? attached;
      }, timeoutMs);
    },

    /**
     * Show in Rex may be offered: an app it would ask is attached (`showApps`, as the last read said), and has not
     * refused a Show in the last minute. `reach`: where the window asking is.
     */
    offersShow(reach: InboxRexReach = "here"): boolean {
      const key = reach === "here" ? appHere() : seen.away ?? (reach === "anywhere" ? appHere() : null);
      const refusedAt = key === null ? undefined : refusedShow.get(key);
      return key !== null && !(refusedAt !== undefined && now() - refusedAt < showRefused);
    },

    /**
     * Whether the pane `place` names is gone from Rex (Rex answered, and has no such block in that session): a reply
     * may start its agent again without waiting. False: it is there. Null: no answer (no Rex, a slow one).
     */
    async paneGone(place: InboxPlace): Promise<boolean | null> {
      const answer = await read((rex) => rex.call("target.resolve", { kinds: ["block"], queries: [place.block], scope: { session: place.session } }));
      if (!answer) return null;
      const result = resultsOf(answer)[0];
      if (!result) return null;
      if (result.status === "not_found") return true;
      return result.status === "resolved" && result.target?.block_id === place.block ? false : null;
    },

    /**
     * Stop: close the pane `place` names, which ends the program in it (Rex hangs it up, as closing a terminal does).
     * "closed": Rex closed it. "gone": Rex has no such pane any more (closed by hand, its program ended, the session
     * went). "refused": Rex said no. "no_answer": no Rex here, or none in time (it may still have closed it).
     */
    async closePane(place: InboxPlace): Promise<InboxRexClosed> {
      const closed = await act(showTimeout, async (rex): Promise<InboxRexClosed> => {
        await within(showTimeout, reachAll(rex));
        try {
          await within(showTimeout, rex.call("block.close", { session_id: place.session, block_id: place.block }));
          return "closed";
        } catch (error) {
          if (!(error instanceof RexCallError)) throw error;
          return error.code === "not_found" || error.code === "session_not_found" ? "gone" : "refused";
        }
      });
      return closed ?? "no_answer";
    },

    /**
     * The Rex session that holds `block` now, as Rex last said: a pane said by its block alone (Rex 0.1 gives its
     * programs no session id). Null until it has answered, and when it has no such pane; an unknown or old answer
     * starts the next look, never waited on.
     */
    heldBy(block: string): string | null {
      const known = holders.get(block);
      if (!holding.has(block) && (!known || now() - known.at >= INBOX_REX_HELD_MS)) {
        holding.add(block);
        // One call for every pane asked about in this pass, however many there are.
        if (!holdTimer) holdTimer = setTimeout(lookUpHolders, 0);
      }
      return known?.session ?? null;
    },

    /**
     * A pane as Rex sees it now, for a coordinator's `close` (inbox-agent-close.ts): its session, whether it is the
     * focused pane of its session's active tab while one of this person's Rex apps is attached to that session (what
     * they type there goes to it), and the processes in it (ids only; its contents are never read). "gone": Rex has no
     * such pane. Null: no answer.
     */
    async paneNow(block: string): Promise<(InboxPaneNow & { session: string }) | "gone" | null> {
      return act(showTimeout, (rex) =>
        within(
          showTimeout,
          (async () => {
            await reachAll(rex);
            const session = await sessionHolding(rex, block);
            if (session === null) return null;
            if (!session) return "gone" as const;
            const answer = await rex.call("session.view", { session_id: session });
            const view = (answer.view && typeof answer.view === "object" ? answer.view : answer) as { active_window_id?: unknown; windows?: unknown };
            const active = (Array.isArray(view.windows) ? (view.windows as Record<string, unknown>[]) : []).find((w) => w?.window_id === view.active_window_id);
            const focused = !!active && active.focused_block_id === block;
            const clients = focused ? await rex.call("client.list", { kinds: ["app"] }) : {};
            const apps = Array.isArray(clients.clients) ? (clients.clients as Record<string, unknown>[]) : [];
            // An older server names no sessions on a client: any app attached counts.
            const inFront = apps.some((app) => (app.connection_state === undefined || app.connection_state === "connected") && (!Array.isArray(app.session_ids) || app.session_ids.includes(session)));
            const ran = await rex.call("block.method", { session_id: session, block_id: block, method: "process" });
            const pidIn = (value: unknown) => {
              const pid = (value as { pid?: unknown } | null | undefined)?.pid;
              return typeof pid === "number" && Number.isInteger(pid) && pid > 1 ? [pid] : [];
            };
            const root = pidIn(ran.child)[0] ?? null;
            const pids = [...new Set([...pidIn(ran.child), ...(Array.isArray(ran.ancestors) ? ran.ancestors.flatMap(pidIn) : []), ...pidIn(ran.foreground)])];
            const status = inboxRexStatusOf(await rex.call("block.method", { session_id: session, block_id: block, method: "program_status" }).catch(() => null))?.state;
            return { session, inFront: focused && inFront, status: status === "working" || status === "blocked" ? status : status === "idle" || status === "done" ? "idle" : null, pids, root };
          })(),
        ),
      );
    },

    /** What the list's Rex part depends on (the delivery watch says `agents` when it moves). */
    version: () => version,

    /** Wait for the read under way (tests). */
    settled: async () => {
      while (reading) await reading;
    },

    /**
     * Open `command` in a new tab named `tab` of the Rex session the Inbox made for `projectKey` (made now, labelled
     * `project`, when it has none, that one is gone, or the person renamed it). Runs through the person's login shell,
     * with `pathPrepend` first on its PATH. Rex's app is never moved to it (no select, `focus: false`). `sent: true`
     * on a failure means the tab may exist: the caller opens nothing else; `refused`: Rex said no and made nothing.
     */
    async open(request: InboxRexOpenRequest): Promise<InboxRexOpened> {
      // One at a time per project: a second Send waits, then finds the session the first made.
      const before = opening.get(request.projectKey) ?? Promise.resolve();
      const mine = before.then(() => openNow(request));
      const settled = mine.catch(() => undefined);
      opening.set(request.projectKey, settled);
      void settled.then(() => {
        if (opening.get(request.projectKey) === settled) opening.delete(request.projectKey);
      });
      return mine;
    },

    /**
     * Have Rex's app go to `place`'s pane, on the person's click. `shown` only for an app's confirmed success
     * (`performed_by` is that app). `refused`: the apps were asked and none did (said no, failed, timed out or answered
     * in another shape): Show in Rex is hidden for a minute, or until Rex's app goes and comes back. Otherwise the pane
     * or the app is gone. In the session, the pane itself gets the focus (best effort). `reach`: where the window the
     * click came from is (`showApps` says which apps are asked); only this computer's own app is brought to the front.
     */
    async show(place: InboxPlace, reach: InboxRexReach = "here"): Promise<{ shown: boolean; refused?: true; by?: string[] }> {
      const outcome = await act(showTimeout, async (rex) => {
        const window = await within(showTimeout, windowOf(rex, place));
        const apps = window ? showApps(await within(showTimeout, appsOf(rex)), reach) : [];
        const appKey = showKey(apps);
        if (!window || !appKey) return { shown: false, app: null as string | null, by: [] as string[] };
        // Each app asked answers for itself (one of several may have Remote Control off, or not know the action).
        const went = await Promise.all(
          apps.map((app) =>
            within(showTimeout, rex.call("client.perform", { client_id: app.id, action: "session.select", args: { session_id: place.session, window_id: window }, origin: "api", timeout_ms: Math.max(500, showTimeout - 500) })).then(
              (answer) => answer.performed_by === app.id,
              () => false,
            ),
          ),
        );
        if (!went.some(Boolean)) return { shown: false, app: appKey, by: [] as string[] };
        // Rex's app went to the session but stays behind the person's browser: bring it to the front (Rex has no
        // action that only shows it; its toggle would hide it when it is in front already). Only this computer's own.
        const here = apps.length === 1 && apps[0]!.local ? apps[0]! : null;
        if (here?.pid != null) raiseApp(here.pid);
        // The pane itself, in a tab of several: best effort, the app already went there.
        try {
          await within(1_500, rex.call("session.attach", { session_id: place.session }));
          await within(1_500, rex.call("session.focus_block", { session_id: place.session, block_id: place.block }));
        } catch {
          // Shown all the same.
        }
        // The labels of the apps that went there (each app's own name for itself): a linked machine's Inbox brings its
        // own Rex app to the front only when that app is one of them (`raise`).
        return { shown: true, app: appKey, by: [...new Set(apps.filter((app, i) => went[i] && !app.local && app.label).map((app) => app.label))].slice(0, 8) };
      });
      if (outcome?.app) jumped(outcome.app, outcome.shown);
      return outcome?.shown ? { shown: true, ...(outcome.by.length ? { by: outcome.by } : {}) } : outcome?.app ? { shown: false, refused: true } : { shown: false };
    },

    /**
     * Bring this computer's own Rex app to the front (a Mac's, attached over this computer's socket): after a linked
     * machine's Rex said apps named `labels` went to a pane (inbox-rex-far.ts), and only when this computer's own app
     * is one of them by the name it gives itself (its `info.label`, the same on every server it attaches to). Another
     * device's app went there (the person's iPad): this Mac's stays where it is.
     * Nothing where no app is this computer's (a headless Rex is not asked at all), or when Rex does not say its pid.
     */
    async raise(labels: readonly string[]): Promise<void> {
      if (headless || labels.length === 0) return;
      await act(showTimeout, async (rex) => {
        const here = appHereOf(await within(showTimeout, appsOf(rex)));
        if (here?.pid != null && here.label && labels.includes(here.label)) raiseApp(here.pid);
      });
    },

    /** Close what is open (the Inbox stops). */
    close(): void {
      closed = true;
      if (holdTimer) clearTimeout(holdTimer);
      dropReader();
      if (showBack) clearTimeout(showBack);
    },
  };
}
