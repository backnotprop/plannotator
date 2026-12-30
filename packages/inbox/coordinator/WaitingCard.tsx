/**
 * Under a thread's line in the chat, the question it waits with (the person's coordinator picked drawing A, 2026-12-16):
 * the prompt, and below it Stopped or Holds up and what waits. One press opens Decide on that question, as the
 * Threads list's opened row does (CoordinatorWorker.tsx). With several, the one that stops the agent comes first;
 * answered, the next one takes its place. A question whose own card is under the same message (PassedUp.tsx) has none.
 */
import { useEffect } from 'react';
import type { ThreadSlotHost } from '../thread/slotHost';
import { rowHasBadge, STOPPED_FALLBACK, tidyWaitText } from '../components/RowBadge';
import type { CoordinatorLine } from './useCoordinatorLines';

export type Decide = ThreadSlotHost['decideQuestion'];

export function WaitingCard({ line, decide, drawn, onOpen }: { line: CoordinatorLine; decide: Decide; /** The questions drawn whole under this message. */ drawn: ReadonlySet<string>; onOpen: (thread: string) => void }) {
  const { row } = line;
  const shown = line.place.group === 'needs_you' && rowHasBadge(row);
  const watch = shown ? decide?.watch : undefined;
  useEffect(() => watch?.(line.id), [watch, line.id]);
  if (!shown) return null;
  const waits = (row.waits ?? []).filter((w) => !drawn.has(`${w.message_id}/${w.key}`));
  if (row.waits?.length && waits.length === 0) return null;
  const first = waits.find((w) => w.stopped !== null) ?? waits[0];
  // An older Inbox sends no `waits`: the line's own reason, and the press opens the thread.
  const prompt = first?.prompt ?? line.place.why;
  if (!prompt) return null;
  const stopped = first ? first.stopped !== null : row.section === 'stopped';
  const what = stopped ? tidyWaitText(first?.stopped ?? '') || STOPPED_FALLBACK : (first?.holds_up ?? row.questions.holds_up).map(tidyWaitText).join(', ');
  const id = first && `${first.message_id}/${first.key}`;
  const deciding = !!id && !!decide?.available(line.id, id);
  return (
    <button type="button" className="ib-co-wait" data-co-wait={id ?? line.id} data-kind={stopped ? 'stop' : 'hold'} aria-haspopup={deciding ? 'dialog' : undefined}
      onClick={(event) => (deciding && decide && id ? decide.open(line.id, id, event.currentTarget) : onOpen(line.id))}>
      <span className="ib-co-wait-q" dir="auto">{prompt}</span>
      <span className="ib-co-wait-w" dir="auto"><b>{stopped ? 'Stopped' : 'Holds up'}</b> {what}</span>
    </button>
  );
}
