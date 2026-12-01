import type { ReactNode } from 'react';

/**
 * The flat list's rows as the Conversations layout draws them: the mark the card CSS keys on (`data-unified`), with the
 * view's own end of list (Load more, empty and error states) after the rows. Other views draw the group as before.
 */
export function UnifiedGroup({ unified, bottom, children }: { unified: boolean; bottom?: ReactNode; children: ReactNode }) {
  return (
    <>
      <div className="ib-group" data-section-id="list" data-flat-list="" data-unified={unified ? '' : undefined}>
        {children}
      </div>
      {unified && bottom}
    </>
  );
}
