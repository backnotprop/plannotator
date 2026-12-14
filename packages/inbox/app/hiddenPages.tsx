/**
 * The pages behind a switch, Grid (grid/GridPage.tsx) and Spaces (spaces/SpacesRoute.tsx): their switches and the page
 * the window draws for their route. Each sends its address to the Inbox while its switch is off.
 */
import type { ComponentProps } from 'react';
import type { SettingsModel } from '../api';
import { GridRoute } from '../grid/GridPage';
import { SpacesRoute } from '../spaces/SpacesRoute';
import { spacesOnOf } from '../spaces/spacesOn';
import type { Route } from './route';
export { useGridOn } from '../grid/GridPage';
export { spacesOnOf };

type GridProps = ComponentProps<typeof GridRoute>;

export function HiddenPage({ route, settings, gridOn, phone, outbox, bulk, go }: { route: Route; settings: SettingsModel | null; gridOn: boolean; phone: boolean; outbox?: GridProps['outbox']; bulk?: GridProps['bulk']; go: (to: Route) => void }) {
  const openThread = (thread: string) => go({ page: 'inbox', project: null, thread });
  if (route.page === 'grid') return <GridRoute on={gridOn} settingsKnown={settings !== null} phone={phone} outbox={outbox} bulk={bulk} onOpen={openThread} />;
  return <SpacesRoute on={spacesOnOf(settings)} settingsKnown={settings !== null} id={route.space ?? null} onOpen={(space) => go({ page: 'spaces', project: null, thread: null, space })} onOpenThread={openThread} />;
}
