/**
 * A window open across an update of its Inbox: the server now serves a build whose files have other names, so a part
 * the window loads on first use (a file's pane, Settings, compose) can no longer arrive. When one fails and the
 * window's own entry script is gone from the server too (an update, not a dropped line, which the part itself retries:
 * lazyParts.tsx PanePart), the window saves what the person wrote and reloads onto the new build, at most once a
 * minute. The address brings back what was open; a press the address does not hold (New message) is held while its
 * part is on its way (`holdPress`) and done once after the reload (`takePress`). If anything cannot be saved, the
 * part's own "This page was updated. Reload to see this" stays instead.
 */
import { listenLazyFailures } from '@plannotator/ui/components/LazyBlockBoundary';
import { pageReload, reloadOntoInbox } from './stalePage';
import { leaveOnPurpose } from './unsent';

const RELOADED = 'plannotator-inbox-reloaded-onto-build';
const PRESSES = 'plannotator-inbox-press-after-reload';

const held = new Map<string, unknown>();

/** A press whose part is on its way, kept over a reload onto a new build. Returns its release. */
export function holdPress(name: string, value: unknown): () => void {
  held.set(name, value);
  return () => {
    if (held.get(name) === value) held.delete(name);
  };
}

/** Writes the held presses for the page that comes after this reload (here, and a host's own reload after a deploy). */
export function keepPresses(): void {
  if (held.size > 0) sessionStorage.setItem(PRESSES, JSON.stringify(Object.fromEntries(held)));
}

/** The press of that name held over the reload just made, once. */
export function takePress<T>(name: string): T | null {
  try {
    const all = JSON.parse(sessionStorage.getItem(PRESSES) ?? 'null') as Record<string, T> | null;
    if (!all || !(name in all)) return null;
    const value = all[name]!;
    delete all[name];
    if (Object.keys(all).length > 0) sessionStorage.setItem(PRESSES, JSON.stringify(all));
    else sessionStorage.removeItem(PRESSES);
    return value;
  } catch {
    return null;
  }
}

const ONCE_MS = 60_000;

const CHUNK_FAILED = /dynamically imported module|Importing a module script failed|error loading dynamically imported|Unable to preload CSS/i;

let checking = false;

/** The window's entry script is no longer on the server: it was updated under this window. */
export function entryGone(doc: Document = document, read: typeof fetch = fetch): Promise<boolean> {
  const entry = [...doc.querySelectorAll<HTMLScriptElement>('script[type="module"][src]')].find((script) => new URL(script.src, location.href).origin === location.origin);
  if (!entry) return Promise.resolve(false);
  return read(entry.src, { method: 'HEAD', cache: 'no-store' }).then(
    (response) => response.status === 404,
    () => false,
  );
}

function reloadedLately(): boolean {
  try {
    const at = Number(sessionStorage.getItem(RELOADED));
    return Number.isFinite(at) && Date.now() - at < ONCE_MS;
  } catch {
    return true;
  }
}

export interface NewBuildDeps {
  gone: () => Promise<boolean>;
  /** Save, then reload (`reloadOntoInbox`): false when something could not be saved and the page stays. */
  reload: (mark: () => void) => Promise<boolean>;
}

const pageDeps: NewBuildDeps = {
  gone: () => entryGone(),
  reload: (mark) =>
    reloadOntoInbox({
      ...pageReload,
      reload: () => {
        mark();
        leaveOnPurpose();
        window.location.reload();
      },
    }),
};

export async function reloadOntoNewBuild(error: unknown, deps: NewBuildDeps = pageDeps): Promise<void> {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (!CHUNK_FAILED.test(message) || checking || reloadedLately()) return;
  checking = true;
  try {
    if (!(await deps.gone())) return;
    await deps.reload(() => {
      sessionStorage.setItem(RELOADED, String(Date.now()));
      keepPresses();
    });
  } finally {
    checking = false;
  }
}

/** Once, as the window starts. */
export function watchNewBuild(): void {
  listenLazyFailures((error) => void reloadOntoNewBuild(error));
  window.addEventListener('vite:preloadError', (event) => void reloadOntoNewBuild((event as Event & { payload?: unknown }).payload));
  window.addEventListener('unhandledrejection', (event) => void reloadOntoNewBuild(event.reason));
}
