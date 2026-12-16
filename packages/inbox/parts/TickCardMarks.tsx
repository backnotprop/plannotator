/**
 * The tick rail card's marks (parts/ThreadTickRail.tsx): the Inbox's own icons, as the list row's badges draw them
 * (components/RowBadge.tsx: `questionBubble`, `todoOpen`) and an action checklist's ticked box (`todo`), at the card
 * text's size. The card is hidden from readers (the tick's description says it in words); each mark still carries
 * its words as a name.
 */
import { Icon } from '../icons';
import { mergedMark, mergedWords, type Carried, type TickMark } from '../thread/tickEntries';

/** In front of an agent card's first line: its question or action item, open (waiting colour), done, or settled. */
export function MarkIcon({ mark, size }: { mark: TickMark; size: number }) {
  const name = mark.kind === 'question' ? 'questionBubble' : mark.state === 'done' ? 'todo' : 'todoOpen';
  return (
    <span className="ib-tickcard-m" role="img" aria-label={mark.kind === 'question' ? 'Question' : 'Action item'} data-mark={mark.kind} data-state={mark.state}>
      <Icon name={name} size={size} className={mark.kind === 'question' ? 'ib-qbub' : undefined} />
    </span>
  );
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The last line: the counts as the row badges read them (mark, number), then the files, then a merged tick's "+N". */
export function CarriedLine({ carried, merged }: { carried: Carried | null; merged: number }) {
  const files = carried?.files ?? [];
  return (
    <div className="ib-tickcard-c ib-tickcard-last" dir="auto">
      {carried && carried.questions > 0 && (
        <span className="ib-tickcard-n" role="img" aria-label={count(carried.questions, 'question')}>
          <Icon name="questionBubble" size={12} className="ib-qbub" />{carried.questions}
        </span>
      )}
      {carried && carried.actions > 0 && (
        <span className="ib-tickcard-n" role="img" aria-label={count(carried.actions, 'action item')}>
          <Icon name="todoOpen" size={12} />{carried.actions}
        </span>
      )}
      {files.length > 0 && <span className="ib-tickcard-f">{files.join(' · ')}</span>}
      {merged > 1 && <span className="ib-tickcard-more" aria-label={mergedWords(merged)}>{mergedMark(merged)}</span>}
    </div>
  );
}
