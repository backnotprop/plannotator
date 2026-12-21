/**
 * Review's items on this computer (core inbox-looks.ts; docs/agent-guides/inbox-review.md), read from the threads the
 * store holds. Nothing is written here: the mark is on the agent's message, the person's words are ordinary replies.
 */
import { withoutInboxActionsSection } from "@plannotator/core/inbox-actions";
import { replyWords } from "@plannotator/core/inbox-folding";
import { isInboxPersonSend } from "@plannotator/core/inbox-last-sent";
import { inboxLookSide, inboxLooksOf, inboxLookUnmarked, type InboxLookItem, type InboxLookMessage, type InboxLookVersions, type InboxLookView } from "@plannotator/core/inbox-looks";
import type { InboxAttachment } from "@plannotator/core/inbox-attachments";
import { inboxThreadPullText, type InboxMessage, isAgentAuthor, isPersonAuthor } from "@plannotator/core/inbox-types";
import { inboxDecisionExcerpt } from "./decisions";
import type { InboxStore } from "./store";

const IMAGE = /!\[([^\]]*)\]\(\s*<?([^)>\s]+(?: [^)>"']+)*)>?(?:\s+["'][^)]*)?\s*\)/g;

/** What an agent's message shows the person: its pictures and films in place, then its attached ones and pages. */
export function lookViews(store: InboxStore, message: InboxMessage): InboxLookView[] {
  const inline = message.inline_images ?? [];
  const files = message.attachments ?? [];
  if (inline.length + files.length === 0) return [];
  // A question's pictures (its choices, its Before and After) are the question's: it is asked, not shown.
  const asked = new Set<string>();
  JSON.stringify(store.questionsOf(message.id), (key, value) => {
    if (typeof value !== "string") return value;
    if (key === "src") asked.add(value);
    for (const [, , ref] of value.matchAll(IMAGE)) asked.add(ref!);
    return value;
  });
  const alt = altsOf(message.body);
  const seen = new Set<string>();
  const out: InboxLookView[] = [];
  for (const file of [...inline, ...files] as (InboxAttachment & { ref?: string })[]) {
    const ref = file.ref ?? null;
    if (!shown(file) || (ref !== null && asked.has(ref)) || seen.has(file.sent_sha256)) continue;
    seen.add(file.sent_sha256);
    out.push(viewOf(file, alt));
  }
  return out;
}

type Shown = InboxAttachment & { kind: "image" | "video" | "html"; ref?: string };
const shown = (file: InboxAttachment): file is Shown => file.kind === "image" || file.kind === "video" || file.kind === "html";

function altsOf(body: string): Map<string, string> {
  const alt = new Map<string, string>();
  for (const [, words, ref] of body.matchAll(IMAGE)) if (words!.trim() && !alt.has(ref!)) alt.set(ref!, words!.trim());
  return alt;
}

function viewOf(file: Shown, alt: ReadonlyMap<string, string>): InboxLookView {
  const ref = file.ref ?? null;
  const label = (ref !== null && alt.get(ref)) || file.name;
  return { attachment_id: file.id, sent_sha256: file.sent_sha256, kind: file.kind, label, side: inboxLookSide(label, file.name), width: file.width ?? null, height: file.height ?? null };
}

/**
 * From an agent's message alone, never its questions: `shows`, it has a picture, film or page to show; `counts`, it may
 * be an item without the thread's merge (marked, or a before and an after). Its question's pictures and repeats are
 * counted too, so neither is ever false where `lookViews` would make it true.
 */
export function lookMarksOf(message: InboxMessage): { shows: boolean; counts: boolean } {
  if (message.author.kind !== "agent") return NOT_SHOWN;
  const files = [...(message.inline_images ?? []), ...(message.attachments ?? [])].filter(shown);
  if (files.length === 0) return NOT_SHOWN;
  if (message.look) return COUNTS;
  const alt = altsOf(message.body);
  return { shows: true, counts: inboxLookUnmarked(files.map((file) => viewOf(file, alt))) };
}
const NOT_SHOWN = { shows: false, counts: false };
const COUNTS = { shows: true, counts: true };

/** What they wrote, else their comments on the pictures; "" when they only sent a file; null when the reply carries neither (an answer with its files, action items). */
function personWords(store: InboxStore, message: InboxMessage, marked: () => ReadonlySet<string>): string | null {
  const words = (message.own_words ?? replyWords(withoutInboxActionsSection(message.body))).trim();
  if (words) return words;
  if (marked().has(message.id)) return store.sentCommentWords(message.thread_id, message.id).join("\n");
  const answers = () => store.threadMessageIds(message.thread_id).some((id) => store.questionsOf(id).some((q) => q.sent_reply_id === message.id));
  return message.attachments?.length && !answers() ? "" : null;
}

interface Read {
  version: string;
  merged: boolean;
  looks: InboxLookVersions[];
}
const kept = new WeakMap<InboxStore, Map<string, Read>>();

/** A thread's items, read again only once the thread or its pull requests' end changed: a list of a thousand threads stays cheap. */
export function threadLooks(store: InboxStore, threadId: string): InboxLookVersions[] {
  const pulls = store.threadPulls(threadId);
  const merged = pulls.length > 0 && pulls.every((p) => p.state === "merged" || p.state === "closed") && pulls.some((p) => p.state === "merged");
  if (!store.threadMayHoldLooks(threadId, merged)) return [];
  let reads = kept.get(store);
  if (!reads) kept.set(store, (reads = new Map()));
  const version = store.threadVersion(threadId);
  const last = reads.get(threadId);
  if (last && last.version === version && last.merged === merged) return last.looks;
  const messages = store.threadMessageIds(threadId).flatMap((id) => store.message(id) ?? []);
  let looks: InboxLookVersions[] = [];
  if (messages.some((m) => m.author.kind === "agent" && (m.inline_images?.length || m.attachments?.length))) {
    let replies: ReadonlySet<string> | undefined;
    const marked = () => (replies ??= store.repliesWithComments(threadId));
    looks = inboxLooksOf(threadId, messages.flatMap((m): InboxLookMessage[] => {
      if (m.taken_back_at) return [];
      const base = { id: m.id, at: m.created_at, views: [], mark: null, looked: null, seen: null, acked: null, answers: null, words: null };
      if (m.author.kind === "agent") return [{ ...base, by: "agent", views: lookViews(store, m), mark: m.look ?? null, looked: m.looked ?? null, seen: m.look_seen?.at ?? null, acked: m.ack && !m.ack.reaction ? m.ack.at : null }];
      if (!isInboxPersonSend(m) || m.coordinator_note || isLookShipNote(m)) return [];
      return [{ ...base, by: "person", answers: m.reply_to, words: personWords(store, m, marked) }];
    }), merged);
  }
  reads.set(threadId, { version, merged, looks });
  return looks;
}

const LOOK_SHIP_KEY = "look:";
/** The key of the reply that tells an agent to merge a look: written once per Looks good, and never read as the person's words on it. */
export const lookShipKey = (messageId: string, at: string): string => `${LOOK_SHIP_KEY}${messageId}:${at}`;

/** That reply, in a thread. */
export const isLookShipNote = (message: Pick<InboxMessage, "idempotency_key">): boolean => !!message.idempotency_key?.startsWith(LOOK_SHIP_KEY);

/** Whether "Looks good" on the thread still has something to merge. A pull request nobody read yet counts: better one needless word to its agent than none. */
export function lookShips(store: InboxStore, threadId: string): boolean {
  return store.message(threadId)?.resolved_at === null && store.threadPulls(threadId).some((p) => p.state !== "merged" && p.state !== "closed");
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
    for (const { key, state, newest, earlier, seenAt, sentBack, said } of looks) {
      const message = store.message(newest.id)!;
      if (!isAgentAuthor(message.author)) continue;
      const { host, name, session } = message.author;
      out.push({
        id: newest.id, key, state,
        word: newest.mark?.word ?? null,
        title: newest.mark?.name ?? root.thread_name ?? subject ?? "",
        at: newest.at,
        asked: sentBack ? { ...sentBack, thread_id: threadId, sent_back: true } : first ? { text: first, at: root.created_at, message_id: root.id, thread_id: threadId, sent_back: false } : null,
        ...(said ? { said } : {}),
        line: inboxDecisionExcerpt(message.body),
        views: newest.views,
        earlier: earlier.map(({ message: m, said }) => ({ id: m.id, at: m.at, views: m.views, said })),
        pulls, ships,
        goal: null,
        list: null,
        thread: { id: threadId, subject, thread_name: root.thread_name ?? null, project: { id: project.id, name: project.name } },
        agent: { host, name, session },
        seen_at: seenAt,
        looked: newest.looked ? { at: newest.looked.at, undo_until: newest.looked.ship && newest.looked.note_id ? null : new Date(Date.parse(newest.looked.at) + undoMs).toISOString() } : null,
      });
    }
  }
  return out;
}

/**
 * What becomes of a Looks good with something to merge, once its Undo window passed. `tell`: its agent merges. `keep`:
 * it stays good and nothing is said, since the person sent another thing in this thread back and one merge takes both.
 * `drop`: a newer version came, or they wrote after it, on this or to the thread; their words are what counts.
 */
export function lookShipFate(store: InboxStore, message: InboxMessage): "tell" | "keep" | "drop" {
  const looks = threadLooks(store, message.thread_id);
  if (looks.find((l) => l.newest.id === message.id)?.state !== "good") return "drop";
  const shown = new Set(looks.flatMap((l) => [l.newest.id, ...l.earlier.map((e) => e.message.id)]));
  const marked = () => store.repliesWithComments(message.thread_id);
  const wrote = store.threadMessageIds(message.thread_id).some((id) => {
    const m = store.message(id)!;
    return isPersonAuthor(m.author) && m.created_at > message.looked!.at && !m.taken_back_at && !m.coordinator_note && !isLookShipNote(m) && isInboxPersonSend(m) && !shown.has(m.reply_to ?? "") && !!personWords(store, m, marked);
  });
  return wrote ? "drop" : looks.some((l) => l.state === "sent_back") ? "keep" : "tell";
}

/** The word to merge that its agent has and has not answered yet: said once, however many of the thread's looks are good. */
export function lookShipStanding(store: InboxStore, threadId: string): string | null {
  for (const id of [...store.threadMessageIds(threadId)].reverse()) {
    const m = store.message(id)!;
    if (m.author.kind === "agent") return null;
    if (isLookShipNote(m) && !m.taken_back_at) return m.id;
  }
  return null;
}
