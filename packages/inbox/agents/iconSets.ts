/**
 * Icon sets for agents' icons ("Sets" in the face picker; packages/server/inbox-icon-sets.ts): the sets as the window
 * last read them, each set's icons once opened, and how a `set:<set>/<icon>` face is drawn.
 *
 * An icon is only ever drawn from its address on this Inbox (`/api/inbox/icon-sets/<set>/<icon>`; a set the window
 * bundles, `BUNDLED_SETS`, from the bundle): as an `<img>`
 * (pixel art: nearest-neighbour, at whole multiples of its native size only, agents.css), or, for a one-colour set,
 * as a CSS mask filled with the theme's text colour (an `<img>` cannot take it). Never as markup: an SVG in an image
 * or a mask runs no script and loads nothing. A fetched set's icon this Inbox does not keep yet (a face picked on a
 * linked computer) is fetched by the Inbox by itself when first asked for; one that still does not load (offline, an
 * older Inbox, an icon a later curation dropped) shows the agent's own mark.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { inboxSetFaceParts, isInboxSetFace, type InboxIconSet, type InboxIconSetListing, type InboxSetFace } from '@plannotator/core/inbox-types';
import { get, inboxApi, InboxApiError } from '../api';
import { inboxUrl } from '../inboxUrl';
import viewChoiceBlastoise from '../assets/view-choice/blastoise.png';

export type SetFace = InboxSetFace;
export const isSetFace = isInboxSetFace;
export const setFaceParts = inboxSetFaceParts;

/** How a set's icons are drawn. */
export interface SetLook {
  pixelated?: boolean;
  /** Native px of a pixel set. */
  size?: number;
  mono?: boolean;
  /** Drawn larger inside its tile (its edges cut): for pictures with wide empty margins. */
  zoom?: number;
}

/** The built-in sets' looks, known before any request (the server's manifests say the same: inbox-icon-sets.test). */
export const BUILT_IN_SET_LOOKS: Readonly<Record<string, SetLook>> = {
  'tiny-creatures': { pixelated: true, size: 16 },
  'game-icons': { mono: true },
  dcss: { pixelated: true, size: 32 },
};

/**
 * Sets the window carries itself, never asked of the Inbox: the view choice's demo agent (components/viewChoiceDemo.ts)
 * wears Blastoise, the Pokémon set's #9, trimmed as the Inbox trims a fetched set's icons (its manifest's `trim: true`),
 * with that set's look. It is drawn as any set face is, without the set kept here and with no request.
 */
const BUNDLED_SETS: Readonly<Record<string, { look: SetLook; icons: Readonly<Record<string, string>> }>> = {
  'view-choice': { look: {}, icons: { blastoise: viewChoiceBlastoise } },
};
/** The demo's Blastoise as a set face (BUNDLED_SETS). */
export const VIEW_CHOICE_BLASTOISE_FACE = 'set:view-choice/blastoise';

export const setIconSrc = (set: string, icon: string) => BUNDLED_SETS[set]?.icons[icon] ?? inboxUrl(`/icon-sets/${encodeURIComponent(set)}/${encodeURIComponent(icon)}`);
export const setCreditsHref = (set: string) => inboxUrl(`/icon-sets/${encodeURIComponent(set)}`, 'credits=1');

/* ---------- the sets ---------- */

let sets: readonly InboxIconSet[] | null = null;
let reading: Promise<void> | null = null;
let readRemote = false;
/** The host of the list of fetchable sets while the Inbox could not read it (Sets says so, with Try again). */
let unreachable: string | null = null;
/** Each read's turn: an answer older than one already taken is dropped (the quick read of the built-in sets must not
 * undo the slower one with the site's sets in it). */
let asked = 0;
let taken = 0;
const listeners = new Set<() => void>();
/** Moves on every change (the sets, a listing): what the hooks redraw on. */
let version = 0;
const tell = () => {
  version++;
  for (const listener of [...listeners]) listener();
};
const versionNow = () => version;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

function take(value: unknown, turn: number): void {
  const answer = value as { sets?: unknown; unreachable?: unknown } | null;
  const list = answer?.sets;
  if (!Array.isArray(list) || turn < taken) return;
  taken = turn;
  sets = list.filter((set): set is InboxIconSet => !!set && typeof set.id === 'string' && typeof set.name === 'string' && typeof set.count === 'number');
  unreachable = typeof answer?.unreachable === 'string' && answer.unreachable ? answer.unreachable : null;
  tell();
}

/**
 * Read the sets (`remote`: the pointer's too, which only the picker's Sets asks; `again`: read it now even after a
 * failed read, Try again).
 */
export function readIconSets(remote = false, again = false): Promise<void> {
  if (reading && !again && (readRemote || !remote)) return reading;
  readRemote = remote;
  const turn = ++asked;
  const read: Promise<void> = (again ? get<unknown>(inboxUrl('/icon-sets', 'remote=1&again=1')) : inboxApi.iconSets(remote))
    .then((value) => take(value, turn), () => {})
    .finally(() => {
      if (reading === read) reading = null;
    });
  reading = read;
  return read;
}

