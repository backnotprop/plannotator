/**
 * Interactive artifacts: a person's click in an agent's page reaching the host (#4904). Pure and dependency-free,
 * read by both frame hosts in ui (HtmlEmbedBlock's embed frame and HtmlViewer) and by the Inbox.
 *
 * The page acts by marking a control `data-pn-action="name"` (with an optional `data-pn-value`, JSON or text), a
 * `<form data-pn-action="name">` (its fields are the value), or by calling `plannotator.send(name, value)` inside its
 * own event handler. The frame guard (frame-guard.ts) sends the envelope below on the keyed port of the load the host
 * started, and only during a person's own click, key press, form submit or select change, once per gesture.
 *
 * What an accepted action does is the host's: the envelope says what the person pressed, never what it means.
 */

/** What the guard sends on its port for one gesture. Additive to bridge protocol 2 (no version bump). */
export const ARTIFACT_ACTION_MESSAGE = "plannotator-bridge-action";

/** An action's id: minted by the guard per gesture, the idempotency key everywhere after. */
export const ARTIFACT_ACTION_ID = /^act_[0-9a-f]{32}$/;

export type ArtifactActionGesture = "click" | "key" | "submit" | "change";

export type ArtifactJson = string | number | boolean | null | ArtifactJson[] | { [key: string]: ArtifactJson };

export interface ArtifactAction {
  v: 1;
  id: string;
  /** The page's name for it. */
  action: string;
  /** `data-pn-value`, a form's fields `{ name: value }`, or `send()`'s second argument. */
  value?: ArtifactJson;
  /** The visible text of the control pressed: what the person saw. */
  label: string;
  gesture: ArtifactActionGesture;
}

const GESTURES: ReadonlySet<string> = new Set(["click", "key", "submit", "change"]);

/** An action as a host takes it (from the port, or a request body without its `type`); null for anything else. */
export function readArtifactAction(data: unknown): ArtifactAction | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const m = data as Record<string, unknown>;
  if (m.v !== 1 || typeof m.id !== "string" || !ARTIFACT_ACTION_ID.test(m.id)) return null;
  const action = typeof m.action === "string" ? m.action.trim() : "";
  if (action.length < 1 || action.length > ARTIFACT_ACTION_NAME_MAX) return null;
  if (typeof m.label !== "string" || m.label.length > ARTIFACT_ACTION_LABEL_MAX) return null;
  if (typeof m.gesture !== "string" || !GESTURES.has(m.gesture)) return null;
  if (m.value !== undefined && !isJson(m.value)) return null;
  return { v: 1, id: m.id, action, ...(m.value === undefined ? {} : { value: m.value as ArtifactJson }), label: m.label, gesture: m.gesture as ArtifactActionGesture };
}

/** The same shape hosted Spaces validates (contract 0.3.0), so one page works in both: a name of 1-100 characters, trimmed. */
export const ARTIFACT_ACTION_NAME_MAX = 100;
/** The guard cuts a control's text here; an empty label reads as the action's name. */
export const ARTIFACT_ACTION_LABEL_MAX = 200;

/** The same action id with the same envelope (a retry), as hosts compare them: key order never matters. */
export function sameArtifactAction(a: ArtifactAction, b: ArtifactAction): boolean {
  return a.id === b.id && a.action === b.action && a.label === b.label && a.gesture === b.gesture && canonical(a.value) === canonical(b.value);
}

function canonical(value: unknown): string {
  if (value === undefined) return "";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
}

function isJson(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJson);
  if (typeof value === "object") return Object.getPrototypeOf(value) === Object.prototype && Object.values(value as object).every(isJson);
  return false;
}

/**
 * What the agent reads for a burst of actions on its message (the row's body, so read_thread and the wake carry the
 * same words). DRAFT agent-facing words: they wait for the owner's approval, and exist only behind the `views` switch.
 */
export function artifactActionsAgentText(messageId: string, actions: readonly ArtifactAction[]): string {
  const lines = actions.map((a) => `- ${a.action} ${JSON.stringify(a.label)}${a.value === undefined ? "" : ` ${JSON.stringify(a.value)}`}`);
  return [`[The person clicked in your page in message ${messageId}. These are clicks on controls your page drew, not words they typed:]`, ...lines].join("\n");
}

/** The row as the person reads it (markdown, every page-made word escaped): "Sent from the page", then each action. */
export function artifactActionsShownBody(actions: readonly ArtifactAction[]): string {
  const lines = actions.map((a) => {
    const value = artifactValueText(a.value);
    return `- ${escapeMarkdown(a.label || a.action)}${value ? ` · ${escapeMarkdown(value)}` : ""}`;
  });
  return ["Sent from the page", "", ...lines].join("\n");
}

/** The row's line in the list: "Sent from the page: Retry, Ship to channel". */
export function artifactActionsPreview(actions: readonly ArtifactAction[]): string {
  return `Sent from the page: ${actions.map((a) => a.label || a.action).join(", ")}`;
}

/** Page-made text drawn as markdown stays text: no links, pictures, HTML or emphasis of the page's making. */
function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+!<>|~&]/g, (c) => `\\${c}`).replace(/\s+/g, " ").trim();
}

/**
 * A value as one short line for a person: `channel: beta, note: today` for a flat object (empty fields left out),
 * text as it is, anything else as JSON.
 */
export function artifactValueText(value: ArtifactJson | undefined): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && !Array.isArray(value)) {
    const flat = Object.entries(value).every(([, v]) => v === null || typeof v !== "object" || (Array.isArray(v) && v.every((x) => typeof x !== "object")));
    if (flat) {
      return Object.entries(value)
        .filter(([, v]) => v !== "" && v !== null && !(Array.isArray(v) && v.length === 0))
        .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`)
        .join(", ");
    }
  }
  return JSON.stringify(value);
}
