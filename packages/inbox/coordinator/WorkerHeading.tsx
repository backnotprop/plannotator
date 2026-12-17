import type { RefObject } from 'react';
import { ThreadNameField } from '../thread/ThreadNameField';
import { useThreadRenaming } from '../thread/threadRename';

/** Keep the pane's heading and focus target. Only an active rename needs a visible row. */
export function WorkerHeading({ threadId, name, controls }: {
  threadId: string;
  name: string;
  controls: RefObject<HTMLDivElement | null>;
}) {
  const renaming = useThreadRenaming(threadId);
  if (!renaming) return <h2 className="ib-subject ib-sr" tabIndex={-1} dir="auto" data-header-subject="">{name}</h2>;
  return (
    <div className="ib-phead">
      <h2 className="ib-phsubj ib-subject" tabIndex={-1} dir="auto" data-header-subject="" data-renaming="">
        <ThreadNameField threadId={threadId} name={name} onClosed={(restore) => {
          if (restore) controls.current?.querySelector<HTMLElement>('[data-thread-more]')?.focus({ preventScroll: true });
        }} />
      </h2>
    </div>
  );
}
