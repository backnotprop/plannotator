import { useRef, useState } from 'react';
import { newUuid } from '@plannotator/ui/utils/uuid';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';
import { inboxApi } from '../api';

export function GoalReply({ chat, goal }: { chat: InboxThread; goal: InboxCoordinatorAsk }) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  const pending = useRef<{ message: string; key: string; words: string } | null>(null);
  const send = async () => {
    const words = draft.trim();
    if (!words || sending) return;
    if (pending.current?.words !== words) {
      const message = chat.messages.findLast(m => m.author.kind === 'agent')?.id ?? goal.message_id;
      pending.current = { message, key: newUuid(), words };
    }
    const { message, key } = pending.current;
    field.current?.focus({ preventScroll: true });
    setDraft('');
    setSending(true);
    setNotice('');
    try {
      const result = await inboxApi.reply(message, { words, questions: [], idempotency_key: key, goal: goal.key });
      pending.current = null;
      setNotice(result.held ? 'Waiting for the other computer' : 'Sent to coordinator');
    } catch (error) {
      setDraft(next => next ? draft + '\n\n' + next : draft);
      setNotice(error instanceof Error ? error.message : 'Couldn’t send. Try again.');
    } finally {
      setSending(false);
    }
  };
  return <form className="ib-goal-reply" onSubmit={event => { event.preventDefault(); void send(); }}>
    <textarea ref={field} rows={2} value={draft} aria-label="Reply about this goal" placeholder="Reply about this goal…"
      onChange={event => { setNotice(''); setDraft(event.target.value); }} />
    <div>
      <small role="status">{notice}</small>
      <button type="submit" onMouseDown={event => event.preventDefault()} disabled={sending || !draft.trim()}>{sending ? 'Sending…' : goal.state === 'complete' ? 'Reply and reopen' : 'Reply'}</button>
    </div>
  </form>;
}
