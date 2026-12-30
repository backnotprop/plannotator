import { useId, useState } from 'react';
import { PlanIcon } from '@plannotator/ui/components/inbox-thread/planIcons';
import { InlineMarkdown } from '@plannotator/ui/components/InlineMarkdown';
import type { InboxAuthor, InboxQuestion } from '@plannotator/core/inbox-types';
import { agentName, whenTime } from '../format';
import type { JumpTarget } from './ReplacedQuestion';
import { useClosedOnScreen } from './useClosedOnScreen';

const FOOT_BUTTON = 'whitespace-nowrap rounded-[5px] px-[7px] py-[3px] text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-60 pointer-coarse:min-h-11';

export function AnsweredInReplyCard({
  question,
  by,
  readOnly,
  onJump,
  onReopen,
  refRepo,
}: {
  question: InboxQuestion;
  by: InboxAuthor | null;
  readOnly: boolean;
  onJump: (target: JumpTarget) => void;
  onReopen: () => Promise<unknown>;
  refRepo?: { display: string; host?: string } | null;
}) {
  const id = useId();
  const { open, setOpen, held } = useClosedOnScreen(question);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const taken = question.answered_in_reply!;
  const reopen = () => {
    setBusy(true);
    setFailed(false);
    onReopen().catch(() => {
      setBusy(false);
      setFailed(true);
    });
  };
  return (
    <fieldset
      className="question-block relative my-5 min-w-0 rounded-[10px] border border-primary/45 bg-[color-mix(in_oklab,var(--background)_35%,var(--card))] px-3.5 pb-2.5 pt-3"
      style={held}
      tabIndex={-1}
      aria-labelledby={`${id}-p`}
      data-question-state="answered_in_reply"
      data-question-status="answered"
      data-question-answered=""
      data-question-folded={open ? undefined : ''}
      data-question-key={question.key}
      data-message-id={question.message_id}
    >
      <div data-question-status-line="">
        <span data-question-status-word="">Answered</span>
        <span data-question-status-time="">{whenTime(taken.at)}</span>
      </div>
      <button type="button" aria-expanded={open} aria-label={open ? 'Show only the answer' : 'Show the whole question'} onClick={() => setOpen((v) => !v)} data-question-fold="">
        <PlanIcon name="chevR" />
      </button>
      <p id={`${id}-p`} data-question-part="prompt" className="m-0 text-[15px] font-semibold leading-[1.45] text-foreground">
        <InlineMarkdown text={question.prompt} githubRepo={refRepo?.display} repoHost={refRepo?.host} />
      </p>
      {!open && <p data-question-said="">“{taken.quote}”</p>}
      <blockquote className="mx-0 mb-0 mt-2.5 rounded-[7px] bg-primary/12 px-[9px] py-1.5 text-[13.5px] leading-[1.45] text-foreground" data-answered-quote="">
        <span className="font-[550] [overflow-wrap:anywhere]">“{taken.quote}”</span>
        <button type="button" className="mt-0.5 block text-left text-[12.5px] text-muted-foreground hover:text-foreground hover:underline" onClick={() => onJump({ kind: 'message', messageId: taken.reply_id })}>
          Your words, from your reply ↓
        </button>
      </blockquote>
      <div className="mt-2 flex flex-wrap items-center justify-end gap-x-2 gap-y-1 border-t border-border/55 pt-1.5">
        <span className="ib-qfoot-st" data-answered-by="">
          {by ? agentName(by) : 'The agent'} took this from your reply
        </span>
        {failed && (
          <span className="ib-qfoot-st text-destructive" role="alert" data-answered-reopen-failed="">
            Couldn't reopen it. Try again.
          </span>
        )}
        {!readOnly && (
          <button type="button" className={FOOT_BUTTON} disabled={busy} onClick={reopen} data-answered-reopen="">
            Reopen
          </button>
        )}
      </div>
    </fieldset>
  );
}
