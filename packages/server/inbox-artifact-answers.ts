/**
 * A press in an agent's page that also answers what is open in its thread (experimental `views`; the owner: "a click
 * may also answer what's open in that thread"). The control pressed names it (`data-pn-answers`, read by the frame
 * guard when the person pressed down: core artifact-action.ts); this writes the person's own answer through the same
 * Send their card makes (`store.sendReply`), so the agent gets it as from the card and the card closes everywhere.
 *
 * - Only a question or action item the page's own agent session wrote in the page's thread, in a message the store
 *   had when the page was sent (the page's message itself included): never another agent's, never a later one (a
 *   press that waited in a linked computer's outbox still reaches only what was there then).
 * - Words that match more than one open one answer nothing (`ambiguous`), and so does a key the agent's `id:` label
 *   gave questions of different words, whatever state they are in.
 * - The stamp is what the store resolved: the question's own words and the choice labels as written, never the page's.
 * - Anything else answers nothing and says why (Hosted Spaces' reasons); the press still lands as a press.
 * - A file's approval and a permission prompt are answered on their cards only.
 */
import { type ArtifactAction, type ArtifactAnswered, type ArtifactAnswerMiss } from "@plannotator/core/artifact-action";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { capQuestionPrompt, normalizeQuestionText } from "@plannotator/core/question-block";
import type { InboxMessage, InboxQuestion } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";

const missed = (reason: ArtifactAnswerMiss): ArtifactAnswered => ({ missed: reason });

/** An action item's mark as the person's line names it, as the window says it once marked. */
const RESULT_WORDS = { done: "Done", cant: "Can't do it", skip: "Skipped" } as const;

/** A question or action item still waiting on the person (a pick saved but not sent still waits). */
const waits = (q: InboxQuestion) => q.state === "open" || q.state === "picked";

/** The same agent session: its host, its session id and the computer it wrote from. */
function sameAgent(a: InboxMessage["author"], b: InboxMessage["author"]): boolean {
  if (a.kind !== "agent" || b.kind !== "agent" || !a.session) return false;
  return a.session === b.session && (a.host ?? null) === (b.host ?? null) && (a.machine ?? null) === (b.machine ?? null);
}

/**
 * The messages a page may answer in: its own agent session's in its thread, up to and with the page's own message
 * in the store's order (what was there when the page was sent).
 */
function pageAsks(store: InboxStore, page: InboxMessage): InboxMessage[] {
  const messages = (store.thread(page.thread_id)?.messages ?? []) as InboxMessage[];
  const at = messages.findIndex((m) => m.id === page.id);
  if (at < 0) return [];
  return messages.slice(0, at + 1).filter((m) => sameAgent(m.author, page.author));
}

/**
 * The one the page named, by its key or its words: the one still waiting, `ambiguous` for two, else why not. `prior`:
 * this press's own answer, already written (the Inbox stopped before the press's row took it): the one it answered.
 */
function named(store: InboxStore, page: InboxMessage, name: string, kind: "question" | "action", prior: string | null, takenBack: boolean): { q: InboxQuestion; prompt: boolean } | ArtifactAnswerMiss {
  const words = normalizeQuestionText(name);
  const found = pageAsks(store, page)
    .flatMap((message) => store.questionsOf(message.id).map((q) => ({ q, prompt: message.author.kind === "agent" && isInboxPermissionSession(message.author.session) })))
    .filter(({ q }) => (kind === "action" ? q.kind === "action" : q.kind !== "action") && (q.key === name || (words !== "" && normalizeQuestionText(q.prompt) === words)));
  // A key the agent's own `id:` label gave questions of different words (the key is the label's): which one is meant
  // cannot be told, whatever state each is in.
  if (new Set(found.filter(({ q }) => q.key === name).map(({ q }) => normalizeQuestionText(q.prompt))).size > 1) return "ambiguous";
  // Its answer taken back since: the one the press named, whatever it waits on now (the row says it was taken back).
  const open = takenBack ? found : found.filter(({ q }) => (prior ? q.sent_reply_id === prior : waits(q)));
  if (open.length > 1) return "ambiguous";
  if (open.length === 1) return open[0]!;
  if (found.length > 0) return kind === "action" ? "already_marked" : "already_answered";
  return kind === "action" ? "unknown_item" : "unknown_question";
}

/** Why a Send the press made was refused, in Spaces' words. */
function missOf(error: unknown, fallback: ArtifactAnswerMiss): ArtifactAnswerMiss {
  const code = error instanceof InboxError ? error.code : "";
  if (code === "question_already_sent" || code === "question_superseded" || code === "question_answered_in_reply" || code === "question_set_aside") return "already_answered";
  if (code === "action_already_sent" || code === "action_closed") return "already_marked";
  return fallback;
}

