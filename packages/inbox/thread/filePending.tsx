import { HtmlSurfaceControls } from '@plannotator/ui/components/HtmlSurfaceControls';
import { useMemo, useRef, type ReactNode } from 'react';
import type { InboxAttachment, InboxAttachmentState, InboxInlineImage } from '@plannotator/core/inbox-attachments';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { inboxViewKind } from '../attachments';
import { ArtifactPinButton } from '../components/ArtifactPinButton';
import { AttachmentStepper } from '../components/AttachmentStepper';
import { FullScreenComposer, type FullScreenComposerValue } from '../components/FullScreenComposer';
import { FullViewBar } from '../components/FullViewBar';
import { FullScreenMore, OpenInControl, type OpenInSurface } from '../components/OpenIn';
import { Tip } from '../components/Tip';
import { ViewHead } from '../components/ViewHead';
import { fileDraftKey } from '../fileCommentDrafts';
import { useInboxFileSource } from '../fileSource';
import { Icon } from '../icons';
import { ReuseButton } from '../reuse';
import { attachmentSequence, stepIndexOf } from '../stepping';
import { CommentRowShell } from './commentRowShell';
import { useFileFootVar } from './fileFootVar';

/**
 * The record of a file this thread's messages carry (attached, or an image their text shows), before the thread's
 * files are read: its kind already says which view it opens in (side or full screen).
 */
export function carriedFile(messages: readonly InboxMessageWire[], fileId: string): InboxAttachment | InboxInlineImage | null {
  for (const m of messages) {
    const found = m.attachments?.find((a) => a.id === fileId) ?? m.inline_images?.find((a) => a.id === fileId);
    if (found) return found;
  }
  return null;
}

/** The route's file is one this thread's messages carry. */
export function fileNamedIn(messages: readonly InboxMessageWire[], fileId: string): boolean {
  return carriedFile(messages, fileId) !== null;
}

const noop = () => {};
const NO_COUNTS: ReadonlyMap<string, number> = new Map();

/** A carried record as the controls read a file: what the thread's messages say of it (the controls are inert until the file comes). */
const asState = (record: InboxAttachment | InboxInlineImage, messageId: string): InboxAttachmentState => ({ ...record, message_id: messageId, current: null, changed_since_sent: false, unavailable: null });

/** The thread's files in the viewer's order (stepping.ts), from the records its messages carry: the steps the pane will have. */
function carriedSteps(messages: readonly InboxMessageWire[]) {
  const attached = messages.flatMap((m) => (m.attachments ?? []).map((a) => asState(a, m.id)));
  const inline = messages.flatMap((m) => (m.inline_images ?? []).map((a) => asState(a, m.id)));
  return attachmentSequence(messages, attached, inline);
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
  /** The pane's Open in (Thread.tsx `openIn`). */
  openIn: OpenInSurface | undefined;
  /** Full screen's composer, as the pane is given it (Thread.tsx `composer`). */
  composer: FullScreenComposerValue | null;
  /** The file's message takes no comments (Thread.tsx `fileReadOnly`). */
  readOnlyOf: (message: InboxMessageWire) => boolean;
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
 * thread) with the file's name and its own controls in their places, the step strip under the file when the thread has
 * more than one, an image's grey stage, and a picture's or a film's comment row (in full screen's composer, which a
 * phone's toolbar sits on). Only the way out answers (Back, ×, the view switch); the rest waits, inert, until the pane
 * itself comes and fills the content. Without it the thread drew full width, then jumped into its column when the files
 * arrived; a full screen file was a blank white window until then, and a phone's toolbar rose when the row came.
 */
