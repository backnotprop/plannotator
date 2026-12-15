/**
 * The Inbox sidebar's layout (approval "inbox-sidebar-customize", 2026-11-08): which items show, their order, and
 * whether each sits in the top stack or the bottom one. One layout per person, saved in config.json `inboxSidebar`
 * and shared by every window, the phone's included.
 *
 * The registry below is the one list of items. A new sidebar row (a future Artifacts row, say) is one more entry:
 * its place in the default layout, whether it hides, and its words. Starred, Agents, Tags and Projects sit between
 * the two stacks and scroll: they hide, they do not move (the owner, 2026-11-09 and 2026-11-12: "A customized sidebar
 * should allow me to hide anything, including stars"). A saved layout that does not name one shows it. The notices
 * (Update, What's new, Can't check, Reload agents) are not items.
 *
 * Pure functions only, shared by the window and the server.
 */

/**
 * Where an item lives:
 * - `brand`: the logo row, always first at the top. It hides; it does not move.
 * - `stack`: a row in the top or bottom stack. It moves, and hides unless it is locked.
 * - `settings-row`: an icon button on the Settings row. It hides; it rides with Settings.
 * - `middle`: a section that scrolls between the two stacks (Starred, Agents, Tags, Projects). It hides; it does not move.
 */
export type InboxSidebarPlace = 'brand' | 'stack' | 'settings-row' | 'middle';
export type InboxSidebarStack = 'top' | 'bottom';

export interface InboxSidebarItemSpec {
  id: string;
  /** The item's name in the right-click menu and the Customize panel. */
  label: string;
  place: InboxSidebarPlace;
  /** Where a `stack` item sits in the default layout. */
  stack?: InboxSidebarStack;
  /** False for Inbox (the way home) and Settings (the way back to everything, this panel included). */
  hideable: boolean;
  /**
   * The capability this row is (the owner, 2026-11-30: "If a user toggles reviews off via the customize sidebar, it
   * should ALSO turn off the capability"). Hiding the row turns the capability off through its Settings switch, and
   * the row shows whenever the capability is on: a layout never keeps it hidden (`inboxSidebarRead` drops it from
   * `hidden`, `inboxSidebarSetShown` leaves the layout as it is), so the capability is the one truth. The window's menu
   * and Customize panel list it while the capability is off, its switch off, and switching it on there turns the
   * capability on (the owner: "Line stays with its switch off"; packages/inbox/sidebarShow.ts).
   */
  capability?: 'code_review';
}

/** Every item, in the default order: the top stack's, the middle's, then the bottom's. */
export const INBOX_SIDEBAR_ITEMS = [
  { id: 'logo', label: 'Logo', place: 'brand', hideable: true },
  { id: 'search', label: 'Search', place: 'stack', stack: 'top', hideable: true },
  { id: 'new-message', label: 'New message', place: 'stack', stack: 'top', hideable: true },
  { id: 'inbox', label: 'Inbox', place: 'stack', stack: 'top', hideable: false },
  // Drafts sits under Inbox by default (the owner, 2026-12-01: "I think the default should be drafts appear under
  // inbox"); it was last in the top stack before. A saved layout keeps its own order (`MOVED_IN_DEFAULT`).
  { id: 'drafts', label: 'Drafts', place: 'stack', stack: 'top', hideable: true },
  { id: 'grid', label: 'Grid', place: 'stack', stack: 'top', hideable: true },
  { id: 'board', label: 'Board', place: 'stack', stack: 'top', hideable: true },
  { id: 'scheduled', label: 'Routines', place: 'stack', stack: 'top', hideable: true },
  // Super threads (docs/agent-guides/inbox-super-threads.md): their group, drawn in place of Routines while the switch
  // is on (Routines then live in it). Its own item, so a Routines row hidden before stays hidden and the group shows;
  // a layout that does not name it puts it right after Routines, wherever the person moved them.
  { id: 'super', label: 'Super threads', place: 'stack', stack: 'top', hideable: true },
  { id: 'artifacts', label: 'Artifacts', place: 'stack', stack: 'top', hideable: true },
  { id: 'reviews', label: 'Reviews', place: 'stack', stack: 'top', hideable: true, capability: 'code_review' },
  { id: 'starred', label: 'Starred', place: 'middle', hideable: true },
  // Agents above Tags (the owner, 2026-12-01). A layout never holds the middle's order, so this moves them for everyone.
  { id: 'agents', label: 'Agents', place: 'middle', hideable: true },
  { id: 'tags', label: 'Tags', place: 'middle', hideable: true },
  { id: 'projects', label: 'Projects', place: 'middle', hideable: true },
  { id: 'copy-prompt', label: 'Connect agent', place: 'stack', stack: 'bottom', hideable: true },
  { id: 'usage', label: 'Accounts', place: 'stack', stack: 'bottom', hideable: true },
  { id: 'settings', label: 'Settings', place: 'stack', stack: 'bottom', hideable: false },
  // The "?" menu (the owner's pick, 2026-11-30, option A): What's new, Keyboard shortcuts, the tour, Docs, Feedback and
  // Common questions in one menu where the keyboard button was. It took the place of two items, Feedback (a row of
  // the bottom stack) and Keyboard shortcuts (a Settings-row button): see `FOLDED_INTO_HELP`.
  { id: 'help', label: 'Help', place: 'settings-row', hideable: true },
  { id: 'theme', label: 'Light and dark', place: 'settings-row', hideable: true },
] as const satisfies readonly InboxSidebarItemSpec[];

