/**
 * The thread's tick rail (parts/ThreadTickRail.tsx), its words and its sizes, without the DOM.
 *
 * One entry per message the person sent (a reply or a New message, never one of the Inbox's notes) and per agent
 * message that carries a question or an action item, and only for messages the thread draws as a message a jump
 * can land on (`drawn`, thread/drawnMessages.ts); nothing else. Each entry has its one card as data: what was said,
 * an agent's question or action item as a mark (kind and state; the card draws the Inbox's icons), muted words only
 * where the mark cannot say it, and what was carried as counts and file names (on an agent's card its message's, on
 * the person's the agent's next reply's). Words for every mark are built only for the screen reader's description.
 */
import { carriesSendSections, firstWords, replyWords, skillReactionText } from '@plannotator/core/inbox-folding';
import { inboxPlanDidWords } from '@plannotator/core/inbox-actions';
import { INBOX_PERMISSION_TERMINAL, inboxPermissionHandoffWords, inboxPermissionSession, isInboxPermissionSession } from '@plannotator/core/inbox-permission';
import { inboxLaunchedSession } from '@plannotator/core/inbox-run-line';
import { inboxLaunchInRex, isInboxNote, type InboxMessageWire, type InboxQuestion, isPersonAuthor } from '@plannotator/core/inbox-types';
import { actionCardState } from '../actions';
import { pickWords } from '../components/ReplacedQuestion';
import { TICK_REST } from './tickBand';

/**
 * An agent entry's kind and state, drawn as the Inbox's own marks in front of its first line (the owner, on the
 * card's words: "for the agent messages you would show like the question / action item icons and only use words
 * when absolutely necessary"): `open` in the waiting colour, `done` an action item's ticked box, `settled` muted.
 */
export type TickMark = { kind: 'question' | 'action'; state: 'open' | 'done' | 'settled' };

/** What a message carried, as data: the card draws the counts as the row badges' marks, then the files' names. */
export interface Carried {
  files: string[];
  questions: number;
  actions: number;
}

export interface TickEntry {
  /** The message the tick jumps to. */
  id: string;
  /** The card's first line and the tick's name: what was said. */
  title: string;
  /** An agent's question or action item: its mark. Null on the person's own messages. */
  mark: TickMark | null;
  /**
   * Muted words a person reads, up to three lines, only where the mark cannot say it: how the agent's next reply
   * starts, which question a pick answered, a pick, or the one state word a muted mark leaves unclear.
   */
  sub: string | null;
  /** A screen reader's words for the mark's state ("Open question", "Action item, done"); null without a mark. */
  said: string | null;
  /** Only when the message carried something: its files, its questions, its action items. */
  carried: Carried | null;
}

