/**
 * A Send on its way, drawn as the person's own reply is (data/actions/sendDraw.ts): their words, and "Sending…" in
 * place of the delivery line, as a reply held for another machine (HeldWrites.tsx). It goes once the reply lands
 * (the thread draws it) or the Send stops (the words are still in the box, which says why).
 */
import type { MachineView, OutboxView } from '../api';
import type { SendDrawn } from '../data/actions/sendDraw';
import { Icon } from '../icons';
import { outboxLine } from '../machines';

export function SendingReply({ sends, held, machine }: { sends: readonly SendDrawn[]; held: readonly OutboxView[]; machine: Pick<MachineView, 'name' | 'state'> | null }) {
  const shown = sends.filter((send) => send.failed || (send.words.trim() !== '' && !held.some((entry) => (entry.key === send.key || entry.words?.trim() === send.words.trim()) && outboxLine(entry, machine) !== null)));
  return (
    <>
      {shown.map((send) => (
        <article key={send.key} className="ib-message" data-author="person" data-message-article={send.key} data-sending={send.failed ? undefined : ''}>
          <div className="ib-fline ib-is-open">
            <span className="ib-mk ib-big" aria-hidden="true">
              <Icon name="reply" />
            </span>
            <span className="ib-fl-nm ib-who">You</span>
          </div>
          <div className="ib-msg">
            <p className="ib-held-words" dir="auto">
              {send.words}
            </p>
            {send.failed ? <FailedReply failure={send.failed} /> : <div className="ib-delivered" data-delivery="queued">
              <span className="ib-dl-main">
                <Icon name="send" size={14} />
                <span className="ib-dl-text">Sending…</span>
              </span>
            </div>}
          </div>
        </article>
      ))}
    </>
  );
}

export function FailedReply({ failure }: { failure: NonNullable<SendDrawn['failed']> }) {
  return (
    <div className="ib-delivered" data-send-failed="" role="alert">
      <span>{failure.line}</span>
      <span className="ib-dl-acts">
        <button type="button" className="ib-sendnow" onClick={failure.retry}>Try again</button>
        <button type="button" className="ib-mut" onClick={failure.dismiss}>Dismiss</button>
      </span>
    </div>
  );
}