export type InboxSidebarItem = (typeof INBOX_SIDEBAR_ITEMS)[number]['id'];

export interface InboxSidebarLayout {
  /** The top stack's items, in order (stack items only). */
  top: InboxSidebarItem[];
  /** The bottom stack's items, in order (stack items only). */
  bottom: InboxSidebarItem[];
  /** The hidden items, in registry order (never Inbox, Settings or a capability's row: Reviews). */
  hidden: InboxSidebarItem[];
}

const SPECS: ReadonlyMap<string, InboxSidebarItemSpec> = new Map(INBOX_SIDEBAR_ITEMS.map((spec) => [spec.id, spec]));
const IDS = INBOX_SIDEBAR_ITEMS.map((spec) => spec.id) as InboxSidebarItem[];

export function inboxSidebarSpec(id: InboxSidebarItem): InboxSidebarItemSpec {
  return SPECS.get(id)!;
}
export const isInboxSidebarItem = (value: unknown): value is InboxSidebarItem => typeof value === 'string' && SPECS.has(value);
const isStackItem = (id: string): id is InboxSidebarItem => SPECS.get(id)?.place === 'stack';
export const inboxSidebarHideable = (id: InboxSidebarItem): boolean => SPECS.get(id)?.hideable === true;
export const inboxSidebarMovable = (id: InboxSidebarItem): boolean => SPECS.get(id)?.place === 'stack';
/** The capability whose row this is (Reviews: Code review), or null: hiding it turns that off instead of saving it hidden. */
export const inboxSidebarCapability = (id: InboxSidebarItem): 'code_review' | null => SPECS.get(id)?.capability ?? null;
/** Whether a layout may keep the item hidden: a hideable item that is not a capability's row. */
const keptHidden = (id: InboxSidebarItem): boolean => inboxSidebarHideable(id) && inboxSidebarCapability(id) === null;

/** The sidebar before anyone customizes it, and what Customize's Reset and the Default preset give. */
export const INBOX_SIDEBAR_DEFAULT: InboxSidebarLayout = Object.freeze({
  top: INBOX_SIDEBAR_ITEMS.filter((spec) => spec.place === 'stack' && spec.stack === 'top').map((spec) => spec.id),
  bottom: INBOX_SIDEBAR_ITEMS.filter((spec) => spec.place === 'stack' && spec.stack === 'bottom').map((spec) => spec.id),
  hidden: [],
}) as InboxSidebarLayout;

/**
 * Items whose place in the default layout changed after layouts were first saved (Drafts: last in the top stack until
 * 2026-12-01, now under Inbox). A saved layout naming one keeps it where it is; `inboxSidebarRead` places another
 * item next to it only where it sits in its new default place, since elsewhere it may be at its old one.
 */
const MOVED_IN_DEFAULT: ReadonlySet<InboxSidebarItem> = new Set<InboxSidebarItem>(['drafts']);

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

