/**
 * The reply box's recipient control as a second host draws it, from plain data. What can regress: a box with one
 * recipient and nothing else to pick still drawing a control (a chevron, a button, a list that offers nothing); the
 * rule catching a list that does offer more (the Inbox's, which always has "Tag another agent"); a host's agent mark
 * not reaching the chip and its list, or ui's own mark missing without one; and a host's words not reaching them.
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
    { words: { recipientTo: 'para', recipientCount: (n) => `${n} people`, recipientChange: (names) => `Para ${names}`, namesAnd: ' y ' } },
  );
  const el = chip()!;
  expect(el.querySelector('.ib-rto-l')?.textContent).toBe('para');
  expect(el.querySelector('.ib-rto-full')?.textContent).toBe('2 people');
  expect(el.getAttribute('aria-label')).toBe('Para Claude Code y Pi');
});
