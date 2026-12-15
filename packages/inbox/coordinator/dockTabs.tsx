import type { SpaceTab } from '@plannotator/ui/components/space';

// The picker has the full name. In the strip, keep a short distinguishing ending
// (platform, sequence number, file extension) when similar names run out of space.
function tabName(label: string, className: string, hidden: boolean, detail?: string) {
  if (detail) return (
    <span className={className} hidden={hidden} dir="auto">
      <bdi data-tab-detail="" aria-hidden="true">{detail}</bdi>
      <span className="ib-sr">{label}</span>
    </span>
  );
  const tail = label.length > 14 && label.match(/[ ._/-][^ ._/-]{1,10}(?:\.[a-z0-9]{1,4})?$/iu)?.[0];
  return (
    <span className={className} hidden={hidden} dir="auto">
      {tail ? <><span>{label.slice(0, -tail.length)}</span><span>{tail}</span></> : label}
    </span>
  );
}

// Keep the result stable through a drag until the number of visible tabs changes.
export type TabCapacity = number | 'pair';
export function tabCapacity(width: number, phone: boolean): TabCapacity {
  if (width < (phone ? 224 : 190)) return 0;
  // After a file closes, a short companion file can still fit next to its worker.
  if (!phone && width >= 214 && width < 282) return 'pair';
  if (!phone && width >= 282) return Math.max(2, Math.floor((width - 82) / 160));
  return 1;
}

/** Keep every tab in SpaceTabs' keyboard order, even when only the selection fits. */
export function dockTabs(strip: SpaceTab[], active: string, capacity: TabCapacity, details?: ReadonlyMap<string, string>): SpaceTab[] {
  if (strip.length === 1) return strip;
  const at = strip.findIndex(t => t.key === active);
  const pair = capacity === 'pair' && at > 0 && strip.length === 3 && strip.some(t => t.mono && t.label.length <= 12);
  const list = at <= 0 || strip.length === 2 || (capacity !== 0 && !pair);
  const slots = capacity === 'pair' ? (pair ? 2 : 1) : capacity;
  const count = Math.max(at > 0 || strip.length === 2 ? 1 : 0, slots);
  const start = Math.max(1, Math.min(strip.length - count, at - Math.floor((count - 1) / 2)));
  return strip.map((tab, i) => {
    if (!i) return list ? tab : { ...tab, name: () => <span hidden>{tab.label}</span> };
    return { ...tab, name: cls => tabName(tab.label, cls, i < start || i >= start + count, details?.get(tab.key)) };
  });
}
