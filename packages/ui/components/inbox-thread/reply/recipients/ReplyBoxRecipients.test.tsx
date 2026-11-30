/**
 * The reply box's recipient control as a second host draws it, from plain data. What can regress: a box with one
 * recipient and nothing else to pick still drawing a control (a chevron, a button, a list that offers nothing); the
 * rule catching a list that does offer more (the Inbox's, which always has "Tag another agent"); a host's agent mark
 * not reaching the chip and its list, or ui's own mark missing without one; a host's words not reaching them (the
 * list's quiet words and an unnamed agent included); and the plain chip losing its spoken phrase.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { HostMarkProps, RecipientRow, ReplyBoxRecipients } from '../types';
import { expectFocusNotOn, expectFocusOn } from '../../../../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ReplyBoxRecipientControl } = (hasDom ? await import('./ReplyBoxRecipients') : {}) as typeof import('./ReplyBoxRecipients');

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
});

const ADA: RecipientRow = { session: 'ses_ada', host: 'claude-code', label: 'Claude Code', short: 'Claude Code', state: 'live' };
const BOB: RecipientRow = { session: 'ses_bob', host: 'pi', label: 'Pi', short: 'Pi', state: 'live' };

function mount(recipients: Partial<ReplyBoxRecipients> & Pick<ReplyBoxRecipients, 'rows' | 'chosen'>, extra: Partial<Parameters<typeof ReplyBoxRecipientControl>[0]> = {}) {
  const opened: boolean[] = [];
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  const box: ReplyBoxRecipients = { open: false, onOpen: (open) => opened.push(open), onChange: () => {}, ...recipients };
  act(() => root!.render(<ReplyBoxRecipientControl phone={false} recipients={box} {...extra} />));
  return { opened, chip: () => host!.querySelector<HTMLElement>('[data-recipient-chip]') };
}

test.skipIf(!hasDom)('one row, chosen, nothing else to pick: the chip is words, with no chevron, no button and no list', () => {
  const { opened, chip } = mount({ rows: [ADA], chosen: [ADA], open: true });
  const el = chip()!;
  expect(el).not.toBeNull();
  expect(el.tagName).toBe('SPAN');
  expect(el.querySelector('.ib-rto-c')).toBeNull();
  expect(el.hasAttribute('tabindex')).toBe(false);
  expect(el.hasAttribute('aria-expanded')).toBe(false);
  expect(host!.querySelector('button')).toBeNull();
  expect(el.querySelector('.ib-rto-l')?.textContent).toBe('to');
  expect(el.querySelector('.ib-rto-full')?.textContent).toBe('Claude Code');
  act(() => el.click());
  expect(opened).toEqual([]);
  // Even with the host's list state open, no list is drawn under words.
  expect(document.querySelector('[data-recipient-list]')).toBeNull();
});

test.skipIf(!hasDom)('a list that offers more keeps the control: a second row, "Tag another agent", a Remove', () => {
  const removable: RecipientRow = { ...ADA, removable: true };
  const cases: Parameters<typeof mount>[0][] = [
    { rows: [ADA, BOB], chosen: [ADA] },
    { rows: [ADA], chosen: [ADA], onTagAnother: () => {} },
    { rows: [removable], chosen: [removable], onRemove: () => {} },
    { rows: [ADA], chosen: [] },
  ];
  for (const recipients of cases) {
    const { opened, chip } = mount(recipients);
    const el = chip()!;
    expect(el.tagName).toBe('BUTTON');
    expect(el.querySelector('.ib-rto-c')).not.toBeNull();
    expect(el.getAttribute('aria-expanded')).toBe('false');
    act(() => el.click());
    expect(opened).toEqual([true]);
    act(() => root!.unmount());
    host!.remove();
    root = null;
  }
});

test.skipIf(!hasDom)("the host's mark draws each agent, told which agent; without one, ui's own mark", () => {
  const seen: HostMarkProps[] = [];
  const HostMark = (props: HostMarkProps) => {
    seen.push(props);
    return <i data-host-mark={props.agent ?? ''} />;
  };
  const own = mount({ rows: [ADA, BOB], chosen: [ADA] }, { parts: { HostMark } });
  expect(own.chip()!.querySelector('[data-host-mark="ses_ada"]')).not.toBeNull();
  expect(seen.some((p) => p.host === 'claude-code' && p.agent === 'ses_ada')).toBe(true);
  act(() => root!.unmount());
  host!.remove();
  root = null;

  const plain = mount({ rows: [ADA, BOB], chosen: [ADA] });
  expect(plain.chip()!.querySelector('[data-host-mark]')).toBeNull();
  expect(plain.chip()!.querySelector('.ib-atile > .ib-mk')).not.toBeNull();
});

test.skipIf(!hasDom)("a host's words replace the chip's", () => {
  const { chip } = mount(
    { rows: [ADA, BOB], chosen: [ADA, BOB] },
    { words: { recipientTo: 'para', recipientCount: (n) => `${n} people`, recipientChange: (names) => `Para ${names}`, listJoinLast: ' y ' } },
  );
  const el = chip()!;
  expect(el.querySelector('.ib-rto-l')?.textContent).toBe('para');
  expect(el.querySelector('.ib-rto-full')?.textContent).toBe('2 people');
  expect(el.getAttribute('aria-label')).toBe('Para Claude Code y Pi');
});

test.skipIf(!hasDom)("a host's words reach the list's quiet words and an unnamed agent; a key left undefined keeps its default", () => {
  const nameless: RecipientRow = { session: 'ses_x', host: null, label: 'Agent', short: 'Agent', state: 'reader' };
  const ended: RecipientRow = { ...BOB, state: 'ended' };
  mount(
    { rows: [ADA, nameless, ended], chosen: [ADA], open: true, labels: { ses_x: 'Harbor docks' } },
    { words: { recipientReader: 'Sin despertar', recipientEnded: 'terminado', recipientUnknownAgent: 'Un agente', recipientTo: undefined } },
  );
  const row = (id: string) => document.querySelector(`[data-recipient-row="${id}"]`)!;
  expect(row('ses_x').querySelector('.ib-rpick-d')?.textContent).toBe('Un agente · Sin despertar');
  expect(row('ses_bob').querySelector('.ib-rpick-q')?.textContent).toBe('terminado');
  expect(host!.querySelector('[data-recipient-chip] .ib-rto-l')?.textContent).toBe('to');
});

test.skipIf(!hasDom)('a host that passes no `rename`: no ⋯ and no menu; a row is its name, its Remove and its circle, as before', () => {
  const removable: RecipientRow = { ...BOB, removable: true };
  mount({ rows: [ADA, removable], chosen: [ADA], open: true, onRemove: () => {} });
  const row = document.querySelector('[data-recipient-row="ses_bob"]')!;
  expect([...row.children].map((el) => el.className)).toEqual(['ib-rpick-name', 'ib-rpick-rm', 'ib-rpick-tick']);
  expect(row.hasAttribute('data-menu')).toBe(false);
  expect(document.querySelector('[data-recipient-more], [data-recipient-menu], .ib-rpick-dots')).toBeNull();
});

const START: RecipientRow = { session: 'start:claude-code', host: 'claude-code', label: 'New Claude Code session', short: 'New Claude Code session', state: 'live', start: { project: 'ledger', asleep: false } };

async function pressMore(session: string) {
  const more = document.querySelector<HTMLElement>(`[data-recipient-more="${session}"]`)!;
  await act(async () => {
    more.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    more.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    more.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    more.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    more.click();
  });
}

test.skipIf(!hasDom)("`rename`: each agent row's ⋯ (never a start row's) offers Rename…, which puts the host's field in the name's place; Escape there is the field's, and focus goes back to the ⋯", async () => {
  const removable: RecipientRow = { ...BOB, removable: true };
  const asked: { session: string; name: string }[] = [];
  const rename = {
    field: ({ row, name, done }: { row: RecipientRow; name: string; done: (refocus: boolean) => void }) => {
      asked.push({ session: row.session, name });
      return <input data-host-field={row.session} defaultValue={name} onKeyDown={(event) => event.key === 'Escape' && done(true)} />;
    },
  };
  const { opened } = mount({ rows: [ADA, removable, START], chosen: [ADA], open: true, onRemove: () => {}, rename, labels: { ses_bob: 'Fern api notes' } });
  const row = (id: string) => document.querySelector(`[data-recipient-row="${id}"]`)!;
  // Its ⋯ before Remove: Remove stays beside the circle.
  expect([...row('ses_bob').children].map((el) => el.className)).toEqual(['ib-rpick-name', 'ib-rpick-dots', 'ib-rpick-rm', 'ib-rpick-tick']);
  expect(row('ses_bob').querySelector('[data-recipient-more]')!.getAttribute('aria-label')).toBe('Fern api notes options');
  expect(row(START.session).querySelector('[data-recipient-more]')).toBeNull();
  await pressMore('ses_bob');
  expect(row('ses_bob').hasAttribute('data-menu')).toBe(true);
  const items = [...document.querySelectorAll('[data-recipient-menu="ses_bob"] [role="menuitem"]')];
  expect(items.map((el) => el.textContent?.trim())).toEqual(['Rename…']);
  await act(async () => (items[0] as HTMLElement).click());
  // The host's field, told the row and its own name; no ⋯ and no Remove beside it, the circle kept.
  expect(asked.at(-1)).toEqual({ session: 'ses_bob', name: 'Fern api notes' });
  const input = row('ses_bob').querySelector<HTMLInputElement>('[data-host-field="ses_bob"]')!;
  expect(input).not.toBeNull();
  expect(row('ses_bob').querySelector('.ib-rpick-name, [data-recipient-more], [data-recipient-remove]')).toBeNull();
  expect(row('ses_bob').querySelector('[data-recipient-tick]')).not.toBeNull();
  await act(async () => {
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  expect(document.querySelector('[data-host-field]')).toBeNull();
  expect(opened).not.toContain(false);
  expectFocusOn(row('ses_bob').querySelector('[data-recipient-more]'), "the row's ⋯");
  act(() => root!.unmount());
  host!.remove();
  root = null;
  // One row and nothing else to pick but a rename: a list, not words.
  expect(mount({ rows: [ADA], chosen: [ADA], rename }).chip()!.tagName).toBe('BUTTON');
});

/** A reply box's field with the chip leading it, its list state held as a host holds it. */
function FieldWithChip({ rename, onPaste }: { rename: ReplyBoxRecipients['rename']; onPaste: () => void }) {
  const [open, setOpen] = useState(true);
  const [to, setTo] = useState<readonly string[]>(['ses_ada']);
  const rows = [ADA, { ...BOB, removable: true }];
  return (
    <div data-composer-field="" onPaste={onPaste}>
      <ReplyBoxRecipientControl phone={false} recipients={{ rows, chosen: rows.filter((r) => to.includes(r.session)), open, onOpen: setOpen, onChange: setTo, onRemove: () => {}, rename }} />
      <textarea data-words="" />
    </div>
  );
}

