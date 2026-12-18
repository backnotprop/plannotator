import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import { fileMarkLine, setTrashed, type ThreadArtifactMark } from '../data/artifactMarks';
import { Icon } from '../icons';
import { iconOf } from './AttachmentTiles';

/** "In trash · Restore" or "Removed Dec 18": a file's line once trashed, the same on its tile, its picture and its viewer. */
export function MarkLine({ mark, fileId, name, threadId, id }: { mark: ThreadArtifactMark; fileId: string; name: string; threadId?: string; id?: string }) {
  return (
    <span className="ib-kd ib-att-mark" id={id} data-file-mark="">
      {mark.removed_at || !threadId ? fileMarkLine(mark, fileId) : (
        <>
          In trash ·
          <button type="button" onClick={() => void setTrashed(threadId, mark.key, name, false)} data-artifact-restore-line={mark.key}>
            Restore
          </button>
        </>
      )}
    </span>
  );
}

/** The viewer of a file in the trash or removed: an empty stage with its line; Restore draws it again in place. */
export function FileAwayStage({ away, attachment }: { away: { mark: ThreadArtifactMark; threadId: string }; attachment: InboxAttachmentState }) {
  return (
    <div className="ib-away-stage" data-file-away={away.mark.removed_at ? 'removed' : 'trashed'}>
      <Icon name={iconOf(attachment)} size={22} />
      <MarkLine mark={away.mark} fileId={attachment.id} name={attachment.name} threadId={away.threadId} />
    </div>
  );
}
