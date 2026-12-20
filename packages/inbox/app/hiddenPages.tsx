/**
 * The pages behind a switch, Grid (grid/GridPage.tsx) and Spaces (spaces/SpacesRoute.tsx): their switches and the page
 * the window draws for their route. Each sends its address to the Inbox while its switch is off.
 */
import type { ComponentProps } from 'react';
import type { SettingsModel } from '../api';
import { GridRoute } from '../grid/GridPage';
import { SpacesRoute } from '../spaces/SpacesRoute';
import { spacesOnOf } from '../spaces/spacesOn';
import { onSpacesPath } from '../spaces/spacesPath';
import type { Route } from './route';
export { useGridOn } from '../grid/GridPage';

/**
 * Spaces' switch, and before the settings are read, the address: the Inbox serves `/spaces…` only while the switch is
 * on, so a first visit there draws its sidebar row and fetches its chunk from the first frame (no row pushed in later).
 */
export const spacesShown = (settings: SettingsModel | null): boolean => spacesOnOf(settings) || (settings === null && onSpacesPath());

type GridProps = ComponentProps<typeof GridRoute>;

export function HiddenPage({ route, settings, gridOn, phone, outbox, bulk, go }: { route: Route; settings: SettingsModel | null; gridOn: boolean; phone: boolean; outbox?: GridProps['outbox']; bulk?: GridProps['bulk']; go: (to: Route) => void }) {
  const openThread = (thread: string) => go({ page: 'inbox', project: null, thread });
  if (route.page === 'grid') return <GridRoute on={gridOn} settingsKnown={settings !== null} phone={phone} outbox={outbox} bulk={bulk} onOpen={openThread} />;
  return <SpacesRoute on={spacesShown(settings)} settingsKnown={settings !== null} id={route.space ?? null} onOpen={(space) => go({ page: 'spaces', project: null, thread: null, space })} onOpenThread={openThread} />;
}
