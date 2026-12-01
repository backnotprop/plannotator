/**
 * The frame of New message's panels (ComposePanel.tsx, approval "new-message-launcher-v3"): it opens with the keys in
 * its filter, one Escape closes the panel and never reaches the dialog's own Escape (which closes compose), a press
 * outside it closes it while a press on the chip that opened it does not, the arrows walk its columns (← → only while
 * they would not move the caret inside typed words), and Enter picks the highlighted row.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { PanelColumn, PanelCursor } from './panelKeys';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ComposePanel, PanelRow, usePressOutside } = (hasDom ? await import('./ComposePanel') : {}) as typeof import('./ComposePanel');

let root: Root | null = null;
let host: HTMLElement | null = null;
let closed = 0;
let picked: PanelCursor[] = [];
let parentKeys: string[] = [];

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  closed = 0;
  picked = [];
  parentKeys = [];
  if (hasDom) document.body.innerHTML = '';
});

const COLUMNS: PanelColumn[] = [
  { id: 'rail', keys: ['studio', 'laptop'], current: 'studio' },
  { id: 'main', keys: ['harbor', 'ledger'], current: 'ledger' },
];

function Harness() {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState<PanelCursor>({ col: 'main', key: 'ledger' });
  return (
    <div onKeyDown={(event) => parentKeys.push(event.key)}>
      <button type="button" data-opener="">
        harbor
      </button>
      <button type="button" data-elsewhere="">
        elsewhere
      </button>
      <ComposePanel
        kind="where"
        placeholder="Find a project"
        query={query}
        onQuery={setQuery}
        columns={COLUMNS}
        cursor={cursor}
        onCursor={setCursor}
        onEnter={(at) => picked.push(at)}
        onClose={() => closed++}
        opener="[data-opener]"
      >
        {(api) =>
          COLUMNS.map((column) => (
            <div key={column.id} className="ib-pnl-col" role="listbox" id={api.listId(column.id)}>
              {column.keys.map((key) => (
                <PanelRow key={key} id={api.idOf(column.id, key)} on={api.cursor.col === column.id && api.cursor.key === key} current={column.current === key} mark={null} title={key} label={key} attrs={{ 'data-row': key }} onHover={() => api.hover(column.id, key)} onPick={() => picked.push({ col: column.id, key })} />
              ))}
            </div>
          ))
        }
      </ComposePanel>
    </div>
  );
}

function mount() {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<Harness />);
  });
}

const input = () => document.querySelector<HTMLInputElement>('[data-compose-panel] input[role="combobox"]')!;
const key = (k: string, init: KeyboardEventInit = {}) => act(() => void input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })));
const highlighted = () => document.querySelector('.ib-pnl-row.ib-hl')?.getAttribute('data-row') ?? null;

test.skipIf(!hasDom)('it opens with the keys in its filter, on the row To names, the filter pointing at it', () => {
  mount();
  expectFocusOn(input(), 'the panel filter');
  expect(highlighted()).toBe('ledger');
  expect(input().getAttribute('aria-activedescendant')).toBe(document.querySelector('[data-row="ledger"]')!.id);
  // The current choice carries the check; nothing else does.
  expect([...document.querySelectorAll('[data-current]')].map((el) => el.getAttribute('data-row'))).toEqual(['studio', 'ledger']);
});

test.skipIf(!hasDom)('one Escape closes the panel and never reaches the dialog behind it', () => {
  mount();
  key('Escape');
  expect(closed).toBe(1);
  expect(parentKeys).not.toContain('Escape');
});

test.skipIf(!hasDom)('a press outside closes it; a press on the chip that opened it or inside it does not', () => {
  mount();
  act(() => void document.querySelector('[data-opener]')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
  act(() => void document.querySelector('[data-row="harbor"]')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
  expect(closed).toBe(0);
  act(() => void document.querySelector('[data-elsewhere]')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
  expect(closed).toBe(1);
});

test.skipIf(!hasDom)('↑ ↓ walk the column, ← → move between columns, Enter picks the highlighted row', () => {
  mount();
  key('ArrowUp');
  expect(highlighted()).toBe('harbor');
  key('ArrowLeft');
  expect(highlighted()).toBe('studio');
  key('ArrowDown');
  expect(highlighted()).toBe('laptop');
  key('ArrowRight');
  expect(highlighted()).toBe('ledger');
  key('Enter');
  expect(picked).toEqual([{ col: 'main', key: 'ledger' }]);
  expect(closed).toBe(0);
});

test.skipIf(!hasDom)('with words in the filter, ← moves the caret, not the columns', () => {
  mount();
  act(() => {
    const field = input();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(field, 'har');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  input().setSelectionRange(3, 3);
  key('ArrowLeft');
  expect(highlighted()).toBe('ledger');
  // A click on a row picks it.
  act(() => void document.querySelector<HTMLElement>('[data-row="harbor"]')!.click());
  expect(picked).toEqual([{ col: 'main', key: 'harbor' }]);
});

test.skipIf(!hasDom)('a press-outside watch with nothing drawn yet (the folder browser, closed) closes nothing: a press on the rail keeps the panel', () => {
  let browserClosed = 0;
  function Unopened() {
    const nothing = { current: null };
    usePressOutside(nothing, '[data-opener]', () => browserClosed++);
    return <Harness />;
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<Unopened />);
  });
  act(() => void document.querySelector('[data-row="laptop"]')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
  act(() => void input().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
  expect(browserClosed).toBe(0);
  expect(closed).toBe(0);
});

test.skipIf(!hasDom)("a pick that sent the keys to the message while the panel hid it: once the panel is gone, they are in the message", () => {
  // Compose hides its body while a panel is open, so the message can't take focus at the moment of the pick (the
  // browser drops it on the page). Here the pick's own focus call finds nothing to focus, as in the real dialog.
  let close: () => void = () => {};
  function InDialog() {
    const [open, setOpen] = useState(true);
    close = () => setOpen(false);
    return (
      <dialog open data-compose="">
        <textarea aria-label="Message" />
        {open && (
          <ComposePanel kind="who" placeholder="Find an agent or project" query="" onQuery={() => {}} columns={COLUMNS} cursor={{ col: 'main', key: null }} onCursor={() => {}} onEnter={() => {}} onClose={() => {}} opener="[data-opener]">
            {() => null}
          </ComposePanel>
        )}
      </dialog>
    );
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<InDialog />);
  });
  expectFocusOn(input(), 'the panel filter');
  act(() => close());
  expectFocusOn(document.querySelector('textarea')!, 'the message');
});
