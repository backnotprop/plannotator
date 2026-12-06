/**
 * The reaction tray on 👍 Looks good (approval "inbox-reaction-tray"), as the window draws it. Failures to
 * catch: the tray not being 👍, the saved emoji, the free +, then … in that order; the always-one-free-+ rule
 * broken (two at the start, one from one saved to four, none at five); words drawn on the tray; a + that
 * reacts instead of saving, or a save that loses its optional name (or invents one), a click away that throws
 * the typed name away; the name not reaching config.json through POST /api/inbox/settings `{ reaction_change }`;
 * the tray coming back after the name with a gap (it blinks) or a fade; Escape after a keyboard save dropping
 * focus to the page; … saving its emoji, or not reacting with it;
 * a saved emoji not reacting with its name; the 👍 no longer one click (a tray in the way, two calls, or a
 * reaction where Looks good was), or not taking the mark back when pressed; Escape not closing the tray or
 * the picker; a just-saved emoji that cannot react until the person names it or closes and opens the tray
 * again (the owner's phone, 2026-11-07): the row under the name field must react at once, named or not.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { expectFocusNotOn } from '../../tests/helpers/focus';
import { applyInboxReactionChange, parseInboxReactionChange, type InboxReaction } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { ReactionTray } = (hasDom ? await import('./components/ReactionTray') : {}) as typeof import('./components/ReactionTray');
const { resetSavedReactionsForTests, savedReactions } = await import('./reactions');

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posted: { path: string; body: Record<string, unknown> }[] = [];
let acks: unknown[][] = [];
/** config.json's list as the server keeps it, and its save count. */
let onServer: InboxReaction[] = [];
let rev = 0;

beforeEach(() => {
  if (!hasDom) return;
  posted = [];
  acks = [];
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://127.0.0.1').pathname;
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    posted.push({ path, body });
    const change = parseInboxReactionChange(body.reaction_change);
    const next = change ? applyInboxReactionChange(onServer, change) : null;
    if (next) {
      onServer = next;
      rev += 1;
    }
    return new Response(JSON.stringify({ reactions: onServer, reactions_rev: rev }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  globalThis.fetch = savedFetch;
  resetSavedReactionsForTests();
  document.body.innerHTML = '';
});

const settle = (ms = 60) => act(() => new Promise<void>((done) => setTimeout(done, ms)));

async function render(opts: { on?: boolean; current?: InboxReaction | null; saved?: InboxReaction[]; phone?: boolean } = {}) {
  resetSavedReactionsForTests(opts.saved ?? []);
  onServer = opts.saved ?? [];
  rev = 0;
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <div className="ib-pfoot">
        <ReactionTray messageId="msg_1" agent="Claude Code" on={opts.on ?? false} current={opts.current ?? null} phone={opts.phone ?? false} onAck={(on, reaction, was) => acks.push(was === undefined ? [on, reaction] : [on, reaction, was])} />
      </div>,
    ),
  );
  await settle();
}

const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const tray = () => $('[data-reaction-tray]');
const cells = () => $$('[data-reaction-tray] .ib-react-cells > [data-reaction]').map((el) => el.getAttribute('data-reaction'));

/** Base UI opens on the pointer's press, as a person's click does. */
async function press(el: HTMLElement) {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    el.click();
  });
  await settle();
}

/** The keyboard's way in: "More reactions" after the 👍. */
async function openTray() {
  const more = $('[data-react-more]')!;
  await act(async () => {
    more.focus();
    more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await settle();
  if (!tray()) await press(more);
  expect(tray()).not.toBeNull();
}

async function key(k: string) {
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  });
  await settle();
}

