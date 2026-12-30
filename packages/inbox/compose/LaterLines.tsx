/**
 * A message waiting to be sent later: ONE quiet line at the end of its thread (thread/SendStrip.tsx), its first
 * words and when it sends. Pointed at (or focused, or pressed on a phone): Send now, Edit, Cancel in one group right
 * after the words. Edit and Cancel put the words and files back in the box as its draft (Edit keeps the time on Send).
 * Late: "Sent late, your Mac was asleep". Couldn't be sent: the reason and Try again. An agent's: OK and Cancel.
 */
import { useState } from 'react';
import { inboxLaterLine, type InboxLaterRow } from '@plannotator/core/inbox-later';
import { withoutInboxThreadMentions } from '@plannotator/core/inbox-thread-mention';
import { laterAct, useLaterRows, type LaterOp } from '../data/later';
import { Icon } from '../icons';
import { openComposer } from './openComposer';

const DAY_MS = 86_400_000;

/** `words` false: the message is drawn above it (a scheduled New message's page), so the line says only when. */
export function LaterLine({ row, words = true }: { row: InboxLaterRow; words?: boolean }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = (op: LaterOp | 'edit') => {
    setBusy(true);
    setError(null);
    laterAct(row, op).then(
      (answer) => {
        setBusy(false);
        // A New message's Edit: New message again, with its words, files, agent, project and the time on Send.
        if (op === 'edit' && row.kind === 'new' && answer.draft) openComposer({ body: answer.draft.body, draft: { ...answer.draft, status: answer.draft.to ? 'live' : 'none' } });
      },
      (cause: unknown) => {
        setBusy(false);
        setError(cause instanceof Error && cause.message ? cause.message : 'That did not work. Try again.');
      },
    );
  };
  const waiting = row.state === 'waiting' && !row.needs_ok;
  const lasting = row.needs_ok || row.state === 'failed';
  const button = (op: LaterOp | 'edit', label: string) => (
    <button type="button" className="ib-later-act" disabled={busy} onClick={() => act(op)} data-later-act={op}>
      {label}
    </button>
  );
  return (
    <div
      className="ib-later-line"
      data-later-line={row.state}
      data-later-ok={row.needs_ok ? '' : undefined}
      data-open={open ? '' : undefined}
      // A phone has no pointing: a press on the line shows its actions.
      onClick={(event) => {
        if (!(event.target as HTMLElement).closest('button')) setOpen((was) => !was);
      }}
    >
      <Icon name={row.state === 'failed' ? 'warn' : 'clock'} size={13} />
      {words && <span className="ib-later-words" dir="auto">{withoutInboxThreadMentions(row.words).trim() || (row.files.length > 0 ? `${row.files.length} file${row.files.length === 1 ? '' : 's'}` : '')}</span>}
      <span className="ib-later-when">{error ?? inboxLaterLine(row)}</span>
      {row.state !== 'sent' && row.state !== 'sending' && (
        <span className="ib-later-acts" data-lasting={lasting ? '' : undefined}>
          {row.needs_ok && button('ok', 'OK')}
          {row.state === 'failed' && button('retry', 'Try again')}
          {waiting && button('send_now', 'Send now')}
          {!row.needs_ok && button('edit', 'Edit')}
          {button('cancel', 'Cancel')}
        </span>
      )}
    </div>
  );
}

/** The thread's waiting messages, oldest time first; one sent late stays a day. */
export function LaterLines({ threadId }: { threadId: string }) {
  const rows = useLaterRows(threadId).filter((row) => row.state !== 'sent' || Date.now() - Date.parse(row.sent?.at ?? '') < DAY_MS);
  if (rows.length === 0) return null;
  return (
    <div className="ib-later-lines" data-later-lines="">
      {rows.map((row) => (
        <LaterLine key={row.id} row={row} />
      ))}
    </div>
  );
}
