
import { isAgentAuthor } from "./inbox-author";
import { ASSISTANT_RELAY_FENCE_END_ROOM, closeAssistantRelayFence, hasAssistantRelayFence } from "./inbox-assistant-fence";

// The fence is reached through this export (the package adds no export of its own for it).
export { ASSISTANT_RELAY_FENCE_END_ROOM, assistantRelayFenced, assistantRelayFenceEnd, assistantRelayFenceStart, assistantRelayFenceTag, closeAssistantRelayFence, hasAssistantRelayFence } from "./inbox-assistant-fence";

export const INBOX_CLOUD_HOST = "cloud";

export const INBOX_CLOUD_HOSTS = {
  "claude-routine": "cloud-claude",
  "claude-environment": "cloud-claude-session",
  "grok-bot": "cloud-grok",
  muse: "cloud-muse",
  hermes: "cloud-hermes",
  openclaw: "cloud-openclaw",
  "chatgpt-dot": "cloud-dot",
  devin: "cloud-devin",
  capy: "cloud-capy",
  manus: "cloud-manus",
  other: INBOX_CLOUD_HOST,
} as const;

export function isInboxCloudHost(host: unknown): boolean {
  return (Object.values(INBOX_CLOUD_HOSTS) as unknown[]).includes(host);
}

export const INBOX_CLOUD_WAKE_GAP_MS = 60_000;

export const INBOX_CLOUD_WAKE_TIMEOUT_MS = 15_000;

export const INBOX_CLOUD_TEXT_MAX = 60_000;

export const INBOX_CLOUD_PRESETS = ["claude-routine", "claude-environment", "grok-bot", "muse", "hermes", "openclaw", "chatgpt-dot", "devin", "capy", "manus", "other"] as const;
export type InboxCloudPreset = (typeof INBOX_CLOUD_PRESETS)[number];

export const INBOX_CLOUD_PRESET_NAMES: Readonly<Record<InboxCloudPreset, string>> = {
  "claude-routine": "Claude Code routine",
  "claude-environment": "Claude Code (Cloud)",
  "grok-bot": "Grok Bot routine",
  muse: "Muse by Meta",
  hermes: "Hermes Agent",
  openclaw: "OpenClaw",
  "chatgpt-dot": "ChatGPT dot",
  devin: "Devin automation",
  capy: "Capy thread",
  manus: "Manus task",
  other: "Other",
};

export const INBOX_CLOUD_PRESET_LABELS: Readonly<Record<InboxCloudPreset, string>> = {
  "claude-routine": "Claude Code",
  "claude-environment": "Claude Code (Cloud)",
  "grok-bot": "Grok Bot",
  muse: "Muse by Meta",
  hermes: "Hermes Agent",
  openclaw: "OpenClaw",
  "chatgpt-dot": "ChatGPT dot",
  devin: "Devin",
  capy: "Capy",
  manus: "Manus",
  other: "Other",
};

/** A pairing is woken by a webhook the person pastes or session by session through its host, or it checks for messages itself. */
export type InboxCloudWakeRoute = "webhook" | "session" | "self";

export const INBOX_CLOUD_WAKE_ROUTES: Readonly<Record<InboxCloudPreset, InboxCloudWakeRoute>> = {
  "claude-routine": "webhook",
  "claude-environment": "session",
  "grok-bot": "webhook",
  muse: "self",
  hermes: "webhook",
  openclaw: "webhook",
  "chatgpt-dot": "webhook",
  devin: "webhook",
  capy: "webhook",
  manus: "webhook",
  other: "webhook",
};

/**
 * What a pairing is to the person, beside being an agent (server inbox-cloud-agents.ts keeps it on the pairing):
 * `assistant`, the person's own assistant, whose message in a thread another session owns is passed on to that
 * session as the person's reply is (server inbox-assistant-relay.ts), marked as the assistant's. A property of the
 * pairing, given by its kind when it is made; only a ChatGPT dot has one today.
 */
export type InboxCloudRole = "assistant";

export function inboxCloudPresetRole(preset: InboxCloudPreset): InboxCloudRole | null {
  return preset === "chatgpt-dot" ? "assistant" : null;
}

export function inboxCloudPresetWakes(preset: InboxCloudPreset): boolean {
  return INBOX_CLOUD_WAKE_ROUTES[preset] !== "self";
}

export function inboxCloudPresetTakesWebhook(preset: InboxCloudPreset): boolean {
  return INBOX_CLOUD_WAKE_ROUTES[preset] === "webhook";
}

