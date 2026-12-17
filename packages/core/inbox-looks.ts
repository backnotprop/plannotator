/**
 * Review (docs/agent-guides/inbox-review.md): what an agent made that the person looks at. A look is an agent's message
 * that shows what the person gets. Looks of one thing (`name`, in one thread) are versions of one item: the newest is
 * the item, the ones before it are its history. The state is read from the thread, so it is the same on every computer.
 *
 * Open questions are not here: they stay decisions (`InboxDecision`, `GET /api/inbox/decisions?queue=1`), and Review
 * shows both. Pure, for the server, the window and the tests.
 */
import type { InboxProjectRepo } from "./inbox-types";
import type { InboxThreadPullState } from "./inbox-thread-pulls";

/**
 * The agent's word on a message that shows what the person gets (send_message's `look`):
 * `new`: the person did not pick this look first; `picked`: it came out as they picked; `different`: they picked, and it
 * came out another way; `redone`: they did not like the one before (said here, or through a coordinator), and this is it again.
 */
export const INBOX_LOOK_WORDS = ["new", "picked", "different", "redone"] as const;
export type InboxLookWord = (typeof INBOX_LOOK_WORDS)[number];

/** Stored on the agent's message (`InboxMessage.look`). */
export interface InboxLookMark {
  word: InboxLookWord;
  /** What changed, in a few words, as the person would say it. The same name is a new version of the same item. Null: the thread's one item. */
  name: string | null;
}

/** Stored on the agent's message (`InboxMessage.looked`): the person said it looks good. Their words are an ordinary reply. */
export interface InboxLooked {
  at: string;
  /** It was not merged yet, so the agent is told to merge it once the Undo window passed. Absent: nothing is sent. */
  ship?: true;
  /** The note that told the agent; null until the Undo window passed. Only with `ship`. */
  note_id?: string | null;
}

/** Stored on the agent's message (`InboxMessage.look_seen`): this version was on the person's screen. Nothing is sent, and no yes is meant by it. */
export interface InboxLookSeen {
  at: string;
}

/**
 * `waiting`: a new version of something the person sent back (`redone`, or their words on the one before); shown one at a time, and counted.
 * `finished`: on the wall; holds nothing up.
 * `picked`: came out as they picked: folded at the end, never counted.
 * `good`: they said it looks good. `sent_back`: their words went to the agent, and no newer version came yet.
 */
export const INBOX_LOOK_STATES = ["waiting", "finished", "picked", "sent_back", "good"] as const;
export type InboxLookState = (typeof INBOX_LOOK_STATES)[number];
export const isInboxLookState = (value: unknown): value is InboxLookState => (INBOX_LOOK_STATES as readonly unknown[]).includes(value);

/** One picture, film or page of a look, in the order the agent showed them. Bytes: the attachment routes, by `attachment_id`. */
export interface InboxLookView {
  attachment_id: string;
  /** The bytes: the same picture sent again elsewhere (a coordinator's chat) opens this item. */
  sent_sha256: string;
  kind: "image" | "video" | "html";
  /** What the agent called it (a picture's alt text), else the file's name. */
  label: string;
  /** Read from the label or the file's name: the one before the change, or after it. */
  side: "before" | "after" | null;
  width: number | null;
  height: number | null;
}

/** A pull request of the item's thread, with where it stands (the release it went out in: `GET threads/:id/pulls?releases=1`). */
export interface InboxLookPull {
  ref: string;
  url: string;
  state: InboxThreadPullState;
}

/** A coordinator's choice about one item: on the person's Review list (`show`), or left out on purpose (`skip`). */
export const INBOX_LOOK_CHOICES = ["show", "skip"] as const;
export type InboxLookChoice = (typeof INBOX_LOOK_CHOICES)[number];

/**
 * Kept on the coordinator's record. It belongs to the item that has the version it was said about, else to the one that
 * took that version's place (reviewHomes). A newer version of a listed item is listed, and new to the person again; one
 * left out is left out in that version only.
 */
export interface InboxLookListed {
  /** `InboxLookItem.key` when it was said: it names the thread. Which item it is about goes by `version`. */
  item: string;
  /** The version it was said about (`InboxLookItem.id`). */
  version: string;
  choice: InboxLookChoice;
  /** One line: why it is worth the person's eyes, or why it is not. */
  why: string;
  at: string;
  /** With `show`: it is not merged until the person says so. Seeing it does not settle it; Looks good ("Ship it") does. */
  holds?: true;
}

