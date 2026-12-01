/**
 * A delivery line's words, as every place that draws one draws them: the reply's own line, the owner's and each
 * tagged session's line under a reply that tags agents. A line with a command (`link`: an agy conversation not
 * linked yet) ends with that command as code and its Copy right after it, so it never ends in "run:" with nothing
 * after it. A place that can only show plain text uses `deliveryLinePlainText`.
 *
 * `children` are the line's buttons (Take back, Send now). With a command they go with the command and its Copy,
 * one unit after the words (`ib-dl-tail`): the line is one row when it fits, else the words, then the command with
 * every button; never one button alone on a row. Without one they follow the words, as they always did.
 * `icon`: the reply's own line, which draws its state's icon before the words (`ib-dl-main`).
 */
import type { ReactNode } from 'react';
import { INBOX_LINK_COMMAND_COPY, type DeliveryLine } from '../deliveryLine';
import { Icon } from '../icons';
import { CopyCommand } from './RestartNote';

export function DeliveryLineText({ line, icon = false, words, children }: { line: Pick<DeliveryLine, 'text' | 'command' | 'state' | 'ended'>; icon?: boolean; words?: ReactNode; children?: ReactNode }) {
  const command = words ? undefined : line.command;
  const text = words || (
    <span className="ib-dl-text">
      {line.text}
      {command && (
        <>
          {' '}
          <span className="ib-dl-tail">
            <code className="ib-rl-wrap ib-dl-cmd">{command}</code>
            <span className="ib-dl-btns">
              <span className="ib-rl-inline-copy">
                <CopyCommand text={command} label={INBOX_LINK_COMMAND_COPY.label} announcement={INBOX_LINK_COMMAND_COPY.announcement} />
              </span>
              {children}
            </span>
          </span>
        </>
      )}
    </span>
  );
  const shown = icon ? (
    <span className="ib-dl-main">
      <Icon name={line.state === 'undelivered' ? 'warn' : line.ended || line.state === 'queued' ? 'clock' : line.state === 'sending' ? 'send' : 'check'} size={14} />
      {text}
    </span>
  ) : (
    text
  );
  return (
    <>
      {shown}
      {!command && children}
    </>
  );
}
