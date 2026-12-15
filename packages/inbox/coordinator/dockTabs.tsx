import type { SpaceTab } from '@plannotator/ui/components/space';

// Only worker threads have a distinguishing platform or project. A filename
// or a goal reads from its beginning, even when the last word is short.
function tabName(tab: SpaceTab, className: string, hidden: boolean, detail?: string) {
  const { label } = tab;
  if (detail) return (
    <span className={className} hidden={hidden} dir="auto">
      <bdi data-tab-detail="" aria-hidden="true">{detail}</bdi>
      <span className="ib-sr">{label}</span>
    </span>
  );
  // An explicit worker qualifier (for example " · macOS") can still
  // distinguish the worker when there isn't another one to compare yet.
  const suffix = !tab.mono && !tab.key.startsWith('goal:') && label.includes(' · ') && label.match(/ [^ ·]{1,12}$/u)?.[0];
  return (
    <span className={className} hidden={hidden} dir="auto">
      {suffix ? <><span>{label.slice(0, -suffix.length)}</span><span>{suffix}</span></> : label}
    </span>
  );
}

// Keep the result stable through a drag until the number of visible tabs changes.
export type TabCapacity = number | 'pair';
export function tabCapacity(width: number, phone: boolean): TabCapacity {
  // The measured list already excludes the actions, picker and expand button.
  // Reserve Threads and a whole slot per tab, including its icon and close.
  if (width < 232) return 0;
  if (phone) return 1;
  if (width < 400) return 'pair';
  return Math.floor((width - 96) / 152);
}

/** Keep every tab in SpaceTabs' keyboard order, even when only the selection fits. */
export function dockTabs(strip: SpaceTab[], active: string, capacity: TabCapacity, details?: ReadonlyMap<string, string>): SpaceTab[] {
  if (strip.length === 1) return strip;
  const at = strip.findIndex(t => t.key === active);
  const pair = capacity === 'pair' && at > 0 && (
    (strip.length === 3 && strip.some(t => t.mono && t.label.length <= 12)) ||
    (strip[at]?.mono && strip[at - 1]?.mono)
  );
  const list = at <= 0 || strip.length === 2 || (capacity !== 0 && !pair);
  const slots = capacity === 'pair' ? (pair ? 2 : 1) : capacity;
  const count = Math.max(at > 0 || strip.length === 2 ? 1 : 0, slots);
  const start = Math.max(1, Math.min(strip.length - count, at - Math.floor((count - 1) / 2)));
  return strip.map((tab, i) => {
    if (!i) return list ? tab : { ...tab, name: () => <span hidden>{tab.label}</span> };
    return { ...tab, name: cls => tabName(tab, cls, i < start || i >= start + count, details?.get(tab.key)) };
  });
}