/** One tick on the rail: one entry, or on a thread too long for the rail, neighbours merged (`entries`, in order). */
export interface Tick {
  entries: TickEntry[];
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Light Markdown off one line: pictures dropped, links kept as their words, bold, code and leading marks gone.
 * A record with no prompt (an old or partial one) reads as nothing; the rail must never take the thread down.
 */
function plainLine(line: string | undefined): string {
  return (line ?? '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/^\s*(?:#+|>|[-*+]\s+\[[ xX]\]|[-*+])\s*/, '')
    .trim();
}

/** The first line of a person's own words: the store's lines around them (`replyWords`), `:::` blocks, code and tables out. */
function firstLine(body: string): string {
  let fence: string | null = null;
  let inBlock = false;
  for (const raw of replyWords(body).split('\n')) {
    const line = raw.trim();
    if (fence !== null) { if (line.startsWith(fence)) fence = null; continue; }
    const open = /^(`{3,}|~{3,})/.exec(line);
    if (open) { fence = open[1]!; continue; }
    if (/^:::\S/.test(line)) { inBlock = true; continue; }
    if (inBlock) { if (line === ':::') inBlock = false; continue; }
    if (line.startsWith('|')) continue;
    const plain = plainLine(line);
    if (plain) return plain;
  }
  return '';
}

/** How much of the agent's next reply a person's card keeps: its three visible lines and a little more, cut at a word. */
const REPLY_CHARS = 180;

/**
 * What a message carried: its files, its questions, its action items. On an agent's own card its own kind counts
 * only past the first (the card is that one); on the person's card (`own` null) every one the reply carried counts.
 */
function carriedBy(message: InboxMessageWire | undefined, own: 'question' | 'action' | null = null): Carried | null {
  if (!message) return null;
  const files = (message.attachments ?? []).map((a) => a.name);
  const q = message.questions?.length ?? 0;
  const a = message.actions?.length ?? 0;
  const questions = q > (own === 'question' ? 1 : 0) ? q : 0;
  const actions = a > (own === 'action' ? 1 : 0) ? a : 0;
  return files.length > 0 || questions > 0 || actions > 0 ? { files, questions, actions } : null;
}

/** The carried line in words, for a screen reader: "2 questions · 1 action item · rollout-plan.md". */
export function carriedWords(c: Carried): string {
  const parts: string[] = [];
  if (c.questions > 0) parts.push(plural(c.questions, 'question'));
  if (c.actions > 0) parts.push(plural(c.actions, 'action item'));
  return [...parts, ...c.files].join(' · ');
}

/** A question's mark and the words a person still reads under it: the pick, or the one word its muted mark leaves unclear. */
function questionCard(q: InboxQuestion, handoff?: string): Pick<TickEntry, 'mark' | 'sub' | 'said'> {
  const words = handoff ?? questionWords(q);
  const open = isOpen(q);
  // Closed with nothing more to say: the muted mark alone says it.
  const sub = open || words === 'Closed' ? null : words;
  return { mark: { kind: 'question', state: open ? 'open' : 'settled' }, sub, said: open ? OPEN_QUESTION : `Question, ${lowerFirst(words)}` };
}

/** An open question's words for a screen reader, on its entry and on a merged tick that holds one. */
export const OPEN_QUESTION = 'Open question';

/** An action item's mark and the one word a person still reads where its mark cannot say it. */
function actionCard(action: InboxQuestion): Pick<TickEntry, 'mark' | 'sub' | 'said'> {
  const words = actionWords(action);
  if (words === 'Open') return { mark: { kind: 'action', state: 'open' }, sub: null, said: 'Open action item' };
  if (words === 'Done') return { mark: { kind: 'action', state: 'done' }, sub: null, said: 'Action item, done' };
  return { mark: { kind: 'action', state: 'settled' }, sub: words === 'Closed' ? null : words, said: `Action item, ${lowerFirst(words)}` };
}

const lowerFirst = (words: string) => words.charAt(0).toLowerCase() + words.slice(1);

/** Still waiting on the person: open, or picked and not sent yet. */
const isOpen = (q: InboxQuestion) => q.state === 'open' || q.state === 'picked';

/** A question's state in words (the rail's screen-reader text): open, or the pick. */
export function questionWords(q: InboxQuestion): string {
  if (isOpen(q)) return 'Open';
  if (q.state === 'superseded') return 'Replaced';
  if (q.state === 'answered_in_reply') return 'Answered in your reply';
  if (q.state === 'closed' && q.set_aside_at) return 'Set aside';
  if (q.answer?.skipped) return 'Skipped';
  if (q.answer) return `You picked: ${pickWords(q.answer)}`;
  return 'Closed';
}

/** An action item's state, in its row's own chip words (components/ActionChecklist.tsx). */
export function actionWords(action: InboxQuestion): string {
  const state = actionCardState(action);
  const outcome = state === 'pending' ? action.action_result?.outcome : null;
  if (state === 'done' || state === 'seen' || outcome === 'done') return 'Done';
  if (state === 'cant' || outcome === 'cant') return "Can't do it";
  if (state === 'skipped' || outcome === 'skip') return 'Skipped';
  if (state === 'set-aside') return 'Set aside';
  if (state === 'archived') return 'Closed';
  if (state === 'replaced') return 'Replaced';
  return 'Open';
}

const quoted = (prompts: string[]) => prompts.map((p) => `“${plainLine(p)}”`).join(', ');

/** A message with no words of its own (only files, or only a picture): its files' names, as its folded line says them. */
const filesOf = (message: InboxMessageWire) => (message.attachments ?? []).map((file) => file.name).join(', ');

/**
 * The rail's entries, in thread order. `drawn` says which messages the thread draws as a message a jump lands on
 * (thread/drawnMessages.ts); the others get no tick. One pass each way: no entry reads the whole thread again.
 */
export function threadTickEntries(messages: readonly InboxMessageWire[], drawn: (message: InboxMessageWire) => boolean = () => true): TickEntry[] {
  // The picks each reply sent, by reply.
  const sentBy = new Map<string, InboxQuestion[]>();
  // A later launch can have a different host. Match the original session even when its
  // launch note or the reply that carried the answer is hidden in this view.
  const inRex = new Map<string, boolean>();
  const handoffs = new Map<InboxQuestion, string>();
  for (const m of messages) {
    if (m.launch) {
      const session = inboxLaunchedSession(m);
      if (session) inRex.set(inboxPermissionSession(session), inboxLaunchInRex(m.launch));
    }
    for (const q of m.questions ?? []) {
      if (m.author.kind === 'agent' && m.author.session && isInboxPermissionSession(m.author.session) &&
          q.state === 'sent' && !q.answer?.skipped && q.answer?.selected[0] === INBOX_PERMISSION_TERMINAL) {
        handoffs.set(q, inboxPermissionHandoffWords(q.picked_by?.name || 'You', inRex.get(m.author.session) ?? false));
      }
      if (!q.sent_reply_id || !q.answer) continue;
      const list = sentBy.get(q.sent_reply_id);
      if (list) list.push(q);
      else sentBy.set(q.sent_reply_id, [q]);
    }
  }
  // The agent's next message after each one (read from the end).
  const nextAgent: (InboxMessageWire | undefined)[] = new Array(messages.length);
  let after: InboxMessageWire | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    nextAgent[i] = after;
    if (messages[i]!.author.kind === 'agent') after = messages[i];
  }
  const entries: TickEntry[] = [];
  messages.forEach((message, index) => {
    if (isInboxNote(message) || !drawn(message)) return;
    if (isPersonAuthor(message.author)) {
      // A plan card's Start or Send back: what the person did, never the lead line the agent reads.
      const typed = skillReactionText(message) ?? inboxPlanDidWords(message) ?? firstLine(message.body);
      // A reply that sent picks: what the person typed first, else the pick; which question on the muted line, and the
      // pick there too when words lead. Never the store's "Answered 1 question.".
      const picks = sentBy.get(message.id) ?? [];
      if (picks.length > 0) {
        const pickLine = picks.map((q) => handoffs.get(q) ?? pickWords(q.answer!)).join(' · ');
        const which = `${picks.length === 1 ? 'Your pick for' : 'Your picks for'} ${quoted(picks.map((q) => q.prompt))}`;
        entries.push({ id: message.id, title: typed || pickLine, mark: null, sub: typed ? `${which}: ${pickLine}` : which, said: null, carried: null });
        return;
      }
      const next = nextAgent[index];
      const reply = next ? firstWords(next.body, REPLY_CHARS, REPLY_CHARS * 2) || (next.questions?.[0] ? plainLine(next.questions[0].prompt) : '') : '';
      entries.push({ id: message.id, title: typed || filesOf(message) || (carriesSendSections(message.body) ? 'Your comments' : 'Your message'), mark: null, sub: reply || null, said: null, carried: carriedBy(next) });
      return;
    }
    // The message's question still open, else its first: a message that still asks something shows it, on its tick too.
    const question = message.questions?.find(isOpen) ?? message.questions?.[0];
    if (question) { entries.push({ id: message.id, title: plainLine(question.prompt), ...questionCard(question, handoffs.get(question)), carried: carriedBy(message, 'question') }); return; }
    const action = message.actions?.[0];
    if (action) entries.push({ id: message.id, title: plainLine(action.prompt), ...actionCard(action), carried: carriedBy(message, 'action') });
  });
  return entries;
}

/** A merged tick of `n` entries (its card shows the first): "+7" at the end of the card's last line, and its words. */
export const mergedMark = (n: number) => `+${n - 1}`;
export const mergedWords = (n: number) => (n === 2 ? '1 more message' : `${n - 1} more messages`);

/** The rail's spacing: 12 px a tick while they fit, closer down to 8 px, then neighbours merge. */
export const TICK_PITCH = 12;
export const TICK_PITCH_MIN = 8;
/** The most ticks a rail draws (the owner, on 94 ticks the pane's full height: "That's way too long."). */
export const TICK_MAX = 24;

/**
 * How the rail lays out `n` entries in `room` px of height: one tick each up to TICK_MAX, 12 px apart (at most
 * about 280 px tall, centred like a short thread's); past TICK_MAX, TICK_MAX ticks, each merging an even share of
 * neighbours (200 in 24: eight or nine each). A view too short for that moves them closer, down to 8 px, then
 * merges further.
 */
export function railLayout(n: number, room: number): { pitch: number; slots: number } {
  const want = Math.min(n, TICK_MAX);
  if (want * TICK_PITCH <= room) return { pitch: TICK_PITCH, slots: want };
  if (want * TICK_PITCH_MIN <= room) return { pitch: room / want, slots: want };
  return { pitch: TICK_PITCH_MIN, slots: Math.max(1, Math.floor(room / TICK_PITCH_MIN)) };
}

export function mergeTicks(entries: readonly TickEntry[], slots: number): Tick[] {
  const n = entries.length;
  if (n <= slots) return entries.map((entry) => ({ entries: [entry] }));
  const ticks: Tick[] = [];
  for (let i = 0; i < slots; i++) ticks.push({ entries: entries.slice(Math.floor((i * n) / slots), Math.floor(((i + 1) * n) / slots)) });
  return ticks;
}

/** A tick that holds (on a merged tick, in any of its entries) a question still open: drawn in the waiting colour. */
export const holdsOpenQuestion = (tick: Tick) => tick.entries.some((e) => e.mark?.kind === 'question' && e.mark.state === 'open');

/**
 * The entry nearest where the person reads (the rail's Tab stop starts at its tick): at the thread's end the last;
 * else the last whose top passed the reading line (`above`). With none above (scrolled to the top, or the entries
 * above the line folded away), the one just before the first drawn entry below the line: entries in a fold sit
 * where the fold is, above that entry. None drawn at all: the last.
 */
export function readingEntry(ids: readonly string[], atEnd: boolean, above: ReadonlySet<string>, drawn: { has(id: string): boolean }): number {
  if (atEnd) return ids.length - 1;
  for (let i = ids.length - 1; i >= 0; i--) if (above.has(ids[i]!)) return i;
  // None above: the first drawn one is below the line.
  const below = ids.findIndex((id) => drawn.has(id));
  return below < 0 ? ids.length - 1 : Math.max(0, below - 1);
}

/** A tick's length: 6 px at rest; with the pointer on the rail (or focus on a tick) 16 on it, then 12, 9, 7. */
export { TICK_REST };
const GROWN = [16, 12, 9, 7];
export function tickLength(distance: number | null, longest: number): number {
  const length = distance === null ? TICK_REST : (GROWN[distance] ?? TICK_REST);
  return Math.max(TICK_REST, Math.min(length, longest));
}
