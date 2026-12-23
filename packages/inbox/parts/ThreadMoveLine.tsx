/**
 * One line in a thread's run of messages that says who the thread is with now (thread/threadMoves.ts): "You handed
 * this thread to [mark] Pi · 4:20 PM · Undo", "You added [mark] Pi to this thread · 4:20 PM" (approval
 * "inbox-tag-handoff"), and "You removed [mark] webhooks from this thread · 3:04 PM" (approval
 * "inbox-remove-agent-from-thread"). In a thread of several agents an add and a removal take the quiet form: no icon
 * and no mark ("You added Retry worker · 4:20 PM", the header's names). Where an agent did it by command, the line
 * names that agent ("Codex · Mini removed …", "Codex · Mini added this thread to Priority").
 */
import type { ReactNode } from 'react';
import { HostMark, Icon } from '../icons';
import { CloudAccountMark } from '../cloud/accountMarks';
export { CloudMoveLive } from '../cloud/CloudMoveLive';
import type { ThreadMove } from '../thread/threadMoves';

export function ThreadMoveLine({
  move,
  time,
  quiet,
  held,
  undo,
}: {
  move: ThreadMove;
  /** The line's time, as the thread shows times. */
  time: string;
  /** A thread of several agents: an add or a removal without icon or mark. */
  quiet: boolean;
  /** A hand-off still inside its Undo window. */
  held?: boolean;
  /** A held hand-off's Undo: busy while it goes, and why it failed (`view`: drawn as a status while it waits for the thread's linked computer). */
  undo?: { busy: boolean; error: string | null; view?: (line: string | null, error: (text: string) => ReactNode) => ReactNode; onUndo: () => void } | null;
}) {
  if (move.kind === 'moved' || move.kind === 'back') return <CloudMovedLine move={move} time={time} />;
  if (move.kind === 'priority') {
    return (
      <div className="ib-tmove" data-thread-move="priority" data-quiet="">
        <span className="ib-tmove-t">
          {move.by} added this thread to Priority<span className="ib-tmove-tm"> · {time}</span>
        </span>
      </div>
    );
  }
  const plain = quiet && move.kind !== 'handoff';
  // An agent's command did it: the line names that agent, never "You".
  const who = move.by ? `${move.by} ` : 'You ';
  return (
    // One block of text: the sentence wraps as words; the time and Undo stay together, and in a narrow thread they
    // take the next line, with no dot at its start (inbox.css).
    <div className="ib-tmove ib-tmove-text" data-thread-move={move.kind} data-held={held ? '' : undefined} data-quiet={plain ? '' : undefined}>
      {!plain && <Icon name={move.kind === 'handoff' ? 'forward' : move.kind === 'removed' ? 'minus' : 'plus'} size={14} />}
      <span className="ib-tmove-t">
        {who}
        {move.kind === 'handoff' ? 'handed this thread to ' : move.kind === 'removed' ? 'removed ' : 'added '}
        {!plain && <HostMark host={move.host} agent={move.session} noStatus />}
        <b>{move.names}</b>
        {move.kind === 'removed' ? ' from this thread' : move.kind === 'added' && !plain ? ' to this thread' : ''}
      </span>
      <span className="ib-tmove-when">
        <span className="ib-tmove-lead"> · </span>
        <span className="ib-tmove-tm">{time}</span>
        {held && undo && (
          <>
            <span className="ib-tmove-sep" aria-hidden="true">
              {' · '}
            </span>
            <button type="button" className="ib-tmove-undo" data-handoff-undo="" disabled={undo.busy} onClick={undo.onUndo}>
              Undo
            </button>
          </>
        )}
      </span>
      {undo?.view
        ? undo.view(undo.error, (text) => (
            <span className="ib-error" role="alert">
              {text}
            </span>
          ))
        : undo?.error && (
            <span className="ib-error" role="alert">
              {undo.error}
            </span>
          )}
    </div>
  );
}

const files = (n: number) => `${n} uncommitted file${n === 1 ? '' : 's'}`;

/**
 * A move to boat and back (server inbox-cloud-move.ts), as drawn in the Cloud agents proposal: "You moved Claude Code
 * to boat. Branch passkeys and 3 uncommitted files went with it." and "You brought Claude Code back to MacBook. The 2
 * commits and the conversation came with it."
 */
function CloudMovedLine({ move, time }: { move: ThreadMove; time: string }) {
  const c = move.cloud!;
  let what: string;
  if (move.kind === 'moved') {
    what = `Branch ${c.branch}${c.uncommitted > 0 ? ` and ${files(c.uncommitted)}` : ''} went with it.`;
  } else {
    const parts = [c.commits ? `The ${c.commits === 1 ? 'commit' : `${c.commits} commits`}` : null, c.uncommitted > 0 ? files(c.uncommitted) : null].filter((p): p is string => !!p);
    const work = parts.length ? `${parts.join(', ')} and the conversation came with it.` : 'The conversation came with it.';
    what = c.aside ? `${work} They are on branch ${c.aside}, since ${c.branch} changed here meanwhile.` : work;
  }
  return (
    <div className="ib-tmove ib-cmoved" data-thread-move={move.kind}>
      {move.kind === 'moved' ? (
        <span className="ib-tmove-mark">
          <CloudAccountMark provider="boat" />
        </span>
      ) : (
        <Icon name="laptop" size={14} />
      )}
      <span className="ib-tmove-t">
        {move.kind === 'moved' ? 'You moved ' : 'You brought '}
        {move.names}
        {move.kind === 'moved' ? ' to ' : ' back to '}
        <b>{move.kind === 'moved' ? 'boat' : (c.computer ?? 'this computer')}</b>. {what}
      </span>
      <span className="ib-cmoved-tm">{time}</span>
    </div>
  );
}
