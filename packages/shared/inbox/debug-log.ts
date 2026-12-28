/**
 * The Inbox's optional debug log (`<data dir>/inbox/debug.log`, JSON lines): what the server and the window both
 * saw of each request, so a stall says which step hung and whether the server got it. Off by default.
 *
 * This file is what both sides must agree on, and the one place that decides what may enter the log. The owner may
 * paste the file publicly, so every value is one of these: a number, a word from a fixed list here, an id in the exact
 * shape the Inbox makes (a ULID with its prefix), or a window id made of digits. One exception: `fns[].f` may hold a
 * function name, one identifier of up to 48 characters, from the Inbox's own scripts. A path segment that is none of those
 * becomes `*`. Query strings and bodies never enter. Of an agent's `read_thread`, which form it was enters (`inboxMcpReadForm`). A window's record is rebuilt field by field, so a value that
 * fails its check is dropped, whoever sent it.
 *
 * The one thing a shape cannot rule out: a crafted 26-character string in the ULID alphabet passes as an id. The Inbox
 * makes no such string from a person's words.
 *
 * The server's `pull_close` line (approval "inbox-pr-board-close-safe"), one per close and per reopen from the Pull
 * requests board, says how it went and never which PR: this log may be pasted in public. Which PR it was is kept only in
 * the Inbox's own `pull-closes.jsonl` (packages/server/inbox-pull-closes.ts).
 *
 * The server's `agy_handover` line names an Antigravity conversation by its id, a random UUID Antigravity makes (the
 * second exception to the shapes above), so a person can see why an agy agent did not show up; never its token.
 *
 * The window imports this by relative path, so it stays free of imports. It is private: `@plannotator/core` is
 * published, and a new core export would need a release of core before the UI's.
 */

/** Where the window sends its buffered records. Answers only while debug is on. */
export const INBOX_DEBUG_PATH = "/api/inbox/debug/log";
/** On the Inbox's answers while debug is on, for the owner: how a window learns to record. */
export const INBOX_DEBUG_ON_HEADER = "X-Plannotator-Inbox-Debug";
/** On a window's requests while it records: the id both sides log for that request. */
export const INBOX_DEBUG_ID_HEADER = "X-Plannotator-Debug-Id";
/** The largest body the window's route reads. */
export const INBOX_DEBUG_BODY_BYTES = 256 * 1024;
/** The most records in one body: the window's batch, and past it a refusal, so one request cannot hold up the Inbox. */
export const INBOX_DEBUG_BATCH_RECORDS = 500;

/** On with `PLANNOTATOR_INBOX_DEBUG=1`, or the config-only `inboxDebug: true`. Read at start. */
export function resolveInboxDebug(config: { inboxDebug?: unknown }, env: Record<string, string | undefined>): boolean {
  return env.PLANNOTATOR_INBOX_DEBUG === "1" || config.inboxDebug === true;
}

const ROUTE_WORDS = new Set(
  (
    "api inbox accounts ack actions agents annotations apps archived ask assets attachments audio board bridge cards check checks close combine " +
    "connect content control debug decisions delete device devices dialog dismiss download draft drafts dropped embeds " +
    "event events feedback fixture.json guide handoff health image intro key lan link linked-page list-intro log m mcp " +
    "machines mark-unread markdown-image marks markups message messages name none notes offer open-in outbox page " +
    "pairing picks pin pins poll projects pulls reask read recent ref refs remove reopen reply resolve restart reviewed revoke search " +
    "seen send-now sessions settings skills snooze sound status steps stop tailnet taggable threads tidy to tour transcribe " +
    "undo unlink unread update uploads video view voice whats-new window worklet.js"
  ).split(" "),
);
const ULID = "[0-9A-HJKMNP-TV-Z]{26}";
const ID_SEGMENT = new RegExp(`^(?:(?:msg|prj|ses|dec|dev|upl|drf|crd|tdy|ibx|att)_${ULID}|a-[0-9a-f]{8}(?:-\\d{1,3})?)$`);
const THREAD_ID = new RegExp(`^msg_${ULID}$`);
const FILE_ID = new RegExp(`^att_${ULID}$`);

