/**
 * The two keyboard settings (approval "inbox-keyboard-shortcuts"), Settings →
 * General → Keyboard:
 *
 * - Single-key shortcuts: the keys that are one character (E, Z, R, F, O, J,
 *   K, N, `[`, `]`, `?`). Off, none of them does anything and none is hinted;
 *   ⌘ / Ctrl chords, Escape and the arrows keep working. WCAG 2.1.4 asks for
 *   this switch (speech input, a screen reader's quick keys). On by default.
 * - Show keys on buttons: the keycaps on buttons. Off by default (the owner,
 *   2026-12-14: "the keyboard shortcut with the keys shown should be hidden by
 *   default"); tooltips, the map and the Help menu's `?` still name the key, and
 *   `aria-keyshortcuts` stays.
 *
 * Window-only choices, kept in a cookie like the text size and the file view
 * (cookies ignore the port, so the choice holds when the Inbox comes back on
 * another one). Single keys store only "off" (gone reads as on); key hints store
 * "on" or "off" (gone reads as off, so an earlier "off" is kept).
 */
import { useSyncExternalStore } from 'react';
import { storage } from '@plannotator/ui/utils/storage';

export const SINGLE_KEYS_COOKIE = 'plannotator-inbox-single-keys';
export const KEY_HINTS_COOKIE = 'plannotator-inbox-key-hints';

export interface ShortcutPrefs {
  singleKeys: boolean;
  hints: boolean;
}

function readOn(cookie: string): boolean {
  try {
    return storage.getItem(cookie) !== 'off';
  } catch {
    return true;
  }
}

function readHints(): boolean {
  try {
    return storage.getItem(KEY_HINTS_COOKIE) === 'on';
  } catch {
    return false;
  }
}

let current: ShortcutPrefs = { singleKeys: readOn(SINGLE_KEYS_COOKIE), hints: readHints() };
const listeners = new Set<() => void>();

function write(cookie: string, on: boolean): void {
  try {
    if (on) storage.removeItem(cookie);
    else storage.setItem(cookie, 'off');
  } catch {
    // No cookies: the choice holds on this page only.
  }
}

function set(next: ShortcutPrefs): void {
  current = next;
  for (const listener of listeners) listener();
}

/** The settings now (for key handlers, which read them at the moment of the key). */
export function shortcutPrefs(): ShortcutPrefs {
  return current;
}

export function setSingleKeys(on: boolean): void {
  write(SINGLE_KEYS_COOKIE, on);
  set({ ...current, singleKeys: on });
}

export function setKeyHints(on: boolean): void {
  try {
    storage.setItem(KEY_HINTS_COOKIE, on ? 'on' : 'off');
  } catch {
    // No cookies: the choice holds on this page only.
  }
  set({ ...current, hints: on });
}

/** Read the cookies again (tests, and another tab's change on the next load). */
export function reloadShortcutPrefs(): void {
  set({ singleKeys: readOn(SINGLE_KEYS_COOKIE), hints: readHints() });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The settings, and again whenever either changes (every hint redraws at once). */
export function useShortcutPrefs(): ShortcutPrefs {
  return useSyncExternalStore(subscribe, shortcutPrefs, shortcutPrefs);
}