export interface InboxLookItem {
  /** The newest version's message id. Every act names it, so an act on a version that was replaced is refused (`look_replaced`). */
  id: string;
  /** The same for every version of the item: a window keeps its place by it. */
  key: string;
  state: InboxLookState;
  /** Null: the agent sent it without the word, and the Inbox took it from its before and after pictures. */
  word: InboxLookWord | null;
  /** The look's name, else the goal's, else the thread's. */
  title: string;
  at: string;
  /** The person's own words this came from: what they sent back last, else the goal's message, else the thread's first. */
  asked: { text: string; at: string; message_id: string; thread_id: string; sent_back: boolean } | null;
  /** With `sent_back`: what the person wrote on this version. */
  said?: string;
  /** The agent's first sentence beside the pictures. */
  line: string | null;
  views: InboxLookView[];
  /** Earlier versions, newest first, with what the person wrote on each. */
  earlier: { id: string; at: string; views: InboxLookView[]; said: string | null }[];
  pulls: InboxLookPull[];
  /** "Looks good" tells the agent to merge (an open pull request): the button reads "Ship it". */
  ships: boolean;
  goal: { coordinator: string; key: string; name: string } | null;
  /** What its coordinator chose. Null: nobody chose, so Review does not count it. */
  list: { coordinator: string; choice: InboxLookChoice; why: string; at: string; holds?: true } | null;
  thread: { id: string; subject: string | null; thread_name: string | null; project: { id: string; name: string; repo?: InboxProjectRepo | null } };
  agent: { host: string | null; name: string | null; session: string | null };
  /**
   * When the person first had this version on their screen, or wrote about it, or said it looks good. Null: not yet; a
   * newer version starts at null again. Absent: an older linked computer, which keeps no such mark.
   */
  seen_at?: string | null;
  /** With `good`: when, and until when Undo takes it back. */
  looked: { at: string; undo_until: string | null } | null;
  /** The linked computer it lives on; absent for this one's. */
  machine?: string;
}

/**
 * `GET /api/inbox/looks?coordinator=<id>&machines=1`: `waiting` first (oldest first), then `finished` and the rest
 * (newest first). Without `state=`, `good` ones are left out. `away`: linked computers that did not answer this time.
 *
 * `POST /api/inbox/messages/:id/look` `{ good: true | false }`: Looks good, or its Undo. Answers `{ look }`, the stored mark or null.
 * `POST /api/inbox/looks` `{ good: string[] }`: "All look good", in one write per computer. Answers `{ done, skipped }`.
 * Both are sent to a linked computer's item as every act on its messages is.
 * `POST /api/inbox/messages/:id/look-seen` `{ seen: true | false }`: that version was on their screen, or Undo. Answers
 * `{ seen_at }`. It is about that message only: a late one never marks the version that replaced it.
 * `POST /api/inbox/looks` `{ seen: string[] }`: "Mark all as seen", in one write per computer. Answers `{ done, skipped }`.
 * "Not like this": the thread's own reply route with `reply_to` the item's id. Nothing new.
 */
export interface InboxLooksWire {
  serverSession: string;
  cursor: number;
  items: InboxLookItem[];
  away: string[];
}

export function isInboxLookWord(value: unknown): value is InboxLookWord {
  return INBOX_LOOK_WORDS.some((word) => word === value);
}

export const INBOX_LOOK_NAME_MAX = 80;

/** An agent's `look` and `look_name` as kept, or why they are refused. A name alone is a mistake worth saying; null: neither. */
export function readInboxLook(word: unknown, name: unknown): { ok: true; mark: InboxLookMark | null } | { ok: false; field: "look" | "look_name"; reason: string } {
  const given = typeof name === "string" ? name.replace(/\s+/g, " ").trim() : "";
  if (word === undefined || word === null) return given ? { ok: false, field: "look_name", reason: "goes with `look`." } : { ok: true, mark: null };
  if (!isInboxLookWord(word)) return { ok: false, field: "look", reason: `one of ${INBOX_LOOK_WORDS.join(", ")}.` };
  if (given.length > INBOX_LOOK_NAME_MAX) return { ok: false, field: "look_name", reason: `at most ${INBOX_LOOK_NAME_MAX} characters.` };
  return { ok: true, mark: { word, name: given || null } };
}

const BEFORE = new Set(["before", "today"]);
const AFTER = new Set(["after", "now"]);

/** Which side of the change a picture's words say it is; null when they say neither, or both ("Before and after"). */
export function inboxLookSides(words: string): { before: boolean; after: boolean } {
  const tokens = words.toLowerCase().split(/[^a-z]+/);
  return { before: tokens.some((t) => BEFORE.has(t)), after: tokens.some((t) => AFTER.has(t)) };
}

/** One message of a thread, as much as its looks need (the store builds it). */
export interface InboxLookMessage {
  id: string;
  at: string;
  by: "agent" | "person";
  /** An agent's: what it shows, a question's choices left out. */
  views: InboxLookView[];
  mark: InboxLookMark | null;
  looked: InboxLooked | null;
  /** When it was on the person's screen. */
  seen: string | null;
  /** When the person put 👍 on it: the same as Looks good. */
  acked: string | null;
  /** A person's: the message their words answer, and the words ("" when they only marked the picture; null: neither). The Inbox's own notes and a coordinator's are not the person's. */
  answers: string | null;
  words: string | null;
}

