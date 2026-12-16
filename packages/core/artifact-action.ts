/**
 * Interactive artifacts: a person's click in an agent's page reaching the host (#4904). Pure and dependency-free,
 * read by both frame hosts in ui (HtmlEmbedBlock's embed frame and HtmlViewer) and by the Inbox.
 *
 * The page acts by marking a control `data-pn-action="name"` (with an optional `data-pn-value`, JSON or text), a
 * `<form data-pn-action="name">` (its fields are the value), or by calling `plannotator.send(name, value)` inside its
 * own event handler. The frame guard (frame-guard.ts) sends the envelope below on the keyed port of the load the host
 * started, and only during a person's own click, key press, form submit or select change, once per gesture. Only a
 * click or submit on a real control may also answer something (`data-pn-answers` on that control, read by the guard
 * when the person pressed down on it).
 *
 * What an accepted action does is the host's: the envelope says what the person pressed, never what it means.
 */

// The guard's wire names live with the guard (frame-guard.ts), which imports nothing: the Inbox's build config loads
// it through ui's bridge script under plain Node.
export { ARTIFACT_ACK_MESSAGE, ARTIFACT_ACTION_MESSAGE, ARTIFACT_AWAY_MESSAGE, ARTIFACT_FOCUS_MESSAGE, PAGE_FILE_MESSAGE, PAGE_FILES_MESSAGE } from "./frame-guard";

/** What a host answers for an action: it landed (`queued`: it waits for the machine that owns it), or why not. */
export type ArtifactActionResult = { ok: true; reason?: "queued"; answered?: ArtifactAnswered } | { ok: false; reason: string };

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
  /**
   * What the press also answers in its page's own thread (the owner's "a click may also answer what's open in that
   * thread"): a question (`pick`: a choice's label, several on a pick-any question, a text question's words; `note`:
   * the person's note with it, as their card's Add note) or an action item (`note`: only a `cant` takes one). Only from `data-pn-answers` on the control the person pressed, as
   * the guard read it when they pressed down; never from `plannotator.send`. The host writes the person's own answer.
   */
  answers?: ArtifactAnswers;
  /**
   * The guard's word that the pressed control carried `data-pn-answers` but it answers nothing: it, or the control's
   * label, changed while it was pressed (`changed`), Enter or Space pressed it after the page's own script focused
   * it (`moved`), or it could not be read (`unreadable`: not JSON, or another shape; the host says so too). The press
   * is sent without answers and its row says why.
   */
  unanswered?: ArtifactUnanswered;
}

export type ArtifactUnanswered = "changed" | "moved" | "unreadable";

const UNANSWERED: ReadonlySet<string> = new Set(["changed", "moved", "unreadable"]);

export type ArtifactAnswers = { question: string; pick: string | string[]; note?: string } | { item: string; result: "done" | "skip" } | { item: string; result: "cant"; note: string };

/** Hosted Spaces' reasons a press answered nothing, and the Inbox's two for action items. */
export type ArtifactAnswerMiss =
  | "not_allowed"
  | "unknown_question"
  | "ambiguous"
  | "already_answered"
  | "one_choice_only"
  | "unknown_choice"
  | "empty_answer"
  | "unknown_item"
  | "already_marked"
  | "changed"
  | "moved"
  | "unreadable";

/**
 * What the host stamped on a press that named `answers` (never the page's: a page-sent one is dropped): the person's
 * answer it wrote, resolved from the store (`asked`: the question's or action item's own words; `chosen`: the choice
 * labels as written; `text`: a text question's words; `result` and `note`: an action item's mark; `taken_back_at`:
 * the person took that answer back), or why it answered nothing.
 */
export type ArtifactAnswered =
  | { message: string; type: "question.answered"; asked: string; chosen: string[]; text?: string; note?: string; taken_back_at?: string }
  | { message: string; type: "item.marked"; asked: string; result: "done" | "cant" | "skip"; note?: string; taken_back_at?: string }
  | { missed: ArtifactAnswerMiss };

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
  // Answers that cannot be read never lose the press: it lands, answering nothing, and says so.
  const answers = m.answers === undefined ? undefined : (readArtifactAnswers(m.answers) ?? "unreadable");
  // The guard's word that the pressed control changed under the press: never with answers.
  const unanswered = answers === "unreadable" ? { unanswered: answers as ArtifactUnanswered } : typeof m.unanswered === "string" && UNANSWERED.has(m.unanswered) && !answers ? { unanswered: m.unanswered as ArtifactUnanswered } : {};
  return { v: 1, id: m.id, action, ...(m.value === undefined ? {} : { value: m.value as ArtifactJson }), label: m.label, gesture: m.gesture as ArtifactActionGesture, ...(answers && answers !== "unreadable" ? { answers } : {}), ...unanswered };
}

