/**
 * Keycaps and `aria-keyshortcuts` come from the registry, and the two
 * keyboard settings act on them (approval "inbox-keyboard-shortcuts"). What
 * would regress:
 *
 * - a hand-written `<kbd>` or `aria-keyshortcuts` literal in the Inbox (its key
 *   drifts from the key that acts; the settings never reach it);
 * - Show keys on buttons off still drawing a keycap, or dropping
 *   `aria-keyshortcuts` with it (a screen reader would lose the key); keycaps on
 *   buttons coming back by default, or an earlier "off" being lost;
 * - Single-key shortcuts off still naming a single key that no longer acts,
 *   or dropping a chord that still does;
 * - the settings not surviving a reload (their cookies).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from the test.yml DOM list.
 */
import { afterEach, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const hint = (hasDom ? await import('./shortcuts/hint') : {}) as typeof import('./shortcuts/hint');
const prefs = (hasDom ? await import('./shortcuts/prefs') : {}) as typeof import('./shortcuts/prefs');
const scopes = (hasDom ? await import('./shortcuts') : {}) as typeof import('./shortcuts');
const { storage } = await import('@plannotator/ui/utils/storage');

let root: Root | null = null;
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  prefs.setSingleKeys(true);
  storage.removeItem(prefs.KEY_HINTS_COOKIE);
  prefs.reloadShortcutPrefs();
});

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