/**
 * The two items Help took the place of (2026-11-30). A layout saved before then that hid both hides Help; one that hid
 * either alone, or neither, shows it. The other way round, a layout with Help hidden is stored with both names hidden
 * too (`inboxSidebarForStore`), so an older Inbox reading this config.json (a downgrade, or the same file read by an
 * older build) hides its Feedback row and keyboard button, as the person chose here. An older Inbox drops the name
 * `help`, which it does not know, and puts both back in their default places, so nothing breaks either way.
 */
export const FOLDED_INTO_HELP = ['feedback', 'shortcuts'] as const;
const foldedIntoHelp = (name: string) => (FOLDED_INTO_HELP as readonly string[]).includes(name);

/**
 * The mark a layout this build stores carries (`v: 2`): the person's order as they left it, read as saved. A layout
 * without it was stored by a build from before Drafts moved under Inbox (2026-12-01), and may be that build's default
 * written by the server itself (the Connect agent switch-off) rather than an order anyone chose
 * (`inboxSidebarReadStored`). An older build ignores the key it does not know (it reads `top`, `bottom` and `hidden`
 * only) and stores its own layouts without it.
 */
export const INBOX_SIDEBAR_STORE_VERSION = 2;

/** The layout as config.json keeps it: marked (`INBOX_SIDEBAR_STORE_VERSION`), and with Help hidden, Feedback and Keyboard shortcuts named hidden as well (see `FOLDED_INTO_HELP`). */
export function inboxSidebarForStore(layout: InboxSidebarLayout): { top: string[]; bottom: string[]; hidden: string[]; v: typeof INBOX_SIDEBAR_STORE_VERSION } {
  const hidden: string[] = [...layout.hidden];
  if (hidden.includes('help')) hidden.push(...FOLDED_INTO_HELP);
  return { top: [...layout.top], bottom: [...layout.bottom], hidden, v: INBOX_SIDEBAR_STORE_VERSION };
}

/** The default top stack until 2026-12-01, Drafts last: what a build from before then stored for a person who never arranged it. */
const OLD_DEFAULT_TOP: readonly string[] = ['search', 'new-message', 'inbox', 'grid', 'plans', 'board', 'scheduled', 'artifacts', 'reviews', 'drafts'];

/**
 * config.json's layout, read (`inboxSidebarRead`) with one rule more, for the server only (the windows read what it
 * sends, already read this way): a layout stored without the mark whose top stack is exactly the old default's order,
 * counting only the items it names (a row that was off or did not exist yet is not written), was never arranged, so
 * Drafts takes its new default place under Inbox (the owner, 2026-12-01: the default changes for people who never
 * arranged their sidebar). Any other order is read as saved. The next save stores it marked, so this happens once:
 * a person who then puts Drafts last again keeps it there.
 */
export function inboxSidebarReadStored(value: unknown): InboxSidebarLayout | null {
  const layout = inboxSidebarRead(value);
  if (!layout || (value as Record<string, unknown>).v === INBOX_SIDEBAR_STORE_VERSION) return layout;
  const seen = new Set<string>();
  const named = strings((value as Record<string, unknown>).top).filter((id) => isStackItem(id) && !seen.has(id) && Boolean(seen.add(id)));
  const old = OLD_DEFAULT_TOP.filter((id) => seen.has(id));
  if (!seen.has('inbox') || !seen.has('drafts') || named.length !== old.length || named.some((id, i) => id !== old[i])) return layout;
  const top: InboxSidebarItem[] = layout.top.filter((id) => id !== 'drafts');
  top.splice(top.indexOf('inbox') + 1, 0, 'drafts');
  return { ...layout, top };
}

/**
 * A saved layout, read leniently: a name this build does not know (a newer build's item, a hand edit) is dropped, a
 * repeated one counts once, a locked item is never hidden, and an item the layout does not name (one this build
 * added) takes its default place: after the item before it by default, if that is in the same stack. An item whose
 * default place moved (`MOVED_IN_DEFAULT`) counts as that item before or after only where it sits in its new default
 * place: a layout saved earlier holds Drafts last, so Grid missing from it still lands under Inbox, as before,
 * and one saved with Drafts under Inbox gets them under Drafts. Null when nothing was saved (not an object).
 */