const ANSWER_KEYS: Record<string, readonly string[]> = { question: ["question", "pick", "note"], item: ["item", "result", "note"] };
const ITEM_RESULTS: ReadonlySet<string> = new Set(["done", "cant", "skip"]);

/**
 * A press's `answers` as a host takes it: a question and its pick, or an action item and its mark (a note only with
 * `cant`, which needs one); nothing else in it; null for anything else (a file's approval is its card's alone).
 */
export function readArtifactAnswers(raw: unknown): ArtifactAnswers | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) return null;
  const keys = Object.keys(raw);
  const kinds = Object.keys(ANSWER_KEYS).filter((kind) => keys.includes(kind));
  if (kinds.length !== 1 || keys.some((key) => !ANSWER_KEYS[kinds[0]!]!.includes(key))) return null;
  const a = raw as Record<string, unknown>;
  const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
  if (kinds[0] === "question") {
    const pick = a.pick;
    if (!text(a.question)) return null;
    if (!(typeof pick === "string" || (Array.isArray(pick) && pick.every((p) => typeof p === "string")))) return null;
    if (a.note !== undefined && typeof a.note !== "string") return null;
    return { question: a.question.trim(), pick: Array.isArray(pick) ? [...pick] : pick, ...(typeof a.note === "string" && a.note.trim() !== "" ? { note: a.note } : {}) };
  }
  if (!text(a.item) || typeof a.result !== "string" || !ITEM_RESULTS.has(a.result)) return null;
  if (a.result === "cant") return typeof a.note === "string" ? { item: a.item.trim(), result: "cant", note: a.note } : null;
  return a.note === undefined ? { item: a.item.trim(), result: a.result as "done" | "skip" } : null;
}

