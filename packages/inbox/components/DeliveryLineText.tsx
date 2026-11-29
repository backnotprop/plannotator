/**
 * A delivery line's words, as every place that draws one draws them: the reply's own line, the owner's and each
 * tagged session's line under a reply that tags agents. A line with a command (`link`: an agy conversation not
 * linked yet) ends with that command as code and its Copy right after it, so it never ends in "run:" with nothing
 * after it. A place that can only show plain text uses `deliveryLinePlainText`.
 */
import { INBOX_LINK_COMMAND_COPY, type DeliveryLine } from '../deliveryLine';
import { CopyCommand } from './RestartNote';

export function DeliveryLineText({ line }: { line: Pick<DeliveryLine, 'text' | 'command'> }) {
  return (
    <span className="ib-dl-text">
      {line.text}
      {line.command && (
        <>
          {' '}
          <code className="ib-rl-wrap ib-dl-cmd">{line.command}</code>{' '}
          <span className="ib-rl-inline-copy">
            <CopyCommand text={line.command} label={INBOX_LINK_COMMAND_COPY.label} announcement={INBOX_LINK_COMMAND_COPY.announcement} />
          </span>
        </>
      )}
    </span>
  );
}