test.skipIf(!hasDom)("the list closing with focus in it (the ⋯ after a rename) puts focus back in the reply's words; a paste in the rename field is not the reply's; a press outside, on plain text, does not focus the reply's words", async () => {
  const pastes: number[] = [];
  const rename = { field: ({ row, done }: { row: RecipientRow; done: (refocus: boolean) => void }) => <input data-host-field={row.session} onKeyDown={(event) => event.key === 'Enter' && done(true)} /> };
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  // The thread's text: nothing in it takes focus.
  const outside = document.createElement('p');
  outside.textContent = 'Dry run first, then flip.';
  document.body.appendChild(outside);
  root = createRoot(host);
  act(() => root!.render(<FieldWithChip rename={rename} onPaste={() => pastes.push(1)} />));
  const words = host.querySelector('textarea')!;
  await pressMore('ses_bob');
  await act(async () => document.querySelector<HTMLElement>('[data-recipient-menu="ses_bob"] [role="menuitem"]')!.click());
  const input = document.querySelector<HTMLInputElement>('[data-host-field="ses_bob"]')!;
  await act(async () => input.dispatchEvent(new Event('paste', { bubbles: true, cancelable: true })));
  expect(pastes).toEqual([]);
  // Enter saves: focus on the row's ⋯, then the other row picked alone closes the list (and the ⋯ with it).
  await act(async () => {
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  expect(document.activeElement?.getAttribute('data-recipient-more')).toBe('ses_bob');
  await act(async () => document.querySelector<HTMLElement>('[data-recipient-row="ses_ada"] .ib-rpick-name')!.click());
  expect(document.querySelector('[data-recipient-list]')).toBeNull();
  expectFocusOn(words, "the reply's words");
  // Open again, Tab to a row's Remove, then a press on the thread's text, in a browser's order: pointerdown closes the
  // list (and its effects run) before mousedown, which focuses nothing there. The reply's words are not focused (on a
  // touch screen that raises the keyboard).
  await act(async () => host!.querySelector<HTMLElement>('[data-recipient]')!.click());
  await act(async () => document.querySelector<HTMLElement>('[data-recipient-remove="ses_bob"]')!.focus());
  await act(async () => outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'touch' })));
  expect(document.querySelector('[data-recipient-list]')).toBeNull();
  await act(async () => outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })));
  expectFocusNotOn(words, "the reply's words");
  outside.remove();
});