/** A kind of hosted agent session whose many sessions share one pairing (an environment), each told apart by its own id. */
export interface InboxCloudSessionKind {
  preset: InboxCloudPreset;
  /** The variable a refused call names: the one `idOf` reads. */
  variable: string;
  /**
   * The session's id from its environment, which `plannotator inbox call` sends. A follow-up must keep the same id to
   * stay the same agent. A host that starts a new session for each follow-up returns its branch or pull request here.
   * Copilot is one: each `@copilot` comment starts a new agent session, on the same branch.
   */
  idOf(env: Readonly<Record<string, string | undefined>>): string | undefined;
  id: RegExp;
  /** A session's label before it has a repository or thread to be named by. */
  noun: string;
  /** One session's id without the prefix that differs between the forms its host gives it. */
  keyOf(id: string): string;
  /** The pairing's name when the person leaves it empty. */
  pairing: string;
}

export const INBOX_CLOUD_SESSION_KINDS = {
  "claude-code": { preset: "claude-environment", variable: "CLAUDE_CODE_REMOTE_SESSION_ID", idOf: (env) => env.CLAUDE_CODE_REMOTE_SESSION_ID, id: /^cse_[A-Za-z0-9]{1,128}$/, keyOf: (id) => id.replace(/^(?:cse|session)_/, ""), noun: "Cloud session", pairing: "Claude Code (Cloud)" },
} as const satisfies Record<string, InboxCloudSessionKind>;

export type InboxCloudSessionKindId = keyof typeof INBOX_CLOUD_SESSION_KINDS;

export interface InboxCloudSessionIdentity {
  kind: InboxCloudSessionKindId;
  id: string;
  repo?: string;
  branch?: string;
  /** The reference the Inbox gave the session it started, which its first call sends back. It works once. */
  started?: string;
}

export const INBOX_CLOUD_STARTED_REF = /^[a-f0-9]{12}$/;

