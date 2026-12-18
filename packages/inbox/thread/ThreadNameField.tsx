/**
 * A thread's Rename…: its bar's title as the project rename field (components/ProjectRow.tsx `ProjectNameField`), with
 * the same keys and rules. It opens holding the name, all of it selected; Enter saves (an empty name is refused and the
 * name stays; the same name just closes), Escape cancels, and leaving the field cancels. A thread name's cap and rules
 * apply (core `checkInboxThreadName`, the server's answer when it refuses: a name another open thread has).
 */
import { INBOX_THREAD_NAME_MAX } from '@plannotator/core/inbox-types';
import { InboxHeldError } from '../api';
import { ProjectNameField } from '../components/ProjectRow';
import { postThreadName } from '../data/actions/renameThread';
import { errorToast } from '../toastError';
import { endThreadRename, threadRenameHost } from './threadRename';

export function ThreadNameField({ threadId, name, onClosed }: { threadId: string; name: string; onClosed: (refocus: boolean) => void }) {
  const close = (refocus: boolean) => {
    endThreadRename(threadId);
    onClosed(refocus);
  };
  return (
    <ProjectNameField
      name={name}
      folder={name}
      others={[]}
      label="Thread name"
      max={INBOX_THREAD_NAME_MAX}
      onCancel={close}
      onSave={async (next) => {
        const host = threadRenameHost(threadId);
        try {
          await postThreadName(threadId, next);
        } catch (cause) {
          host.onToast?.(errorToast(cause, 'The name did not change.'));
          // Held for a linked machine that is away: it is sent when that machine is back, so the field closes.
          if (!(cause instanceof InboxHeldError)) return false;
        }
        close(true);
        host.onSaved?.();
        return true;
      }}
    />
  );
}
