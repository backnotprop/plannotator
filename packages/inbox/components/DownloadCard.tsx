/**
 * The file pane's Download card: a PDF, any other file, a kind this window does not know, a text file too large to
 * show, and a spreadsheet it does not show (with the reason, `sheetRefusalSentence`).
 */
import { inboxAttachmentKindLabel, type InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { SheetFallbackReason } from '@plannotator/ui/components/sheet/sheetModel';
import { formatBytes } from '../format';
import { Icon } from '../icons';
import { FileName } from './FileName';
import { sheetRefusalSentence } from './SheetAttachment';

export function DownloadCard(props: {
  attachment: InboxAttachmentState;
  pdf: boolean;
  tooLarge: boolean;
  sheetRefusal: SheetFallbackReason | null;
  /** The download link; null where this window cannot download (a read-only surface). */
  href: string | null;
}) {
  const { attachment, sheetRefusal } = props;
  const why = sheetRefusal !== null ? sheetRefusalSentence(sheetRefusal) : props.tooLarge ? 'It is too large to show here; download it to open it.' : 'Plannotator does not show this kind of file; download it to open it.';
  return (
    <div className="ib-docscroll" data-download-card="" data-sheet-refusal={sheetRefusal ?? undefined}>
      <div className="ib-att-t ib-dlcard">
        <span className="ib-fi">
          <Icon name={props.pdf ? 'doc' : 'cube'} size={18} />
        </span>
        <span className="ib-att-text">
          <FileName name={attachment.name} className="ib-nm" wrap />
          <span className="ib-kd">
            {inboxAttachmentKindLabel(attachment.kind, attachment.name, attachment.media_type)}, {formatBytes(attachment.current?.size ?? attachment.size)}. {why}
          </span>
        </span>
        {props.href !== null && (
          <a className="ib-btn ib-pri" href={props.href} download={attachment.name}>
            <Icon name="download" size={14} />
            Download
          </a>
        )}
      </div>
    </div>
  );
}