async function type(input: HTMLInputElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function pickEmoji(emoji: string) {
  await settle(80);
  const cell = $(`.ib-emo [data-emo="${emoji}"]`);
  expect(cell).not.toBeNull();
  await act(async () => cell!.click());
  await settle(220);
}

const settingsPosts = () => posted.filter((p) => p.path === '/api/inbox/settings').map((p) => p.body.reaction_change);

/** The + → 🚀 → the name field, with `name` typed. */
async function saveRocket(name: string) {
  await openTray();
  await press($('[data-reaction="add"]')!);
  await pickEmoji('🚀');
  const field = $('[data-name-field]') as HTMLInputElement;
  expect(field).not.toBeNull();
  await type(field, name);
  return field;
}

test.skipIf(!hasDom)('the tray is 👍, the saved emoji, the free +, then …; one free + always, two at the start, none at eight; no words', async () => {
  const SAVED: InboxReaction[] = [{ emoji: '🚀', label: 'Ship it' }, { emoji: '🧪' }, { emoji: '👀' }, { emoji: '🎉' }, { emoji: '❤️', label: 'Love it' }, { emoji: '🔥' }, { emoji: '✨' }, { emoji: '🎯' }];
  const expected: Record<number, (string | null)[]> = {
    0: ['looks-good', 'add', 'add', 'any'],
    1: ['looks-good', 'saved-0', 'add', 'any'],
    2: ['looks-good', 'saved-0', 'saved-1', 'add', 'any'],
    7: ['looks-good', 'saved-0', 'saved-1', 'saved-2', 'saved-3', 'saved-4', 'saved-5', 'saved-6', 'add', 'any'],
    8: ['looks-good', 'saved-0', 'saved-1', 'saved-2', 'saved-3', 'saved-4', 'saved-5', 'saved-6', 'saved-7', 'any'],
  };
  for (const [n, layout] of Object.entries(expected)) {
    await render({ saved: SAVED.slice(0, Number(n)) });
    await openTray();
    expect(cells(), `${n} saved`).toEqual(layout);
    // No words on the tray: each cell is its emoji (or a + / …); a name is only a tooltip and the cell's name.
    expect(tray()!.querySelector('.ib-react-cells')!.textContent!.replace(/\s/g, '')).toBe(['👍', ...SAVED.slice(0, Number(n)).map((r) => r.emoji)].join(''));
    if (Number(n) >= 1) {
      expect($('[data-reaction="saved-0"]')!.getAttribute('data-tip')).toBe('Ship it');
      expect($('[data-reaction="saved-0"]')!.getAttribute('aria-label')).toBe('🚀 Ship it');
    }
    if (Number(n) >= 2) expect($('[data-reaction="saved-1"]')!.hasAttribute('data-tip')).toBe(false);
    // Escape closes the tray.
    await key('Escape');
    expect(tray()).toBeNull();
    act(() => root?.unmount());
    root = null;
    host?.remove();
    document.body.innerHTML = '';
  }
});

test.skipIf(!hasDom)('a + saves an emoji with the name typed (Enter keeps it), into config.json; the tray comes back with it; nothing is sent', async () => {
  await render();
  await openTray();
  await press($('[data-reaction="add"]')!);
  expect($('.ib-emo')).not.toBeNull();
  expect(tray()).toBeNull();
  await pickEmoji('🚀');
  // Saved at once, the light name field over the tray.
  expect(savedReactions()).toEqual([{ emoji: '🚀' }]);
  const field = $('[data-name-field]') as HTMLInputElement;
  expect(field).not.toBeNull();
  expect(field.placeholder).toBe('Name, or / for a skill');
  await type(field, 'Ship it');
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  // Back in the same moment, where the field's row was: no gap for it to blink in, no fade-in.
  await act(async () => {});
  expect(tray()).not.toBeNull();
  expect(tray()!.hasAttribute('data-instant')).toBe(true);
  await settle(300);
  expect(savedReactions()).toEqual([{ emoji: '🚀', label: 'Ship it' }]);
  // One change at a time, the name after the save it names.
  expect(settingsPosts()).toEqual([{ op: 'add', emoji: '🚀' }, { op: 'name', emoji: '🚀', label: 'Ship it' }]);
  expect(onServer).toEqual([{ emoji: '🚀', label: 'Ship it' }]);
  // The tray is back, the new emoji in it with its name as the tooltip, and still one free +.
  expect(cells()).toEqual(['looks-good', 'saved-0', 'add', 'any']);
  expect($('[data-reaction="saved-0"]')!.getAttribute('data-tip')).toBe('Ship it');
  // Saving reacts with nothing.
  expect(acks).toEqual([]);
  expect(posted.filter((p) => p.path.endsWith('/ack'))).toEqual([]);

  // The saved one now reacts with its emoji and name in one click.
  await press($('[data-reaction="saved-0"]')!);
  expect(acks).toEqual([[true, { emoji: '🚀', label: 'Ship it' }]]);
});

test.skipIf(!hasDom)('a + saves an emoji without a name: Escape skips the name, and the saved emoji has none', async () => {
  await render({ saved: [{ emoji: '🚀', label: 'Ship it' }] });
  await openTray();
  await press($('[data-reaction="add"]')!);
  await pickEmoji('🧪');
  const field = $('[data-name-field]') as HTMLInputElement;
  expect(field).not.toBeNull();
  await type(field, 'typed then skipped');
  await key('Escape');
  await settle(200);
  expect($('[data-name-field]')).toBeNull();
  expect(savedReactions()).toEqual([{ emoji: '🚀', label: 'Ship it' }, { emoji: '🧪' }]);
  expect(settingsPosts()).toEqual([{ op: 'add', emoji: '🧪' }]);
  expect(acks).toEqual([]);
});

test.skipIf(!hasDom)('a click away from the name field keeps the name typed (a phone finishes that way); with nothing typed it saves no name', async () => {
  await render();
  const outside = document.createElement('button');
  outside.textContent = 'elsewhere';
  host!.appendChild(outside);
  await saveRocket('Ship it');
  await press(outside);
  await settle(200);
  expect($('[data-name-field]')).toBeNull();
  expect(savedReactions()).toEqual([{ emoji: '🚀', label: 'Ship it' }]);
  expect(settingsPosts()).toEqual([{ op: 'add', emoji: '🚀' }, { op: 'name', emoji: '🚀', label: 'Ship it' }]);

  // The second + on 🧪, nothing typed, a click away: saved with no name, and no name sent.
  posted = [];
  await openTray();
  await press($('[data-reaction="add"]')!);
  await pickEmoji('🧪');
  expect($('[data-name-field]')).not.toBeNull();
  await press(outside);
  await settle(200);
  expect(savedReactions()).toEqual([{ emoji: '🚀', label: 'Ship it' }, { emoji: '🧪' }]);
  expect(settingsPosts()).toEqual([{ op: 'add', emoji: '🧪' }]);
});

test.skipIf(!hasDom)('after a save by keys, Escape on the tray that comes back gives focus back to "More reactions"', async () => {
  await render();
  const field = await saveRocket('Ship it');
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await settle(300);
  expect(tray()).not.toBeNull();
  await key('Escape');
  await settle(200);
  expect(tray()).toBeNull();
  expect(document.activeElement?.hasAttribute('data-react-more')).toBe(true);
});

test.skipIf(!hasDom)('… reacts once with any emoji: the agent\'s message gets it, nothing is saved; Escape closes the picker', async () => {
  await render({ saved: [{ emoji: '🚀', label: 'Ship it' }] });
  await openTray();
  await press($('[data-reaction="any"]')!);
  expect($('.ib-emo')).not.toBeNull();
  // Escape closes the picker without reacting.
  await key('Escape');
  await settle(200);
  expect($('.ib-emo')).toBeNull();
  expect(acks).toEqual([]);

  await openTray();
  await press($('[data-reaction="any"]')!);
  await pickEmoji('🦄');
  expect(acks).toEqual([[true, { emoji: '🦄' }]]);
  expect($('.ib-emo')).toBeNull();
  expect(tray()).toBeNull();
  // Not saved: the tray and config.json are as they were.
  expect(savedReactions()).toEqual([{ emoji: '🚀', label: 'Ship it' }]);
  expect(settingsPosts()).toEqual([]);
});

test.skipIf(!hasDom)('👍 is still one click: Looks good at once, no tray in the way; pressed, one click takes the mark back', async () => {
  await render({ saved: [{ emoji: '🚀', label: 'Ship it' }] });
  const thumb = $('[data-ack]') as HTMLButtonElement;
  expect(thumb.textContent).toBe('👍Looks good');
  expect(thumb.getAttribute('aria-pressed')).toBe('false');
  await act(async () => thumb.click());
  await settle();
  expect(acks).toEqual([[true, null]]);
  expect(tray()).toBeNull();
  expect($('.ib-emo')).toBeNull();

  // Marked with a saved emoji: the button shows it, and one click takes it back (the one taken back named).
  act(() => root?.unmount());
  host?.remove();
  acks = [];
  await render({ on: true, current: { emoji: '🚀', label: 'Ship it' }, saved: [{ emoji: '🚀', label: 'Ship it' }] });
  const pressed = $('[data-ack]') as HTMLButtonElement;
  expect(pressed.getAttribute('aria-pressed')).toBe('true');
  expect(pressed.textContent).toBe('🚀Ship it');
  await act(async () => pressed.click());
  await settle();
  expect(acks).toEqual([[false, { emoji: '🚀', label: 'Ship it' }]]);

  // Another emoji on a marked message is a change, sent with the one it had (so Z puts that back, never unmarks).
  act(() => root?.unmount());
  host?.remove();
  acks = [];
  await render({ on: true, current: { emoji: '🚀', label: 'Ship it' }, saved: [{ emoji: '🚀', label: 'Ship it' }, { emoji: '🧪' }] });
  await openTray();
  await press($('[data-reaction="saved-1"]')!);
  expect(acks).toEqual([[true, { emoji: '🧪' }, { emoji: '🚀', label: 'Ship it' }]]);
});

test.skipIf(!hasDom)('a phone: the emoji just saved reacts at once from the row under the name field, with no name and no reopening', async () => {
  await render({ phone: true });
  await openTray();
  await press($('[data-reaction="add"]')!);
  await pickEmoji('🚀');
  // The name field is there, optional: a phone does not even focus it.
  const field = $('[data-name-field]') as HTMLInputElement;
  expect(field).not.toBeNull();
  expectFocusNotOn(field, 'the name field');
  // Its row is the tray, live: 👍, the new emoji, one free +, then ….
  const row = $$('.ib-react-namer [data-row-press]').map((el) => el.getAttribute('data-row-press'));
  expect(row).toEqual(['looks-good', 'saved-0', 'add', 'any']);
  // One tap on the new emoji reacts with it: nothing typed, nothing closed or opened again first.
  await act(async () => $('.ib-react-namer [data-row-press="saved-0"]')!.click());
  await settle(200);
  expect(acks).toEqual([[true, { emoji: '🚀' }]]);
  expect($('[data-name-field]')).toBeNull();
  expect(tray()).toBeNull();
  expect(savedReactions()).toEqual([{ emoji: '🚀' }]);
  // No name was made up for it.
  expect(settingsPosts()).toEqual([{ op: 'add', emoji: '🚀' }]);
});

test.skipIf(!hasDom)('a name typed before the tap goes with the reaction; the row\'s + goes on to save another', async () => {
  await render({ phone: true });
  await saveRocket('Ship it');
  await act(async () => $('.ib-react-namer [data-row-press="saved-0"]')!.click());
  await settle(200);
  expect(acks).toEqual([[true, { emoji: '🚀', label: 'Ship it' }]]);
  expect(settingsPosts()).toEqual([{ op: 'add', emoji: '🚀' }, { op: 'name', emoji: '🚀', label: 'Ship it' }]);

  // From the name field's row, + opens the picker again for the next save (no reopening the tray).
  acks = [];
  await openTray();
  await press($('[data-reaction="add"]')!);
  await pickEmoji('🧪');
  await act(async () => $('.ib-react-namer [data-row-press="add"]')!.click());
  await settle(120);
  expect($('[data-name-field]')).toBeNull();
  await pickEmoji('👀');
  expect(savedReactions()).toEqual([{ emoji: '🚀', label: 'Ship it' }, { emoji: '🧪' }, { emoji: '👀' }]);
  expect(acks).toEqual([]);
});