/** A path as the log may hold it: no query, and `*` for any segment that is neither a route word nor an id. */
export function debugRoute(path: string): string {
  const pathname = path.split(/[?#]/, 1)[0] ?? "";
  return pathname
    .split("/")
    .map((segment) => (segment === "" || ROUTE_WORDS.has(segment) || ID_SEGMENT.test(segment) ? segment : "*"))
    .join("/");
}

/**
 * A request's route as a slow moment's `reads` names it (packages/inbox/perfBreakdown.ts): the part after
 * `/api/inbox/`, each id written as `id`, so the line says which kind of read it was and never which thread.
 */
export function debugRouteLabel(path: string): string {
  return debugRoute(path)
    .split("/")
    .filter((segment, i) => segment !== "" && !(i <= 2 && (segment === "api" || segment === "inbox")))
    .slice(0, 6)
    .map((segment) => (ID_SEGMENT.test(segment) ? "id" : segment))
    .join("/");
}
const isRouteLabel = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 120 && value.split("/").every((segment) => segment === "id" || segment === "*" || ROUTE_WORDS.has(segment));

/** A PR's key as the Inbox makes it (`host/owner/repo#12`, GitLab `!12`): anything else is written as `*`. */
const PULL_KEY = /^[A-Za-z0-9.-]{1,253}(?::\d{1,5})?\/[A-Za-z0-9._/-]{1,300}[#!]\d{1,9}$/;
const PULL_CLOSE_CODES = new Set(["reopen_not_closed_here", "pull_unknown", "pull_merged", "pull_closed", "pull_open", "pull_state_unknown", "pull_close_failed", "threw"]);

/** The PR's key for `pull-closes.jsonl`: the key when it is of the Inbox's shape, else `*`. Never for the debug log. */
export function pullKeyForLog(key: string): string {
  return PULL_KEY.test(key) ? key : "*";
}

/**
 * A close's or reopen's line from the Pull requests board: which (`act`), how it ended (`ok`, the answer's `status`, a
 * refusal's `code`; `status` 0 with `code` `threw` when it threw before an answer), and how the press came (`via`, and
 * `by`: this window, or another machine's through its link). No PR key, title or name: the debug log writes it as is.
 */
export function pullCloseFields(act: "close" | "reopen", status: number, code: unknown, via: string, by: "window" | "machine"): Record<string, unknown> {
  const fields: Record<string, unknown> = { act, ok: status >= 200 && status < 300, status, via, by };
  if (typeof code === "string") fields.code = PULL_CLOSE_CODES.has(code) ? code : "other";
  return fields;
}

/**
 * Why an agy CLI hand-over did not list its conversation, or why a listed one ended (packages/server/
 * inbox-antigravity-handovers.ts): `link`, `not_file`, `folder`, `owner_mode`, `invalid` (the checked reader refused
 * the file); `no_pid` (the file names no agy); `pid_dead`; `pid_unknown` (signal 0 was refused for another reason
 * than "no such process": the file is kept); `not_agy` (the pid runs something else); `started_later` (an
 * agy that started after the file was written); `no_client` (no agentapi client: no agy found); `absent` (its server
 * does not have the conversation); `refused` (its server refused the token); `unreachable` (its server did not answer,
 * or the lookup ran out of time).
 */
const AGY_HANDOVER_REASONS = new Set(["link", "not_file", "folder", "owner_mode", "invalid", "no_pid", "pid_dead", "pid_unknown", "not_agy", "started_later", "no_client", "absent", "refused", "unreachable"]);
/** An Antigravity conversation id: a random UUID Antigravity makes, which holds no words. */
const AGY_CONVERSATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The server's `agy_handover` line: which conversation (its UUID, else `*`), why (a word above, else `other`), and
 * whether its file was removed. Never the token, the file's contents or a path: the debug log writes it as is.
 */
export function agyHandoverFields(conversation: string, why: string, removed = false): Record<string, unknown> {
  return { conv: AGY_CONVERSATION.test(conversation) ? conversation : "*", why: AGY_HANDOVER_REASONS.has(why) ? why : "other", ...(removed ? { removed: true } : {}) };
}

/** A window's page id and its requests' ids: digits only, so no words fit. */
export function debugPageId(now: number): string {
  return `p${Math.floor(now)}-${Math.floor(Math.random() * 1e6)}`;
}
const PAGE_ID = /^p\d{1,16}-\d{1,6}$/;
const REQUEST_ID = /^p\d{1,16}-\d{1,6}-\d{1,9}$/;

export function isDebugRequestId(value: unknown): value is string {
  return typeof value === "string" && REQUEST_ID.test(value);
}

const WINDOW_EVENTS = new Set([
  "page_load",
  "protocol",
  "page_show",
  "page_hide",
  "visibility",
  "online",
  "offline",
  "send_press",
  "send_clear",
  "req_start",
  "req_head",
  "req_end",
  "req_abort",
  "req_fail",
  "buffer_dropped",
  "voice_press",
  "voice_phase",
  "voice_open",
  "voice_miss",
  "slow_ui",
  "stall",
  "shift",
  "list_reads",
  "mem",
  "list_minute",
  "renderer_gone",
]);
/** The interactions the window times (packages/inbox/perfMarks.ts) that a `slow_ui` line may name. */
const PERF_WHATS = new Set(["first-list", "thread-open", "list-back", "refresh", "refresh-read", "record-refresh", "theme", "theme-settled", "expand-all", "keystroke", "send"]);
/** The window's pages (packages/inbox/app/route.ts), for a slow moment's `pg`. */
const PAGES = new Set(["inbox", "settings", "whats-new", "drafts", "tour", "board", "reviews", "prs", "artifacts", "scheduled", "grid"]);
/** What the person did before a layout shift (packages/inbox/perfShifts.ts). */
const ACTIONS = new Set(["load", "route", "thread-open", "list-back", "refresh", "send", "theme", "expand-all", "keystroke"]);
/** The tags a layout shift may name; any other is `other` (a page an agent wrote can make up its own). */
export const DEBUG_TAGS: ReadonlySet<string> = new Set(
  (
    "a article aside b blockquote button code details dialog div em fieldset figure footer form h1 h2 h3 h4 h5 h6 header hr i iframe img input " +
    "label legend li main mark nav ol p picture pre section select small span strong summary svg table tbody td textarea th thead tr ul video"
  ).split(" "),
);
/**
 * The window's own places a layout shift may name: classes and data attributes from our code, never read off an
 * element, whose class can be an agent's. A shift outside them has its tag alone.
 */
export const DEBUG_PLACES: readonly string[] = (
  "ib-row ib-nrow ib-mrow ib-rw ib-band ib-group ib-lnew ib-lhead ib-lbody ib-listcol ib-npill ib-projrow ib-projs ib-pins ib-nav ib-side-foot ib-side-item " +
  "ib-side-sec ib-sidescroll ib-side data-question-key ib-att ib-atts ib-art ib-gallery ib-htmlframe ib-run ib-steps ib-earlier ib-react ib-badge " +
  "ib-delivered ib-mh ib-body ib-message ib-newdiv ib-readline ib-mfold ib-fold ib-notice ib-linkband ib-draft-pill ib-rbox ib-field-box ib-pfoot " +
  "ib-phead ib-subj data-co-chat ib-pbody ib-codebody ib-docscroll ib-imgview ib-prreview ib-pr-body ib-prd ib-bcard ib-lane ib-wall ib-activity " +
  "ib-setrow ib-spage ib-apanel ib-cpanel ib-menu ib-sheet ib-dlg ib-toast ib-skel ib-empty ib-error ib-pane ib-main ib-shell"
).split(" ");
const PLACES = new Set(DEBUG_PLACES);
/** What ran a long frame's script, as Chrome's long-animation-frame timing says (`invokerType`). */
const INVOKER_KINDS = new Set(["classic-script", "module-script", "event-listener", "user-callback", "resolve-promise", "reject-promise"]);
/** A function's name from the Inbox's own bundle: one identifier, nothing else. */
const FUNCTION_NAME = /^[A-Za-z_$][\w$]{0,47}$/;
/** The most entries a slow moment's `reads` or `fns` keeps: a line stays short. */
export const INBOX_DEBUG_TOP = 5;
/** A script of the Inbox's own build, as its server names it under `/assets/`. */
export const DEBUG_SCRIPT = /^[A-Za-z][\w.-]{0,79}\.js$/;
/** The timing fields of a slow moment and a `stall` (packages/inbox/perfBreakdown.ts): whole ms or counts each. */
const LIST_MINUTE_COUNTS = ["rows", "opens", "open_p50", "open_p90", "open_max", "refreshes", "refresh_p50", "refresh_p90", "refresh_max"];
const MOMENT_COUNTS = [
  "land",
  "apply",
  "render",
  "paint",
  "click",
  "wait",
  "net",
  "parse",
  "nreads",
  "kb",
  "shifts",
  "after_ms",
  "skipped",
  "lf",
  "lf_max",
  "lf_block",
  "lf_script",
  "lf_layout",
  "lf_forced",
  "block",
  "msgs",
  "msgs_open",
  "panes",
  "recs2s",
  "inflight",
  "self_us",
  "clear",
  "clear_frame",
  "idle",
] as const;
/** A slow moment's reads: which kind (`r`, a route label), how long, the first byte, its size, how many others were out, its JSON parse. */
function cleanReads(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.slice(0, INBOX_DEBUG_TOP).flatMap((raw) => {
    if (!raw || typeof raw !== "object") return [];
    const read = raw as Record<string, unknown>;
    if (!isRouteLabel(read.r)) return [];
    const fields = { r: read.r, ms: count(read.ms), ttfb: count(read.ttfb), b: count(read.b), par: count(read.par), parse: count(read.parse) };
    return [Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined))];
  });
}
/** What can start a list read (packages/inbox/readCauses.ts). */
const READ_CAUSES = [
  "first", "record", "own-save", "deliveries", "agents", "pins", "tags", "faces", "hidden-pulls", "thread-pulls", "drafts", "snoozes", "priority", "linked", "reconnect",
  "catch-up", "link-retry", "look", "notification", "manual", "grid", "grid-seen", "coordinator", "own-act", "again", "unnamed",
] as const;
export type InboxReadCause = (typeof READ_CAUSES)[number];
const CAUSES: ReadonlySet<string> = new Set(READ_CAUSES);
/** The most mixes of causes one minute's line keeps. */
const READ_MIXES = 40;
/** A minute's list reads by what started them; `record+pins` is one read that both asked for. */
function cleanReadCauses(value: unknown): Record<string, number> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const known = Object.entries(value).flatMap(([key, n]): [string, number][] => {
    const reads = count(n);
    return reads !== undefined && key.split("+").every((cause) => CAUSES.has(cause)) ? [[key, reads]] : [];
  });
  return Object.fromEntries(known.slice(0, READ_MIXES));
}
/** What moved in a layout shift: its tag, the place of ours it is or sits in, and how far. */
function cleanMoved(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.slice(0, INBOX_DEBUG_TOP).flatMap((raw) => {
    if (!raw || typeof raw !== "object") return [];
    const moved = raw as Record<string, unknown>;
    const at = listed(moved.at, PLACES);
    return [{ tag: listed(moved.tag, DEBUG_TAGS) ?? "other", ...(at ? { at } : {}), px: count(moved.px) ?? 0 }];
  });
}
/** A long frame's scripts from the Inbox's own bundle: the function's name and file, what ran it, how long. */
function cleanFunctions(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.slice(0, INBOX_DEBUG_TOP).flatMap((raw) => {
    if (!raw || typeof raw !== "object") return [];
    const fn = raw as Record<string, unknown>;
    const f = shaped(fn.f, FUNCTION_NAME);
    if (f === undefined) return [];
    const fields = { f, k: listed(fn.k, INVOKER_KINDS), file: shaped(fn.file, DEBUG_SCRIPT), ms: count(fn.ms), pos: count(fn.pos) };
    return [Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined))];
  });
}
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
/** A request's method as the log may hold it: a raw client can send any token, and one off the list is `other`. */
export function debugMethod(method: string): string {
  return METHODS.has(method) ? method : "other";
}
/** The names a failed fetch or body read can carry. Another name is dropped: the line still says it failed. */
const ERRORS = new Set(["AbortError", "TimeoutError", "TypeError", "NetworkError", "SecurityError", "NotAllowedError", "NotSupportedError", "InvalidStateError", "SyntaxError", "Error", "NotFoundError", "NotReadableError", "OverconstrainedError", "QuotaExceededError", "ReferenceError"]);
/** Voice dictation's moments (packages/inbox/voiceSession.ts, voiceRecorder.ts): fixed words only, never audio or text. */
const VOICE_INPUTS = new Set(["press", "release", "lost", "toggle"]);
const VOICE_PHASES = new Set(["idle", "opening", "listening", "sending"]);
const VOICE_MODES = new Set(["hold", "tap"]);
const VOICE_TROUBLES = new Set(["notheard", "blocked", "micfailed", "nothing", "badclip", "expired", "refused", "keyrefused", "offline", "inboxgone", "codexfailed", "notready", "voiceoff", "failed"]);
const VOICE_STEPS = new Set(["context", "stream", "worklet", "ready"]);
/** Where a `voice_miss` landed, seen from the mic's hit box. */
const VOICE_EDGES = new Set(["above", "below", "left", "right"]);
const AUDIO_STATES = new Set(["running", "suspended", "closed", "interrupted"]);
/** `nextHopProtocol` as browsers report it. */
const PROTOCOLS = new Set(["http/0.9", "http/1.0", "http/1.1", "h2", "h2c", "h3"]);
const count = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined);
/** A press's offset from the mic's centre: whole px, either sign, and never past a screen's reach. */
const offset = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 10_000 ? Math.round(value) : undefined);
/** A layout shift's score: a fraction, which `count` would round away. */
const score = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value * 10_000) / 10_000 : undefined);
const listed = (value: unknown, list: ReadonlySet<string>): string | undefined => (typeof value === "string" && list.has(value) ? value : undefined);
const shaped = (value: unknown, shape: RegExp): string | undefined => (typeof value === "string" && shape.test(value) ? value : undefined);