/** The same action id with the same envelope (a retry), as hosts compare them: key order never matters. */
export function sameArtifactAction(a: ArtifactAction, b: ArtifactAction): boolean {
  return a.id === b.id && a.action === b.action && a.label === b.label && a.gesture === b.gesture && canonical(a.value) === canonical(b.value) && canonical(a.answers) === canonical(b.answers) && a.unanswered === b.unanswered;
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
export function artifactActionsAgentText(messageId: string, actions: readonly (ArtifactAction & { answered?: ArtifactAnswered })[]): string {
  // JSON leaves U+2028 and U+2029 raw, and some readers break a line there.
  const quote = (v: unknown) => JSON.stringify(v).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  // What a press answered: the Inbox's stamp (the question's own words), and the pick in the words the page's control
  // carried, named as the page's.
  const answered = (a: { answered?: ArtifactAnswered }): string => {
    const x = a.answered;
    if (!x || typeof x !== "object") return "";
    if ("missed" in x) return ` (it answered nothing: ${MISSED_TEXT[x.missed] ?? x.missed})`;
    const what =
      x.type === "item.marked"
        ? `marked your action item ${quote(x.asked)} ${RESULT_TEXT[x.result] ?? x.result}${x.note ? ` with the note ${quote(x.note)}` : ""}`
        : `answered your question ${quote(x.asked)} with ${quote(x.text !== undefined ? x.text : x.chosen.length === 1 ? x.chosen[0] : x.chosen)}${x.note ? ` and the note ${quote(x.note)}` : ""}`;
    return ` (this press ${what}: the words your page's control carried, not words they typed; sent to you as reply ${x.message})`;
  };
  const lines = actions.map((a) => `- ${quote(a.action)} ${quote(a.label)}${a.value === undefined ? "" : ` ${quote(a.value)}`}${answered(a)}`);
  return [`[The person clicked in your page in message ${messageId}. These are clicks on controls your page drew, not words they typed:]`, ...lines].join("\n");
}

/** The row's title as the person reads it. */
export const ARTIFACT_ACTIONS_TITLE = "Sent from the page";

/**
 * The row's lines as the person reads them, one per action ("Ship to channel · channel: beta"): plain text, drawn as
 * text (never markdown), each long part folded; `whole`: nothing folded (the row opened, "Show all").
 */
export function artifactActionsShownLines(actions: readonly (ArtifactAction & { answered?: ArtifactAnswered })[], whole = false): string[] {
  return actions.map((a) => {
    const value = artifactValueText(a.value, whole);
    const label = a.label || a.action;
    const answered = artifactAnsweredText(a);
    const line = whole ? `${oneLine(label)}${value ? ` · ${oneLine(value)}` : ""}` : `${oneLine(fold(label, 80))}${value ? ` · ${oneLine(fold(value, 160))}` : ""}`;
    return answered ? `${line} · ${oneLine(whole ? answered : fold(answered, 160))}` : line;
  });
}

/** Why a press answered nothing, as the person reads it after "answered nothing:". */
const MISSED_TEXT: Record<ArtifactAnswerMiss, string> = {
  not_allowed: "that is answered on its card",
  unknown_question: "no such question from this agent when the page was sent",
  ambiguous: "those words match more than one open question",
  already_answered: "it was already answered",
  one_choice_only: "it takes one choice",
  unknown_choice: "no such choice",
  empty_answer: "nothing was picked",
  unknown_item: "no such action item from this agent when the page was sent",
  already_marked: "it was already marked",
  changed: "the button changed while it was pressed",
  moved: "the key press was not on a control the person had moved to themselves and could see",
  unreadable: "its answer could not be read",
};

const RESULT_TEXT = { done: "done", cant: "can't do it", skip: "skipped" } as const;

/**
 * What a press that answered did, as its row says it, from the Inbox's stamp only (never the page's words):
 * 'answered “Which batch should harbor ship with?”: Wait for the batch', 'marked “Rotate the key”: can't do it: …',
 * "answered nothing: it was already answered", and once the person took the answer back, 'answer taken back'. Empty
 * for a press that answers nothing by design or whose host has not stamped it yet.
 */
export function artifactAnsweredText(a: { answered?: ArtifactAnswered }): string {
  const { answered } = a;
  if (!answered || typeof answered !== "object") return "";
  // A key press the guard could not tell was on what the person focused and saw (a script's focus, a hidden control, or
  // the browser's own Tab or a shadow root it cannot follow): the row says what works, never whose fault.
  if ("missed" in answered) return `answered nothing: ${answered.missed === "moved" ? "click it to answer" : (MISSED_TEXT[answered.missed] ?? answered.missed)}`;
  const asked = `“${oneLine(answered.asked ?? "")}”`;
  if (answered.taken_back_at) return `answer to ${asked} taken back`;
  if (answered.type === "item.marked") return `marked ${asked}: ${RESULT_TEXT[answered.result]}${answered.note ? `: ${answered.note}` : ""}`;
  return `answered ${asked}: ${answered.text !== undefined ? answered.text : (answered.chosen ?? []).join(", ")}${answered.note ? ` · note: ${answered.note}` : ""}`;
}

/** Whether the row's lines fold anything (it then opens to read everything). */
export function artifactActionsFolded(actions: readonly ArtifactAction[]): boolean {
  return artifactActionsShownLines(actions).join("\n") !== artifactActionsShownLines(actions, true).join("\n");
}

/** The row as plain text: its title, then each action on its own line (copy, and a reader with no row of its own). */
export function artifactActionsShownBody(actions: readonly ArtifactAction[]): string {
  return [ARTIFACT_ACTIONS_TITLE, ...artifactActionsShownLines(actions)].join("\n");
}

/**
 * On the person's answer a press in an agent's page wrote (`InboxMessage.pressed_in_page`): what it answered (the
 * list's "Sent from the page: Fog bank", also when the page's Send carried it) and the press's own row. Display and the agent's one line only.
 */
export interface ArtifactPressedInPage {
  label: string;
  row: string;
}

/** The one line an agent reads under an answer pressed in its page (a reader that does not know the mark has none). */
export const ARTIFACT_PRESSED_IN_PAGE_LINE = "Pressed in your page: these are the words its control carried, not words the person typed.";

export function artifactPressedInPageLine(message: { pressed_in_page?: unknown }): string {
  return message.pressed_in_page && typeof message.pressed_in_page === "object" ? ARTIFACT_PRESSED_IN_PAGE_LINE : "";
}

/**
 * What the person's list, last-sent line, folded line, search and tick say for a "Sent from the page" row or an
 * answer pressed in the page: "Sent from the page: Fog bank". Null for any other message.
 */
export function artifactPageWords(message: { page_actions?: { actions: readonly ArtifactAction[] } | null; pressed_in_page?: ArtifactPressedInPage | null }): string | null {
  if (message.page_actions) return artifactActionsPreview(message.page_actions.actions);
  const mark = message.pressed_in_page;
  return mark && typeof mark === "object" && typeof mark.label === "string" ? `${ARTIFACT_ACTIONS_TITLE}: ${mark.label}` : null;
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
