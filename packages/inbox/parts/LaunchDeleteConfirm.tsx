/** "Delete the <agent> session?" over a launched thread's messages (moved out of components/Thread.tsx as it was). */
import { useEffect, useRef } from 'react';
import type { InboxLaunchRecord } from '@plannotator/core/inbox-types';
import { hostName } from '../components/NewMessage';
import { Icon } from '../icons';

export function LaunchDeleteConfirm({ launched, onCancel, onDelete }: { launched: InboxLaunchRecord; onCancel: () => void; onDelete: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  // The confirm renders at the top of the message body, wherever the menu was opened from: in a long thread
  // opened at its latest message it is off-screen and the menu click looks like it did nothing. Bring it into
  // view and land focus on Cancel (the sidebar delete dialog's rule) as it appears.
  useEffect(() => {
    const el = box.current;
    el?.scrollIntoView?.({ block: 'center' });
    el?.querySelector<HTMLButtonElement>('[data-launch-cancel]')?.focus();
  }, []);
  return (
    <div ref={box} className="ib-cp-note ib-warn ib-run-confirm" role="alertdialog" aria-label={`Delete the ${hostName(launched.agent)} session`} data-launch-confirm="">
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
          <button type="button" className="ib-btn ib-ghost" onClick={onCancel} data-launch-cancel="">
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
