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
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { HostMarkProps, RecipientRow, ReplyBoxRecipients } from '../types';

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