export function FilePanePending(props: FilePanePendingProps) {
  const { full, phone, locked, messages, fileId } = props;
  const sectionRef = useRef<HTMLElement>(null);
  const commentsRef = useRef<HTMLButtonElement>(null);
  const source = useInboxFileSource();
  const steps = useMemo(() => carriedSteps(messages), [messages]);
  const index = Math.max(0, stepIndexOf(steps, fileId));
  const message = messages.find((m) => m.attachments?.some((a) => a.id === fileId) || m.inline_images?.some((a) => a.id === fileId));
  const record = message ? carriedFile([message], fileId) : null;
  const kind = record ? inboxViewKind(record.kind, record.name) : 'file';
  const timed = kind === 'video' || kind === 'audio';
  useFileFootVar(sectionRef, full && (kind === 'image' || timed), `${fileId}:${kind}`);
  if (!record || !message) return null;
  const takesComments = kind !== 'pdf' && kind !== 'file';
  const readOnly = props.readOnlyOf(message);
  const state = asState(record, message.id);
  const position = props.option ?? { index, total: steps.length };
  const multi = position.total > 1;
  const waiting = (node: ReactNode) => (
    <span style={{ display: 'contents' }} inert>
      {node}
    </span>
  );
  const pin = <ArtifactPinButton threadId={props.pin.threadId} artifactKey={props.pin.key} name={record.name} surface="bar" big={phone && full} />;
  const downloadName = `Download ${record.name}`;
  // The picture's or the film's comment row, where its view draws it: in full screen's composer (AttachmentPane gives
  // the composer to an image, a film and a recording in full screen), else at the file's foot.
  const commentRow = (kind === 'image' || timed) && (() => {
    const shell = <CommentRowShell kind={kind} name={record.name} phone={phone} />;
    if (full && props.composer) {
      const value = { ...props.composer, fileKey: fileDraftKey(fileId, 'current') };
      const noun = kind === 'image' ? 'image' : kind === 'audio' ? 'recording' : 'video';
      return <FullScreenComposer value={value} noun={noun} comment={readOnly ? null : <div className="ib-fcomp-comment" data-image-composer="">{shell}</div>} />;
    }
    return readOnly ? null : <div className={`ib-imgcompose${timed ? ' ib-vidcompose' : ''}`} data-image-composer="">{shell}</div>;
  })();
  return (
    <section
      ref={sectionRef}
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
          onToggleArmed={kind === 'html' && !readOnly ? noop : undefined}
          comments={takesComments ? { count: 0, open: false, controls: '', onToggle: noop, buttonRef: commentsRef } : null}
          handleCount={0}
          changed={false}
          position={multi ? { index: position.index, total: position.total, name: record.name, open: false, peekId: '', onOpenChange: noop } : null}
          reuse={waiting(
            <>
              {!(phone && kind === 'html') && pin}
              <ReuseButton file={state} surface="bar" big={phone} />
            </>,
          )}
          more={waiting(<FullScreenMore attachment={state} version="current" surface={props.openIn} phone={phone} open={false} onOpenChange={noop} versionAction={null} />)}
          moreOpen={false}
          leave={locked ? { kind: 'back', onLeave: props.onClose } : { kind: 'exit', onLeave: props.onSide }}
          onExitFull={locked ? undefined : props.exitCloses ? props.onClose : props.onExitFull}
          exitCloses={props.exitCloses}
          chord={null}
          pending
        />
      ) : (
        <ViewHead name={record.name} showName={!multi} from="" folded={false} fullLocked={locked} onKeepView={props.onSide} onFull={props.onFull} onClose={props.onClose}>
          {/* The file's own controls, in their places from the first frame (AttachmentPane's head), inert until it comes. */}
          {waiting(
            <>
              {kind === 'html' && !readOnly && <HtmlSurfaceControls armed={false} onToggleArmed={noop} />}
              {pin}
              <ReuseButton file={state} surface="pane" />
              {props.openIn && <OpenInControl attachment={state} version="current" surface={props.openIn} label big={phone} />}
              {source.writes && (
                <Tip content={downloadName}>
                  <a className="ib-iconbtn" aria-label={downloadName} data-attachment-download="">
                    <Icon name="download" size={16} />
                  </a>
                </Tip>
              )}
            </>,
          )}
        </ViewHead>
      )}
      {!full && <div />}
      <div className="ib-vbody">
        <div className="ib-docarea">
          {/* An image's stage, grey as the viewer's (ImageAttachmentView), empty until the picture comes: no spinner, no words. */}
          {kind === 'image' && (
            <div className="ib-imgview" inert>
              <div className="ib-imgstage" />
              {commentRow}
            </div>
          )}
          {timed && (
            <div className={`ib-vidview${phone ? ' ib-vidphone' : ''}${kind === 'audio' ? ' ib-audview' : ''}`} inert>
              <div className={`ib-vidstage${kind === 'audio' ? ' ib-audstage' : ''}`} />
              {commentRow}
            </div>
          )}
        </div>
        {/* The comments column beside the file, empty until the file comes. */}
        {!full && takesComments && <div className="ib-apanel" />}
      </div>
      {!full && <div />}
      {!full &&
        (multi ? (
          // The step strip under the file (AttachmentPane's), from the first frame: the content above never shrinks when it comes.
          <div className="ib-vfoot" data-view-foot="" inert>
            <AttachmentStepper steps={steps} index={index} menuOpen={false} onMenuOpenChange={noop} onStep={noop} onGo={noop} endNote={null} annotationCounts={NO_COUNTS} />
          </div>
        ) : (
          <div />
        ))}
    </section>
  );
}
