/**
 * The Inbox window's font: Settings → General → Appearance → Font, beside Text
 * size. The choices are plan review's Document font (@plannotator/ui
 * `DOCUMENT_FONT_OPTIONS`): Theme Default (the window as it has always been
 * drawn), Serif, Sans Serif (the computer's own interface font first), Monospace,
 * or Custom… with the name of any font installed on this computer. Nothing is
 * ever fetched for it.
 *
 * Kept the way the text size is (textSize.ts): config.json `inboxFont` through
 * POST /api/inbox/settings `{ font }`, adopted from the first settings read and
 * never over a choice made on this page before that read answered, and a cookie
 * with the last font this browser showed, so a reload paints in it before the
 * read answers.
 *
 * On the document element it is `--inbox-font-family` (the stack, worked out
 * there against the theme's own `--font-sans`) and `data-inbox-font`;
 * inboxFont.css hands it to the page as `--font-sans`, so the Inbox's words
 * follow and code keeps `--font-mono`. At the default both are removed.
 */

import { useSyncExternalStore } from 'react';
import { normalizeInboxFont } from '@plannotator/core/inbox-types';
import { storage } from '@plannotator/ui/utils/storage';
import { documentFontStack } from '@plannotator/ui/utils/documentFont';
import { adoptSavedTextSize } from './textSize';
import { post } from './api';
import { inboxUrl } from './inboxUrl';

export const FONT_COOKIE = 'plannotator-inbox-font';
export const FONT_PROPERTY = '--inbox-font-family';
export const FONT_ATTRIBUTE = 'data-inbox-font';

let current = readCookie();
let adopted = false;
let chosenHere = false;
const listeners = new Set<() => void>();

function readCookie(): string {
  try {
    return normalizeInboxFont(storage.getItem(FONT_COOKIE) ?? '') ?? '';
  } catch {
    return '';
  }
}

function apply(font: string): void {
  current = font;
  const stack = documentFontStack(font);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    if (stack) {
      root.style.setProperty(FONT_PROPERTY, stack);
      root.setAttribute(FONT_ATTRIBUTE, '');
    } else {
      root.style.removeProperty(FONT_PROPERTY);
      root.removeAttribute(FONT_ATTRIBUTE);
    }
  }
  try {
    if (stack) storage.setItem(FONT_COOKIE, font);
    else storage.removeItem(FONT_COOKIE);
  } catch {
    // A page with no cookies still shows the font; it is only not remembered here.
  }
  for (const listener of listeners) listener();
}

/** The cookie's font on the document, before the first render. */
export function applyRememberedFont(): void {
  apply(readCookie());
}

/** config.json's font, from the first settings read only, never over a choice made on this page first. */
export function adoptSavedFont(font: unknown): void {
  if (adopted) return;
  adopted = true;
  const saved = normalizeInboxFont(font);
  if (!chosenHere && saved !== null) apply(saved);
}

/** The first settings read's text size and font (App's refreshSettings). */
export function adoptSavedType(settings: { text_size?: unknown; font?: unknown }): void {
  adoptSavedTextSize(settings.text_size);
  adoptSavedFont(settings.font);
}

/** The person's choice: shown at once, then saved to config.json. */
export function chooseFont(font: string): Promise<void> {
  chosenHere = true;
  apply(normalizeInboxFont(font) ?? '');
  return post<{ font: string }>(inboxUrl('/settings'), { font: current }).then(
    () => {},
    () => {},
  );
}

export function useInboxFont(): string {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => '',
  );
}

/** Tests only: a fresh page, in the theme's font, that has not read its settings. */
export function resetInboxFontForTests(): void {
  adopted = false;
  chosenHere = false;
  apply('');
}
