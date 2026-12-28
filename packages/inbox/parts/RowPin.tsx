/** A starred list row's marks (InboxList.tsx's rows). */
import { Icon } from '../icons';
import { useStarPop } from '../starPop';

/**
 * A pinned thread's small pin in its list row (approval "inbox-pinned-threads"): always at the right end, after the
 * counts, so stars stand in one line with and without them; a wide row keeps its place free. For the eye only: the
 * row's name ends with ", pinned" (`PinnedWords`).
 */
export function PinMark({ threadId, press = false }: { threadId: string; press?: boolean }) {
  const pop = useStarPop(threadId);
  return (
    <span className="ib-pinmark" data-pin-mark="" data-star-press={press ? '' : undefined} data-pop={pop ? '' : undefined} aria-hidden="true">
      <Icon name="star" size={13} />
    </span>
  );
}

/** The end of a pinned row's accessible name. */
export function PinnedWords() {
  return <span className="ib-sr">, starred</span>;
}
