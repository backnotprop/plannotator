/**
 * Nudge (approval "inbox-agent-grid", round 4): one press on a stale line sends its agent the nudge's words as the
 * person's reply in the work's own thread (the reply route; on another computer's thread, through its forward and the
 * outbox: held while that computer is away, written once). No dialog, no confirmation. The reply's idempotency key
 * (grid-nudge-key.ts) names the thread, its quiet stretch on the thread's clock, the three-hour turn and the nudges taken
 * back, so a second press, a second window or a held copy writes one nudge, and a press after a Take back writes anew.
 *
 * The line says "Nudged just now" at once from this window's press; a nudge held for an away computer is in the
 * outbox, which every window of this Inbox holds (gridInput.ts), and a sent one in the thread's row
 * (`grid_nudge.last`), so it reads the same everywhere and after a reload.
 */
import { useCallback, useState } from 'react';
import { GRID_MIN, type GridAction, type GridLine } from '../../shared/inbox/grid';
import { gridNudgeWords } from '../../shared/inbox/grid-nudge';
import { gridNudgeKey } from '../../shared/inbox/grid-nudge-key';
import { apiPost, InboxApiError, InboxHeldError } from '../api';
import { inboxUrl } from '../inboxUrl';
import type { BulkWrites } from '../bulkWrites';

export type GridNudgeAction = Extract<GridAction, { kind: 'nudge' }>;

/**
 * A nudge this window sent: when, which press (`press`), the quiet stretch it was pressed in (`from`, its start on this
 * computer's clock), and how it went (`held`: the outbox's words; `failed`: why it was not sent).
 */
export interface GridNudgeSent {
  at: number;
  press: string;
  from: number;
  held: string | null;
  failed: string | null;
}

export const gridNudgeOf = (line: GridLine): GridNudgeAction | null => line.actions.find((a): a is GridNudgeAction => a.kind === 'nudge') ?? null;

/** Which press an action is, on this computer's clock: the same stretch, turn and take-backs are the same press. */
export const gridNudgePress = (action: GridNudgeAction): string => gridNudgeKey({ thread: action.thread, quietFrom: action.quietFrom, turn: action.turn, taken: action.taken });

/**
 * Whether this window's press is the line's current one: the press Nudge would make now, or, with no Nudge offered
 * (it went, is held or its agent is not listed), a press in the quiet stretch the line is in (to within a minute, as
 * clocks are read again). After a Take back elsewhere (a new `taken`), a new turn or a new stretch it is not, so an old
 * "Nudged N ago" never sits beside a fresh Nudge.
 */
export function gridNudgeCurrent(sent: GridNudgeSent, line: GridLine): boolean {
  const action = gridNudgeOf(line);
  if (action) return sent.press === gridNudgePress(action);
  return line.staleFrom !== null && Math.abs(sent.from - line.staleFrom) < GRID_MIN;
}

/** The reply route's answer: the nudge written (`replayed`: written before, by the same press). */
export type GridNudgeAnswer = { reply?: { id: string } | null; replayed?: boolean } | undefined;

/**
 * The nudge's request: the reply route on the thread's own computer, its words and its mark. `clock`: that computer's
 * clock against this one's (ms ahead). `from`: "list" for the Inbox list's picks (the thread says "Nudge").
 */
export function sendGridNudge(line: Pick<GridLine, 'machine'>, action: GridNudgeAction, words: string, clock: number, from?: 'list'): Promise<GridNudgeAnswer> {
  // On the thread's own clock, so windows on computers whose clocks differ make one key.
  const at = action.quietFrom + clock;
  return apiPost<GridNudgeAnswer>(inboxUrl(`/messages/${encodeURIComponent(action.to)}/reply`, undefined, line.machine), {
    idempotency_key: gridNudgeKey({ thread: action.thread, quietFrom: at, turn: action.turn, taken: action.taken }),
    words,
    questions: [],
    // What the person saw (the row's newest seq there): an agent message since refuses it, and a linked computer's reply must carry it.
    seen_through_seq: action.seq,
    nudge: { quiet_from: new Date(at).toISOString(), ...(from ? { from } : {}) },
  }, { resend: true });
}

/**
 * The nudges this window sent, by line, and the press. `at` says a time as the line does; `clockOf` gives a computer's
 * clock against this one's.
 */
export function useGridNudge(at: (ms: number) => string, clockOf: (machine: string | null) => number) {
  const [sent, setSent] = useState<ReadonlyMap<string, GridNudgeSent>>(() => new Map());
  const put = (id: string, value: GridNudgeSent) => setSent((was) => new Map(was).set(id, value));
  const nudge = useCallback(
    (line: GridLine) => {
      const action = gridNudgeOf(line);
      if (!action) return;
      const now = Date.now();
      const mark: GridNudgeSent = { at: now, press: gridNudgePress(action), from: action.quietFrom, held: null, failed: null };
      put(line.id, mark);
      sendGridNudge(line, action, gridNudgeWords(line, now, at), clockOf(line.machine)).then(
        () => undefined,
        (cause: unknown) => {
          if (cause instanceof InboxHeldError) put(line.id, { ...mark, held: cause.message });
          else put(line.id, { ...mark, failed: cause instanceof InboxApiError ? cause.message : 'The nudge was not sent.' });
        },
      );
    },
    [at, clockOf],
  );
  /**
   * Nudge on the picked lines (gridPicks.tsx): each line that offers its own Nudge, through the picks' writes (six at a
   * time, one toast, one Undo; bulkWrites.ts). Each says "Nudged just now" at once; a refused one says why; Undo lets
   * the lines it took back go.
   */
  const nudgeMany = useCallback(
    async (lines: readonly GridLine[], bulk: Pick<BulkWrites, 'nudge'>) => {
      const now = Date.now();
      const items = lines.flatMap((line) => {
        const action = gridNudgeOf(line);
        return action ? [{ line, action }] : [];
      });
      if (items.length === 0) return;
      const marks = new Map(items.map(({ line, action }) => [line.id, { at: now, press: gridNudgePress(action), from: action.quietFrom, held: null, failed: null } as GridNudgeSent]));
      setSent((was) => new Map([...was, ...marks]));
      const outcomes = await bulk.nudge(
        items.map(({ line, action }) => ({ thread_id: line.id, machine: line.machine, action, words: gridNudgeWords(line, now, at), clock: clockOf(line.machine) })),
        (threads) => setSent((was) => new Map([...was].filter(([id]) => !threads.includes(id)))),
      );
      const failed = outcomes.flatMap((o) => (o.ok ? [] : [{ id: o.row.thread_id, why: o.cause instanceof InboxApiError ? o.cause.message : 'The nudge was not sent.' }]));
      if (failed.length > 0) setSent((was) => new Map([...was, ...failed.map(({ id, why }) => [id, { ...marks.get(id)!, failed: why }] as const)]));
    },
    [at, clockOf],
  );
  return { sent, nudge, nudgeMany };
}
