/**
 * Settings' addresses (design of record `.product/approved/inbox-settings-tabs/`):
 * one section per page, `#settings/<section>`, and `#settings/devices/pair`
 * opens Pair a phone. `#settings` alone is General on a desktop and the
 * list of sections on a phone. An unknown section reads as `#settings`, so
 * an old or mistyped link still lands in Settings. Capabilities (the owner,
 * 2026-12-05: "under appearance, it's a core setting") comes right after
 * Appearance: the switches that turn a whole feature on or off, the Board, then
 * an Experimental group ("Experimental just needs to be within
 * Capabilities"). `#settings/experimental`, Experimental's own page for a
 * while, reads as Capabilities landing on that group, so an old link works.
 * Reviews, after Rows (spec "sem-diffs" §A, the owner's "Everything about
 * reading a review" on one page), is code review's own Settings → Reviews,
 * shown while Code review is on.
 * Appearance (2026-12-04), right after General, is how the Inbox looks: the
 * rows General held under that heading (components/AppearanceSettings.tsx).
 * Activity (the owner, 2026-11-07; named so on 2026-11-08, since the sidebar's
 * Usage is Claude account limits) is the Inbox's threads hour by hour, first of
 * "your data" (components/ActivityChart.tsx). Since 2026-11-08 (approval
 * "settings-storage-activity") it also holds what was Decision data, under the
 * chart; `#settings/decision-data`, that section's old address, reads as
 * Activity and becomes `#settings/activity` in place.
 */

export const SETTINGS_SECTIONS = ['general', 'appearance', 'capabilities', 'rows', 'reviews', 'agents', 'cloud-agents', 'prompts', 'devices', 'machines', 'accounts', 'voice', 'activity', 'archived', 'storage', 'about'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export const SETTINGS_SECTION_LABEL: Record<SettingsSection, string> = {
  general: 'General',
  appearance: 'Appearance',
  rows: 'Rows',
  reviews: 'Reviews',
  agents: 'Agents',
  'cloud-agents': 'Cloud agents',
  accounts: 'Accounts',
  prompts: 'Prompts',
  devices: 'Remote devices',
  machines: 'Machines',
  voice: 'Voice',
  archived: 'Archived',
  storage: 'Storage',
  about: 'About',
  capabilities: 'Capabilities',
  activity: 'Activity',
};

export interface SettingsAddress {
  /** Null: `#settings` alone. */
  section: SettingsSection | null;
  /** `#settings/devices/pair`: Pair a phone is open. */
  pair: boolean;
  agentDecisions?: boolean;
  /** `#settings/experimental` (an old link): Capabilities, landing on its Experimental group. */
  experimental?: boolean;
}

/** Sections that moved: an old address reads as the section that holds it now. */
const MOVED_SECTIONS: Record<string, SettingsSection> = { 'decision-data': 'activity' };

function isSection(value: string | undefined): value is SettingsSection {
  return (SETTINGS_SECTIONS as readonly string[]).includes(value ?? '');
}

/** Read a hash (without its `#`) as a Settings address, or null when it is not one. */
export function parseSettingsHash(hash: string): SettingsAddress | null {
  const parts = hash.split('/');
  if (parts[0] !== 'settings') return null;
  if (parts[1] === 'experimental') return { section: 'capabilities', pair: false, experimental: true };
  const moved = parts[1] !== undefined && Object.hasOwn(MOVED_SECTIONS, parts[1]) ? MOVED_SECTIONS[parts[1]] : undefined;
  if (moved) return { section: moved, pair: false };
  const section = isSection(parts[1]) ? parts[1] : null;
  if (section === 'prompts' && parts[2] === 'agent-decisions') return { section, pair: false, agentDecisions: true };
  return { section, pair: section === 'devices' && parts[2] === 'pair' };
}

/** A moved section's old address (`settings/decision-data`), as the hash (without `#`) to write in its place; null for any other. */
export function movedSettingsHash(hash: string): string | null {
  const parts = hash.split('/');
  if (parts[0] !== 'settings' || parts[1] === undefined || !Object.hasOwn(MOVED_SECTIONS, parts[1])) return null;
  return settingsHash({ section: MOVED_SECTIONS[parts[1]] });
}

/** The hash (without `#`) of a Settings address. */
export function settingsHash(address: Partial<SettingsAddress>): string {
  if (address.section === 'prompts' && address.agentDecisions) return 'settings/prompts/agent-decisions';
  if (!address.section) return 'settings';
  return address.section === 'devices' && address.pair ? 'settings/devices/pair' : `settings/${address.section}`;
}
