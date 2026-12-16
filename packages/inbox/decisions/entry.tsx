/** Decision mode from the Inbox or a single thread, and its Resume pill. */
import { Icon } from '../icons';
import { useLayoutEffect, useState } from 'react';
import { formatCount } from '../format';
import { Tip } from '../components/Tip';
import { markDecisionPill } from '../pageMarks';
import { pollWhileShown } from '../data/shownPoll';

export function QueueStart({ count, open }: { count: number; open: (opener: HTMLElement) => void }) {
  return (
    <button type="button" className="ib-queue-start" data-decide-head="" aria-haspopup="dialog"
      onClick={event => open(event.currentTarget)}>
      <span>{formatCount(count)} {count === 1 ? 'decision' : 'decisions'} waiting</span>
      <span>Start <Icon name="chevR" size={15} /></span>
    </button>
  );
}

/** The way in shows from one decision (in the thread) up. */
export function decideEntryShown(count: number): boolean {
  return count >= 1;
}

/**
 * The thread's way in: "Decide these 5" when the queue holds exactly the
 * questions the list shows; "Decide 5 one at a time" when it holds more (the
 * thread's open action items ride the queue too, and the list leaves them out).
 * One decision, a question or a lone action item: "Decide this one".
 */
export function decideThreadLabel(count: number, listed: number): string {
  if (count === 1 && listed <= 1) return 'Decide this one';
  return count === listed ? `Decide these ${formatCount(count)}` : `Decide ${formatCount(count)} one at a time`;
}

/**
 * How far above the window's bottom edge the pill sits: clear of the open
 * thread's foot (Reply, Send, the reply box, whatever its height), else 18 px
 * plus the safe area (the CSS default). Read while the pill shows, since the
 * thread behind it loads after the tuck and its foot grows as the person writes.
 */
function usePillBottom(phone: boolean): number | null {
  const [bottom, setBottom] = useState<number | null>(null);
  useLayoutEffect(() => {
    // On phones Resume has its own space below the whole screen.
    if (phone || typeof window === 'undefined') return;
    const read = () => {
      const foot = document.querySelector<HTMLElement>('section.ib-pane .ib-pfoot');
      const box = foot?.getBoundingClientRect();
      const next = box && box.height > 0 && box.top < window.innerHeight ? Math.round(window.innerHeight - box.top) + 10 : null;
      setBottom((current) => (current === next ? current : next));
    };
    // The foot comes and goes (the thread loads, a file opens) and grows (the reply box): a cheap read
    // a few times a second rather than an observer per element that may not exist yet. Not while the tab is
    // hidden: read once the moment it shows (data/shownPoll.ts).
    const stop = pollWhileShown(read, 300);
    window.addEventListener('resize', read);
    return () => {
      stop();
      window.removeEventListener('resize', read);
    };
  }, [phone]);
  return phone ? null : bottom;
}

/**
 * Open the thread tucks decision mode into this pill at the bottom of the
 * window, the thread behind it ("Decisions · 9 left · Resume"). Nothing sends
 * while it is tucked: the answers wait as drafts in the thread.
 */
export function DecisionPill({
  left,
  phone = false,
  thread = null,
  onResume,
}: {
  left: number;
  phone?: boolean;
  /**
   * The sitting's thread, by its subject, while the screen shows another thread
   * or the list (a sitting is one thread's): "Decisions · <subject> · 3 left".
   * Null: the thread on screen is the sitting's, so the pill names none.
   */
  thread?: string | null;
  onResume: () => void;
}) {
  const bottom = usePillBottom(phone);
  return (
    <div
      ref={markDecisionPill}
      className="ib-dm-pill"
      role="region"
      aria-label="Decision mode"
      data-decision-pill=""
      style={bottom !== null ? { bottom: `${bottom}px` } : undefined}
    >
      <span>
        <b>Decisions</b> ·{' '}
        {thread && (
          <>
            {/* Cut to its room; the whole subject in a component tooltip when cut. */}
            <Tip content={thread} cut>
              <span className="ib-dm-pill-thread" dir="auto" data-decision-pill-thread="">
                {thread}
              </span>
            </Tip>{' '}
            ·{' '}
          </>
        )}
        {left === 0 ? 'nothing left' : `${formatCount(left)} left`}
      </span>
      <button type="button" className="ib-btn ib-pri ib-sm" data-decision-resume="" onClick={onResume}>
        Resume
      </button>
    </div>
  );
}
