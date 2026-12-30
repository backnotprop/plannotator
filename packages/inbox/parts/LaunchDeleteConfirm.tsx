/** "Delete the <agent> session?" over a launched thread's messages (moved out of components/Thread.tsx as it was). */
import type { InboxLaunchRecord } from '@plannotator/core/inbox-types';
import { hostName } from '../components/NewMessage';
import { Icon } from '../icons';

export function LaunchDeleteConfirm({ launched, onCancel, onDelete }: { launched: InboxLaunchRecord; onCancel: () => void; onDelete: () => void }) {
  return (
    <div className="ib-cp-note ib-warn ib-run-confirm" role="alertdialog" aria-label={`Delete the ${hostName(launched.agent)} session`} data-launch-confirm="">
      <Icon name="warn" size={16} />
      <div>
        <b>Delete the {hostName(launched.agent)} session?</b>
        {launched.scratch ? (
          <p>
            It stops, and its session files and its scratch folder <bdi>{launched.folder.split('/').pop()}</bdi>, with everything in it, are removed. This thread
            stays.
          </p>
        ) : (
          <p>It stops, and its session files are removed. This thread stays.</p>
        )}
        <span className="ib-acts">
          <button type="button" className="ib-btn ib-ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="ib-btn ib-danger" data-launch-delete="" onClick={onDelete}>
            Delete session
          </button>
        </span>
      </div>
    </div>
  );
}
