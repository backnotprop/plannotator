/**
 * `/spaces` and `/spaces/<id>` (spacesPath.ts; the old `#spaces=<id>` redirects there) (docs/agent-guides/inbox-spaces.md, "The window"): the page's chunk (SpacesPage.tsx) is
 * fetched while the window is idle once the switch is on (`warmSpaces`, from the sidebar's row), and drawn directly when
 * in, never through Suspense; until then the page's frame holds its place (spacesFrame.tsx). A chunk that failed to load
 * says so and is fetched again at the next press of Spaces or Open space. With the switch off the address goes to the
 * Inbox, as Grid's does.
 */
import { useEffect, useSyncExternalStore, type ComponentType } from 'react';
import { writeRoute } from '../app/writeRoute';
import { whenIdle } from '../fileStage';
import { SpaceFrame, SpacesFrame } from './spacesFrame';
export { spacesOnOf } from './spacesOn';

type PageProps = { id: string | null; onOpen: (id: string) => void; onOpenThread: (threadId: string) => void };
type Chunk = { default: ComponentType<PageProps>; prepare: (id: string) => Promise<void> };
let chunk: Chunk | null = null;
let failed = false;
let loading: Promise<Chunk | null> | null = null;
const changed = new Set<() => void>();
const tell = () => {
  for (const listener of changed) listener();
};
const load = (): Promise<Chunk | null> =>
  chunk
    ? Promise.resolve(chunk)
    : (loading ??= import('./SpacesPage').then(
        (mod) => {
          chunk = mod;
          failed = false;
          tell();
          return mod;
        },
        () => {
          loading = null;
          failed = true;
          tell();
          return null;
        },
      ));

/** Fetch the page's chunk once the window is idle. */
export function warmSpaces(): () => void {
  return chunk ? () => {} : whenIdle(() => void load());
}

/** A press that leads to the page: a chunk that failed is fetched again. */
export const retrySpaces = () => void (failed && load());

/** A thread's "Open space": the chunk and the space's first read (at most a moment), then the page, drawn in one frame. */
export async function openSpace(id: string, go: () => void): Promise<void> {
  const mod = await load();
  if (mod) await Promise.race([mod.prepare(id).catch(() => {}), new Promise((done) => setTimeout(done, 1500))]);
  go();
}

const subscribe = (listener: () => void) => {
  changed.add(listener);
  return () => void changed.delete(listener);
};

export function SpacesRoute({ on, settingsKnown, id, onOpen, onOpenThread }: PageProps & { on: boolean; settingsKnown: boolean }) {
  const state = useSyncExternalStore(subscribe, () => (chunk ? 'in' : failed ? 'failed' : 'loading'));
  useEffect(() => {
    if (settingsKnown && !on) writeRoute({ page: 'inbox', project: null, thread: null }, { replace: true });
    // On, the alias `#spaces=<id>` becomes the page's own path `/spaces/<id>` in place (spacesPath.ts).
    else if (on && window.location.hash) writeRoute({ page: 'spaces', project: null, thread: null, space: id }, { replace: true });
  }, [settingsKnown, on, id]);
  useEffect(() => {
    if (on && state === 'loading') void load();
  }, [on, state]);
  if (!on || !chunk) return id && state !== 'failed' ? <SpaceFrame /> : <SpacesFrame failed={on && state === 'failed'} />;
  const Page = chunk.default;
  return <Page id={id} onOpen={onOpen} onOpenThread={onOpenThread} />;
}
