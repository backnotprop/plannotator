/**
 * The window's side of the sidebar's items (the registry is core `INBOX_SIDEBAR_ITEMS`): each item's icon in the
 * menu and the Customize panel, and which items this Inbox draws now. An item it does not draw (Board with the
 * Board off, Usage without `cswap`, Search, New message and Connect agent on a phone) is left out of the menu and
 * the panel, and keeps its place in the layout for when it comes back. A capability's row (Reviews with Code review
 * off) is the exception: listed with its switch off (sidebarShow.ts `sidebarListedItems`).
 * Agents and Tags have no icon here: the panel draws the sections' own marks (the goggles, the tag's `#`).
 */
import { INBOX_SIDEBAR_ITEMS, inboxSidebarSpec, type InboxSidebarItem } from '@plannotator/core/inbox-sidebar';
import type { IconName } from './icons';
import { superOnNow } from './super/superOn';

export const SIDEBAR_ITEM_ICON: Record<Exclude<InboxSidebarItem, 'agents' | 'tags'>, IconName> = {
  logo: 'photo',
  search: 'search',
  'new-message': 'compose',
  starred: 'star',
  projects: 'folder',
  inbox: 'inbox',
  grid: 'grid',
  plans: 'map',
  board: 'board',
  scheduled: 'scheduled',
  reviews: 'reviews',
  artifacts: 'artifacts',
  drafts: 'doc',
  'copy-prompt': 'copy',
  usage: 'user',
  settings: 'settings',
  help: 'question',
  theme: 'moon',
};

/** An item's name and icon in Customize sidebar and the sidebar's menu: the Routines slot is Super threads' while they are on (Sidebar.tsx). */
export const sidebarItemLabel = (item: InboxSidebarItem): string => (item === 'scheduled' && superOnNow() ? 'Super threads' : inboxSidebarSpec(item).label);
export const sidebarItemIcon = (item: Exclude<InboxSidebarItem, 'agents' | 'tags'>): IconName => (item === 'scheduled' && superOnNow() ? 'superThreads' : SIDEBAR_ITEM_ICON[item]);

export interface SidebarFeatures {
  board: boolean;
  /** Plans (config.json `inboxPlans`): absent or false while off, so nothing of it shows, in the menu and Customize too. */
  plans?: boolean;
  /** Grid (Settings → Capabilities → Experimental, approval "inbox-agent-grid"): absent or false while off. */
  grid?: boolean;
  /** Routines (Settings → Capabilities): absent in a sidebar drawn without them. */
  scheduled?: boolean;
  reviews: boolean;
  usage: boolean;
  /** Search and New message (absent in a sidebar drawn without them). */
  search?: boolean;
  compose?: boolean;
  drafts?: boolean;
  /** Artifacts (approval "inbox-artifact-stars"): absent in a sidebar drawn without it. */
  artifacts?: boolean;
  /** The "?" menu on the Settings row (components/HelpMenu.tsx): false in a sidebar drawn without it. */
  help?: boolean;
  copyPrompt?: boolean;
  /** The Agents section: absent in a sidebar that has none to draw (an Inbox whose list names no agents). */
  agents?: boolean;
  /** The Tags section (approval "inbox-thread-tags"): absent until a tag holds a thread or the person made one. */
  tags?: boolean;
  phone: boolean;
  /** The Inbox for code review only (reviewOnly.ts): what only the full Inbox has is not drawn (`FULL_INBOX_ITEMS`). */
  reviewOnly?: boolean;
  /** Something in the Inbox waits on the person (its row's count): while code review only, its row shows then. */
  inboxWaits?: boolean;
}

/**
 * What the full Inbox has and code review only does not draw (the owner's mock S4 and the round-1 notes, 2026-11-23:
 * the Inbox, Artifacts, Agents, Projects, Board, Plans and Routines rows, New message and the Connect agent pill, which read Copy prompt then). Starred, Tags
 * and Grid stay as they are.
 */
export const FULL_INBOX_ITEMS: readonly InboxSidebarItem[] = ['inbox', 'artifacts', 'agents', 'projects', 'board', 'plans', 'scheduled', 'new-message', 'copy-prompt'];

/**
 * What the window's Customize panel lists (App.tsx), from the switches the window knows: the capabilities that draw a
 * row (Board, Plans, Grid, Routines, Reviews) and Usage. Every row the sidebar draws for them is in the panel too;
 * Routines was once left out, so the panel never offered it.
 */
export function customizerDrawnItems(on: { board: boolean; plans: boolean; grid: boolean; scheduled: boolean; reviews: boolean; usage: boolean; phone: boolean; reviewOnly?: boolean }): ReadonlySet<InboxSidebarItem> {
  return drawnSidebarItems(on);
}

/** The items this Inbox draws now, in registry order. */
export function drawnSidebarItems(features: SidebarFeatures): ReadonlySet<InboxSidebarItem> {
  const off = new Set<InboxSidebarItem>();
  if (!features.board) off.add('board');
  if (features.plans !== true) off.add('plans');
  if (features.grid !== true) off.add('grid');
  if (features.scheduled !== true) off.add('scheduled');
  if (!features.reviews) off.add('reviews');
  if (!features.usage) off.add('usage');
  // A phone's sheet holds neither (approval "inbox-phone-sidebar-sheet"): both are in the list's header there.
  if (features.phone || features.search === false) off.add('search');
  if (features.phone || features.compose === false) off.add('new-message');
  if (features.help === false) off.add('help');
  if (features.drafts === false) off.add('drafts');
  if (features.artifacts === false) off.add('artifacts');
  if (features.agents === false) off.add('agents');
  if (features.tags !== true) off.add('tags');
  if (features.phone || features.copyPrompt === false) off.add('copy-prompt');
  // Nothing that waits on the person is ever hidden: the Inbox row comes back while its count says so.
  if (features.reviewOnly) for (const item of FULL_INBOX_ITEMS) if (item !== 'inbox' || !features.inboxWaits) off.add(item);
  return new Set(INBOX_SIDEBAR_ITEMS.map((spec) => spec.id).filter((id) => !off.has(id)));
}
