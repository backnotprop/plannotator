/**
 * New message's "Starts in", step 2 (approval "starts-in-places", .ops drawings variant B): beside the runtime, the
 * place in it. The right column offers the runtime's default place (ticked with no pick) and one "Choose …" row; that
 * row opens a list of the runtime's own places, read only then (`GET /api/inbox/launch/places`). A pick is for this
 * message only (kept with its draft) and the button then names the runtime and the place.
 */
import { startPlaceKey, startPlaceRuntime } from '@plannotator/core/inbox-start-place';
import type { InboxDraftStartPlace, InboxStartInPlace, InboxStartPlace, InboxStartPlaceItem, InboxStartPlaces } from '@plannotator/core/inbox-types';
import type { ComposeStartIn } from './claudeCloud';

/** Each runtime's words for its list. */
export const START_PLACE_WORDS: Readonly<Record<InboxStartInPlace, { choose: string; find: string; reading: string; unread: string; none: string; empty: string }>> = {
  orca: {
    choose: 'Choose a workspace…',
    find: 'Find a workspace',
    reading: 'Asking Orca for its workspaces…',
    unread: 'Orca didn’t list its workspaces. It starts in the folder’s workspace.',
    none: 'No matching workspaces',
    empty: 'Orca has no other workspaces here.',
  },
  rex: {
    choose: 'Choose a session…',
    find: 'Find a session',
    reading: 'Asking Rex for its sessions…',
    unread: 'Rex didn’t list its sessions. It starts in the Inbox’s session.',
    none: 'No matching sessions',
    empty: 'Rex has no other sessions.',
  },
  t3: {
    choose: 'New worktree from…',
    find: 'Find a branch',
    reading: 'Reading the folder’s branches…',
    unread: 'The folder’s branches couldn’t be read. It starts in the project folder.',
    none: 'No matching branches',
    empty: 'The folder has no branches.',
  },
};

/** T3 Code's list's own heading, under the default row. */
export const START_PLACE_T3_CAP = 'New worktree from';
/** Rex's row for a new session (needs no list). */
export const START_PLACE_REX_NEW = 'New session';

/** A listed Rex session's second words: whose it is. */
export const startPlaceWhose = (item: InboxStartPlaceItem): string | undefined => (item.whose === 'inbox' ? 'the Inbox’s session' : item.whose === 'yours' ? 'your session' : item.sub);

/** The words the button and the draft keep for a pick ("ledger-ops", "new session", "new worktree from main"). */
export function startPlaceName(place: InboxStartPlace, name: string): string {
  if ('rex_new_session' in place) return 'new session';
  if ('t3_worktree' in place) return `new worktree from ${place.t3_worktree.base}`;
  return name;
}

/** The pick holds for this runtime (a place belongs to one runtime). */
export const startPlaceFor = (place: InboxDraftStartPlace | null | undefined, id: ComposeStartIn): place is InboxDraftStartPlace => !!place && id !== 'inbox' && startPlaceRuntime(place.place) === id;

/** The same place (by its runtime's key). */
export const samePlace = (a: InboxStartPlace | null | undefined, b: InboxStartPlace | null | undefined): boolean => !!a && !!b && startPlaceRuntime(a) === startPlaceRuntime(b) && startPlaceKey(a) === startPlaceKey(b);

/** What the draft's "Starts in" amounts to, for telling a changed draft from a saved one. */
export const startInKeptKey = (startIn: ComposeStartIn | null, place: InboxDraftStartPlace | null, pairing: string | null = null): string | null =>
  startIn === null && place === null ? null : `${startIn ?? ''}${place ? `\u0001${startPlaceKey(place.place)}` : ''}${pairing ? `\u0001${pairing}` : ''}`;

/** The listed places a query keeps (by name and second words, any case). */
export function filterStartPlaces(items: readonly InboxStartPlaceItem[], query: string): InboxStartPlaceItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  return items.filter((item) => `${item.name} ${startPlaceWhose(item) ?? ''}`.toLowerCase().includes(q));
}

/** One list read, as the window keeps it while the menu is open: reading, or what it said. */
export type StartPlacesRead = 'reading' | InboxStartPlaces;
