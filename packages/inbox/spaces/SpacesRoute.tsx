/**
 * `/spaces` and `/spaces/<id>` (spacesPath.ts; the old `#spaces=<id>` redirects there) (docs/agent-guides/inbox-spaces.md, "The window"): the page's chunk (SpacesPage.tsx) is
 * fetched while the window is idle once the switch is on (`warmSpaces`, from the sidebar's row), and drawn directly when
 * in, never through Suspense; until then the page's empty frame holds its place. With the switch off the address goes
 * to the Inbox, as Grid's does.
 */
import { useEffect, useState, type ComponentType } from 'react';
import { writeRoute } from '../app/writeRoute';
import { whenIdle } from '../fileStage';
import { SidebarTrigger } from '../shell/sidebar';
export { spacesOnOf } from './spacesOn';

type PageProps = { id: string | null; onOpen: (id: string) => void; onOpenThread: (threadId: string) => void };
let Page: ComponentType<PageProps> | null = null;
let loading: Promise<void> | null = null;
const load = () =>
  (loading ??= import('./SpacesPage').then(
    (mod) => {
      Page = mod.default;
    },
    () => {
      loading = null;
    },
  ));

/** The list's frame as SpacesPage draws it (SpacesList), with no rows yet. */
export const SpacesFrame = () => (
  <>
    <div className="ib-spc-list" aria-busy="true">
      <div className="ib-spc-head">
        <SidebarTrigger />
        <h1 className="ib-spc-h">Spaces</h1>
      </div>
    </div>
    <div className="ib-spc-none">Nothing open</div>
  </>
);

/** Fetch the page's chunk once the window is idle. */
export function warmSpaces(): () => void {
  return Page ? () => {} : whenIdle(() => void load());
}

export function SpacesRoute({ on, settingsKnown, id, onOpen, onOpenThread }: PageProps & { on: boolean; settingsKnown: boolean }) {
  const [, loaded] = useState(0);
  useEffect(() => {
    if (settingsKnown && !on) writeRoute({ page: 'inbox', project: null, thread: null }, { replace: true });
    // On, the alias `#spaces=<id>` becomes the page's own path `/spaces/<id>` in place (spacesPath.ts).
    else if (on && window.location.hash) writeRoute({ page: 'spaces', project: null, thread: null, space: id }, { replace: true });
  }, [settingsKnown, on, id]);
  useEffect(() => {
    if (on && !Page) void load().then(() => loaded((n) => n + 1));
  }, [on]);
  // Until the chunk is in, the page's own frame (the list column and "Nothing open" for the list; the two panes' ground
  // for a space): the same columns at the same widths, so nothing moves or flashes when the page swaps in.
  if (!on || !Page) return id ? <div className="ib-spc" aria-busy="true" /> : <SpacesFrame />;
  return <Page id={id} onOpen={onOpen} onOpenThread={onOpenThread} />;
}
