/**
 * Review's items on this computer (core inbox-looks.ts; docs/agent-guides/inbox-review.md), read from the threads the
 * store holds. Nothing is written here: the mark is on the agent's message, the person's words are ordinary replies.
 */
import { withoutInboxActionsSection } from "@plannotator/core/inbox-actions";
import { replyWords } from "@plannotator/core/inbox-folding";
import { isInboxPersonSend } from "@plannotator/core/inbox-last-sent";
import { inboxLookSides, inboxLooksOf, type InboxLookItem, type InboxLookMessage, type InboxLookVersions, type InboxLookView } from "@plannotator/core/inbox-looks";
import type { InboxAttachment } from "@plannotator/core/inbox-attachments";
import { inboxThreadPullText, type InboxMessage } from "@plannotator/core/inbox-types";
import { inboxDecisionExcerpt } from "./decisions";
import type { InboxStore } from "./store";

const IMAGE = /!\[([^\]]*)\]\(\s*<?([^)>\s]+(?: [^)>"']+)*)>?(?:\s+["'][^)]*)?\s*\)/g;

/** What an agent's message shows the person: its pictures and films in place, then its attached ones and pages. */
export function lookViews(store: InboxStore, message: InboxMessage): InboxLookView[] {
  const inline = message.inline_images ?? [];
  const files = message.attachments ?? [];
  if (inline.length + files.length === 0) return [];
  const choices = new Set(store.questionsOf(message.id).flatMap((q) => q.choices.flatMap((c) => (c.image ? [c.image.src] : []))));
  const alt = new Map<string, string>();
  for (const [, words, ref] of message.body.matchAll(IMAGE)) if (words!.trim() && !alt.has(ref!)) alt.set(ref!, words!.trim());
  const seen = new Set<string>();
  const out: InboxLookView[] = [];
  for (const file of [...inline, ...files] as (InboxAttachment & { ref?: string })[]) {
    const ref = file.ref ?? null;
    if ((file.kind !== "image" && file.kind !== "video" && file.kind !== "html") || (ref !== null && choices.has(ref)) || seen.has(file.sent_sha256)) continue;
    seen.add(file.sent_sha256);
    const label = (ref !== null && alt.get(ref)) || file.name;
    const sides = inboxLookSides(label);
    out.push({ attachment_id: file.id, sent_sha256: file.sent_sha256, kind: file.kind, label, side: sides.before === sides.after ? null : sides.before ? "before" : "after", width: file.width ?? null, height: file.height ?? null });
  }
  return out;
}

function personWords(message: InboxMessage, answered: ReadonlySet<string>): string | null {
  const words = (message.own_words ?? replyWords(withoutInboxActionsSection(message.body))).trim();
  // Marks on the picture with no words are still an answer to it; a question answered beside it is not.
  return words || (answered.has(message.id) ? null : "");
}

interface Read {
  version: string;
  merged: boolean;
  looks: InboxLookVersions[];
}
const kept = new WeakMap<InboxStore, Map<string, Read>>();

/** A thread's items, read again only once the thread or its pull requests' end changed: a list of a thousand threads stays cheap. */
export function threadLooks(store: InboxStore, threadId: string): InboxLookVersions[] {
  let reads = kept.get(store);
  if (!reads) kept.set(store, (reads = new Map()));
  const version = store.threadVersion(threadId);
  const pulls = store.threadPulls(threadId);
  const merged = pulls.length > 0 && pulls.every((p) => p.state === "merged" || p.state === "closed") && pulls.some((p) => p.state === "merged");
  const last = reads.get(threadId);
  if (last && last.version === version && last.merged === merged) return last.looks;
  const messages = store.threadMessageIds(threadId).flatMap((id) => store.message(id) ?? []);
  let looks: InboxLookVersions[] = [];
  if (messages.some((m) => m.author.kind === "agent" && (m.inline_images?.length || m.attachments?.length))) {
    const answered = new Set(messages.flatMap((m) => store.questionsOf(m.id).flatMap((q) => q.sent_reply_id ?? [])));
    looks = inboxLooksOf(threadId, messages.flatMap((m): InboxLookMessage[] => {
      if (m.taken_back_at) return [];
      const base = { id: m.id, at: m.created_at, views: [], mark: null, looked: null, acked: false, answers: null, words: null };
      if (m.author.kind === "agent") return [{ ...base, by: "agent", views: lookViews(store, m), mark: m.look ?? null, looked: m.looked ?? null, acked: !!m.ack && !m.ack.reaction }];
      if (!isInboxPersonSend(m) || m.coordinator_note || m.idempotency_key === lookShipKey(m.reply_to ?? "")) return [];
      return [{ ...base, by: "person", answers: m.reply_to, words: personWords(m, answered) }];
    }), merged);
  }
  reads.set(threadId, { version, merged, looks });
  return looks;
}

/** The key of the reply that tells an agent to merge a look: written once, and never read as the person's words on it. */
export const lookShipKey = (messageId: string): string => `look:${messageId}`;

/** Whether "Looks good" on the thread still has something to merge. */
export function lookShips(store: InboxStore, threadId: string): boolean {
  return store.message(threadId)?.resolved_at === null && store.threadPulls(threadId).some((p) => p.state === "open" || p.state === "draft");
}

/** This computer's items in these threads. `undoMs`: the Undo window. The goal is joined by the caller. */
export function ownLooks(store: InboxStore, threadIds: Iterable<string>, undoMs: number): InboxLookItem[] {
  const out: InboxLookItem[] = [];
  for (const threadId of threadIds) {
    const looks = threadLooks(store, threadId);
    const root = looks.length ? store.message(threadId) : null;
    const project = root && store.project(root.project_id);
    if (!root || !project) continue;
    const subject = store.threadSubject(threadId);
    const pulls = store.threadPulls(threadId).map((p) => ({ ref: inboxThreadPullText(p), url: p.url, state: p.state }));
    const ships = lookShips(store, threadId);
    // A coordinator's briefing is not the person's words: its goal brings those.
    const first = isInboxPersonSend(root) && !root.coordinator_note ? (root.own_words ?? replyWords(root.body)).trim() : "";
    for (const { key, state, newest, earlier, sentBack } of looks) {
      const message = store.message(newest.id)!;
      if (message.author.kind !== "agent") continue;
      const { host, name, session } = message.author;
      out.push({
        id: newest.id, key, state,
        word: newest.mark?.word ?? null,
        title: newest.mark?.name ?? root.thread_name ?? subject ?? "",
        at: newest.at,
        asked: sentBack ? { ...sentBack, thread_id: threadId, sent_back: true } : first ? { text: first, at: root.created_at, message_id: root.id, thread_id: threadId, sent_back: false } : null,
        line: inboxDecisionExcerpt(message.body),
        views: newest.views,
        earlier: earlier.map(({ message: m, said }) => ({ id: m.id, at: m.at, views: m.views, said })),
        pulls, ships,
        goal: null,
        thread: { id: threadId, subject, thread_name: root.thread_name ?? null, project: { id: project.id, name: project.name } },
        agent: { host, name, session },
        looked: newest.looked ? { at: newest.looked.at, undo_until: newest.looked.ship && newest.looked.note_id ? null : new Date(Date.parse(newest.looked.at) + undoMs).toISOString() } : null,
      });
    }
  }
  return out;
}
