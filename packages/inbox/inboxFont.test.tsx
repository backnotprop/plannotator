/**
 * The Inbox window's font (Settings → General → Appearance → Font; inboxFont.ts, inboxFont.css). A pick from the
 * Inbox's own menu draws the window's words in that font at once, is kept (the cookie for the next paint, config.json
 * through the settings route), and leaves code in the code font; Theme Default puts the window back exactly as it was
 * drawn before the setting. What the window draws is worked out from inbox.css and inboxFont.css by
 * cssCascade.testing.ts (happy-dom resolves no custom properties).
 *
 * The failure this catches: a pick that does not reach the window's words (the property or attribute not set, a rule
 * that does not read it), code following the pick, a pick not kept, the default drawing anything but today's stack,
 * and config.json's font not adopted on load (or adopted over a pick made first).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server: fetch is stubbed.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DOCUMENT_FONT_PRESETS } from '@plannotator/ui/utils/documentFont';
import { resetStorageBackend, setStorageBackend, storage } from '@plannotator/ui/utils/storage';
import { loadCascade } from './cssCascade.testing';

const hasDom = typeof document !== 'undefined';
const { FontSetting } = (hasDom ? await import('./components/FontSetting') : {}) as typeof import('./components/FontSetting');
const font = (hasDom ? await import('./inboxFont') : {}) as typeof import('./inboxFont');

const INBOX_CSS = readFileSync(join(import.meta.dir, 'inbox.css'), 'utf8');
const FONT_CSS = readFileSync(join(import.meta.dir, 'inboxFont.css'), 'utf8');
const realFetch = globalThis.fetch;
const roots: Root[] = [];
let posts: Record<string, unknown>[] = [];

/** A window's bones: its root, a row's subject, and a code block in a message. */
function windowBones(): { inbox: HTMLElement; subject: HTMLElement; code: HTMLElement } {
  const inbox = document.createElement('div');
  inbox.className = 'pn-inbox';
  inbox.innerHTML = '<span class="ib-subject">harbor: fix the deploy</span><div class="ib-cbox"><pre>bun run build</pre></div>';
  document.body.appendChild(inbox);
  return { inbox, subject: inbox.querySelector('.ib-subject')!, code: inbox.querySelector('pre')! };
}

/**
 * The font-family an element draws in, every var() resolved; the theme's own tokens stay as written. The cascade
 * follows only properties a stylesheet declares, so the document element's own `--inbox-font-family` (set inline by
 * inboxFont.ts) is put in here.
 */
function family(el: HTMLElement, css = INBOX_CSS + FONT_CSS): string | undefined {
  const onDocument = document.documentElement.style.getPropertyValue(font.FONT_PROPERTY);
  const value = loadCascade(css).resolved(el, 'font-family');
  return onDocument ? value?.replaceAll(`var(${font.FONT_PROPERTY})`, onDocument) : value;
}

async function renderRow(): Promise<HTMLElement> {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(<FontSetting />));
  return host;
}

const trigger = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('button[aria-label^="Font:"]')!;

async function pick(host: HTMLElement, label: string): Promise<void> {
  await act(async () => trigger(host).click());
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((el) => el.textContent?.trim() === label);
  expect(item).toBeDefined();
  await act(async () => item!.click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

beforeEach(() => {
  // happy-dom's page (about:blank) keeps no cookies: this window's cookies, in memory.
  const cookies = new Map<string, string>();
  setStorageBackend({ getItem: (k) => cookies.get(k) ?? null, setItem: (k, v) => void cookies.set(k, v), removeItem: (k) => void cookies.delete(k) });
  posts = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/api/inbox/settings') && init?.method === 'POST') posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return new Response('{}', { headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  font.resetInboxFontForTests();
});

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.innerHTML = '';
  globalThis.fetch = realFetch;
  font.resetInboxFontForTests();
  resetStorageBackend();
});

