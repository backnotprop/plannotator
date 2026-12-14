/**
 * The Spaces page's data, in its chunk: the open spaces' copies (spaceStore.ts) and the list's rows. This computer's
 * stream nudges both (`event: spaces`); a linked computer's spaces have no stream here, so an open one catches up when
 * the window comes back into focus. The list reads at most once at a time plus once more, and only for a nudge it
 * does not already show (a new space, or a newer seq than its row).
 */
import { useCallback, useSyncExternalStore } from 'react';
import { machineOf, onLinkedMachines } from '../inboxUrl';
import { onSpacesHeard } from './spaceEvents';
import { createSpaceStore, type SpaceEntry } from './spaceStore';
import { spacesApi, type SpaceRow } from './spacesApi';

export const store = createSpaceStore((id, page) => spacesApi.read(id, page));

let rows: SpaceRow[] | null = null;
let rowsError = false;
const rowWatchers = new Set<() => void>();
let reading: Promise<void> | null = null;
let rereading = false;

export const listedRows = () => rows;

function readRows(): Promise<void> {
  if (reading) {
    rereading = true;
    return reading;
  }
  reading = spacesApi
    .list()
    .then(
      (list) => {
        rows = list;
        rowsError = false;
        // A space opened by its address before the list named its computer (a reload of a linked computer's).
        store.found();
      },
      () => {
        rowsError = rows === null;
      },
    )
    .finally(() => {
      reading = null;
      for (const watcher of rowWatchers) watcher();
      if (rereading) {
        rereading = false;
        void readRows();
      }
    });
  return reading;
}

onSpacesHeard((heard) => {
  store.heard(heard);
  if (rowWatchers.size > 0 && (heard === null || !rows?.some((row) => row.id === heard.id && row.seq >= heard.seq))) void readRows();
});
onLinkedMachines(() => {
  if (rowWatchers.size > 0) void readRows();
});
if (typeof window !== 'undefined') {
  const far = () => {
    if (document.visibilityState === 'visible') store.catchUp((id) => machineOf(id) !== null);
  };
  window.addEventListener('focus', far);
  document.addEventListener('visibilitychange', far);
}

export function useRows(): { rows: SpaceRow[] | null; error: boolean } {
  const subscribe = useCallback((watcher: () => void) => {
    rowWatchers.add(watcher);
    void readRows();
    return () => void rowWatchers.delete(watcher);
  }, []);
  useSyncExternalStore(subscribe, () => rows);
  return { rows, error: rowsError };
}

export function useSpace(id: string): SpaceEntry | undefined {
  const subscribe = useCallback((watcher: () => void) => store.watch(id, watcher), [id]);
  return useSyncExternalStore(subscribe, () => store.get(id));
}

/** Read a space before its page opens (a thread's "Open space"), so the page draws it in one frame. */
export const prepare = (id: string): Promise<void> => (store.get(id)?.state ? Promise.resolve() : store.pull(id));