test('no keycap or aria-keyshortcuts is written by hand anywhere in the Inbox', () => {
  const offenders: string[] = [];
  for (const file of sources(import.meta.dir)) {
    const name = relative(import.meta.dir, file);
    if (name === join('shortcuts', 'hint.tsx')) continue;
    const text = readFileSync(file, 'utf8');
    text.split('\n').forEach((line, i) => {
      if (/^\s*(\*|\/\/)/.test(line)) return;
      // The drawing screen's line names the image annotator's own keys (packages/ui ImageAnnotator: Enter adds,
      // Escape cancels), which no Inbox scope binds; it is the one hand-written keycap.
      if (name === join('components', 'Markup.tsx') && line.includes('className="ib-markkey"')) return;
      if (/<kbd[\s>]/.test(line) || /aria-keyshortcuts=["'`]/.test(line) || /aria-keyshortcuts=\{\s*["'`]/.test(line) || /aria-keyshortcuts=\{[^}]*\?\s*["'`]/.test(line)) offenders.push(`${name}:${i + 1}: ${line.trim()}`);
    });
  }
  expect(offenders).toEqual([]);
});

// The owner: "Nobody needs to see command enter for send. That's intuitive" (approval "inbox-send-no-shortcut-hint").
// No Send in the Inbox draws ⌘↵ (no keycap, no tooltip naming it); the key still acts, the shortcut map still lists it,
// and each Send names it in `aria-keyshortcuts`.
test('no Send button shows its ⌘↵: no keycap, no tooltip with the key; aria-keyshortcuts names it', () => {
  const shown: string[] = [];
  const unnamed: string[] = [];
  for (const file of sources(import.meta.dir)) {
    const name = relative(import.meta.dir, file);
    if (name === join('shortcuts', 'hint.tsx')) continue;
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (/^\s*(\*|\/\/)/.test(line)) return;
      if (/action="send"/.test(line) || /(withShortcut|TipKeys)\b.*action: 'send'/.test(line) || /<Tip content=.*⌘↵/.test(line)) shown.push(`${name}:${i + 1}: ${line.trim()}`);
      if (!/data-(reply|compose|pulls-reply|rf)-send=""/.test(line)) return;
      // The Send button's tag so far: from its `<button` to the end of this line.
      const upTo = lines.slice(0, i + 1).join('\n');
      if (!/aria-keyshortcuts=\{/.test(upTo.slice(upTo.lastIndexOf('<button')))) unnamed.push(`${name}:${i + 1}: ${line.trim()}`);
    });
  }
  expect(shown).toEqual([]);
  expect(unnamed).toEqual([]);
});

function mount(node: React.ReactNode): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

test.skipIf(!hasDom)('keycaps on buttons are hidden by default and follow Show keys on buttons; aria-keyshortcuts, tooltips and the Help menu keep the key', () => {
  const { ShortcutHint, shortcutAria, withShortcut } = hint;
  const host = mount(
    <>
      <ShortcutHint scope={scopes.inboxThreadShortcuts} action="markRead" />
      <ShortcutHint scope={scopes.inboxThreadShortcuts} action="send" />
      <span data-tip="">{withShortcut('Artifacts', { scope: scopes.inboxThreadShortcuts, action: 'artifacts' })}</span>
      <ShortcutHint scope={scopes.inboxAppShortcuts} action="openMap" listing />
    </>,
  );
  const shown = () => [...host.querySelectorAll('kbd[data-shortcut-hint]')].map((el) => `${el.getAttribute('data-shortcut-hint')}=${el.getAttribute('data-keycap')}`);
  const tipKeys = () => host.querySelectorAll('[data-tip] kbd').length;
  expect(prefs.shortcutPrefs().hints).toBe(false);
  expect(shown()).toEqual(['inbox-app.openMap=?']);
  expect(tipKeys()).toBe(2);
  expect(shortcutAria({ scope: scopes.inboxThreadShortcuts, action: 'markRead' })).toBe('E');
  act(() => prefs.setKeyHints(true));
  expect(shown()).toEqual(['inbox-thread.markRead=E', `inbox-thread.send=${hint.hintText({ scope: scopes.inboxThreadShortcuts, action: 'send' })}`, 'inbox-app.openMap=?']);
  act(() => prefs.setKeyHints(false));
  expect(shown()).toEqual(['inbox-app.openMap=?']);
});

test.skipIf(!hasDom)('the route chooser\'s "Esc goes back" is guidance: it shows with Show keys on buttons off', async () => {
  const { EscNote } = await import('./components/ReplyRoute');
  const host = mount(<EscNote />);
  expect(prefs.shortcutPrefs().hints).toBe(false);
  const note = host.querySelector('[data-esc-note]');
  expect(note?.textContent?.trim()).toBe('goes back');
  expect(note?.querySelector('kbd')?.getAttribute('data-shortcut-hint')).toBe('inbox-app.leavePage');
});

test.skipIf(!hasDom)('Show keys on buttons: a browser that never chose gets off; an earlier "off" is kept; a choice survives a reload', async () => {
  const storageMod = await import('@plannotator/ui/utils/storage');
  const stored = new Map<string, string>();
  storageMod.setStorageBackend({ getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => void stored.set(k, v), removeItem: (k) => void stored.delete(k) });
  try {
    prefs.reloadShortcutPrefs();
    expect(prefs.shortcutPrefs().hints).toBe(false);
    stored.set(prefs.KEY_HINTS_COOKIE, 'off'); // turned off before the default changed
    prefs.reloadShortcutPrefs();
    expect(prefs.shortcutPrefs().hints).toBe(false);
    prefs.setKeyHints(true);
    expect(stored.get(prefs.KEY_HINTS_COOKIE)).toBe('on');
    prefs.reloadShortcutPrefs();
    expect(prefs.shortcutPrefs().hints).toBe(true);
  } finally {
    storageMod.resetStorageBackend();
    prefs.reloadShortcutPrefs();
  }
});

test.skipIf(!hasDom)('Single-key shortcuts off: single keys are neither drawn nor named; chords keep both', () => {
  const { ShortcutHint, shortcutAria } = hint;
  const host = mount(
    <>
      <ShortcutHint scope={scopes.inboxThreadShortcuts} action="reply" />
      <ShortcutHint scope={scopes.inboxSearchShortcuts} action="openSearch" />
    </>,
  );
  act(() => {
    prefs.setKeyHints(true);
    prefs.setSingleKeys(false);
  });
  expect([...host.querySelectorAll('[data-shortcut-hint]')].map((el) => el.getAttribute('data-shortcut-hint'))).toEqual(['inbox-search.openSearch']);
  expect(shortcutAria({ scope: scopes.inboxThreadShortcuts, action: 'reply' })).toBeUndefined();
  // ⌘K stays, `/` goes.
  expect(shortcutAria({ scope: scopes.inboxSearchShortcuts, action: 'openSearch' }, prefs.shortcutPrefs(), 'mac')).toBe('Meta+K');
  act(() => prefs.setSingleKeys(true));
  expect(shortcutAria({ scope: scopes.inboxSearchShortcuts, action: 'openSearch' }, prefs.shortcutPrefs(), 'mac')).toBe('Meta+K /');
});

test.skipIf(!hasDom)('aria-keyshortcuts names each key the way assistive technology reads it', () => {
  const { ariaBinding } = hint;
  expect([ariaBinding('Mod+Enter', 'mac'), ariaBinding('Mod+Enter', 'non-mac'), ariaBinding('?'), ariaBinding('Escape'), ariaBinding('Shift+F10'), ariaBinding('G I')]).toEqual([
    'Meta+Enter',
    'Control+Enter',
    'Shift+?',
    'Escape',
    'Shift+F10',
    null,
  ]);
});

test.skipIf(!hasDom)('both settings survive a reload; single keys store only "off"', async () => {
  const storage = await import('@plannotator/ui/utils/storage');
  const stored = new Map<string, string>();
  storage.setStorageBackend({ getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => void stored.set(k, v), removeItem: (k) => void stored.delete(k) });
  try {
    prefs.setSingleKeys(false);
    prefs.setKeyHints(false);
    expect(Object.fromEntries(stored)).toEqual({ [prefs.SINGLE_KEYS_COOKIE]: 'off', [prefs.KEY_HINTS_COOKIE]: 'off' });
    prefs.reloadShortcutPrefs();
    expect(prefs.shortcutPrefs()).toEqual({ singleKeys: false, hints: false });
    prefs.setSingleKeys(true);
    prefs.setKeyHints(true);
    expect(Object.fromEntries(stored)).toEqual({ [prefs.KEY_HINTS_COOKIE]: 'on' });
    prefs.reloadShortcutPrefs();
    expect(prefs.shortcutPrefs()).toEqual({ singleKeys: true, hints: true });
  } finally {
    storage.resetStorageBackend();
    prefs.reloadShortcutPrefs();
  }
});
