/**
 * This computer's part of the approval record (core inbox-approvals.ts), read from the threads the store holds.
 * Nothing is written here.
 */
import type { InboxApproval, InboxApprovalHow, InboxApprovalLinks } from "@plannotator/core/inbox-approvals";
import { replyWords } from "@plannotator/core/inbox-folding";
import { inboxThreadPullText, type InboxMessage, type InboxQuestion } from "@plannotator/core/inbox-types";
import { lookViews, threadLooks } from "./looks";
import type { InboxStore } from "./store";

type Picture = InboxApproval["pictures"][number];

/** The pictures a card shows: a choice's, a Before or After in its words, what `Shows:` names. */
function cardPictures(message: InboxMessage, question: InboxQuestion): Picture[] {
  const text = JSON.stringify(question);
  // The picture of the choice they took, first: that is what they said yes to.
  const taken = new Set(question.choices.flatMap((c) => (c.image && question.answer?.selected.includes(c.label) ? [c.image.src] : [])));
  return (message.inline_images ?? [])
    .flatMap((image) => (text.includes(JSON.stringify(image.ref).slice(1, -1)) ? [{ sha256: image.sent_sha256, label: image.name, id: image.id, ...(taken.has(image.ref) ? { chosen: true } : {}) }] : []))
    .sort((a, b) => Number(!!b.chosen) - Number(!!a.chosen));
}

function answerWords(question: InboxQuestion): { how: InboxApprovalHow; words: string } | null {
  if (question.answered_in_reply) return { how: "said", words: question.answered_in_reply.quote };
  const answer = question.answer;
  if (question.state !== "sent" || !answer || answer.skipped) return null;
  const words = [...answer.selected, answer.other, answer.text, answer.note].filter(Boolean).join(" · ");
  return words ? { how: answer.selected.length ? "picked" : "said", words } : null;
}

function threadApprovals(store: InboxStore, threadId: string): InboxApproval[] {
  const root = store.message(threadId);
  const project = root && store.project(root.project_id);
  if (!root || !project) return [];
  const thread = { id: threadId, name: root.thread_name ?? store.threadSubject(threadId) ?? "" };
  const pulls = store.threadPulls(threadId).map(inboxThreadPullText);
  const out: InboxApproval[] = [];
  const add = (message: InboxMessage, key: string, entry: Pick<InboxApproval, "subject" | "how" | "at" | "title" | "words" | "pictures"> & { relayed?: boolean }) => {
    const links: InboxApprovalLinks = message.approvals?.[key] ?? {};
    out.push({
      id: key ? `${message.id}/${key}` : message.id,
      relayed: false,
      ...entry,
      pulls: [...new Set([...pulls, ...(links.pulls ?? [])])],
      commits: links.commits ?? [],
      screens: links.screens ?? [],
      replaces: links.replaces ?? [],
      replaced_by: null,
      out: links.out ?? null,
      thread,
      project: { id: project.id, name: project.name },
    });
  };

  // Review: each version they said is good, and the one they sent back.
  for (const look of threadLooks(store, threadId)) {
    const title = look.newest.mark?.name ?? thread.name;
    for (const version of [look.newest, ...look.earlier.map((e) => e.message)]) {
      const message = store.message(version.id);
      if (!message) continue;
      const pictures = version.views.map((v) => ({ sha256: v.sent_sha256, label: v.label }));
      const sentBack = version === look.newest && look.state === "sent_back";
      const good = message.looked?.at ?? version.acked;
      if (sentBack) add(message, "", { subject: look.key, how: "sent_back", at: version.at, title, words: (look as { said?: string | null }).said ?? null, pictures });
      else if (good) add(message, "", { subject: look.key, how: "looks_good", at: good, title, words: null, pictures });
    }
  }

  for (const id of store.threadMessageIds(threadId)) {
    const message = store.message(id)!;
    if (message.taken_back_at) continue;
    if (message.author.kind === "agent") {
      for (const question of store.questionsOf(id)) {
        if (question.kind === "action") continue;
        const said = answerWords(question);
        const pictures = said ? cardPictures(message, question) : [];
        if (!said || pictures.length === 0) continue;
        const reply = store.message(question.answered_in_reply?.reply_id ?? question.sent_reply_id ?? "");
        add(message, question.key, { subject: `${id}/${question.key}`, how: said.how, at: reply?.created_at ?? message.created_at, title: question.prompt, words: said.words, pictures });
      }
    }
    // A yes given outside a card: added by `approvals add`.
    const told = message.approvals?.[""]?.told;
    if (told) {
      const mine = message.author.kind === "person";
      add(message, "", { subject: id, how: "told", at: told.at, title: thread.name, words: told.quote ?? (mine ? (message.own_words ?? replyWords(message.body)).trim() : null), pictures: lookViews(store, message).map((v) => ({ sha256: v.sent_sha256, label: v.label })), relayed: !mine });
    }
  }
  return out;
}

/** Every entry of this computer's threads, unsettled: the caller joins computers, then settles. A side thread is left out. */
export function ownApprovals(store: InboxStore): InboxApproval[] {
  return store.threadIds().flatMap((id) => (store.ghostParentOf(id) ? [] : threadApprovals(store, id)));
}
