import { useMemo, useRef } from 'react';
import { sheetDragHandlers } from './sheetDrag';

/**
 * A phone sheet's grab bar as a real handle: a full-width zone at the sheet's top that a drag down moves and closes
 * (sheetDrag.ts). `barClassName` draws the bar. The zone is the drag target, since the bar alone is too small to hit.
 */
export function SheetGrab({ sheetSelector, onClose, barClassName }: { sheetSelector: string; onClose: () => void; barClassName: string }) {
  const zone = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const handlers = useMemo(
    () => sheetDragHandlers(() => zone.current?.closest<HTMLElement>(sheetSelector) ?? null, () => close.current()),
    [sheetSelector],
  );
  return (
    <div ref={zone} className="ib-sheet-dragzone" data-sheet-grab="" aria-hidden="true" onPointerDown={handlers.onPointerDown} onPointerMove={handlers.onPointerMove} onPointerUp={handlers.onPointerUp} onPointerCancel={handlers.onPointerUp}>
      <span className={barClassName} />
    </div>
  );
}