test.skipIf(!hasDom)("by default the window draws in today's font: nothing on the document, inbox.css's own stack", () => {
  const { inbox, subject } = windowBones();
  expect(document.documentElement.hasAttribute(font.FONT_ATTRIBUTE)).toBe(false);
  expect(document.documentElement.style.getPropertyValue(font.FONT_PROPERTY)).toBe('');
  // Byte for byte the stack the window drew before the setting, from the same rule.
  expect(family(inbox)).toBe(family(inbox, INBOX_CSS));
  expect(family(inbox)).toBe('var(--font-sans)');
  expect(loadCascade(INBOX_CSS + FONT_CSS).winner(inbox, 'font-feature-settings')).toEqual(loadCascade(INBOX_CSS).winner(inbox, 'font-feature-settings'));
  expect(loadCascade(INBOX_CSS + FONT_CSS).winner(document.body, '--font-sans')).toBeUndefined();
  expect(family(subject)).toBe(family(subject, INBOX_CSS));
});

test.skipIf(!hasDom)("a pick from the Inbox's menu draws the window's words in it at once, keeps it, and leaves code alone", async () => {
  const host = await renderRow();
  expect(trigger(host).textContent).toContain('Theme Default');
  const { inbox, code } = windowBones();
  const codeBefore = family(code);

  await pick(host, 'Serif');

  expect(document.documentElement.hasAttribute(font.FONT_ATTRIBUTE)).toBe(true);
  expect(family(inbox)).toBe(DOCUMENT_FONT_PRESETS.serif);
  expect(family(code)).toBe(codeBefore);
  expect(family(code)).toBe('var(--font-mono)');
  // Inter's stylistic sets are not asked of another font.
  expect(loadCascade(INBOX_CSS + FONT_CSS).resolved(inbox, 'font-feature-settings')).toBe('normal');
  expect(storage.getItem(font.FONT_COOKIE)).toBe('serif');
  expect(posts).toEqual([{ font: 'serif' }]);
  expect(trigger(host).textContent).toContain('Serif');
});

test.skipIf(!hasDom)("Theme Default puts the window back to today's font and forgets the pick", async () => {
  const host = await renderRow();
  const { inbox } = windowBones();
  await pick(host, 'Sans Serif');
  expect(family(inbox)).toBe(DOCUMENT_FONT_PRESETS['sans-serif']);

  await pick(host, 'Theme Default');

  expect(document.documentElement.hasAttribute(font.FONT_ATTRIBUTE)).toBe(false);
  expect(document.documentElement.style.getPropertyValue(font.FONT_PROPERTY)).toBe('');
  expect(family(inbox)).toBe(family(inbox, INBOX_CSS));
  expect(storage.getItem(font.FONT_COOKIE)).toBeNull();
  expect(posts).toEqual([{ font: 'sans-serif' }, { font: '' }]);
});

test.skipIf(!hasDom)('a reload paints in the font this browser last showed, before the settings read answers', () => {
  storage.setItem(font.FONT_COOKIE, 'monospace');
  font.applyRememberedFont();
  const { inbox } = windowBones();
  expect(family(inbox)).toBe(DOCUMENT_FONT_PRESETS.monospace);
});

test.skipIf(!hasDom)("config.json's font is adopted from the first settings read only, and never over a pick made first", async () => {
  const { inbox } = windowBones();
  font.adoptSavedType({ text_size: 14, font: 'serif' });
  expect(family(inbox)).toBe(DOCUMENT_FONT_PRESETS.serif);
  font.adoptSavedType({ text_size: 14, font: '' });
  expect(family(inbox)).toBe(DOCUMENT_FONT_PRESETS.serif);

  font.resetInboxFontForTests();
  await font.chooseFont('monospace');
  font.adoptSavedType({ text_size: 14, font: 'serif' });
  expect(family(inbox)).toBe(DOCUMENT_FONT_PRESETS.monospace);
});

test.skipIf(!hasDom)("a typed name is one quoted family with the theme's font behind it, so a missing font draws today's", async () => {
  await font.chooseFont('Iowan "Old" Style');
  expect(document.documentElement.style.getPropertyValue(font.FONT_PROPERTY)).toBe('"Iowan \\"Old\\" Style", var(--font-sans), sans-serif');
  expect(posts).toEqual([{ font: 'Iowan "Old" Style' }]);
});