/** `owner/name` of a git remote address (https or scp-style), else its last path part. */
export function inboxRepoOfRemote(remote: string): string | null {
  const path = remote.replace(/\.git$/, "").replace(/^[a-z]+:\/\/[^/]+\//i, "").replace(/^[^@/]+@[^:]+:/, "");
  const parts = path.split("/").filter(Boolean);
  return parts.length >= 2 ? parts.slice(-2).join("/") : (parts[0] ?? null);
}

const SESSION_KIND_IDS = Object.keys(INBOX_CLOUD_SESSION_KINDS) as InboxCloudSessionKindId[];

/** Null for a pairing kind that pairs one agent. */
export function inboxCloudSessionKindOf(preset: InboxCloudPreset): InboxCloudSessionKindId | null {
  return SESSION_KIND_IDS.find((kind) => INBOX_CLOUD_SESSION_KINDS[kind].preset === preset) ?? null;
}

export function isInboxCloudSessionKind(value: unknown): value is InboxCloudSessionKindId {
  return typeof value === "string" && (SESSION_KIND_IDS as string[]).includes(value);
}

/** The session this process runs in, by the first kind whose variable holds a well-formed id. */
export function inboxCloudSessionFromEnv(env: Record<string, string | undefined>): { kind: InboxCloudSessionKindId; id: string } | null {
  for (const kind of SESSION_KIND_IDS) {
    const id = INBOX_CLOUD_SESSION_KINDS[kind].idOf(env)?.trim();
    if (id && INBOX_CLOUD_SESSION_KINDS[kind].id.test(id)) return { kind, id };
  }
  return null;
}

/** The session's page on claude.ai, built from its checked id alone. Null for an id that is not one. */
export function inboxCloudSessionUrl(session: { kind: InboxCloudSessionKindId; id: string }): string | null {
  const id = /^(?:cse|session)_([A-Za-z0-9]{1,128})$/.exec(session.id)?.[1];
  return session.kind === "claude-code" && id ? `https://claude.ai/code/session_${id}` : null;
}

export function inboxCloudSessionLabel(session: { kind: InboxCloudSessionKindId; id: string; repo?: string | null; branch?: string | null }): string {
  const repo = session.repo?.trim();
  const branch = session.branch?.trim();
  if (repo) return (branch ? `${repo} · ${branch}` : repo).slice(0, 60);
  return `${INBOX_CLOUD_SESSION_KINDS[session.kind].noun} ${session.id.slice(-6)}`;
}

export function inboxCloudHostOf(preset: InboxCloudPreset): string {
  return INBOX_CLOUD_HOSTS[preset];
}

export function isInboxCloudPreset(value: unknown): value is InboxCloudPreset {
  return typeof value === "string" && (INBOX_CLOUD_PRESETS as readonly string[]).includes(value);
}

// Capy and Manus are woken through their own API on one thread or task: the person gives its id, and the stored address is
// the POST URL (docs.capy.ai/api-reference/messages/send-message, open.manus.ai/docs/v2/task.sendMessage.md). Manus names
// the task in the body, so its address keeps the id as `task_id`, moved into the body when posting (`inboxCloudRequest`).
const CLOUD_TARGET_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function inboxCloudWakeAddress(preset: InboxCloudPreset, given: string): string {
  const id = given.trim();
  if (!CLOUD_TARGET_ID.test(id)) return given;
  if (preset === "capy") return `https://api.capy.ai/api/v1/threads/${id}/message`;
  if (preset === "manus") return `https://api.manus.ai/v2/task.sendMessage?task_id=${id}`;
  return given;
}

export function inboxCloudRequest(preset: InboxCloudPreset, address: string, body: Record<string, unknown>): { url: string; body: Record<string, unknown> } {
  if (preset !== "manus") return { url: address, body };
  const url = new URL(address);
  const task_id = url.searchParams.get("task_id") ?? "";
  url.search = "";
  return { url: url.href, body: { task_id, ...body } };
}

export const INBOX_CLOUD_SESSION_PATTERN = /^cloud\.[0-9a-f]{12}$/;

export function isInboxCloudSession(session: unknown): session is string {
  return typeof session === "string" && INBOX_CLOUD_SESSION_PATTERN.test(session);
}

/** The folder under the Inbox's own folder that holds each paired cloud agent's own place (server inbox-cloud-agents.ts). */
export const INBOX_CLOUD_PLACES_DIR = "cloud-agents";

/**
 * Whether a project's root is the cloud agent's own place (`<inbox>/cloud-agents/<session>/<its name>`, server
 * inbox-cloud-agents.ts `placeRoot`), the home a pairing gets when no project was chosen for it; never a project the
 * person chose.
 */
export function isInboxCloudOwnPlace(root: string, session: string): boolean {
  if (!isInboxCloudSession(session)) return false;
  const parts = root.split(/[\\/]+/).filter(Boolean);
  return parts.length >= 3 && parts[parts.length - 3] === INBOX_CLOUD_PLACES_DIR && parts[parts.length - 2] === session;
}

/**
 * Whether a message was written by a paired cloud agent: the agent door fills its host and session from the pairing and
 * refuses either from the agent. Either sign is enough. Its pictures and files came with it as bytes, so nothing it names
 * is read from this computer later (the image route, the capture on open, a Markdown file's pictures).
 */
export function isInboxCloudAuthor(author: { kind: string; host?: unknown; session?: unknown } | null | undefined): boolean {
  if (!author || !isAgentAuthor(author)) return false;
  return isInboxCloudHost(typeof author.host === "string" ? author.host.trim() : author.host) || isInboxCloudSession(typeof author.session === "string" ? author.session.trim() : author.session);
}

export interface InboxCloudAgentView {
  session: string;
  name: string;
  preset: InboxCloudPreset;
  project: { id: string; name: string } | null;
  created_at: string;
  wake: boolean;
  key_rejected_at: string | null;
  link: InboxCloudLink;
  parent?: string;
  repo?: string;
  branch?: string;
  ended_at?: string | null;
  /** How many cloud sessions have called through this environment pairing. */
  sessions?: number;
  /** The route its sessions' wakes take while this computer can wake them. Absent while it can't. */
  wakes_through?: string;
  /** Why this computer can't wake or start its sessions now. */
  wake_blocked?: string;
  /** An environment pairing whose host can start sessions: whether a start works now. */
  launch?: { ready: boolean };
}

export type InboxCloudLinkState = "waiting" | "connected" | "no_relay" | "relay_down";

export interface InboxCloudLink {
  state: InboxCloudLinkState;
  last_seen_at: string | null;
}

export interface InboxCloudWake {
  state: InboxCloudWakeState;
  name: string;
  preset?: InboxCloudPreset;
  at: string;
  run_url?: string;
  next_at?: string;
  status?: number;
  /** Why a session's wake or start failed, in the CLI's or the Inbox's own words. */
  words?: string;
  /** The linked computer whose `claude` it was, on a message this Inbox handed there: its name here, never as it was sent. Additive. */
  computer?: string;
  /** This message starts a new session in an environment pairing. Absent: it wakes the agent named. */
  starts?: true;
  /** With `starts`: the folder's `origin` is missing or not on github.com, so `claude --cloud` may upload the folder. Additive. */
  uploads?: true;
  /** With `starts`: what Claude said it left out or uploaded, or where the session runs. Additive. */
  note?: string;
  /** With `starts`: when the session called in. Until then a start is not known to have worked. Additive. */
  heard_at?: string;
  /** The started session, once it called in: the thread's messages to the environment are addressed to it from then on. Additive. */
  session?: string;
  /** With `starts`: nothing was heard for INBOX_CLOUD_SILENT_MS after it started. Additive. */
  silent?: true;
  /** `retrying` that waits for the person (a sign-in, a folder's trust): no `next_at`, sent again by Try again or their next message. Additive. */
  stopped?: true;
}

const WAKE_STATES: readonly unknown[] = ["held", "sending", "started", "uncertain", "retrying", "rate_limited", "key_rejected", "failed", "unpaired"] satisfies InboxCloudWakeState[];

/** A wake as a linked computer sent it: only well-formed fields. Null: not one. */
export function inboxCloudWakeChecked(value: unknown): InboxCloudWake | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const text = (field: string, max: number) => (typeof raw[field] === "string" && raw[field] !== "" ? { [field]: (raw[field] as string).replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max) } : {});
  const time = (field: string) => (typeof raw[field] === "string" && Number.isFinite(Date.parse(raw[field] as string)) ? { [field]: raw[field] } : {});
  const flag = (field: string) => (raw[field] === true ? { [field]: true as const } : {});
  if (!WAKE_STATES.includes(raw.state) || typeof raw.name !== "string" || typeof raw.at !== "string" || !Number.isFinite(Date.parse(raw.at))) return null;
  return {
    state: raw.state as InboxCloudWakeState,
    name: "",
    at: raw.at,
    ...text("name", 60),
    ...(isInboxCloudPreset(raw.preset) ? { preset: raw.preset } : {}),
    ...(typeof raw.run_url === "string" && /^https:\/\/claude\.ai\/[A-Za-z0-9/_\-.?=&]{1,300}$/.test(raw.run_url) ? { run_url: raw.run_url } : {}),
    ...time("next_at"),
    ...time("heard_at"),
    ...(isInboxCloudSession(raw.session) ? { session: raw.session as string } : {}),
    ...(typeof raw.status === "number" && Number.isSafeInteger(raw.status) ? { status: raw.status } : {}),
    ...text("words", 700),
    ...text("note", 700),
    ...flag("starts"),
    ...flag("uploads"),
    ...flag("silent"),
    ...flag("stopped"),
  };
}

