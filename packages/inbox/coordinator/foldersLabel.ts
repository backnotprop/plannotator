/**
 * What the sidebar calls its folders section (`data-sidebar-section="projects"`): "Projects", and "Folders" while the
 * coordinator switch is on, when "Projects" names that feature's own section (the owner, 2026-12-14). Every place that
 * names the section reads it here: its heading, its sort's spoken words, the sidebar's menu and Customize sidebar.
 */
import { inboxSidebarSpec, type InboxSidebarItem } from '@plannotator/core/inbox-sidebar';
import { useCoordinators } from './coordinatorStore';

export function useSidebarItemLabel(): (item: InboxSidebarItem) => string {
  const { on } = useCoordinators();
  return (item) => (item === 'projects' && on ? 'Folders' : inboxSidebarSpec(item).label);
}
