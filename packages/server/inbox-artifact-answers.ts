/**
 * A press in an agent's page that also answers what is open in its thread (experimental `views`; the owner: "a click
 * may also answer what's open in that thread"). The page names it (`answers` on the envelope, core artifact-action.ts);
 * the person's press sends it; this writes the person's own answer through the same Send their card makes
 * (`store.sendReply`), so the agent gets it as from the card and the card closes everywhere.
 *
 * - The thread is the one of the message that owns the page, never anything the page says.
 * - The target must be open and in that thread. Anything else answers nothing and says why (Hosted Spaces' reasons);
 *   the press still lands as a press.
 * - A permission prompt is answered on its card only, and a guided review's verdict is never a page's to give.
 */
import { type ArtifactAction, type ArtifactAnswered, type ArtifactAnswerMiss } from "@plannotator/core/artifact-action";
import { inboxApprovalWaits, inboxAttachmentVerdictWords } from "@plannotator/core/inbox-review";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { capQuestionPrompt, normalizeQuestionText } from "@plannotator/core/question-block";
import type { InboxMessage, InboxQuestion } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";

const missed = (reason: ArtifactAnswerMiss): ArtifactAnswered => ({ missed: reason });

/** A question or action item still waiting on the person (a pick saved but not sent still waits). */
const waits = (q: InboxQuestion) => q.state === "open" || q.state === "picked";

/** The agent messages of the page's own thread, a launched session's permission prompts apart. */
function threadAsks(store: InboxStore, page: InboxMessage): { message: InboxMessage; prompt: boolean }[] {
  const thread = store.thread(page.thread_id);
  return (thread?.messages ?? []).filter((m) => m.author.kind === "agent").map((m) => ({ message: m as InboxMessage, prompt: m.author.kind === "agent" && isInboxPermissionSession(m.author.session) }));
}

/** The one the page named, by its key or its words (newest first, one still waiting before any other). */
function named(store: InboxStore, page: InboxMessage, name: string, kind: "question" | "action"): { q: InboxQuestion; prompt: boolean } | null {
  const words = normalizeQuestionText(name);
  const found = threadAsks(store, page)
    .flatMap(({ message, prompt }) => store.questionsOf(message.id).map((q) => ({ q, prompt })))
    .filter(({ q }) => (kind === "action" ? q.kind === "action" : q.kind !== "action") && (q.key === name || (words !== "" && normalizeQuestionText(q.prompt) === words)))
    .reverse();
  return found.find(({ q }) => waits(q)) ?? found[0] ?? null;
}

/** Why a Send the press made was refused, in Spaces' words. */
function missOf(error: unknown, fallback: ArtifactAnswerMiss): ArtifactAnswerMiss {
  const code = error instanceof InboxError ? error.code : "";
  if (code === "question_already_sent" || code === "question_superseded" || code === "question_answered_in_reply" || code === "question_set_aside") return "already_answered";
  if (code === "action_already_sent" || code === "action_closed") return "already_marked";
  if (code === "attachment_version_changed") return "file_changed";
  return fallback;
}

/**
 * Writes the answer a press named, as the person's Send from its card, and says what it wrote. `page`: the message
 * that owns the page. Called once per action id (a retry replays the stamp the first one got).
 */
export function answerForPress(store: InboxStore, page: InboxMessage, action: ArtifactAction, sentFrom?: unknown): ArtifactAnswered {
  const answers = action.answers;
  if (!answers) return missed("empty_answer");
  const key = `page-${action.id}`;
  const send = (messageId: string, input: Record<string, unknown>) =>
    store.sendReply(messageId, { questions: [], idempotency_key: key, ...(sentFrom ? { sent_from: sentFrom as never } : {}), ...input }).reply.id;

  if ("question" in answers) {
    const hit = named(store, page, answers.question, "question");
    if (!hit) return missed("unknown_question");
    const { q, prompt } = hit;
    if (prompt) return missed("not_allowed");
    if (!waits(q)) return missed("already_answered");
    const picks = (Array.isArray(answers.pick) ? answers.pick : [answers.pick]).map((p) => p.trim()).filter((p) => p !== "");
    if (picks.length === 0) return missed("empty_answer");
    if (q.kind !== "multi" && picks.length > 1) return missed("one_choice_only");
    // A text question takes the pick as its words; a choice question one of its choices, by its label.
    if (q.kind !== "text" && picks.some((p) => !q.choices.some((c) => c.label === p))) return missed("unknown_choice");
    const answer = {
      v: 1,
      key: q.key,
      kind: q.kind,
      prompt: capQuestionPrompt(q.prompt),
      selected: q.kind === "text" ? [] : [...new Set(picks)],
      ...(q.kind === "text" ? { text: picks[0] } : {}),
      ...(answers.note?.trim() ? { note: answers.note.trim() } : {}),
    };
    try {
      return { message: send(q.message_id, { questions: [{ key: q.key, revision: q.revision, answer }] }), type: "question.answered" };
    } catch (error) {
      return missed(missOf(error, "unknown_choice"));
    }
  }

  if ("approve" in answers) {
    const name = answers.approve.replace(/^file:/, "");
    const facts = store.approvalFacts(page.thread_id);
    const fact = [...facts].reverse().find((f) => f.attachment_id === name || f.name === name || f.path === name || f.path.endsWith(`/${name}`));
    if (!fact) {
      const attached = threadAsks(store, page).some(({ message }) => (message.attachments ?? []).some((a) => a.id === name || a.name === name || a.path === name || a.path.endsWith(`/${name}`)));
      return missed(attached ? "not_approvable" : "unknown_file");
    }
    if (fact.newer) return missed("file_changed");
    if (!inboxApprovalWaits(fact) || !store.approvalOpen(fact)) return missed("already_approved");
    const file = store.message(fact.message_id)?.attachments?.find((a) => a.id === fact.attachment_id);
    if (!file?.sent_sha256) return missed("file_changed");
    try {
      const reply = send(fact.message_id, {
        words: inboxAttachmentVerdictWords("approved", fact.name, 0),
        attachment_verdict: { attachment_id: fact.attachment_id, sha256: file.sent_sha256, verdict: "approved" },
      });
      return { message: reply, type: "file.approved" };
    } catch (error) {
      return missed(missOf(error, "already_approved"));
    }
  }

  const hit = named(store, page, answers.item, "action");
  if (!hit) return missed("unknown_item");
  const { q } = hit;
  if (!waits(q)) return missed("already_marked");
  if (answers.result === "cant" && !answers.note?.trim()) return missed("empty_answer");
  // The card's Done or Can't do it, put in the draft, then sent with this Send alone; a refused Send takes it out again.
  try {
    store.markAction(q.message_id, q.key, { outcome: answers.result, note: answers.note, staged: true });
  } catch (error) {
    return missed(missOf(error, "already_marked"));
  }
  try {
    return { message: send(q.message_id, { actions: [{ key: q.key }] }), type: "item.marked" };
  } catch (error) {
    try {
      store.markAction(q.message_id, q.key, { outcome: null, staged: true });
    } catch {
      // Already out of the draft.
    }
    return missed(missOf(error, "already_marked"));
  }
}
