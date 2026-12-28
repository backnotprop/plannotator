import { inboxStuckWords, type InboxSessionStuck } from '@plannotator/core/inbox-session-stuck';

/**
 * Under a delivered reply: a safety check stopped its session's last turn, so it will not answer on its own (the
 * row's `session_stuck`, decided by the Inbox that owns the session; core inbox-session-stuck.ts). Only for the reply
 * it is about.
 */
export function StuckLine({ stuck, messageId, name }: { stuck: InboxSessionStuck | null | undefined; messageId: string; name: string }) {
  if (!stuck || stuck.message_id !== messageId) return null;
  const words = inboxStuckWords(name);
  return (
    <div className="ib-stuck" data-stuck={stuck.kind} role="status">
      <span className="ib-stuck-text">{words.text}</span>
      <span className="ib-stuck-hint">{words.hint}</span>
    </div>
  );
}

/** The list's mark for it ("Not answering"), with the full words on hover. */
export function StuckMark({ stuck, name }: { stuck: InboxSessionStuck; name: string }) {
  const words = inboxStuckWords(name);
  return (
    <span className="ib-gone ib-rended ib-rstuck" data-row-stuck={stuck.kind} title={`${words.text} ${words.hint}`}>
      {words.label}
    </span>
  );
}
