import { useRef, type ReactNode } from 'react';
import type { InboxAttachment, InboxAttachmentState, InboxInlineImage } from '@plannotator/core/inbox-attachments';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { inboxViewKind } from '../attachments';
import { ArtifactPinButton } from '../components/ArtifactPinButton';
import { FullViewBar } from '../components/FullViewBar';
import { FullScreenMore } from '../components/OpenIn';
import { ViewHead } from '../components/ViewHead';
import { ReuseButton } from '../reuse';

/**
 * The record of a file this thread's messages carry (attached, or an image their text shows), before the thread's
 * files are read: its kind already says which view it opens in (side or full screen).
 */
export function carriedFile(messages: readonly InboxMessageWire[], fileId: string): InboxAttachment | InboxInlineImage | null {
  return carriedWithMessage(messages, fileId)?.file ?? null;
}

function carriedWithMessage(messages: readonly InboxMessageWire[], fileId: string): { file: InboxAttachment | InboxInlineImage; messageId: string } | null {
  for (const m of messages) {
    const found = m.attachments?.find((a) => a.id === fileId) ?? m.inline_images?.find((a) => a.id === fileId);
    if (found) return { file: found, messageId: m.id };
  }
  return null;
}

/** The route's file is one this thread's messages carry. */
export function fileNamedIn(messages: readonly InboxMessageWire[], fileId: string): boolean {
  return carriedFile(messages, fileId) !== null;
}

const noop = () => {};

/** The files the thread's messages carry, in thread order: the position `N/M` the bar will show. */
function carriedPosition(messages: readonly InboxMessageWire[], fileId: string): { index: number; total: number } {
  const ids = messages.flatMap((m) => [...(m.attachments ?? []), ...(m.inline_images ?? [])].map((a) => a.id));
  return { index: Math.max(0, ids.indexOf(fileId)), total: ids.length };
}

export interface FilePanePendingProps {
  /** Full screen (the pane's own `full`), and a phone. */
  full: boolean;
  phone: boolean;
  /** The file can only be full screen (a phone, a stacked window): the bar leads with Back, and has no Side by side. */
  locked: boolean;
  /** × and Escape's last rung close the file (a full screen opened from the thread alone, the Artifacts page). */
  exitCloses: boolean;
  messages: readonly InboxMessageWire[];
  fileId: string;
  pin: { threadId: string; key: string };
  /** A question's picture choices the file was opened over: the bar's `N/M` counts those. */
  option: { index: number; total: number } | null;
  onClose: () => void;
  onExitFull: () => void;
  onSide: () => void;
  onFull: () => void;
}

/**
 * The file pane while the thread's files are still being read (a tile on the Artifacts page, a link, Back). The route
 * names the file, so the thread takes its column beside the file from the first frame, and this draws the pane as it
 * will be: the same section classes (AttachmentPane's), the same bar (FullViewBar in full screen, ViewHead beside the
 * thread) with the file's name and its controls in their places, an image's grey stage. Only the way out answers
 * (Back, ×, the view switch); the file's own controls wait, inert, until the pane itself comes and fills the content.
 * Without it the thread drew full width, then jumped into its column when the files arrived; a full screen file was a
 * blank white window until then.
 */
export function FilePanePending(props: FilePanePendingProps) {
  const { full, phone, locked, messages, fileId } = props;
  const commentsRef = useRef<HTMLButtonElement>(null);
  const carried = carriedWithMessage(messages, fileId);
  if (!carried) return null;
  const record = carried.file;
  const kind = inboxViewKind(record.kind, record.name);
  const takesComments = kind !== 'pdf' && kind !== 'file';
  // What the controls draw from: the record as the thread's messages carry it (the controls are inert until the file comes).
  const state: InboxAttachmentState = { ...record, message_id: carried.messageId, current: null, changed_since_sent: false, unavailable: null };
  const position = props.option ?? carriedPosition(messages, fileId);
  const waiting = (node: ReactNode) => (
    <span style={{ display: 'contents' }} inert>
      {node}
    </span>
  );
  const pin = <ArtifactPinButton threadId={props.pin.threadId} artifactKey={props.pin.key} name={record.name} surface="bar" big={phone && full} />;
  return (
    <section
      className={`ib-view${full ? ' ib-full ib-fullview ib-wlayer' : ''}${phone ? ' ib-phone' : ''}${takesComments ? '' : ' ib-nopanel'}`}
      aria-label={record.name}
      aria-busy="true"
      data-file-pending=""
      data-full-view={full ? '' : undefined}
    >
      {full ? (
        <FullViewBar
          phone={phone}
          state="pinned"
          onState={noop}
          announce={noop}
          armed={false}
          onToggleArmed={kind === 'html' ? noop : undefined}
          comments={takesComments ? { count: 0, open: false, controls: '', onToggle: noop, buttonRef: commentsRef } : null}
          handleCount={0}
          changed={false}
          position={position.total > 1 ? { index: position.index, total: position.total, name: record.name, open: false, peekId: '', onOpenChange: noop } : null}
          reuse={waiting(
            <>
              {!(phone && kind === 'html') && pin}
              <ReuseButton file={state} surface="bar" big={phone} />
            </>,
          )}
          more={waiting(<FullScreenMore attachment={state} version="current" surface="tab" phone={phone} open={false} onOpenChange={noop} versionAction={null} />)}
          moreOpen={false}
          leave={locked ? { kind: 'back', onLeave: props.onClose } : { kind: 'exit', onLeave: props.onSide }}
          onExitFull={locked ? undefined : props.exitCloses ? props.onClose : props.onExitFull}
          exitCloses={props.exitCloses}
          chord={null}
          pending
        />
      ) : (
        // The file's own controls (pin, reuse, Open in, Download) come with the file, into the gap before the view switch:
        // drawn now, they would move left as the others arrive.
        <ViewHead name={record.name} showName={position.total <= 1} from="" folded={false} fullLocked={locked} onKeepView={props.onSide} onFull={props.onFull} onClose={props.onClose} />
      )}
      {!full && <div />}
      <div className="ib-vbody">
        <div className="ib-docarea">
          {/* An image's stage, grey as the viewer's (ImageAttachmentView), empty until the picture comes: no spinner, no words. */}
          {kind === 'image' && (
            <div className="ib-imgview">
              <div className="ib-imgstage" />
            </div>
          )}
        </div>
        {/* The comments column beside the file, empty until the file comes. */}
        {!full && takesComments && <div className="ib-apanel" />}
      </div>
    </section>
  );
}