test.skipIf(!hasDom)("`rename.offers`: a row it does not offer has no ⋯; the rows it offers keep theirs; a one-row list it does not offer is words", () => {
  const rename = { field: () => <input />, offers: (row: RecipientRow) => row.session !== 'ses_bob' };
  mount({ rows: [ADA, BOB], chosen: [ADA], open: true, rename });
  expect(document.querySelector('[data-recipient-row="ses_ada"] [data-recipient-more]')).not.toBeNull();
  expect(document.querySelector('[data-recipient-row="ses_bob"] [data-recipient-more]')).toBeNull();
  act(() => root!.unmount());
  host!.remove();
  root = null;
  expect(mount({ rows: [BOB], chosen: [BOB], rename }).chip()!.tagName).toBe('SPAN');
});

/** What a screen reader reads of `el`: its text, leaving out what is `aria-hidden`. */
function spokenText(el: Element): string {
  let out = '';
  for (const node of el.childNodes) {
    if (node.nodeType === 3) out += node.textContent ?? '';
    else if (node.nodeType === 1 && (node as Element).getAttribute('aria-hidden') !== 'true') out += spokenText(node as Element);
  }
  return out;
}

test.skipIf(!hasDom)('the plain chip reads as one phrase: "to", every name whole, its state; not a button, not focusable', () => {
  const title = 'Charlie Dunn reviews the harbor docks plan';
  const { chip } = mount({ rows: [ADA], chosen: [ADA], labels: { ses_ada: title } });
  const el = chip()!;
  // The face shows the fallback name (the title is too long for it); the words read say the title whole.
  expect(el.querySelector('.ib-rto-full')?.textContent).toBe('Claude Code');
  expect(spokenText(el)).toBe(`to Claude Code · ${title}`);
  // A tight chip hides its drawn "to" (inbox.css): the words read do not come from it.
  expect(el.querySelector('.ib-rto-l')!.closest('[aria-hidden="true"]')).not.toBeNull();
  expect(el.getAttribute('role')).toBeNull();
  expect(el.hasAttribute('tabindex')).toBe(false);
  expect(el.querySelector('button, [tabindex]')).toBeNull();
  act(() => root!.unmount());
  host!.remove();
  root = null;

  const gone = { ...ADA, state: 'ended' as const };
  const other = mount({ rows: [gone], chosen: [gone] }, { words: { recipientTo: 'para', recipientEnded: 'terminado' } });
  expect(spokenText(other.chip()!)).toBe('para Claude Code terminado');
});
