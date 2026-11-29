/**
 * The thread's tick rail (parts/ThreadTickRail.tsx), its words and its sizes, without the DOM.
 *
 * One entry per message the person sent (a reply or a New message, never one of the Inbox's notes) and per agent
 * message that carries a question or an action item, and only for messages the thread draws as a message a jump
 * can land on (`drawn`, thread/drawnMessages.ts); nothing else. Each entry has the lines of its one card: what was
 * said, up to three muted lines under it, and a last line only when there is something to name: on an agent's
 * card what its message carried, on the person's what the agent's next reply carried (that reply's files).
 */
import { firstWords, replyWords, skillReactionText } from '@plannotator/core/inbox-folding';
import { isInboxNote, type InboxMessageWire, type InboxQuestion } from '@plannotator/core/inbox-types';
import { actionCardState } from '../actions';
import { pickWords } from '../components/ReplacedQuestion';

export interface TickEntry {
  /** The message the tick jumps to. */
  id: string;
  /** The card's first line and the tick's name: what was said. */
  title: string;
  /** Muted, up to three lines: how the agent's next reply starts, a question's state, which question a pick answered. */
  sub: string | null;
  /** Muted, one line, only when the message carried something: its files, its action items. */
  carried: string | null;
}

/** One tick on the rail: one entry, or on a thread too long for the rail, neighbours merged (`entries`, in order). */
export interface Tick {
  entries: TickEntry[];
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Light Markdown off one line: pictures dropped, links kept as their words, bold, code and leading marks gone. */
function plainLine(line: string): string {
  return line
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

/** What a message carried: its files, its questions past the first, its action items (past the first on an action's own card). */
function carriedBy(message: InboxMessageWire | undefined, isAction = false): string | null {
  if (!message) return null;
  const parts = (message.attachments ?? []).map((a) => a.name);
  const questions = message.questions?.length ?? 0;
  if (questions > 1) parts.push(plural(questions, 'question'));
  const actions = message.actions?.length ?? 0;
  if (actions > (isAction ? 1 : 0)) parts.push(plural(actions, 'action item'));
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** A question's state, as its card would say it: open, or the pick. */
export function questionWords(q: InboxQuestion): string {
  if (q.state === 'open' || q.state === 'picked') return 'Open';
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
  for (const m of messages) {
    for (const q of m.questions ?? []) {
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
    if (message.author.kind === 'person') {
      const typed = skillReactionText(message) ?? firstLine(message.body);
      // A reply that sent picks: what the person typed first, else the pick; which question on the muted line, and the
      // pick there too when words lead. Never the store's "Answered 1 question.".
      const picks = sentBy.get(message.id) ?? [];
      if (picks.length > 0) {
        const pickLine = picks.map((q) => pickWords(q.answer!)).join(' · ');
        const which = `${picks.length === 1 ? 'Your pick for' : 'Your picks for'} ${quoted(picks.map((q) => q.prompt))}`;
        entries.push({ id: message.id, title: typed || pickLine, sub: typed ? `${which}: ${pickLine}` : which, carried: null });
        return;
      }
      const next = nextAgent[index];
      const reply = next ? firstWords(next.body, REPLY_CHARS, REPLY_CHARS * 2) || (next.questions?.[0] ? plainLine(next.questions[0].prompt) : '') : '';
      entries.push({ id: message.id, title: typed || filesOf(message) || 'Your message', sub: reply || null, carried: carriedBy(next) });
      return;
    }
    const question = message.questions?.[0];
    if (question) { entries.push({ id: message.id, title: plainLine(question.prompt), sub: questionWords(question), carried: carriedBy(message) }); return; }
    const action = message.actions?.[0];
    if (action) entries.push({ id: message.id, title: plainLine(action.prompt), sub: actionWords(action), carried: carriedBy(message, true) });
  });
  return entries;
}

/** A merged tick's count line: it stands for `n` entries and its card shows the first. */
export const mergedWords = (n: number) => `First of ${n} messages here`;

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

/** A tick's length: 6 px at rest; with the pointer on the rail (or focus on a tick) 16 on it, then 12, 9, 7. */
export const TICK_REST = 6;
const GROWN = [16, 12, 9, 7];
export function tickLength(distance: number | null, longest: number): number {
  const length = distance === null ? TICK_REST : (GROWN[distance] ?? TICK_REST);
  return Math.max(TICK_REST, Math.min(length, longest));
}