/**
 * Writes the answer a press named, as the person's Send from its card, and says what it wrote. `page`: the message
 * that owns the page. Called once per action id (a retry replays the stamp the first one got).
 */
export function answerForPress(store: InboxStore, page: InboxMessage, action: ArtifactAction, rowId: string, sentFrom?: unknown): ArtifactAnswered {
  const answers = action.answers;
  if (!answers) return missed(action.unanswered ?? "empty_answer");
  const key = `page-${action.id}`;
  // A retry after the Inbox stopped between writing this answer and stamping the row: the same answer again.
  // Taken back ones included (a thread's read leaves them out): the Send would replay one as if it still stood.
  let priorMessage: InboxMessage | null = null;
  for (const m of store.everyMessage()) if (m.thread_id === page.thread_id && m.author.kind === "person" && m.idempotency_key === key) priorMessage = m;
  const prior = priorMessage?.id ?? null;
  // And the person took that answer back before the retry: the row says it was answered and taken back, never "answered".
  const takenBack = priorMessage?.taken_back_at || null;
  // The answer is marked as pressed in the page: the agent reads that the words are its control's, not typed. The
  // person's line names what it answered ("Fog bank", "e2e-webkit, lint"), also when a page's Send carried it.
  const send = (messageId: string, input: Record<string, unknown>, label: string) =>
    store.sendReply(messageId, { questions: [], idempotency_key: key, pressed_in_page: { label, row: rowId }, ...(sentFrom ? { sent_from: sentFrom as never } : {}), ...input }).reply.id;

  if ("question" in answers) {
    const hit = named(store, page, answers.question, "question", prior, takenBack !== null);
    if (typeof hit === "string") return missed(hit);
    const { q, prompt } = hit;
    if (prompt) return missed("not_allowed");
    const picks = (Array.isArray(answers.pick) ? answers.pick : [answers.pick]).map((p) => p.trim()).filter((p) => p !== "");
    if (picks.length === 0) return missed("empty_answer");
    if (q.kind !== "multi" && picks.length > 1) return missed("one_choice_only");
    // A text question takes the pick as its words; a choice question one of its choices, by its label.
    if (q.kind !== "text" && picks.some((p) => !q.choices.some((c) => c.label === p))) return missed("unknown_choice");
    const chosen = q.kind === "text" ? [] : q.choices.map((c) => c.label).filter((label) => picks.includes(label));
    const answer = {
      v: 1,
      key: q.key,
      kind: q.kind,
      prompt: capQuestionPrompt(q.prompt),
      selected: chosen,
      ...(q.kind === "text" ? { text: picks[0] } : {}),
      // The note beside the pick, as the card's Add note writes it.
      ...(answers.note ? { note: answers.note } : {}),
    };
    const said = { asked: q.prompt, chosen, ...(q.kind === "text" ? { text: picks[0]! } : {}), ...(answers.note ? { note: answers.note } : {}) };
    if (takenBack) return { message: prior!, type: "question.answered", ...said, taken_back_at: takenBack };
    try {
      const message = send(q.message_id, { questions: [{ key: q.key, revision: q.revision, answer }] }, q.kind === "text" ? picks[0]! : chosen.join(", "));
      return { message, type: "question.answered", ...said };
    } catch (error) {
      return missed(missOf(error, "unknown_choice"));
    }
  }

  const hit = named(store, page, answers.item, "action", prior, takenBack !== null);
  if (typeof hit === "string") return missed(hit);
  const { q } = hit;
  const note = answers.result === "cant" ? answers.note.trim() : "";
  if (answers.result === "cant" && !note) return missed("empty_answer");
  if (takenBack) return { message: prior!, type: "item.marked", asked: q.prompt, result: answers.result, ...(note ? { note } : {}), taken_back_at: takenBack };
  // The card's Done or Can't do it, put in the draft, then sent with this Send alone; a refused Send takes it out again.
  try {
    if (!prior) store.markAction(q.message_id, q.key, { outcome: answers.result, ...(note ? { note } : {}), staged: true });
  } catch (error) {
    return missed(missOf(error, "already_marked"));
  }
  try {
    const message = send(q.message_id, { actions: [{ key: q.key }] }, RESULT_WORDS[answers.result]);
    return { message, type: "item.marked", asked: q.prompt, result: answers.result, ...(note ? { note } : {}) };
  } catch (error) {
    try {
      store.markAction(q.message_id, q.key, { outcome: null, staged: true });
    } catch {
      // Already out of the draft.
    }
    return missed(missOf(error, "already_marked"));
  }
}
