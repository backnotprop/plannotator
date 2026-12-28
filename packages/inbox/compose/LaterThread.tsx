/**
 * A scheduled New message opened (Send later, docs/agent-guides/inbox-later.md): an ordinary thread page with what will
 * go out, drawn as the person's own message in a thread: "You in harbor · to Claude Code · Opus" (To as New message
 * showed it: agent, model, and the computer when it is another one), the whole message, its files as the usual tiles,
 * and under it the waiting line (when; pointed at, Send now, Edit, Cancel). No reply box: no agent is there yet. At its
 * time it becomes the thread it started, in place, and that thread's row comes into the list (data/later.ts); cancelled
 * (here, or in another window), the page closes.
 */
import { useEffect, useRef } from 'react';
import type { InboxLaterRow } from '@plannotator/core/inbox-later';
import { withoutInboxThreadMentions } from '@plannotator/core/inbox-thread-mention';
import type { InboxAttachmentState } from '@plannotator/core/inbox-attachments';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { CLAUDE_FALLBACK_MODELS, CODEX_FALLBACK_MODELS, modelLabel } from '@plannotator/core/model-catalog';
import { laterBecameThread, useLaterRecord } from '../data/later';
import { linkedMachineFacts, machineOf } from '../inboxUrl';
import { Icon } from '../icons';
import { LaterLine } from './LaterLines';
import { hostLabel } from './model';
import { HeadMark } from '../parts/MessageHead';
import { drawMessageBody, type MessageBodyData } from '../parts/MessageBodyView';
import { passedUpActs } from '../coordinator/passedUpBody';
import { AttachmentTiles } from '../components/AttachmentTiles';
import { attachmentImageUrl } from '../attachments';
import { outsideImageUrl } from '../images';
import type { ThreadSlotHost } from '../thread/slotHost';

const NO_COUNTS: ReadonlyMap<string, number> = new Map();
const nothing = () => {};

/** The pane's slot for a scheduled New message's id (thread/ThreadSlot.tsx): closes as a thread does, follows it once sent. */
export function LaterSlot({ threadId, host }: { threadId: string; host: ThreadSlotHost }) {
  const onClose = host.fromCard ? host.backToCard : () => host.close({ ...host.route, thread: null, file: null });
  return <LaterThread id={threadId} phone={host.phone} backLabel={host.listTitle} onClose={onClose} onSent={(thread) => host.go({ ...host.route, thread, file: null })} />;
}

/** To's words as New message showed them: the agent, its model, and another computer by name. */
export function laterToWords(row: Pick<InboxLaterRow, 'id' | 'to'>): string {
  const model = row.to?.model ? modelLabel([...CLAUDE_FALLBACK_MODELS, ...CODEX_FALLBACK_MODELS], row.to.model) : null;
  const machine = machineOf(row.id);
  return [row.to?.host ? hostLabel(row.to.host) : 'an agent', model, machine ? linkedMachineFacts(machine)?.name : null].filter(Boolean).join(' · ');
}

/** Its files, as a sent message's tiles: a picture opens whole in a tab of its own. */
function laterFiles(row: InboxLaterRow): InboxAttachmentState[] {
  return (row.uploads ?? []).map((upload) => ({
    id: upload.upload_id, message_id: row.id, path: '', named_path: null, name: upload.name, kind: upload.kind,
    sent_sha256: upload.sha256, size: upload.size, sent_at: upload.created_at, sent_mtime: upload.created_at,
    ...(upload.media_type ? { media_type: upload.media_type } : {}), ...(upload.width ? { width: upload.width, height: upload.height } : {}),
    current: { sha256: upload.sha256, size: upload.size, mtime: upload.created_at }, changed_since_sent: false, unavailable: null,
  }));
}

/** What will go out, as the person's message in a thread is drawn (parts/MessageHead.tsx, parts/MessageBodyView.tsx). */
function LaterMessage({ row }: { row: InboxLaterRow }) {
  const message: InboxMessageWire = { id: row.id, project_id: '', thread_id: row.id, reply_to: null, author: { kind: 'person' }, subject: null, body: row.words, created_at: row.created_at, resolved_at: null, idempotency_key: null };
  const acts = useRef(passedUpActs({ change: nothing, tryPrototype: nothing, openThread: nothing, comments: { annotations: [], onSave: async () => false } }));
  const files = laterFiles(row);
  const open = (file: InboxAttachmentState) => void window.open(outsideImageUrl(attachmentImageUrl(file)), '_blank', 'noopener');
  const body: MessageBodyData = {
    message, answers: new Map(), footers: [], replaced: [], readOnly: true, live: false, sentAnswers: undefined, sentActions: undefined,
    files: null, personMessageIds: null, root: '', threadAttachments: [], repo: null, codeReview: false, notes: null, refRepo: null,
    name: 'You', comments: null, openComment: null, revealedComment: null, side: false, fileRefs: false, acts,
  };
  return (
    <article className="ib-message" data-author="person" data-later-message="">
      <div className="ib-fline ib-is-open">
        <span className="ib-a11y-skip">
          <HeadMark message={message} bare />
        </span>
        <span className="ib-fl-nm ib-who">You</span>
        <span className="ib-fl-meta">
          {row.to?.project && (
            <span className="ib-fl-in">
              in <bdi>{row.to.project}</bdi>{' '}
            </span>
          )}
          <span className="ib-fl-to">
            <span className="ib-to-sep">·</span> <span className="ib-to" data-later-to="">to {laterToWords(row)}</span>
          </span>
        </span>
      </div>
      <div className="ib-msg">
        {row.words.trim() && drawMessageBody(body)}
        {files.length > 0 && <AttachmentTiles attachments={files} annotationCounts={NO_COUNTS} onOpen={(file) => file.kind === 'image' && open(file)} />}
        {/* Where a sent message's delivery line stands: when it goes, and Send now, Edit, Cancel. */}
        <div className="ib-later-lines" data-later-lines="">
          <LaterLine row={row} words={false} />
        </div>
      </div>
    </article>
  );
}

export function LaterThread({ id, phone, backLabel, onClose, onSent }: { id: string; phone: boolean; backLabel: string; onClose: () => void; onSent: (threadId: string) => void }) {
  const record = useLaterRecord(id);
  const sentTo = record && record !== 'gone' && record.state === 'sent' ? (record.sent?.thread_id ?? null) : null;
  const gone = record === 'gone';
  useEffect(() => {
    // Sent: the thread it became, in place, and its row in the list at once (the person's own act, never held).
    if (sentTo) laterBecameThread(sentTo), onSent(sentTo);
    else if (gone) onClose();
    // Once: the page leaves as its record does.
  }, [sentTo, gone]); // eslint-disable-line react-hooks/exhaustive-deps
  const row = record && record !== 'gone' ? record : null;
  const words = withoutInboxThreadMentions(row?.words ?? '').trim();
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
      <div className="ib-pbody">
        {row && (
          <LaterMessage row={row} />
        )}
      </div>
    </section>
  );
}
