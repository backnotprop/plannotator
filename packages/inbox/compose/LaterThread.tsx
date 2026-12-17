/**
 * A scheduled New message opened (Send later, docs/agent-guides/inbox-later.md): an ordinary thread page with its
 * title, the person's message as the waiting line (its first words and when; pointed at, Send now, Edit, Cancel) and
 * its files, and nothing else: no agent is there yet, so there is no reply box. At its time it becomes the thread it
 * started, in place; cancelled (here, or in another window), the page closes.
 */
import { useEffect } from 'react';
import { useLaterRecord } from '../data/later';
import { inboxUrl, machineOf } from '../inboxUrl';
import { Icon } from '../icons';
import { LaterLine } from './LaterLines';
import type { ThreadSlotHost } from '../thread/slotHost';

/** The pane's slot for a scheduled New message's id (thread/ThreadSlot.tsx): closes as a thread does, follows it once sent. */
export function LaterSlot({ threadId, host }: { threadId: string; host: ThreadSlotHost }) {
  const onClose = host.fromCard ? host.backToCard : () => host.close({ ...host.route, thread: null, file: null });
  return <LaterThread id={threadId} phone={host.phone} backLabel={host.listTitle} onClose={onClose} onSent={(thread) => host.go({ ...host.route, thread, file: null })} />;
}

export function LaterThread({ id, phone, backLabel, onClose, onSent }: { id: string; phone: boolean; backLabel: string; onClose: () => void; onSent: (threadId: string) => void }) {
  const record = useLaterRecord(id);
  const sentTo = record && record !== 'gone' && record.state === 'sent' ? (record.sent?.thread_id ?? null) : null;
  const gone = record === 'gone';
  useEffect(() => {
    if (sentTo) onSent(sentTo);
    else if (gone) onClose();
    // Once: the page leaves as its record does.
  }, [sentTo, gone]); // eslint-disable-line react-hooks/exhaustive-deps
  const row = record && record !== 'gone' ? record : null;
  const words = row?.words.trim() ?? '';
  const title = row?.thread_name?.trim() || words.split('\n').find((line) => line.trim())?.trim() || 'New message';
  return (
    <section className="ib-pane" aria-label={title} data-later-thread={id}>
      <div className="ib-phead">
        {phone && (
          <button type="button" className="ib-pback" onClick={onClose} aria-label={`Back to ${backLabel}`} data-phone-back="">
            <Icon name="chevL" size={18} />
            <span className="ib-pback-l">{backLabel}</span>
          </button>
        )}
        <h2 className="ib-phsubj ib-subject" dir="auto" tabIndex={-1} data-header-subject="">
          <span className="ib-phsubj-t" data-header-title="">{row ? title : ''}</span>
        </h2>
        {!phone && (
          <>
            <span className="ib-vsep" aria-hidden="true" />
            <button type="button" className="ib-iconbtn" onClick={onClose} aria-label="Close the thread">
              <Icon name="x" />
            </button>
          </>
        )}
      </div>
      <div className="ib-pbody ib-later-page">
        {row && (
          <>
            {row.files.length > 0 && (
              <div className="ib-later-files" data-later-files="">
                {row.files.map((upload) => (
                  <img key={upload} src={inboxUrl(`/uploads/${encodeURIComponent(upload)}/image`, undefined, machineOf(id))} alt="" onError={(event) => (event.currentTarget.hidden = true)} />
                ))}
              </div>
            )}
            <div className="ib-later-lines" data-later-lines="">
              <LaterLine row={row} />
            </div>
          </>
        )}
      </div>
    </section>
  );
}