export interface InboxLookVersions {
  /** `<thread id>/<name>`, the name without case; nothing after the slash for the thread's one item. */
  key: string;
  state: InboxLookState;
  newest: InboxLookMessage;
  /** Newest first, with the person's words on each. */
  earlier: { message: InboxLookMessage; said: string | null }[];
  /** When the person first saw the newest: on their screen, or by what they did with it. */
  seenAt: string | null;
  /** Their words on the version before the newest, and when. */
  sentBack: { text: string; at: string; message_id: string } | null;
  /** Their words on the newest, while they stand. */
  said: string | null;
}

/** A picture's side: by what the agent called it, else by its file's name (`before.png` under a "Before" heading). */
export function inboxLookSide(label: string, file: string): InboxLookView["side"] {
  const said = inboxLookSides(label);
  const sides = said.before || said.after ? said : inboxLookSides(file);
  return sides.before === sides.after ? null : sides.before ? "before" : "after";
}

/** A message nobody marked that still shows a change: a picture of it before and one of it after (or one of both). */
export function inboxLookUnmarked(views: readonly InboxLookView[]): boolean {
  return (
    (views.some((v) => v.side === "before") && views.some((v) => v.side === "after")) ||
    views.some((v) => { const s = inboxLookSides(v.label); return s.before && s.after; })
  );
}

/**
 * A thread's items, from its messages in order. A marked message starts an item or is its next version (same name; a
 * `redone` under a name not seen yet is the next version of what the person last sent back, else of the only one). One
 * nobody marked counts when it shows a before and an after, or `merged` says the thread's work is done and it is the
 * last with pictures; a marked one after it takes its place, so a draft never stands beside the real thing.
 */
export function inboxLooksOf(threadId: string, messages: readonly InboxLookMessage[], merged: boolean): InboxLookVersions[] {
  const shows = messages.filter((m) => m.by === "agent" && m.views.length > 0);
  const lastMarked = shows.reduce((last, m, i) => (m.mark ? i : last), -1);
  const lastShown = merged && lastMarked < 0 ? shows.at(-1) : undefined;
  const groups = new Map<string, InboxLookMessage[]>();
  // The person's newest words on each message. Read in order, so a redo is matched with what was said before it only.
  const said = new Map<string, InboxLookMessage>();
  // A redo's own name, once it joined an item under another one.
  const names = new Map<string, string>();
  for (const m of messages) {
    if (m.by === "person") {
      if (m.answers && m.words !== null) said.set(m.answers, m);
      continue;
    }
    const i = shows.indexOf(m);
    if (i < 0 || (!m.mark && (i < lastMarked || (m !== lastShown && !inboxLookUnmarked(m.views))))) continue;
    const named = `${threadId}/${m.mark?.name?.toLowerCase() ?? ""}`;
    let key = names.get(named) ?? named;
    if (m.mark?.word === "redone" && !groups.has(key)) {
      const backAt = (versions: InboxLookMessage[]) => said.get(versions.at(-1)!.id)?.at ?? "";
      const back = [...groups].filter(([, versions]) => backAt(versions)).sort((a, b) => backAt(a[1]).localeCompare(backAt(b[1]))).at(-1);
      const joins = back ?? (groups.size === 1 ? [...groups][0] : undefined);
      if (joins) names.set(named, (key = joins[0]));
    }
    const group = groups.get(key);
    if (group) group.push(m);
    else groups.set(key, [m]);
  }
  return [...groups].map(([key, versions]) => {
    const newest = versions.at(-1)!;
    const before = versions.at(-2);
    const back = before && said.get(before.id);
    const word = newest.mark?.word ?? null;
    // The later of the two stands: words after Looks good take it back.
    const good = [newest.looked?.at, newest.acked].reduce<string>((last, at) => (at && at > last ? at : last), "");
    const words = said.get(newest.id);
    const state: InboxLookState = good && !(words && words.at > good) ? "good"
      : words ? "sent_back"
      : word === "redone" || back ? "waiting"
      : word === "picked" ? "picked"
      : "finished";
    return {
      key,
      state,
      newest,
      seenAt: [newest.seen, words?.at, good].reduce<string | null>((first, at) => (at && (!first || at < first) ? at : first), null),
      earlier: versions.slice(0, -1).reverse().map((message) => ({ message, said: said.get(message.id)?.words ?? null })),
      sentBack: back ? { text: back.words!, at: back.at, message_id: back.id } : null,
      said: state === "sent_back" ? words!.words : null,
    };
  });
}

/** What the agent is told when the person says an unmerged look is good. */
export const INBOX_LOOK_SHIP_WORDS = "Looks good. Merge it.";

const merged = (item: InboxLookItem): boolean => item.pulls.some((p) => p.state === "merged") && item.pulls.every((p) => p.state === "merged" || p.state === "closed");

/**
 * Merged, and the person never saw it, did not pick it, and nobody chose about it: it would go out without them knowing.
 * One on an older linked computer, which cannot say whether it was seen, is named too.
 */
export const lookUnchosen = (item: InboxLookItem): boolean => !item.list && !item.seen_at && item.state !== "picked" && item.state !== "good" && merged(item);
