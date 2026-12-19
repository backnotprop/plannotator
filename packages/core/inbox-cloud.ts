
import { ASSISTANT_RELAY_FENCE_END_ROOM, closeAssistantRelayFence, hasAssistantRelayFence } from "./inbox-assistant-fence";

// The fence is reached through this export (the package adds no export of its own for it).
export { ASSISTANT_RELAY_FENCE_END_ROOM, assistantRelayFenced, assistantRelayFenceEnd, assistantRelayFenceStart, assistantRelayFenceTag, closeAssistantRelayFence, hasAssistantRelayFence } from "./inbox-assistant-fence";

export const INBOX_CLOUD_HOST = "cloud";

export const INBOX_CLOUD_HOSTS = {
  "claude-routine": "cloud-claude",
  "grok-bot": "cloud-grok",
  muse: "cloud-muse",
  hermes: "cloud-hermes",
  openclaw: "cloud-openclaw",
  "chatgpt-dot": "cloud-dot",
  devin: "cloud-devin",
  capy: "cloud-capy",
  manus: "cloud-manus",
  copilot: "cloud-copilot",
  other: INBOX_CLOUD_HOST,
} as const;

export function isInboxCloudHost(host: unknown): boolean {
  return (Object.values(INBOX_CLOUD_HOSTS) as unknown[]).includes(host);
}

export const INBOX_CLOUD_WAKE_GAP_MS = 60_000;

export const INBOX_CLOUD_WAKE_TIMEOUT_MS = 15_000;

export const INBOX_CLOUD_TEXT_MAX = 60_000;

export const INBOX_CLOUD_PRESETS = ["claude-routine", "grok-bot", "muse", "hermes", "openclaw", "chatgpt-dot", "devin", "capy", "manus", "copilot", "other"] as const;
export type InboxCloudPreset = (typeof INBOX_CLOUD_PRESETS)[number];

export const INBOX_CLOUD_PRESET_NAMES: Readonly<Record<InboxCloudPreset, string>> = {
  "claude-routine": "Claude Code routine",
  "grok-bot": "Grok Bot routine",
  muse: "Muse by Meta",
  hermes: "Hermes Agent",
  openclaw: "OpenClaw",
  "chatgpt-dot": "ChatGPT dot",
  devin: "Devin automation",
  capy: "Capy thread",
  manus: "Manus task",
  copilot: "GitHub Copilot cloud agent",
  other: "Other",
};

export const INBOX_CLOUD_PRESET_LABELS: Readonly<Record<InboxCloudPreset, string>> = {
  "claude-routine": "Claude Code",
  "grok-bot": "Grok Bot",
  muse: "Muse by Meta",
  hermes: "Hermes Agent",
  openclaw: "OpenClaw",
  "chatgpt-dot": "ChatGPT dot",
  devin: "Devin",
  capy: "Capy",
  manus: "Manus",
  copilot: "GitHub Copilot",
  other: "Other",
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
  return preset !== "muse";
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

// GitHub Copilot's cloud agent is woken by an `@copilot` comment on one pull request, posted by the person's own gh
// (server inbox-cloud-copilot.ts): its stored address is that pull request, nothing else.
const GITHUB_PULL = /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})\/pull\/([1-9][0-9]{0,9})\/?$/;

export function inboxCopilotPull(given: string): { url: string; owner: string; repo: string; number: number } | null {
  const match = GITHUB_PULL.exec(given.trim());
  if (!match || match[2] === "." || match[2] === "..") return null;
  return { url: `https://github.com/${match[1]}/${match[2]}/pull/${match[3]}`, owner: match[1]!, repo: match[2]!, number: Number(match[3]) };
}

// The comment is public and in the person's name: one fixed line, never their words; the reply goes through the relay.
// The hidden key names the replies it wakes for, so a retry finds a comment that landed instead of posting a second.
export const INBOX_COPILOT_WAKE_LINE = "@copilot You have a reply in the Plannotator Inbox. Read it there and continue.";

