/**
 * A hidden, per-browser switch for the second way to select with a finger
 * (`hooks/useAnnotationHighlighterTouchOffer`): the selection stays the
 * system's, handles and edit menu included, until a toolbar button is tapped.
 * Off by default; while it is off the Viewer runs `useAnnotationHighlighter`
 * exactly as before. It is here so it can be tried on real phones; when the
 * owner settles on one way, the switch and the other way go.
 *
 * Read from the page's address, never a setting, and nothing on screen names it:
 * - `?touch-select=new` turns it on and remembers that for this browser;
 * - `?touch-select=today` turns it off again and forgets it;
 * - anything else, or no parameter, uses what this browser remembers (off when nothing).
 * Remembered through `utils/storage` (cookies by default, shared by every
 * localhost port, so a plan, an annotate session and the Inbox all follow it).
 *
 * Only a host that opts in reads the address (`setTouchSelectionAddressSwitch`,
 * `configurePlannotatorUI({ touchSelectionAddressSwitch: true })`): Plannotator's
 * plan review / annotate window and the Inbox. Every other host (Workspaces,
 * guides.show, VS Code) never reads it and keeps today's way. Nothing here
 * touches `window` or `document` when the module loads.
 */
import { getItem, removeItem, setItem } from './storage';

export const TOUCH_SELECT_PARAM = 'touch-select';
const TOUCH_SELECT_KEY = 'plannotator-touch-select';

/** What an address asks for: on, off, or nothing (pure). */
export function touchSelectionAsked(search: string): 'new' | 'today' | null {
  let asked: string | null = null;
  try {
    asked = new URLSearchParams(search).get(TOUCH_SELECT_PARAM);
  } catch {
    return null;
  }
  return asked === 'new' || asked === 'today' ? asked : null;
}

let hostReadsAddress = false;
/** This page's answer, read once: the hook a Viewer uses must not change while the page lives. */
let decided: boolean | null = null;

/** Host opt-in: read the switch from this page's address and this browser's memory. Default off. */
export function setTouchSelectionAddressSwitch(on: boolean): void {
  hostReadsAddress = on;
  decided = null;
  // Read now, at the host's startup: a router may rewrite the address before the first document renders.
  if (on) touchSelectionOfferOn();
}

/** Back to the default (no host reads the switch). For tests. */
export function resetTouchSelectionAddressSwitch(): void {
  hostReadsAddress = false;
  decided = null;
}

/**
 * Whether this page uses the second way. Decided on the first call and kept
 * for the page's life; false wherever the host has not opted in.
 */
export function touchSelectionOfferOn(): boolean {
  if (decided !== null) return decided;
  if (!hostReadsAddress || typeof location === 'undefined') {
    decided = false;
    return decided;
  }
  const asked = touchSelectionAsked(location.search);
  if (asked === 'new') setItem(TOUCH_SELECT_KEY, 'new');
  else if (asked === 'today') removeItem(TOUCH_SELECT_KEY);
  decided = asked ? asked === 'new' : getItem(TOUCH_SELECT_KEY) === 'new';
  return decided;
}