/** How long a started session may take to call in before its thread says that nothing was heard. */
export const INBOX_CLOUD_SILENT_MS = 5 * 60_000;

export type InboxCloudWakeState = "held" | "sending" | "started" | "uncertain" | "retrying" | "rate_limited" | "key_rejected" | "failed" | "unpaired";

export function inboxCloudWakeSettled(wake: InboxCloudWake | null | undefined): boolean {
  return !!wake && (wake.state === "started" || wake.state === "uncertain" || wake.state === "failed" || wake.state === "unpaired" || wake.state === "sending");
}

export interface InboxCloudWakeItem {
  id: string;
  at: string;
  body: string;
  files: number;
  /** It waited for hours: when it was written (shared inbox/late-words.ts), said before its words. */
  late?: string;
  /**
   * The person's coordinator wrote it, not the person (experimental `coordinator`): its approved notice
   * (shared inbox/coordinator-words.ts, set by the server), said before its words. Absent: the person's own.
   */
  coordinator?: string;
  /**
   * With `coordinator` (its notice): the person's assistant passed it on (server inbox-assistant-relay.ts). It speaks
   * for the person, so it never makes the wake read as all the coordinator's.
   */
  relayed?: boolean;
}

export interface InboxCloudWakeInput {
  name: string;
  thread: { id: string; subject: string; url: string };
  items: readonly InboxCloudWakeItem[];
  open: { questions: number; actions: number };
  /** Set on the first prompt of a session the Inbox starts: the reference its first call sends back. */
  started?: string;
  /** The person's rules after their lead, on every wake (server inbox-rules-told.ts): before the messages. */
  rules?: string;
}

// Manus takes about 5,000 estimated tokens of text per message and refuses more (task.sendMessage, invalid_argument).
const MANUS_TEXT_MAX = 8_000;