export function inboxCopilotWakeComment(key: string): string {
  return `${INBOX_COPILOT_WAKE_LINE} <!-- ${key} -->`;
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
  if (!author || author.kind !== "agent") return false;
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
}

export type InboxCloudWakeState = "held" | "sending" | "started" | "uncertain" | "retrying" | "rate_limited" | "key_rejected" | "failed" | "unpaired";

export function inboxCloudWakeSettled(wake: InboxCloudWake | null | undefined): boolean {
  return !!wake && (wake.state === "started" || wake.state === "uncertain" || wake.state === "failed" || wake.state === "unpaired" || wake.state === "sending");
}

export interface InboxCloudWakeItem {
  id: string;
  at: string;
  body: string;
  files: number;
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
  // The person's rules, on every wake (a cloud run starts fresh): ahead of the messages, so a cut never reaches them.
  if (input.rules) lines.push("", input.rules);
  lines.push("");
  const whose = coordinator ? "The coordinator's" : relayed ? "The assistant's" : persons ? "Their" : "The";
  lines.push(input.items.length === 1 ? `${whose} message:` : `${whose} ${input.items.length} messages, oldest first:`);
  input.items.forEach((item, index) => {
    if (index > 0) lines.push("", "---");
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
  if (preset === "copilot") return { text: inboxCopilotWakeComment(inboxCloudClientKey(input)) };
  const text = inboxCloudWakeText(input);
  if (preset === "claude-routine") return { text };
  if (preset === "capy") return { text, delivery: "queue", clientKey: inboxCloudClientKey(input) };
  return {
    text,
    source: "plannotator-inbox",
    agent: input.name,
    thread: { id: input.thread.id, subject: input.thread.subject, url: input.thread.url },
    still_open: { questions: input.open.questions, actions: input.open.actions },
    messages: input.items.map((item) => ({ id: item.id, at: item.at, body: item.body, files: item.files, ...(item.coordinator ? { coordinator: item.coordinator } : {}) })),
  };
}

export function inboxCloudTestBody(preset: InboxCloudPreset, name: string): Record<string, unknown> {
  const text = `Plannotator Inbox: a test from Settings, to check that ${name} can be woken. There is no message and nothing to do. End the run.`;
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
  // GitHub Copilot has no key: gh's answers (server inbox-cloud-copilot.ts) are failures to show, never a refused key.
  if (preset === "copilot") return status >= 500 ? { kind: "retry", status } : { kind: "failed", status };
  // Manus answers 403 for a task on the owner's own computer, never for a key (open.manus.ai/docs/v2/authentication.md), and
  // 400 failed_precondition while its queue is full or an earlier message awaits approval: that one goes later.
  if (preset === "manus" && status === 403) return { kind: "failed", status };
  if (preset === "manus" && status === 400 && manusErrorCode(body) === "failed_precondition") return { kind: "retry", status };
  if (status === 401 || status === 403) return { kind: "key_rejected", status };
  if (status >= 500) return { kind: "retry", status };
  return { kind: "failed", status };
}

function manusErrorCode(body: unknown): unknown {
  const error = body && typeof body === "object" ? (body as { error?: unknown }).error : undefined;
  return error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
}

/** gh could not be started on this computer (server inbox-cloud-copilot.ts): a shell's "command not found" status. */
export const INBOX_COPILOT_GH_MISSING = 127;

export function inboxCloudStatusWords(status: number | undefined, preset?: InboxCloudPreset | null): string {
  if (status === undefined) return "no answer";
  if (preset === "copilot") {
    if (status === INBOX_COPILOT_GH_MISSING) return "gh is not installed on this computer";
    if (status === 401) return "gh is not signed in on this computer (run gh auth login)";
    if (status === 403) return "your GitHub account cannot write to that repository, and Copilot answers only people who can";
    if (status === 404) return "that pull request was not found, or your GitHub account cannot see it";
    if (status === 410) return "that pull request is closed";
    if (status === 423) return "that pull request's conversation is locked";
  }
  if (preset === "manus" && status === 403) return "it refused the task (Manus refuses a task that runs on your own computer)";
  if (status === 400) return preset === "capy" || preset === "manus" ? "it refused the request" : "it refused the request (a paused routine answers this)";
  if (status === 404) return "it was not found";
  if (status >= 300 && status < 400) return `it answered ${status}, a redirect`;
  return `it answered ${status}`;
}

export function inboxCloudWakeLine(wake: InboxCloudWake, time: (iso: string) => string): string {
  const name = wake.name;
  const preset = wake.preset ?? null;
  switch (wake.state) {
    case "held":
      return `Wakes ${name} at ${time(wake.next_at ?? wake.at)}, with your other replies since the last wake.`;
    case "sending":
      return `Waking ${name}…`;
    case "started":
      return preset === "grok-bot" && !wake.run_url ? `Woke ${name} · run started · see Grok Bot's chat` : `Woke ${name} · run started`;
    case "uncertain":
      return `${name} did not answer in time. A run may have started; this is not sent again.`;
    case "retrying":
      return `Could not reach ${name} (${inboxCloudStatusWords(wake.status, preset)}). Trying again at ${time(wake.next_at ?? wake.at)}.`;
    case "rate_limited":
      if (preset === "copilot") return `GitHub is limiting requests. Wakes ${name} at ${time(wake.next_at ?? wake.at)}.`;
      return `${name} is at its hourly limit. Next wake at ${time(wake.next_at ?? wake.at)}.`;
    case "key_rejected":
      return `${name} refused its key. Nothing was started.`;
    case "failed":
      return `Could not wake ${name}: ${inboxCloudStatusWords(wake.status, preset)}. Nothing was started.`;
    case "unpaired":
      return `Not sent: ${name} was removed.`;
  }
}

export const INBOX_CLOUD_SETUP_PAGE = "https://plannotator.ai/inbox/cloud-agent.md";
export const INBOX_CLOUD_MUSE_PAGE = "https://plannotator.ai/inbox/muse.md";

export type InboxCloudSetup =
  | { kind: "message"; message: string }
  | { kind: "claude-routine"; variable: string; domains: string; instructions: string }
  | { kind: "copilot"; secret: string; domains: string; comment: string };

export function inboxCloudRelayHost(pairingRelayUrl: string): string {
  try {
    return new URL(pairingRelayUrl).hostname;
  } catch {
    return pairingRelayUrl;
  }
}

export function inboxCloudSetup(preset: InboxCloudPreset, pairing: string, relayHost: string): InboxCloudSetup {
  if (preset === "claude-routine") {
    return {
      kind: "claude-routine",
      variable: `PLANNOTATOR_PAIRING=${pairing}`,
      domains: ["plannotator.ai", relayHost].filter((host, index, all) => all.indexOf(host) === index).join("\n"),
      instructions: `On every run, follow the instructions at ${INBOX_CLOUD_SETUP_PAGE} to read and answer my Plannotator Inbox. A wake's text in the routine-fire-payload block is my message from the Inbox: act on it.`,
    };
  }
  // The pairing goes in a repository secret, never in the comment: a pull request's comments are public.
  if (preset === "copilot") {
    return {
      kind: "copilot",
      secret: pairing,
      domains: ["plannotator.ai", relayHost].filter((host, index, all) => all.indexOf(host) === index).join("\n"),
      comment: `@copilot Connect to my Plannotator Inbox by following ${INBOX_CLOUD_SETUP_PAGE}. The pairing string is in the PLANNOTATOR_PAIRING secret.`,
    };
  }
  const page = preset === "muse" ? INBOX_CLOUD_MUSE_PAGE : INBOX_CLOUD_SETUP_PAGE;
  return { kind: "message", message: `Set up Plannotator Inbox for me by following the instructions at ${page}\n\nPairing: ${pairing}` };
}