export function inboxSidebarRead(value: unknown): InboxSidebarLayout | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const seen = new Set<string>();
  const keep = (list: string[]) => list.filter((id): id is InboxSidebarItem => isStackItem(id) && !seen.has(id) && Boolean(seen.add(id)));
  const top = keep(strings(raw.top));
  const bottom = keep(strings(raw.bottom));
  for (const id of IDS) {
    if (!isStackItem(id) || seen.has(id)) continue;
    const stack = SPECS.get(id)!.stack!;
    const defaults = stack === 'top' ? INBOX_SIDEBAR_DEFAULT.top : INBOX_SIDEBAR_DEFAULT.bottom;
    const into = stack === 'top' ? top : bottom;
    // A moved item is a neighbour only where it sits in its default place: right after the item before it by default.
    const inDefaultPlace = (other: InboxSidebarItem) => {
      const prev = defaults.slice(0, defaults.indexOf(other)).reverse().find((item) => into.includes(item));
      const at = into.indexOf(other);
      return prev ? into[at - 1] === prev : at === 0;
    };
    const anchor = (other: InboxSidebarItem) => into.includes(other) && (!MOVED_IN_DEFAULT.has(other) || inDefaultPlace(other));
    const at = defaults.indexOf(id);
    const before = defaults.slice(0, at).reverse().find(anchor);
    const after = defaults.slice(at + 1).find(anchor);
    if (before) into.splice(into.indexOf(before) + 1, 0, id);
    else if (after) into.splice(into.indexOf(after), 0, id);
    else into.push(id);
    seen.add(id);
  }
  const named = new Set(strings(raw.hidden));
  if (FOLDED_INTO_HELP.every((name) => named.has(name))) named.add('help');
  // A capability's row is never kept hidden (`inboxSidebarCapability`). A layout saved before that rule (Reviews hidden
  // with Code review on) shows the row again and leaves Code review as it was: an upgrade never turns a feature off.
  const hidden = IDS.filter((id) => named.has(id) && keptHidden(id));
  return { top, bottom, hidden };
}

/** At most this many names in a saved list: a stack holds every item at most once. */
const MAX_NAMES = 64;

/**
 * A layout sent to be saved, read strictly: `{ top, bottom, hidden }`, each a list of item names this build knows
 * (Feedback, Keyboard shortcuts and `plans` too, from a page an older build drew: read as `inboxSidebarRead` reads a
 * saved layout, which drops `plans`). Null for anything else (the server answers `422`). Then read as `inboxSidebarRead` reads it.
 */
export function inboxSidebarCheck(value: unknown): InboxSidebarLayout | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).some((key) => key !== 'top' && key !== 'bottom' && key !== 'hidden')) return null;
  for (const key of ['top', 'bottom', 'hidden'] as const) {
    const list = raw[key];
    if (!Array.isArray(list) || list.length > MAX_NAMES || !list.every((name) => isInboxSidebarItem(name) || (typeof name === 'string' && (foldedIntoHelp(name) || name === 'plans')))) return null;
  }
  return inboxSidebarRead(raw);
}

export function inboxSidebarSame(a: InboxSidebarLayout, b: InboxSidebarLayout): boolean {
  const same = (x: readonly string[], y: readonly string[]) => x.length === y.length && x.every((v, i) => v === y[i]);
  return same(a.top, b.top) && same(a.bottom, b.bottom) && same(a.hidden, b.hidden);
}

export const inboxSidebarShown = (layout: InboxSidebarLayout, id: InboxSidebarItem): boolean => !layout.hidden.includes(id);
export const inboxSidebarStackOf = (layout: InboxSidebarLayout, id: InboxSidebarItem): InboxSidebarStack => (layout.bottom.includes(id) ? 'bottom' : 'top');

/**
 * Shows or hides an item. Inbox and Settings never hide, and a capability's row (Reviews) is hidden by turning its
 * capability off, never in the layout: the layout comes back unchanged.
 */