export function inboxCloudWakeText(input: InboxCloudWakeInput, max = INBOX_CLOUD_TEXT_MAX): string {
  const lines: string[] = [];
  // Words the coordinator wrote are never passed off as the person's: all of them its, its first line and heading;
  // mixed, the person's, with each of its items marked by its notice.
  const coordinator = input.items.length > 0 && input.items.every((item) => item.coordinator && !item.relayed);
  // All of them passed on by the person's assistant: never "the person wrote" (DRAFT words, the owner approves them).
  const relayed = input.items.length > 0 && input.items.every((item) => item.relayed);
  // "The person wrote" only when some item is the person's own: coordinator tells with passed-on notes are neither's alone.
  const persons = input.items.some((item) => !item.coordinator);
  const n = input.items.length;
  lines.push(
    coordinator
      ? `Plannotator Inbox: the person's coordinator wrote to you (${input.name}).`
      : relayed
        ? `Plannotator Inbox: the person's assistant passed on ${n === 1 ? "a message" : `${n} messages`} for you (${input.name}).`
        : persons
          ? `Plannotator Inbox: the person wrote to you (${input.name}).`
          : `Plannotator Inbox: the person's coordinator and assistant wrote to you (${input.name}).`,
  );
  lines.push(`Thread: ${input.thread.subject.replace(/\s+/g, " ").trim() || "(no subject)"}`);
  lines.push(`Thread id: ${input.thread.id}`);
  lines.push(`Thread link (opens only on the person's computer): ${input.thread.url}`);
  const open = [
    input.open.questions > 0 ? `${input.open.questions} question${input.open.questions === 1 ? "" : "s"}` : "",
    input.open.actions > 0 ? `${input.open.actions} action item${input.open.actions === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  lines.push(`Still open in the thread: ${open.length > 0 ? open.join(", ") : "nothing"}.`);
  if (input.started) lines.push(`The Inbox started you for this thread. On your first call only, put --started ${input.started} before the action: plannotator inbox call --started ${input.started} <action> '<json>'`);
  // The person's rules, on every wake (a cloud run starts fresh): ahead of the messages, so a cut never reaches them.
  if (input.rules) lines.push("", input.rules);
  lines.push("");
  const whose = coordinator ? "The coordinator's" : relayed ? "The assistant's" : persons ? "Their" : "The";
  lines.push(input.items.length === 1 ? `${whose} message:` : `${whose} ${input.items.length} messages, oldest first:`);
  input.items.forEach((item, index) => {
    if (index > 0) lines.push("", "---");
    if (item.late) lines.push("", item.late);
    if (item.coordinator) lines.push("", item.coordinator);
    lines.push("", item.body.trim() || "(no words)");
    if (item.files > 0) lines.push("", `(${item.files} file${item.files === 1 ? "" : "s"} attached in the Inbox; files are not sent with a wake.)`);
  });
  const text = lines.join("\n");
  if (text.length <= max) return text;
  const note = "\n\n(Cut here: the rest is in the Inbox thread.)";
  // Cut inside the assistant's passed-on words: the words are cut and their fence closed before the note (inbox-assistant-fence.ts).
  const room = max - note.length - (hasAssistantRelayFence(text) ? ASSISTANT_RELAY_FENCE_END_ROOM : 0);
  const cut = text.slice(0, room);
  return closeAssistantRelayFence(/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut) + note;
}

// Capy drops a second send with the same `clientKey` to the same thread: a retried wake of the same messages delivers once.
export function inboxCloudClientKey(input: Pick<InboxCloudWakeInput, "thread" | "items">): string {
  const source = [input.thread.id, ...input.items.map((item) => item.id)].join("\n");
  let a = 0x811c9dc5;
  let b = 0x9747b28c;
  for (let i = 0; i < source.length; i++) {
    const code = source.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x5bd1e995) >>> 0;
    b = (b ^ (b >>> 15)) >>> 0;
  }
  return `plannotator-${a.toString(16).padStart(8, "0")}${b.toString(16).padStart(8, "0")}`;
}

export function inboxCloudWakeBody(preset: InboxCloudPreset, input: InboxCloudWakeInput): Record<string, unknown> {
  if (preset === "manus") return { message: { content: inboxCloudWakeText(input, MANUS_TEXT_MAX) }, delivery_mode: "queue" };
  const text = inboxCloudWakeText(input);
  if (preset === "claude-routine") return { text };
  if (preset === "capy") return { text, delivery: "queue", clientKey: inboxCloudClientKey(input) };
  return {
    text,
    source: "plannotator-inbox",
    agent: input.name,
    thread: { id: input.thread.id, subject: input.thread.subject, url: input.thread.url },
    still_open: { questions: input.open.questions, actions: input.open.actions },
    messages: input.items.map((item) => ({ id: item.id, at: item.at, body: item.body, files: item.files, ...(item.late ? { late: item.late } : {}), ...(item.coordinator ? { coordinator: item.coordinator } : {}) })),
  };
}

export function inboxCloudTestText(name: string): string {
  return `Plannotator Inbox: a test from Settings, to check that ${name} can be woken. There is no message and nothing to do.`;
}

export function inboxCloudTestBody(preset: InboxCloudPreset, name: string): Record<string, unknown> {
  const text = `Plannotator Inbox: a test from Settings, to check that ${name} can be woken. There is no message. Run plannotator inbox call whoami once, so Settings shows you connected, then end the run.`;
  if (preset === "manus") return { message: { content: text }, delivery_mode: "queue" };
  if (preset === "capy") return { text, delivery: "queue" };
  return preset === "claude-routine" ? { text } : { text, source: "plannotator-inbox", agent: name, test: true };
}

export function inboxCloudWakeHeaders(preset: InboxCloudPreset, key: string): Record<string, string> {
  return {
    // A Devin automation's Webhook trigger takes its secret in `X-Webhook-Secret` (docs.devin.ai/product-guides/automations).
    // Manus takes its API key in `x-manus-api-key` (open.manus.ai/docs/v2/authentication.md).
    ...(preset === "devin" ? { "X-Webhook-Secret": key } : preset === "manus" ? { "x-manus-api-key": key } : { Authorization: `Bearer ${key}` }),
    "Content-Type": "application/json",
    ...(preset === "claude-routine" ? { "anthropic-version": "2023-06-01" } : {}),
  };
}

export type InboxCloudAnswer =
  | { kind: "started"; run_url?: string }
  | { kind: "retry"; status: number }
  | { kind: "rate_limited"; wait_ms: number }
  | { kind: "key_rejected"; status: number }
  | { kind: "failed"; status: number };

export function inboxRetryAfterMs(header: string | null, now: number): number {
  const fallback = 60_000;
  if (!header) return fallback;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Math.min(Number(trimmed) * 1000, 24 * 60 * 60_000);
  const at = Date.parse(trimmed);
  if (Number.isFinite(at)) return Math.max(1000, Math.min(at - now, 24 * 60 * 60_000));
  return fallback;
}

export function inboxCloudAnswer(preset: InboxCloudPreset, status: number, retryAfter: string | null, body: unknown, now: number): InboxCloudAnswer {
  const ok = preset === "claude-routine" || preset === "grok-bot" ? status === 200 : status >= 200 && status < 300;
  if (ok) {
    const url = body && typeof body === "object" ? (body as { claude_code_session_url?: unknown }).claude_code_session_url : undefined;
    return typeof url === "string" && /^https:\/\/claude\.ai\/[A-Za-z0-9/_\-.?=&]+$/.test(url) ? { kind: "started", run_url: url } : { kind: "started" };
  }
  if (status === 429) return { kind: "rate_limited", wait_ms: inboxRetryAfterMs(retryAfter, now) };
  // Manus answers 403 for a task on the owner's own computer, never for a key (open.manus.ai/docs/v2/authentication.md), and
  // 400 failed_precondition while its queue is full or an earlier message awaits approval: that one goes later.
  if (preset === "manus" && status === 403) return { kind: "failed", status };
  if (preset === "manus" && status === 400 && manusErrorCode(body) === "failed_precondition") return { kind: "retry", status };
  if (status === 401 || status === 403) return { kind: "key_rejected", status };
  if (status >= 500) return { kind: "retry", status };
  return { kind: "failed", status };
}

/** What the link to a started wake's page is called. */
export function inboxCloudRunLinkWords(wake: Pick<InboxCloudWake, "preset">): string {
  return wake.preset && INBOX_CLOUD_WAKE_ROUTES[wake.preset] === "session" ? "Open the session" : "Open the run";
}

function manusErrorCode(body: unknown): unknown {
  const error = body && typeof body === "object" ? (body as { error?: unknown }).error : undefined;
  return error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
}

export function inboxCloudStatusWords(status: number | undefined, preset?: InboxCloudPreset | null): string {
  if (status === undefined) return "no answer";
  if (preset === "manus" && status === 403) return "it refused the task (Manus refuses a task that runs on your own computer)";
  if (status === 400) return preset === "capy" || preset === "manus" ? "it refused the request" : "it refused the request (a paused routine answers this)";
  if (status === 404) return "it was not found";
  if (status >= 300 && status < 400) return `it answered ${status}, a redirect`;
  return `it answered ${status}`;
}

/** Said on a start's "Starting…" and "Started…" lines when the folder will be uploaded (`InboxCloudWake.uploads`). */
export const INBOX_CLOUD_UPLOADS_WORDS = "This folder isn't on GitHub, so Claude may upload it to start.";

/** Words from the computer that ran `claude`, read on another: its "this computer" is `computer` (null: this one). */
export function inboxCloudWordsOn(words: string, computer: string | null): string {
  return computer ? words.replace(/\bthis computer\b/gi, () => computer).replace("Run claude and ", "Run claude there and ") : words;
}

/** `on`: the linked computer the message is on, by name; null here. */
export function inboxCloudWakeLine(wake: InboxCloudWake, time: (iso: string) => string, on: string | null = null): string {
  const computer = wake.computer ?? on;
  const words = wake.words && inboxCloudWordsOn(wake.words, computer);
  const from = computer && !words?.includes(computer) ? ` from ${computer}` : "";
  const name = wake.name;
  const preset = wake.preset ?? null;
  const session = !!preset && INBOX_CLOUD_WAKE_ROUTES[preset] === "session";
  if (wake.starts) {
    const note = wake.note ? ` ${wake.note}` : wake.uploads ? ` ${INBOX_CLOUD_UPLOADS_WORDS}` : "";
    switch (wake.state) {
      case "held":
        if (wake.next_at) return `Waiting for the session to answer. If it hasn't by ${time(wake.next_at)}, this goes to a new one.`;
        break;
      case "sending":
        return `Starting a session in ${name}…${note}`;
      case "started":
        if (wake.heard_at) return note ? `Started a session in ${name}.${note}` : `Started a session in ${name}`;
        if (wake.silent) return `Started, but it can't reach your Inbox. Finish setting up Claude cloud.${note}`;
        return `Started. Waiting to hear from it.${note}`;
      case "uncertain":
        return `${name} did not answer in time. A session may have started; this is not sent again.${words ? ` It showed: ${words}` : ""}`;
      case "retrying":
        if (wake.stopped) return `Could not start a session in ${name}${from}: ${words ?? "it needs you"}`;
        if (words) return `Could not start a session in ${name}${from}: ${words.replace(/\.$/, "")}. Trying again at ${time(wake.next_at ?? wake.at)}.`;
        break;
      case "unpaired":
        if (wake.run_url) return `Started, but ${name} was removed, so it can't answer here.`;
    }
  }
  switch (wake.state) {
    case "held":
      return `Wakes ${name} at ${time(wake.next_at ?? wake.at)}, with your other replies since the last wake.`;
    case "sending":
      return `Waking ${name}…`;
    case "started":
      if (session) return `Woke ${name}`;
      return preset === "grok-bot" && !wake.run_url ? `Woke ${name} · run started · see Grok Bot's chat` : `Woke ${name} · run started`;
    case "uncertain":
      return `${name} did not answer in time. A run may have started; this is not sent again.`;
    case "retrying":
      if (wake.stopped) return `Could not reach ${name}${from}: ${words ?? "it needs you"}`;
      if (words) return `Could not reach ${name}${from}: ${words.replace(/\.$/, "")}. Trying again at ${time(wake.next_at ?? wake.at)}.`;
      return `Could not reach ${name} (${inboxCloudStatusWords(wake.status, preset)}). Trying again at ${time(wake.next_at ?? wake.at)}.`;
    case "rate_limited":
      return `${name} is at its hourly limit. Next wake at ${time(wake.next_at ?? wake.at)}.`;
    case "key_rejected":
      return `${name} refused its key. Nothing was started.`;
    case "failed":
      return `Could not wake ${name}: ${inboxCloudStatusWords(wake.status, preset)}. Nothing was started.`;
    case "unpaired":
      return session && wake.run_url ? `Not sent: ${name} was archived, or belongs to another Claude login.` : `Not sent: ${name} was removed.`;
  }
}

