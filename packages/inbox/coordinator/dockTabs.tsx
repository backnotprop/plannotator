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
      {suffix ? <><span>{label.slice(0, -suffix.length)}</span><span className="ib-co-tab-end">{suffix}</span></> : label}
    </span>
  );
}

// Keep the result stable through a drag until the number of visible tabs changes.
export type TabCapacity = number | 'pair';
export function tabCapacity(width: number, phone: boolean, reserved: number, shrinks = false): TabCapacity {
  // `width` already excludes the actions, picker and expand button; `reserved` is what the fixed tabs (Threads, Context) take.
  // The selected tab may shrink to its icon, a few letters and its close (a phone's close and name are 44 px each), unless its ending (a platform) must stay whole.
  const room = width - reserved;
  if (room < (!shrinks ? 136 : phone ? 96 : 72)) return 0;
  if (phone || room < 136) return 1;
  if (room < 304) return 'pair';
  return Math.floor(room / 152);
}

/** The fixed tabs' width before they have been drawn once. */
export const fixedTabsGuess = (fixed: number) => 96 + (fixed - 1) * 88;

/** Keep every tab in SpaceTabs' keyboard order, even when only the selection fits. The first `fixed` tabs always lead. */
export function dockTabs(strip: SpaceTab[], active: string, capacity: TabCapacity, details?: ReadonlyMap<string, string>, fixed = 1): SpaceTab[] {
  if (strip.length <= fixed) return strip;
  const moving = strip.slice(fixed);
  const at = strip.findIndex(t => t.key === active) - fixed;
  const pair = capacity === 'pair' && at >= 0 && (
    (moving.length === 2 && moving.some(t => t.mono && t.label.length <= 12)) ||
    (moving[at]?.mono && moving[at - 1]?.mono)
  );
  const list = at < 0 || moving.length === 1 || (capacity !== 0 && !pair);
  // One tab selected and no room beside every fixed tab: Threads stays, the fixed tabs after it fold until there is room.
  const kept = at >= 0 && moving.length === 1 && capacity === 0 ? 1 : fixed;
  const slots = capacity === 'pair' ? (pair ? 2 : 1) : capacity;
  const count = Math.max(at >= 0 || moving.length === 1 ? 1 : 0, slots);
  const start = Math.max(0, Math.min(moving.length - count, at - Math.floor((count - 1) / 2)));
  return strip.map((tab, i) => {
    if (i < fixed) return list && i < kept ? tab : { ...tab, name: () => <span hidden>{tab.label}</span> };
    const j = i - fixed;
    return { ...tab, name: cls => tabName(tab, cls, j < start || j >= start + count, details?.get(tab.key)) };
  });
}
