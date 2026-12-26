/**
 * Opening a coordinator's Tot picker (docs/agent-guides/inbox-coordinator.md, "Its Tot"). Small and loaded with the
 * window: the chat's "…" menu (CoordinatorMenuItem.tsx) draws before the coordinator's chunk may be in. The picker
 * opens on the face named by `place`: the sidebar entry's (`nav`) or the chat header's (`head`), from a long press on
 * it (touch) or "Change Tot" in that place's "…" menu. Focus goes back where it was when the picker closes.
 */
import { useSyncExternalStore } from 'react';
import { isTouchScreen } from '../phone';

export const CHANGE_TOT = 'Change Tot';

export type TotPlace = 'nav' | 'head';
export interface TotRequest {
  chat: string;
  place: TotPlace;
  /** Where focus was when it opened (the "…" that opened it): it goes back there on close. */
  back: HTMLElement | null;
  /** A finger opened it: nothing in it takes focus (no ring under the finger). Keys and a pointer get the focus in it. */
  finger: boolean;
}

let request: TotRequest | null = null;
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};

export function openTotPicker(chat: string, place: TotPlace, back: HTMLElement | null, finger: boolean): void {
  request = { chat, place, finger, back: back ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null) };
  tell();
}

/** A menu item's press was a finger's. A key's click has `detail` 0, on a touch screen too. */
export const pressedByFinger = (event: { detail: number; nativeEvent: Event }): boolean =>
  event.detail !== 0 && ((event.nativeEvent as PointerEvent).pointerType === 'touch' || isTouchScreen());

export function closeTotPicker(): void {
  const back = takeTotPicker();
  if (back?.isConnected) requestAnimationFrame(() => back.focus({ preventScroll: true }));
}

/** Closes it for a picker that opens in its place, which returns the focus to the element answered. */
export function takeTotPicker(): HTMLElement | null {
  if (!request) return null;
  const { back } = request;
  request = null;
  tell();
  return back;
}

/** The face a picker was open on is gone (its chat was left): so is the request, and focus stays where the person went. */
export function dropTotPicker(gone: TotRequest): void {
  if (request !== gone) return;
  request = null;
  tell();
}

/** A tap on the entry or header while its picker is open closes the picker, and does nothing else. */
export function closeTotPickerOn(chat: string): boolean {
  if (request?.chat !== chat) return false;
  closeTotPicker();
  return true;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The picker's request while it is open on this face, else null. */
export function useTotPicker(chat: string, place: TotPlace | undefined): TotRequest | null {
  return useSyncExternalStore(subscribe, () => (place && request?.chat === chat && request.place === place ? request : null), () => null);
}
