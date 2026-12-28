/**
 * What the sidebar calls an item. The Routines slot is "Super threads" while they are on (Sidebar.tsx draws the group
 * there). Every place that names an item reads it here: its heading, its sort's spoken words, the sidebar's menu and
 * Customize sidebar.
 */
import { inboxSidebarSpec, type InboxSidebarItem } from '@plannotator/core/inbox-sidebar';
import { useSuperOn } from '../super/superOn';

export function useSidebarItemLabel(): (item: InboxSidebarItem) => string {
  const superOn = useSuperOn();
  return (item) => (item === 'scheduled' && superOn ? 'Super threads' : inboxSidebarSpec(item).label);
}
