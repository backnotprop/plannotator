import { useContext, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { InboxAttachmentState } from '@plannotator/core/inbox-attachments';
import { HtmlSurfaceControls } from '@plannotator/ui/components/HtmlSurfaceControls';
import { FileTools } from '../coordinator/fileTools';
import { Icon } from '../icons';
import { useNarrowerThan } from '../narrower';
import { withShortcut } from '../shortcuts/hint';
import { inboxThreadShortcuts } from '../shortcuts/thread.shortcuts';
import { AttachmentStepper, type AttachmentStepperProps } from './AttachmentStepper';
import { FileName } from './FileName';
import type { FileVersions } from './FileVersions';
import { FullScreenMore, type OpenInSurface } from './OpenIn';
import { Tip } from './Tip';

interface ViewHeadProps {
  file: InboxAttachmentState;
  version: 'current' | 'sent';
  versions?: FileVersions | null;
  surface?: OpenInSurface;
  pin?: { threadId: string; key: string } | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  from: string;
  stepper?: AttachmentStepperProps | null;
  onKeepView: () => void;
  onFull: () => void;
  onClose: () => void;
  annotate?: { armed: boolean; onToggleArmed: () => void } | null;
  children?: ReactNode;
  pending?: boolean;
  end?: ReactNode;
}

/** A tab already owns the title, close button and expand action. Keep the file and its
 * picker inside the panel and only lend the active file's actions to the strip. */
export function ViewHead(props: ViewHeadProps) {
  const { file, stepper, pin, annotate } = props;
  const slot = useContext(FileTools);
  const [head, narrow] = useNarrowerThan<HTMLDivElement>(510, false, slot === undefined);
  const more = useRef<HTMLButtonElement>(null);
  const inMenu = slot !== undefined || narrow;
  const tools = (
    <div className="ib-file-actions" data-file-actions={file.id} inert={props.pending || undefined}>
      {annotate && <HtmlSurfaceControls {...annotate} />}
      {props.children}
      <FullScreenMore attachment={file} version={props.version} surface={props.surface} phone={false}
        open={props.open} onOpenChange={props.onOpenChange} versionAction={props.versions ?? null}
        pin={pin && { ...pin, name: file.name }} reuse triggerRef={more} from={props.from}
        files={inMenu && stepper ? {
          index: stepper.index, total: stepper.steps.length, open: () => stepper.onMenuOpenChange(true),
        } : null}
        keepSide={slot === undefined ? props.onKeepView : undefined} />
    </div>
  );
  const navigation = stepper && <AttachmentStepper {...stepper} inHeader pending={props.pending} menuTrigger={inMenu ? more : undefined} />;
  if (slot !== undefined) return (
    <div className="ib-tab-file-head">
      {slot && createPortal(tools, slot)}
      {navigation}
      {props.end && <div className="ib-tab-verdict">{props.end}</div>}
    </div>
  );
  return (
    <div className="ib-vhead ib-file-head" ref={head}>
      <span className="ib-fn" data-header-name=""><FileName name={file.name} /></span>
      <span className="ib-sp" />
      {navigation}
      {tools}
      {props.end}
      <Tip content={withShortcut('Full screen: files open this way until you choose again', { scope: inboxThreadShortcuts, action: 'fullScreen' })}>
        <button type="button" className="ib-iconbtn" onClick={props.onFull} aria-label="Full screen" data-full-screen-toggle="">
          <Icon name="expand" size={16} />
        </button>
      </Tip>
      <Tip content="Close">
        <button type="button" className="ib-iconbtn" onClick={props.onClose} aria-label={`Close ${file.name}`}>
          <Icon name="x" />
        </button>
      </Tip>
    </div>
  );
}
