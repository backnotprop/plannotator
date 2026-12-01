import { Fragment } from 'react';
import { inboxPermissionCodeSpans } from '@plannotator/core/inbox-permission';
import { Icon } from '../icons';
import type { FolderGroup } from './useFolderMenu';

/**
 * A machine where the agent can't start: one disabled line in its place, what to do there under it, and its command to
 * copy when there is one. The folder menu's and the where panel's (FolderMenu.tsx, WherePanel.tsx).
 */
export function FolderNotice({ notice, group, id, copied, onCopy }: { notice: NonNullable<FolderGroup['notice']>; group: FolderGroup; id: string; copied: boolean; onCopy: (command: string) => void }) {
  return (
    <div
      className="ib-cp-opt ib-cp-fopt ib-cp-fnotice"
      role="option"
      aria-selected={false}
      aria-disabled="true"
      // The line names the row; what to do there is its description (read after it).
      aria-labelledby={`${id}-notice`}
      aria-describedby={notice.fix ? `${id}-fix` : undefined}
      data-compose-folder-notice={group.machine ?? 'self'}
    >
      <Icon name="info" size={15} />
      <span className="ib-cp-op">
        <span id={`${id}-notice`}>{notice.line}</span>
        {notice.fix && (
          <span className="ib-cp-ffix" id={`${id}-fix`} data-compose-folder-fix="">
            {inboxPermissionCodeSpans(notice.fix).map((part, i) => (part.code ? <code key={i}>{part.text}</code> : <Fragment key={i}>{part.text}</Fragment>))}
          </span>
        )}
      </span>
      {notice.command && (
        <button
          type="button"
          className="ib-lnk ib-cp-fcopy"
          aria-label={`Copy the command to run on ${group.name}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onCopy(notice.command!)}
          data-compose-folder-copy=""
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      )}
    </div>
  );
}
