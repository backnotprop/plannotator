import { inboxNoteAuthor, isInboxAnnotatableAttachment, isPersonAuthor } from '@plannotator/core/inbox-types';
import { createPortal } from 'react-dom';
import { VideoPlayerShell } from '@plannotator/ui/components/video-timeline';
import { BehindChatFile, useFileTools } from '../coordinator/fileTools';
import { useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { inboxVideoMeta, type InboxAttachment, type InboxAttachmentState, type InboxInlineImage } from '@plannotator/core/inbox-attachments';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { inboxViewKind } from '../attachments';
import { useFilePanel } from '../components/filePanel';
import { FOLD_PANEL_BELOW } from '../components/attachmentPaneSize';
import { AttachmentStepper } from '../components/AttachmentStepper';
import { FullScreenComposer, type FullScreenComposerValue } from '../components/FullScreenComposer';
import { FullViewBar } from '../components/FullViewBar';
import { FullScreenMore, type OpenInSurface } from '../components/OpenIn';
import { ViewHead } from '../components/ViewHead';
import { fileDraftKey } from '../fileCommentDrafts';
import { whenTime } from '../format';
import { useNarrowerThan } from '../narrower';
import { optionOf, optionSetOf, parseOptionSetId } from '../optionSets';
import { toastFloor } from '../toastFloor';
import { PaneScopeContext, usePaneScope, useShortcutScope } from '../panes/scope';
import { PaneCommentsButton } from '../parts/PaneCommentsButton';
import { inboxFileViewerShortcuts } from '../shortcuts/fileViewer.shortcuts';
import { inOverlay, isComposingKey, isEditableTarget, keyTarget, modalOpen } from '../shortcuts/guards';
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

/** A tooltip's own marks on its trigger (Base UI's, open or not): not the control's. */
const TIP_MARK = /^data-(base-ui|popup|state|instant|starting|ending)/;

/**
 * A way-out control that holds focus (Back, ×, the view switch), named as the pane draws the same one (the same
 * components draw both): by its name, else by its own data attributes.
 */
function controlSelector(el: Element): string | null {
  const tag = el.tagName.toLowerCase();
  const label = el.getAttribute('aria-label');
  if (label) return `${tag}[aria-label="${CSS.escape(label)}"]`;
  const data = [...el.attributes].filter((a) => a.name.startsWith('data-') && !TIP_MARK.test(a.name)).map((a) => `[${a.name}="${CSS.escape(a.value)}"]`);
  return data.length > 0 ? tag + data.join('') : null;
}

/** Keep one HTML viewer when the person selects
 * Threads or a worker. Active frames park (usePageStack). Give keys to the visible
 * panel. A close, another file, leaving the chat or a fresh route drops it. */
function TabViewer({ keep, children }: { keep: boolean; children: ReactNode }) {
  const behind = useContext(BehindChatFile);
  const scope = usePaneScope();
  const inactive = useMemo(() => ({ ...scope, active: false }), [scope]);
  const last = useRef<ReactNode>(null);
  useLayoutEffect(() => {
    if (!behind) last.current = keep ? children : null;
  }, [behind, keep, children]);
  return (
    <PaneScopeContext.Provider value={behind ? inactive : scope}>
      {behind ? last.current : children}
    </PaneScopeContext.Provider>
  );
}

/** Keep the viewer under the thread’s providers and refs while the tab owns its layout. */
export function inFileHost(host: HTMLElement | null | undefined, keep: boolean, viewer: ReactNode) {
  return host === undefined ? viewer : host && createPortal(<TabViewer keep={keep}>{viewer}</TabViewer>, host);
}

export interface FilePanePendingProps {
  focus?: string | null;
  /** Full screen (the pane's own `full`), and a phone. */
  full: boolean;
  phone: boolean;
  /** The file can only be full screen (a phone, a stacked window): the bar leads with Back, and has no Side by side. */
  locked: boolean;
  /** × and Escape's last rung close the file (a full screen opened from the thread alone, the Artifacts page). */
  exitCloses: boolean;
  messages: readonly InboxMessageWire[];
  fileId: string;
  /** Who the thread's files are from and where (the pane's `agent`, `projectName`): the head's from line, as the pane draws it. */
  agent: string;
  projectName: string;
  pin: { threadId: string; key: string };
  /** The pane's Open in (Thread.tsx `openIn`). */
  openIn: OpenInSurface | undefined;
  /** Full screen's composer, as the pane is given it (Thread.tsx `composer`). */
  composer: FullScreenComposerValue | null;
  /** The file's message takes no comments (Thread.tsx `fileReadOnly`). */
  readOnlyOf: (message: InboxMessageWire) => boolean;
  /** The route's `set=` (a question's picture choices the file was opened over): the bar's `N/M` and the strip count those. */
  set: string | null;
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
  // Reserve exactly the room the loaded viewer will give comments.
  const [sectionRef, narrow] = useNarrowerThan<HTMLElement>(FOLD_PANEL_BELOW, false);
  const tabSlot = useFileTools(full, locked);
  const folded = !full && (phone || narrow);
  const { open } = useFilePanel(fileId, props.focus ?? null);
  const commentsRef = useRef<HTMLButtonElement>(null);
  const threadSteps = useMemo(() => carriedSteps(messages), [messages]);
  // A question's picture choices (`set=`), out of the records the messages carry, as the thread reads them once loaded.
  const set = useMemo(() => (props.set ? optionSetOf(messages, threadSteps, props.set) : null), [messages, threadSteps, props.set]);
  const option = set ? optionOf(set, fileId, parseOptionSetId(props.set)?.choice ?? null) : null;
  const steps = set && option ? set.steps : threadSteps;
  const index = set && option ? option.index : Math.max(0, stepIndexOf(steps, fileId));
  // A set the carried records cannot place yet: its count is not drawn (never a wrong number) until the pane comes.
  const countUnknown = props.set !== null && option === null;
  const message = messages.find((m) => m.attachments?.some((a) => a.id === fileId) || m.inline_images?.some((a) => a.id === fileId));
  const record = message ? carriedFile([message], fileId) : null;
  const kind = record ? inboxViewKind(record.kind, record.name) : 'file';
  const timed = kind === 'video' || kind === 'audio';
  useFileFootVar(sectionRef, full && (kind === 'image' || timed), `${fileId}:${kind}`);
  // Escape does what it does on the pane: full screen's last rung (back beside the thread, or close), beside the thread close.
  useShortcutScope({
    scope: inboxFileViewerShortcuts,
    handlers: {
      escape: {
        when: (event) => {
          if (event.defaultPrevented || isComposingKey(event) || modalOpen()) return false;
          const target = keyTarget(event);
          return !(target && (isEditableTarget(target) || inOverlay(target) || target.closest('[role="menu"], [role="listbox"], [aria-expanded="true"]')));
        },
        handle: () => (full && !props.exitCloses ? props.onExitFull() : props.onClose()),
      },
    },
  });
  // The pane takes this place in one commit: a way out that held focus hands it to the pane's same control.
  useLayoutEffect(() => {
    const section = sectionRef.current;
    return () => {
      const active = document.activeElement;
      const selector = section && active && section.contains(active) ? controlSelector(active) : null;
      if (!selector) return;
      queueMicrotask(() => {
        const now = document.activeElement;
        if (now && now !== document.body && now.isConnected) return;
        document.querySelector<HTMLElement>(`[data-attachment-pane] ${selector}`)?.focus({ preventScroll: true });
      });
    };
  }, [sectionRef]);
  if (!record || !message) return null;
  const takesComments = isInboxAnnotatableAttachment(kind, record.name);
  const column = open && takesComments && !folded && !full;
  const readOnly = props.readOnlyOf(message);
  const state = asState(record, message.id);
  const position = { index, total: steps.length };
  const multi = position.total > 1;
  const stepper = multi ? { steps, index: position.index, menuOpen: false, onMenuOpenChange: noop, onStep: noop, onGo: noop, endNote: null, annotationCounts: NO_COUNTS } : null;
  const waiting = (node: ReactNode) => (
    <span style={{ display: 'contents' }} inert>
      {node}
    </span>
  );
  // The head's from line, as AttachmentPane words it (a tight head shrinks its controls around it: the same width now).
  const fromWords = (timed && inboxVideoMeta(record)) || ('ref' in record ? `${inboxNoteAuthor(message)?.name ?? (isPersonAuthor(message.author) ? 'You' : props.agent)} · ${whenTime(record.sent_at)}` : `from ${inboxNoteAuthor(message)?.name ?? props.agent} in ${props.projectName}`);
  // The picture's or the film's comment row, where its view draws it: in full screen's composer (AttachmentPane gives
  // the composer to an image, a film and a recording in full screen), else at the file's foot.
  const commentRow = (kind === 'image' || timed) && (() => {
    const shell = <CommentRowShell kind={kind} name={record.name} phone={phone} />;
    if (full && props.composer) {
      const value = { ...props.composer, fileKey: fileDraftKey(fileId, 'current') };
      const noun = kind === 'image' ? 'image' : kind === 'audio' ? 'recording' : 'video';
      return <FullScreenComposer value={value} noun={noun} comment={readOnly ? null : <div className="ib-fcomp-comment" data-image-composer="">{shell}</div>} />;
    }
    return readOnly ? null : <div ref={toastFloor} className={`ib-imgcompose${timed ? ' ib-vidcompose' : ''}`} data-image-composer="">{shell}</div>;
  })();
  return (
    <section
      ref={sectionRef}
      className={`ib-view${full ? ' ib-full ib-fullview ib-wlayer' : ''}${phone ? ' ib-phone' : ''}${folded && !phone ? ' ib-fold' : ''}${column ? '' : ' ib-nopanel'}`}
      aria-label={record.name}
      aria-busy="true"
      data-file-pending=""
      data-tab-file={tabSlot !== undefined ? '' : undefined}
      data-count-unknown={countUnknown ? '' : undefined}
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
          comments={takesComments ? { count: 0, open, controls: '', onToggle: noop, buttonRef: commentsRef } : null}
          handleCount={0}
          changed={false}
          position={multi ? { index: position.index, total: position.total, name: record.name, noun: set && option ? 'option' : 'file', open: false, peekId: '', onOpenChange: noop } : null}
          name={record.name} tabSlot={tabSlot}
          more={waiting(<FullScreenMore attachment={state} version="current" surface={props.openIn} phone={phone} open={false} onOpenChange={noop} versionAction={null} />)}
          moreOpen={false}
          leave={locked ? { kind: 'back', onLeave: props.onClose } : { kind: 'exit', onLeave: props.onSide }}
          onExitFull={locked ? undefined : props.exitCloses ? props.onClose : props.onExitFull}
          exitCloses={props.exitCloses}
          chord={null}
          pending
        />
      ) : (
        <ViewHead file={state} version="current" from={fromWords} pin={props.pin} open={false} onOpenChange={noop}
          stepper={set ? null : stepper} pending surface={props.openIn} onKeepView={props.onSide} onFull={props.onFull}
          onClose={props.onClose} annotate={kind === 'html' && !readOnly ? { armed: false, onToggleArmed: noop } : null}>
          {takesComments && <PaneCommentsButton buttonRef={commentsRef} open={open} count={0} earlier={0} controls="" onToggle={noop} onEscape={noop} />}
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
              <div className={`ib-vidstage${kind === 'audio' ? ' ib-audstage' : ''}`}>
                {/* The player's shape at the one the record carries: the film's dark box over an empty strip. */}
                {kind === 'video' && (
                  <VideoPlayerShell ratio={record.width && record.height ? record.width / record.height : 16 / 9} fit={phone ? 'flow' : 'fill'} tallest="56vh" touch={phone} filmClass="ib-video" />
                )}
              </div>
              {commentRow}
            </div>
          )}
        </div>
        {column && <div className="ib-apanel" />}
      </div>
      {!full && <div />}
      {!full && (set && stepper ? <div className="ib-vfoot" data-view-foot="" inert><AttachmentStepper {...stepper} /></div> : <div />)}
    </section>
  );
}
