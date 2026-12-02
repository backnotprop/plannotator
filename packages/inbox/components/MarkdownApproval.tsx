import { useRef, useState } from 'react';
import type { InboxAttachmentDecision } from '@plannotator/core/inbox-types';
import { inboxApi, InboxHeldError } from '../api';
import { useHeldWrite } from './heldWrite';

/** Mounted for one rendered revision; a new file or revision gets a fresh note and status. */
export function MarkdownApproval({ messageId, decision, approved, readOnly }: {
  messageId: string;
  decision: InboxAttachmentDecision;
  approved: boolean;
  readOnly?: boolean;
}) {
  const sending = useRef(false);
  const [status, setStatus] = useState<'ready' | 'sending' | 'held' | 'approved'>('ready');
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const held = useHeldWrite(setError);
  async function approve() {
    if (sending.current) return;
    sending.current = true;
    setStatus('sending');
    setError('');
    try {
      const result = await inboxApi.reply(messageId, {
        idempotency_key: `approve-${decision.attachment_id}-${decision.content_sha256}`,
        attachment_decision: decision, words: note?.trim() ?? '', questions: [],
      });
      if (result.held) {
        setStatus('held');
        held.say(new InboxHeldError(result.held, null), '', { delivered: () => setStatus('ready'), lost: () => setStatus('ready') });
      } else if ((result.reply as { attachment_decision?: InboxAttachmentDecision } | null)?.attachment_decision?.content_sha256 === decision.content_sha256) setStatus('approved');
      else throw new Error('The Inbox did not confirm this approval.');
    } catch (cause) {
      setStatus('ready');
      setError(cause instanceof Error ? cause.message : 'The approval could not be sent.');
    } finally {
      sending.current = false;
    }
  }
  if (approved || status === 'approved') return <div className="ib-codehint" role="status">You approved this version.</div>;
  if (readOnly) return null;
  return <div className="ib-codehint">
    <button type="button" className="ib-btn" disabled={status === 'sending' || status === 'held'} onClick={() => void approve()}>
      {status === 'sending' ? 'Sending…' : 'Approve this version'}
    </button>
    {note === null
      ? <button type="button" className="ib-btn" onClick={() => setNote('')}>Add a note</button>
      : <input aria-label="Approval note" placeholder="Approval note" value={note} onChange={e => setNote(e.target.value)} />}
    {held.view(error, text => <span role="alert">{text}</span>)}
  </div>;
}