/** A window's record, rebuilt from the fields the log allows; null when it is not a record. */
export function cleanWindowRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const t = count(record.t);
  if (t === undefined || typeof record.ev !== "string" || !WINDOW_EVENTS.has(record.ev)) return null;
  const fields: Record<string, unknown> = {
    t,
    side: "window",
    ev: record.ev,
    page: shaped(record.page, PAGE_ID),
    seq: count(record.seq),
    id: shaped(record.id, REQUEST_ID),
    method: listed(record.method, METHODS),
    route: typeof record.route === "string" && record.route.startsWith("/api/inbox/") ? debugRoute(record.route) : undefined,
    status: count(record.status),
    ms: count(record.ms),
    error: listed(record.error, ERRORS),
    thread: shaped(record.thread, THREAD_ID),
    protocol: listed(record.protocol, PROTOCOLS),
    state: record.state === "visible" || record.state === "hidden" ? record.state : undefined,
    online: typeof record.online === "boolean" ? record.online : undefined,
    persisted: typeof record.persisted === "boolean" ? record.persisted : undefined,
    open: count(record.open),
    n: count(record.n),
    input: listed(record.input, VOICE_INPUTS),
    phase: listed(record.phase, VOICE_PHASES),
    mode: listed(record.mode, VOICE_MODES),
    prompting: typeof record.prompting === "boolean" ? record.prompting : undefined,
    slow: typeof record.slow === "boolean" ? record.slow : undefined,
    trouble: listed(record.trouble, VOICE_TROUBLES),
    step: listed(record.step, VOICE_STEPS),
    ok: typeof record.ok === "boolean" ? record.ok : undefined,
    what: listed(record.what, PERF_WHATS),
    audio: listed(record.audio, AUDIO_STATES),
    dx: offset(record.dx),
    dy: offset(record.dy),
    px: count(record.px),
    edge: listed(record.edge, VOICE_EDGES),
    w: count(record.w),
    h: count(record.h),
    other: typeof record.other === "boolean" ? record.other : undefined,
    // The page's memory (`slow_ui`, `mem`, `renderer_gone`): whole MB and counts.
    heap: count(record.heap),
    heap_limit: count(record.heap_limit),
    imgs: count(record.imgs),
    nodes: count(record.nodes),
    drawn: count(record.drawn),
    // A minute's opens and refreshes (`list_minute`): how many, and their median, p90 and longest in ms.
    ...Object.fromEntries(LIST_MINUTE_COUNTS.map((key) => [key, count(record[key])])),
    // A page that died without leaving (`renderer_gone`): its page id, what it had open, and whether Chrome discarded it.
    last_page: shaped(record.last_page, PAGE_ID),
    file: shaped(record.file, FILE_ID),
    view: record.view === "full" || record.view === "side" ? record.view : undefined,
    discarded: typeof record.discarded === "boolean" ? record.discarded : undefined,
    // A slow moment's breakdown and a `stall` (packages/inbox/perfBreakdown.ts): numbers, fixed words and our function names.
    ...Object.fromEntries(MOMENT_COUNTS.map((key) => [key, count(record[key])])),
    reads: cleanReads(record.reads),
    fns: cleanFunctions(record.fns),
    // A layout shift (packages/inbox/perfShifts.ts), and the shifts inside a slow moment.
    score: score(record.score),
    score_input: score(record.score_input),
    els: cleanMoved(record.els),
    after: listed(record.after, ACTIONS),
    // A minute's list reads (packages/inbox/readCauses.ts).
    lists: cleanReadCauses(record.lists),
    launched: count(record.launched),
    steps: count(record.steps),
    pg: listed(record.pg, PAGES),
    vis: typeof record.vis === "boolean" ? record.vis : undefined,
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}