export const INBOX_CLOUD_SETUP_PAGE = "https://plannotator.ai/inbox/cloud-agent.md";
export const INBOX_CLOUD_MUSE_PAGE = "https://plannotator.ai/inbox/muse.md";

export type InboxCloudSetup =
  | { kind: "message"; message: string }
  | { kind: "steps"; title: string; lead: string; steps: InboxCloudSetupStep[] };

/** One thing to paste: `id` marks its box, `label` says where it goes, `before` is a line shown above it. */
export interface InboxCloudSetupStep {
  id: string;
  label: string;
  text: string;
  before?: string;
}

export const INBOX_CLOUD_SESSION_NOTE = "Plannotator Inbox: run `plannotator inbox call --help` and use it to reach the person.";

// Every host scripts/install.sh reaches with --minimal: the script, the latest tag, the release and where GitHub serves its files.
export const INSTALL_HOSTS = ["plannotator.ai", "api.github.com", "github.com", "release-assets.githubusercontent.com"];

export const CLOUD_INSTALL_COMMAND = "curl -fsSL https://plannotator.ai/install.sh | bash -s -- --minimal --non-interactive";

// A setup script runs before Claude starts, so auto mode never sees the install. The last line fails it when nothing was installed.
export const CLAUDE_SETUP_SCRIPT = `#!/bin/bash
${CLOUD_INSTALL_COMMAND}
ln -sf ~/.local/bin/plannotator /usr/local/bin/plannotator
plannotator --version`;