/** Sets' first look: the sets the Inbox knows at once, then (the picker's Sets) the site's, read without holding them up. */
export function readIconSetsForPicker(): void {
  if (!sets) void readIconSets(false);
  void readIconSets(true);
}

export const iconSetsNow = () => sets;
/** The host Sets cannot reach while the Inbox could not read the list of fetchable sets, else null. */
export const iconSetsUnreachable = () => unreachable;
/** The fetchable set "A <set>" in the picker gives a random icon of (the first one listed), once the sets are known. */
export const randomIconSet = (): InboxIconSet | null => sets?.find((set) => set.kind === 'fetchable') ?? null;
export function useIconSets(): readonly InboxIconSet[] | null {
  return useSyncExternalStore(subscribe, iconSetsNow, () => null);
}

/** A set's look: a built-in one's at once, a fetched one's once the sets are read (asked for here the first time). */
export function setLookOf(set: string): SetLook | null {
  const builtIn = BUILT_IN_SET_LOOKS[set] ?? BUNDLED_SETS[set]?.look;
  if (builtIn) return builtIn;
  const known = sets?.find((s) => s.id === set);
  if (known) return { pixelated: known.pixelated, size: known.size, mono: known.mono, zoom: known.zoom };
  if (!sets && !reading) void readIconSets(false);
  return null;
}
/** Redraws on every change of the sets' state (a Get refused, the list unreachable). */
export function useIconSetsVersion(): number {
  return useSyncExternalStore(subscribe, versionNow, versionNow);
}
export function useSetLook(set: string): SetLook | null {
  useSyncExternalStore(subscribe, versionNow, versionNow);
  return setLookOf(set);
}

/* ---------- one set's icons ---------- */

const listings = new Map<string, InboxIconSetListing>();
const listingReads = new Map<string, Promise<void>>();

export function readSetListing(id: string): Promise<void> {
  const known = listingReads.get(id);
  if (known) return known;
  const read = inboxApi
    .iconSet(id)
    .then(
      (value) => {
        const listing = value as InboxIconSetListing | null;
        if (listing && Array.isArray(listing.icons)) {
          listings.set(id, listing);
          tell();
        }
      },
      () => {},
    )
    .finally(() => listingReads.delete(id));
  listingReads.set(id, read);
  return read;
}

export function useSetListing(id: string | null): InboxIconSetListing | null {
  useSyncExternalStore(subscribe, versionNow, versionNow);
  useEffect(() => {
    if (id && !listings.has(id)) void readSetListing(id);
  }, [id]);
  return id ? (listings.get(id) ?? null) : null;
}

/** Sets whose last Get the Inbox refused or never answered: Sets says the download did not start (true: the link was why). */
const getRefused = new Map<string, boolean>();
export const iconSetGetRefused = (id: string) => getRefused.has(id);
/** Whether the link was why a set's last Get failed (Sets says to check the connection only then). */
export const iconSetGetLinkDown = (set: InboxIconSet) => getRefused.get(set.id) ?? set.get?.unreachable === true;

/** "Get": download a fetchable set; the picker reads it again while it fills in. */
export async function getIconSet(id: string): Promise<void> {
  getRefused.delete(id);
  tell();
  try {
    const answer = await inboxApi.getIconSet(id);
    const set = answer?.set as InboxIconSet | undefined;
    if (set && sets) {
      sets = sets.map((s) => (s.id === id ? { ...s, ...set } : s));
      tell();
    }
  } catch (cause) {
    // Refused (offline, the pointer changed): Sets says so, with Try again.
    getRefused.set(id, !(cause instanceof InboxApiError && cause.status === 404));
    tell();
  }
}

/** Read a fetchable set again (its state and the icons kept so far): while it fills in. */
export async function refreshFetchable(id: string): Promise<void> {
  listingReads.delete(id);
  await Promise.all([readIconSets(false), readSetListing(id)]);
}

/** The CSS variables a set icon's box carries: its native size, its mask (one colour), its zoom. */
export function setArtStyle(look: SetLook | null, src: string | null): Record<string, string> {
  return {
    ...(look?.size ? { '--set-px': `${look.size}px` } : {}),
    ...(look?.mono && src ? { '--set-src': `url("${src}")` } : {}),
    ...(look?.zoom ? { '--set-zoom': String(look.zoom) } : {}),
  };
}

/** A set face's drawing: the address, and the look (null until a fetched set's is known). */
export function setFaceDrawing(face: string): { set: string; icon: string; src: string; look: SetLook | null } | null {
  if (!isSetFace(face)) return null;
  const { set, icon } = setFaceParts(face);
  return { set, icon, src: setIconSrc(set, icon), look: setLookOf(set) };
}

/** Tests: forget everything read. */
export function resetIconSets(): void {
  sets = null;
  reading = null;
  readRemote = false;
  unreachable = null;
  asked = 0;
  taken = 0;
  getRefused.clear();
  listings.clear();
  listingReads.clear();
  tell();
}
