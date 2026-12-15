import type { ReactNode } from 'react';
import type { InboxAttachmentState } from '@plannotator/core/inbox-attachments';
import { useInboxFileSource } from '../fileSource';
import { Icon } from '../icons';
import { ReuseButton } from '../reuse';
import { withShortcut } from '../shortcuts/hint';
import { inboxThreadShortcuts } from '../shortcuts/thread.shortcuts';
import { ArtifactPinButton } from './ArtifactPinButton';
import { VersionsButton, type FileVersions } from './FileVersions';
import { FileName } from './FileName';
import { FullScreenMore, OpenInControl, type OpenInSurface } from './OpenIn';
import { Tip } from './Tip';

/**
 * The file pane's head while the file sits beside the thread: the name, where it came from, the file's own controls
 * (`children`), the view switch and ×. One component for the pane (AttachmentPane) and for its place held while the
 * thread's files are still read (thread/filePending.tsx), so the two cannot drift and nothing in the head moves when
 * the file arrives.
 */
export function ViewHead({
  name,
  showName,
  from,
  folded,
  fullLocked,
  onKeepView,
  onFull,
  onClose,
  children,
  end,
}: {
  name: string;
  /** With more than one file the bar under the file names it. */
  showName: boolean;
  from: ReactNode;
  folded: boolean;
  /** The file can only be full screen (a phone, a stacked window): no view switch. */
  fullLocked: boolean;
  onKeepView: () => void;
  onFull: () => void;
  onClose: () => void;
  children?: ReactNode;
  /** After the view switch, before ×: a file the agent asked to approve has the verdict control here (AttachmentApproval). */
  end?: ReactNode;
}) {
  return (
    <div className="ib-vhead">
      {showName && (
        <span className="ib-fn" data-header-name="">
          <FileName name={name} />
        </span>
      )}
      <span className="ib-from" data-header-from="">
        {from}
      </span>
      <span className="ib-sp" />
      {children}
      {!fullLocked && (
        // The view's two parts (fileView.ts), the one shown pressed. This header shows only while the file is side by side.
        <div className="ib-seg ib-viewseg" role="group" aria-label="View" data-view-switch="">
          <Tip content="Side by side: files open beside the thread until you choose again">
            <button type="button" className="ib-seg-o" aria-pressed="true" data-on="" onClick={onKeepView} aria-label={folded ? 'Side by side' : undefined} data-view-side="">
              <Icon name="sideBySide" size={14} />
              {!folded && 'Side by side'}
            </button>
          </Tip>
          {/* F names full screen here (approved hint placement); the key, unlike this button, saves nothing. */}
          <Tip content={withShortcut('Full screen: files open this way until you choose again', { scope: inboxThreadShortcuts, action: 'fullScreen' })}>
            <button type="button" className="ib-seg-o" aria-pressed="false" onClick={onFull} aria-label={folded ? 'Full screen' : undefined} data-full-screen-toggle="">
              <Icon name="frame" size={14} />
              {!folded && 'Full screen'}
            </button>
          </Tip>
        </div>
      )}
      {end}
      <Tip content="Close">
        <button type="button" className="ib-iconbtn" onClick={onClose} aria-label={`Close ${name}`}>
          <Icon name="x" />
        </button>
      </Tip>
    </div>
  );
}

/** The same actions in the loading shell and the viewer. Keep the HTML pen,
 * Comments, view switch and close directly accessible at every width. */
export function FileActions({ attachment, version, folded, surface, pin, versionAction, open, onOpenChange }: {
  attachment: InboxAttachmentState;
  version: 'current' | 'sent';
  versionAction?: FileVersions | null;
  folded: boolean;
  surface?: OpenInSurface;
  pin?: { threadId: string; key: string } | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const source = useInboxFileSource();
  if (folded) return (
    <FullScreenMore attachment={attachment} version={version} surface={surface} phone={false}
      open={open} onOpenChange={onOpenChange} versionAction={versionAction ?? null} reuse
      pin={pin && { ...pin, name: attachment.name }} />
  );
  const downloadName = `Download ${attachment.name}${version === 'sent' ? ' (the version it sent)' : ''}`;
  return (
    <>
      {versionAction && <VersionsButton versions={versionAction} />}
      {pin && <ArtifactPinButton threadId={pin.threadId} artifactKey={pin.key} name={attachment.name} surface="bar" />}
      <ReuseButton file={attachment} surface="pane" version={version} />
      {surface && <OpenInControl attachment={attachment} version={version} surface={surface} label />}
      {source.writes && (
        <Tip content={downloadName}>
          <a className="ib-iconbtn" href={source.downloadUrl(attachment, version)} download={attachment.name} aria-label={downloadName} data-attachment-download="">
            <Icon name="download" size={16} />
          </a>
        </Tip>
      )}
    </>
  );
}
