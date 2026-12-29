import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { inboxPlanShownWords } from '@plannotator/core/inbox-actions';
import { firstWords, replyWords } from '@plannotator/core/inbox-folding';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { SentFeedbackRows } from '../parts/SentFeedback/SentFeedback';
import { isPendingReply } from '../thread/pendingReply';
import { plural } from '../format';
import type { SentAnswerGroup } from '../sentReply';
import { answerGroups, type SentGroup, type SentRowJump } from '../thread/sentFeedbackRows';

interface Contents {
  message: InboxMessageWire;
  answers?: SentAnswerGroup[];
  comments?: SentGroup[] | null;
}

/**
 * What the fold shows: what the person wrote, or with no words of their own, what they wrote on the selections.
 * Answers are never part of it: they stay rows, folded or not.
 */
export function previewOf({ message, answers, comments }: Contents) {
  const rows = comments?.flatMap(group => group.rows) ?? [];
  const picks = answers?.flatMap(group => group.answers) ?? [];
  const files = [...(message.attachments ?? []), ...(message.inline_images ?? [])];
  const attached = rows.flatMap(row => row.pictures ?? []);
  const pictures = files.filter(file => file.kind === 'image').length + attached.filter(item => !item.file).length;
  const count = message.sent_annotations ?? rows.length;
  const other = files.length + attached.length - pictures;
  const summary = [count && plural(count, 'comment'),
    pictures && plural(pictures, 'picture'), other && plural(other, 'file')].filter(Boolean).join(', ');
  const said = inboxPlanShownWords(message);
  const own = (said.own_words ?? replyWords(said.body)).trim();
  const words = own || (picks.length > 0 ? '' : rows.map(row => row.whole || row.label?.text || row.anchor).join('\n')
    || files.map(file => file.name).join('\n'));
  return { words: firstWords(words, 600, 800) || words.slice(0, 600), summary, batch: count > 0 || pictures > 0 || other > 1 };
}

/** Open synchronously, before the destination is measured. Native Find can open the same disclosure. */
export function openPersonMessage(article: HTMLElement | null) {
  const details = article?.querySelector<HTMLDetailsElement>('details.ib-co-person');
  if (details) details.open = true;
}

export function PersonMessage({ message, answers, comments, landed, stopHold, onOpenRow, children }: Contents & {
  landed: boolean;
  onOpenRow: (jump: SentRowJump) => void;
  stopHold: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  // The thread read can beat the files read. Keep the comments from the press until their records arrive.
  const atPress = useRef(comments);
  const { words, summary, batch } = useMemo(() => previewOf({ message, answers, comments: comments ?? atPress.current }), [message, answers, comments]);
  useLayoutEffect(() => {
    const box = ref.current!;
    const full = box.querySelector<HTMLElement>('.ib-co-full')!;
    const measure = () => {
      if (box.hasAttribute('data-long')) return;
      // Include the bubble padding, the quote, sent rows and tiles, but not the answers, which do not fold. A short
      // message can wrap after a resize.
      const limit = 20 + 4 * parseFloat(getComputedStyle(box).lineHeight);
      const rows = [...full.querySelectorAll<HTMLElement>('[data-sent-group^="q:"]')].reduce((sum, group) => sum + group.offsetHeight, 0);
      if (!batch && !(full.offsetHeight - rows > limit + 1)) return;
      box.setAttribute('data-long', '');
      if (!landed) box.open = false;
    };
    measure();
    if (box.hasAttribute('data-long') || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(full);
    return () => observer.disconnect();
  }, [batch, landed]);

  // The excerpt is generated text so Find sees each word once, in the original, including past the fourth line.
  return (
    <div className="ib-co-sent">
    <details className="ib-co-person" ref={ref} open>
      <summary aria-label={['Show more', summary, words].filter(Boolean).join('. ')} onClick={stopHold}>
        {words && <span className="ib-co-excerpt" dir="auto" data-words={words} />}
        <span className="ib-co-disclose"><strong>Show more</strong>{summary && <span>{summary}</span>}</span>
      </summary>
      <div className="ib-co-full">
        {children}
        {isPendingReply(message) && comments && <SentFeedbackRows groups={comments} />}
      </div>
      <button type="button" className="ib-co-less" onClick={() => {
        stopHold();
        const box = ref.current!;
        box.open = false;
        box.querySelector('summary')!.focus({ preventScroll: true });
        box.scrollIntoView({ block: 'nearest' });
      }}>Show less</button>
    </details>
    {/* Folded, the answers are still answers: the rows any thread shows for them. */}
    {answers && answers.length > 0 && <div className="ib-co-answers"><SentFeedbackRows groups={answerGroups(answers)} onOpen={onOpenRow} /></div>}
    </div>
  );
}
