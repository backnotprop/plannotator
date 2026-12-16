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

// The guard's wire names live with the guard (frame-guard.ts), which imports nothing: the Inbox's build config loads
// it through ui's bridge script under plain Node.
export { ARTIFACT_ACK_MESSAGE, ARTIFACT_ACTION_MESSAGE, ARTIFACT_FOCUS_MESSAGE, PAGE_FILE_MESSAGE, PAGE_FILES_MESSAGE } from "./frame-guard";

/** What a host answers for an action: it landed (`queued`: it waits for the machine that owns it), or why not. */
export type ArtifactActionResult = { ok: true; reason?: "queued" } | { ok: false; reason: string };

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
  // No length limits (the owner's decision).
  if (action === "") return null;
  if (typeof m.label !== "string") return null;
  if (typeof m.gesture !== "string" || !GESTURES.has(m.gesture)) return null;
  if (m.value !== undefined && !isJson(m.value)) return null;
  return { v: 1, id: m.id, action, ...(m.value === undefined ? {} : { value: m.value as ArtifactJson }), label: m.label, gesture: m.gesture as ArtifactActionGesture };
}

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
 * same words; the owner's approved wording). Every page-made string is JSON-quoted (action, label, value), so no
 * newline or bracket of the page's can start a line of its own.
 */
export function artifactActionsAgentText(messageId: string, actions: readonly ArtifactAction[]): string {
  // JSON leaves U+2028 and U+2029 raw, and some readers break a line there.
  const quote = (v: unknown) => JSON.stringify(v).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  const lines = actions.map((a) => `- ${quote(a.action)} ${quote(a.label)}${a.value === undefined ? "" : ` ${quote(a.value)}`}`);
  return [`[The person clicked in your page in message ${messageId}. These are clicks on controls your page drew, not words they typed:]`, ...lines].join("\n");
}

/** The row's title as the person reads it. */
export const ARTIFACT_ACTIONS_TITLE = "Sent from the page";

/**
 * The row's lines as the person reads them, one per action ("Ship to channel · channel: beta"): plain text, drawn as
 * text (never markdown), each long part folded; `whole`: nothing folded (the row opened, "Show all").
 */
export function artifactActionsShownLines(actions: readonly ArtifactAction[], whole = false): string[] {
  return actions.map((a) => {
    const value = artifactValueText(a.value, whole);
    const label = a.label || a.action;
    return whole ? `${oneLine(label)}${value ? ` · ${oneLine(value)}` : ""}` : `${oneLine(fold(label, 80))}${value ? ` · ${oneLine(fold(value, 160))}` : ""}`;
  });
}

/** Whether the row's lines fold anything (it then opens to read everything). */
export function artifactActionsFolded(actions: readonly ArtifactAction[]): boolean {
  return artifactActionsShownLines(actions).join("\n") !== artifactActionsShownLines(actions, true).join("\n");
}

/** The row as plain text: its title, then each action on its own line (copy, and a reader with no row of its own). */
export function artifactActionsShownBody(actions: readonly ArtifactAction[]): string {
  return [ARTIFACT_ACTIONS_TITLE, ...artifactActionsShownLines(actions)].join("\n");
}

/** The row's line in the list: "Sent from the page: Retry, Ship to channel". */
export function artifactActionsPreview(actions: readonly ArtifactAction[]): string {
  return `Sent from the page: ${actions.map((a) => a.label || a.action).join(", ")}`;
}

/** Long page-made text cut for the person's row at a glance (display only: the agent's words keep it whole). */
function fold(text: string, at: number): string {
  return text.length <= at ? text : `${text.slice(0, at - 1).trimEnd()}…`;
}

/** Page-made text on one line: runs of white space are one space; bidi controls and zero-width marks go. */
function oneLine(text: string): string {
  return text.replace(/[​-‏‪-‮⁠-⁩﻿]/g, "").replace(/\s+/g, " ").trim();
}

/**
 * A value as one short line for a person: `channel: beta, note: today` for a flat object (empty fields left out),
 * text as it is, anything else as JSON.
 */
export function artifactValueText(value: ArtifactJson | undefined, whole = false): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && !Array.isArray(value)) {
    const flat = Object.entries(value).every(([, v]) => v === null || typeof v !== "object" || (Array.isArray(v) && v.every((x) => typeof x !== "object")));
    if (flat) {
      return Object.entries(value)
        .filter(([, v]) => v !== "" && v !== null && !(Array.isArray(v) && v.length === 0))
        .map(([k, v]) => `${k}: ${Array.isArray(v) ? foldList(v.map(String), whole) : String(v)}`)
        .join(", ");
    }
  }
  if (Array.isArray(value) && value.every((x) => typeof x !== "object" || x === null)) return foldList(value.map(String), whole);
  return JSON.stringify(value);
}

/** A long list read at a glance ("a.png, b.png, c.png and 37 more"); the agent's words keep every item. */
function foldList(items: readonly string[], whole = false): string {
  return whole || items.length <= 4 ? items.join(", ") : `${items.slice(0, 3).join(", ")} and ${items.length - 3} more`;
}