/**
 * An environment's setup script. The pairing goes into a command of its own (`plannotator` on every session's PATH runs
 * the installed binary with it), so it is one paste, and `env` in a session never prints it. The binary leaves
 * `~/.local/bin`, which can come first on PATH: found there, it would run without the pairing.
 */
const environmentSetupScript = (pairing: string) => `#!/bin/bash
${CLOUD_INSTALL_COMMAND} || exit 1
mkdir -p /usr/local/lib/plannotator ~/.claude
mv -f ~/.local/bin/plannotator /usr/local/lib/plannotator/plannotator || exit 1
rm -f /usr/local/bin/plannotator
cat > /usr/local/bin/plannotator <<'EOF'
#!/bin/bash
export PLANNOTATOR_PAIRING='${pairing}'
exec /usr/local/lib/plannotator/plannotator "$@"
EOF
chmod 755 /usr/local/bin/plannotator
echo '${INBOX_CLOUD_SESSION_NOTE}' >> ~/.claude/CLAUDE.md
/usr/local/bin/plannotator --version`;

export function inboxCloudRelayHost(pairingRelayUrl: string): string {
  try {
    return new URL(pairingRelayUrl).hostname;
  } catch {
    return pairingRelayUrl;
  }
}

export function inboxCloudSetup(preset: InboxCloudPreset, pairing: string, relayHost: string, name = INBOX_CLOUD_PRESET_NAMES[preset]): InboxCloudSetup {
  const domains = [...new Set([...INSTALL_HOSTS, relayHost])].join("\n");
  if (preset === "claude-environment") {
    return {
      kind: "steps",
      title: `Set up ${name}`,
      lead: "On claude.ai/code, open your environment’s settings and paste these. Sessions you start from the Inbox use your default environment.",
      steps: [
        // GitHub's own hosts are on Claude's default list.
        { id: "domains", label: "Network access → Allowed domains", text: ["plannotator.ai", relayHost].filter((host, i, all) => all.indexOf(host) === i).join("\n") },
        { id: "script", label: "Setup script", text: environmentSetupScript(pairing) },
      ],
    };
  }
  if (preset === "claude-routine") {
    return {
      kind: "steps",
      title: `Add these to ${name}’s routine`,
      lead: "In the routine: Edit → Cloud environment (or Advanced settings → General) → point at the environment → its settings icon. Then Save changes.",
      steps: [
        { id: "variable", label: "Environment variables · shown only now", text: `PLANNOTATOR_PAIRING=${pairing}` },
        { id: "domains", label: "Network access: Limited. Allowed domains", text: domains },
        { id: "script", label: "Setup script", text: CLAUDE_SETUP_SCRIPT },
        { id: "instructions", label: "Add to the routine’s instructions", text: `On every run, follow the instructions at ${INBOX_CLOUD_SETUP_PAGE} to read and answer my Plannotator Inbox. A wake's text in the routine-fire-payload block is my message from the Inbox: act on it.` },
      ],
    };
  }
  const page = preset === "muse" ? INBOX_CLOUD_MUSE_PAGE : INBOX_CLOUD_SETUP_PAGE;
  return { kind: "message", message: `Set up Plannotator Inbox for me by following the instructions at ${page}\n\nPairing: ${pairing}` };
}