export function inboxSidebarSetShown(layout: InboxSidebarLayout, id: InboxSidebarItem, shown: boolean): InboxSidebarLayout {
  if (!keptHidden(id) || inboxSidebarShown(layout, id) === shown) return layout;
  const hidden = new Set(layout.hidden);
  if (shown) hidden.delete(id);
  else hidden.add(id);
  return { ...layout, hidden: IDS.filter((item) => hidden.has(item)) };
}

/** Puts a stack item at `index` in `stack` (the end when past it), counted without the item itself. */
export function inboxSidebarMove(layout: InboxSidebarLayout, id: InboxSidebarItem, stack: InboxSidebarStack, index: number): InboxSidebarLayout {
  if (!inboxSidebarMovable(id)) return layout;
  const top = layout.top.filter((item) => item !== id);
  const bottom = layout.bottom.filter((item) => item !== id);
  const into = stack === 'top' ? top : bottom;
  into.splice(Math.max(0, Math.min(Math.trunc(index), into.length)), 0, id);
  return { ...layout, top, bottom };
}

/** Move to top (the end of the top stack) or Move to bottom (the start of the bottom stack): next to the scrolling lists. */
export function inboxSidebarToStack(layout: InboxSidebarLayout, id: InboxSidebarItem, stack: InboxSidebarStack): InboxSidebarLayout {
  if (inboxSidebarStackOf(layout, id) === stack) return layout;
  return inboxSidebarMove(layout, id, stack, stack === 'top' ? layout.top.length : 0);
}

/**
 * Move up or Move down within the item's stack, past the next item this Inbox draws (`drawn`: Board with the Board
 * off is skipped, and keeps its place). At the end of its stack nothing changes: Move to top / bottom crosses.
 */
export function inboxSidebarStep(layout: InboxSidebarLayout, id: InboxSidebarItem, by: -1 | 1, drawn: (id: InboxSidebarItem) => boolean = () => true): InboxSidebarLayout {
  if (!inboxSidebarMovable(id)) return layout;
  const stack = inboxSidebarStackOf(layout, id);
  const full = stack === 'top' ? layout.top : layout.bottom;
  const visible = full.filter((item) => item === id || drawn(item));
  const next = visible[visible.indexOf(id) + by];
  if (!next) return layout;
  const without = full.filter((item) => item !== id);
  const at = without.indexOf(next);
  return inboxSidebarMove(layout, id, stack, by > 0 ? at + 1 : at);
}

/** Whether Move up / Move down has somewhere to go (see `inboxSidebarStep`). */
export function inboxSidebarCanStep(layout: InboxSidebarLayout, id: InboxSidebarItem, by: -1 | 1, drawn: (id: InboxSidebarItem) => boolean = () => true): boolean {
  return !inboxSidebarSame(inboxSidebarStep(layout, id, by, drawn), layout);
}

export type InboxSidebarPreset = 'default' | 'all-top' | 'minimal';

/** The Customize panel's "Start from" choices. Minimal hides what a person who knows the Inbox can do without. */
export const INBOX_SIDEBAR_PRESETS: Readonly<Record<InboxSidebarPreset, { label: string; layout: InboxSidebarLayout }>> = {
  default: { label: 'Default', layout: INBOX_SIDEBAR_DEFAULT },
  'all-top': { label: 'All at top', layout: { top: [...INBOX_SIDEBAR_DEFAULT.top, ...INBOX_SIDEBAR_DEFAULT.bottom], bottom: [], hidden: [] } },
  minimal: {
    label: 'Minimal',
    layout: { top: [...INBOX_SIDEBAR_DEFAULT.top], bottom: [...INBOX_SIDEBAR_DEFAULT.bottom], hidden: ['new-message', 'copy-prompt', 'usage', 'help'] },
  },
};
export const INBOX_SIDEBAR_PRESET_ORDER: readonly InboxSidebarPreset[] = ['default', 'all-top', 'minimal'];

/** The preset a layout is, or null ("Custom"). */
export function inboxSidebarPreset(layout: InboxSidebarLayout): InboxSidebarPreset | null {
  return INBOX_SIDEBAR_PRESET_ORDER.find((preset) => inboxSidebarSame(layout, INBOX_SIDEBAR_PRESETS[preset].layout)) ?? null;
}
