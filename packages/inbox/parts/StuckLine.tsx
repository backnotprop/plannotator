import { inboxStuckNeedsYou, inboxStuckWords, type InboxSessionStuck } from '@plannotator/core/inbox-session-stuck';
import { useEffect, useState } from 'react';

/**
 * Under a delivered reply: its session has not answered and will not on its own (the row's `session_stuck`, decided
 * by the Inbox that owns the session; core inbox-session-stuck.ts). What is going on and what to do, in plain words.
 * Only for the reply it is about. A long turn ("working for N min") is said quietly and counts its minutes here.
 */
export function StuckLine({ stuck, messageId, name }: { stuck: InboxSessionStuck | null | undefined; messageId: string; name: string }) {
  const [now, setNow] = useState(() => Date.now());
  const busy = stuck?.kind === 'busy';
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [busy]);
  if (!stuck || stuck.message_id !== messageId) return null;
  const words = inboxStuckWords(stuck, name, busy ? now : Date.now());
  return (
    <div className="ib-stuck" data-stuck={stuck.kind} data-quiet={inboxStuckNeedsYou(stuck.kind) ? undefined : ''} role="status">
      <span className="ib-stuck-text">{words.text}</span>
      {words.hint && <span className="ib-stuck-hint">{words.hint}</span>}
    </div>
  );
}

/** The list's mark for a stuck session ("Not answering", "Waiting in terminal"), with the full words on hover. */
export function StuckMark({ stuck, name }: { stuck: InboxSessionStuck; name: string }) {
  const words = inboxStuckWords(stuck, name, Date.now());
  if (!words.label) return null;
  return (
    <span className="ib-gone ib-rended ib-rstuck" data-row-stuck={stuck.kind} title={words.hint ? `${words.text} ${words.hint}` : words.text}>
      {words.label}
    </span>
  );
}
