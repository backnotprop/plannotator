/**
 * The thread's tick rail (parts/ThreadTickRail.tsx), its words and its sizes, without the DOM.
 *
 * One entry per message the person sent (a reply or a New message, never one of the Inbox's notes) and per agent
 * message that carries a question or an action item; nothing else. Each entry has the lines of its one card: what
 * was said, up to three muted lines under it, and a last line only when the message carried something.
 */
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

/** The lines of a body's prose, without its `:::` blocks (questions, actions, runs). */
function proseLines(body: string): string[] {
  const kept: string[] = [];
  let inBlock = false;
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    if (/^:::\S/.test(line)) { inBlock = true; continue; }
    if (inBlock) { if (line === ':::') inBlock = false; continue; }
    const plain = plainLine(line);
    if (plain) kept.push(plain);
  }
  return kept;
}

/** The store's line for picks sent with a reply ("Answered 1 question."): never what the card says. */
const ANSWERED = /^Answered \d+ questions?\.\s*/;

function firstWords(body: string): string {
  for (const line of proseLines(body)) {
    const rest = line.replace(ANSWERED, '').trim();
    if (rest) return rest;
  }
  return '';
}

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

export function threadTickEntries(messages: readonly InboxMessageWire[]): TickEntry[] {
  const asked = messages.flatMap((m) => m.questions ?? []);
  return messages.flatMap<TickEntry>((message, index) => {
    if (isInboxNote(message)) return [];
    if (message.author.kind === 'person') {
      // A reply that sent picks: the pick and which question, never the store's "Answered 1 question.".
      const picks = asked.filter((q) => q.sent_reply_id === message.id && q.answer);
      if (picks.length > 0) {
        const prompts = picks.map((q) => q.prompt);
        return [{ id: message.id, title: picks.map((q) => pickWords(q.answer!)).join(' · '), sub: `${picks.length === 1 ? 'Your pick for' : 'Your picks for'} ${quoted(prompts)}`, carried: null }];
      }
      const next = messages.slice(index + 1).find((m) => m.author.kind === 'agent' && !isInboxNote(m));
      const reply = next ? proseLines(next.body).join(' ') || (next.questions?.[0] ? plainLine(next.questions[0].prompt) : '') : '';
      return [{ id: message.id, title: firstWords(message.body), sub: reply || null, carried: carriedBy(next) }];
    }
    const question = message.questions?.[0];
    if (question) return [{ id: message.id, title: plainLine(question.prompt), sub: questionWords(question), carried: carriedBy(message) }];
    const action = message.actions?.[0];
    if (action) return [{ id: message.id, title: plainLine(action.prompt), sub: actionWords(action), carried: carriedBy(message, true) }];
    return [];
  });
}

/** A merged tick's count line: it stands for `n` entries and its card shows the first. */
export const mergedWords = (n: number) => `First of ${n} messages here`;

/** The rail's spacing: 12 px a tick while they fit, closer down to 8 px, then neighbours merge. */
export const TICK_PITCH = 12;
export const TICK_PITCH_MIN = 8;

/**
 * How the rail lays out `n` entries in `room` px of height: one tick each while they fit at TICK_PITCH_MIN or more
 * apart; beyond that `slots` ticks, each merging an even share of neighbours (200 in 90 ticks: two or three each).
 */
export function railLayout(n: number, room: number): { pitch: number; slots: number } {
  if (n * TICK_PITCH <= room) return { pitch: TICK_PITCH, slots: n };
  if (n * TICK_PITCH_MIN <= room) return { pitch: room / n, slots: n };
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
