import { formatInboxVideoTime } from '@plannotator/core/inbox-types';
import { useContext, useRef } from 'react';
import { CommentFilesContext } from '../commentFiles';
import { AttachFilesButton } from '../compose/ComposeFiles';
import { InboxComposerField } from '../components/ComposerField';
import { FullScreenCommentBin } from '../components/FullScreenComposer';
import { CommentPinIcon } from '@plannotator/ui/components/CommentPinIcon';
import { Tip } from '../components/Tip';
import { Icon } from '../icons';

const noop = () => {};

/**
 * A picture's, a film's or a recording's comment row as its view draws it (ImageAttachmentView, VideoAttachmentView:
 * `commentCard`), while the thread's files are still read (filePending.tsx): the same parts in the same places, empty,
 * inside the pending pane's inert view. The row comes with the file, and a phone's toolbar sits on it: drawn now, the
 * toolbar is where it will be from the first frame, and only the stage fills in when the file lands.
 */
export function CommentRowShell({ kind, name, phone }: { kind: 'image' | 'video' | 'audio'; name: string; phone: boolean }) {
  const field = useRef<HTMLTextAreaElement>(null);
  // The row's paperclip, as useCommentFiles draws it: there when the window takes files in a comment.
  const clip = useContext(CommentFilesContext) !== null;
  const timed = kind !== 'image';
  const at = formatInboxVideoTime(0);
  return (
    <div className="ib-ccard" data-comment-row-shell="">
      {timed && (
        <span className="ib-vtime" data-video-time="">
          {at}
        </span>
      )}
      <div className="ib-fcomp-field ib-crowfield">
        <InboxComposerField
          textareaRef={field}
          rows={1}
          value=""
          onChange={noop}
          placeholder={timed ? `Comment at ${at}…` : 'Comment on this image…'}
          ariaLabel={timed ? `Comment on ${name} at ${at}` : `Comment on ${name}`}
          destination="your comment"
        />
      </div>
      {kind !== 'audio' && (timed ? (
        <Tip content={timed ? 'Mark up: draw on this frame (pen, arrow, circle)' : 'Mark up: draw on the image (pen, arrow, circle)'}>
          {/* `disabled` as each view's: a picture's (false until it fails) makes Tip hang the control on a wrapper; a
              film's has none, so the button itself is the row's part and full screen's composer places it as the film's
              does (inbox.css `.ib-fcomp-body`: on a line of its own above the field). */}
          <button type="button" className="ib-btn ib-cbtn" {...(timed ? {} : { disabled: false })} aria-label="Mark up" data-markup-open="">
            <Icon name="pen" size={15} />
          </button>
        </Tip>
      ) : (
        // A picture's row: Mark up and the spot tool, one group, as ImageAttachmentView draws it.
        <span className="ib-cbtns">
        <Tip content={timed ? 'Mark up: draw on this frame (pen, arrow, circle)' : 'Mark up: draw on the image (pen, arrow, circle)'}>
          {/* `disabled` as each view's: a picture's (false until it fails) makes Tip hang the control on a wrapper; a
              film's has none, so the button itself is the row's part and full screen's composer places it as the film's
              does (inbox.css `.ib-fcomp-body`: on a line of its own above the field). */}
          <button type="button" className="ib-btn ib-cbtn" {...(timed ? {} : { disabled: false })} aria-label="Mark up" data-markup-open="">
            <Icon name="pen" size={15} />
          </button>
        </Tip>
          <Tip content="Comment on a spot or an area of the image">
            <button type="button" className="ib-btn ib-cbtn" disabled aria-label="Comment on a spot" data-image-box="">
              <CommentPinIcon />
            </button>
          </Tip>
        </span>
      ))}
      {clip && <AttachFilesButton className="ib-fvb ib-cclip" iconSize={phone ? 18 : 15} phone={phone} inputData="data-comment-attach" onFiles={noop} />}
      <FullScreenCommentBin />
      <button type="button" className="ib-btn ib-pri ib-csave" disabled>
        Comment
      </button>
    </div>
  );
}
