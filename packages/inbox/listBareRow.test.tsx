import { afterEach, beforeEach, expect, test } from 'bun:test';
import { adoptSavedRows, resetListLookForTests } from './listLook';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { catchRenderErrorsInTests } from '@plannotator/ui/components/RegionBoundary';
import { expectFocusOn } from '../../tests/helpers/focus';

// The project-first look with a preview, which draws every part these tests read.
beforeEach(() => adoptSavedRows(['smallNames'], 1));
afterEach(resetListLookForTests);

const hasDom = typeof document !== 'undefined';
const { InboxList } = hasDom ? await import('./components/InboxList') : ({} as typeof import('./components/InboxList'));
const { SidebarProvider } = hasDom ? await import('./shell/sidebar') : ({} as typeof import('./shell/sidebar'));

const AT = '2026-11-25T14:00:00.000Z';
const row = (id: string, words: string): InboxListRow =>
  ({ thread_id: id, project_id: 'prj_1', subject: `Thread ${id}`, author: { kind: 'agent', host: 'claude-code', session: `ses_${id}`, name: null }, created_at: AT, last_at: AT, last_agent_at: AT, last_author: 'agent', message_count: 3, resolved_at: null, questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null, actions: 0 }, waiting_on_person: false, project: { id: 'prj_1', name: 'Field notes' }, thread_name: null, latest_preview: words, section: 'new', unread: true, answered_not_sent: false, waiting_since: null, unseen: 1, sent: null, guide: false }) as unknown as InboxListRow;

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = host = null;
});

const textOf = (id: string) => host!.querySelector(`[data-thread-id="${id}"]`)?.textContent ?? '';

for (const phone of [false, true])
  test.skipIf(!hasDom)(`a row that cannot be drawn costs that row${phone ? ', on a phone too' : ''}: its title stays and opens the thread, the others draw, and it comes back once the row is repaired`, () => {
    const restore = catchRenderErrorsInTests();
    const error = console.error;
    console.error = () => {};
    try {
      const opened: string[] = [];
      host = document.body.appendChild(document.createElement('div'));
      root = createRoot(host);
      const draw = (middle: InboxListRow) =>
        act(() =>
          root!.render(
            <SidebarProvider>
              <div className="pn-inbox">
                <InboxList title="Inbox" path={null} sections={[{ id: 'new', label: 'New', threads: [row('t_a', 'First words'), middle, row('t_b', 'Last words')] }]} filtered={false} narrow={false} phone={phone} selectedThreadId={null} notice={null} onShowNew={() => {}} onOpen={(one: InboxListRow) => opened.push(one.thread_id)} />
              </div>
            </SidebarProvider>,
          ),
        );
      draw({ ...row('t_broken', 'x'), questions: null } as unknown as InboxListRow);
      expect(textOf('t_a')).toContain('First words');
      expect(textOf('t_b')).toContain('Last words');
      expect(textOf('t_broken')).toBe('Thread t_broken');
      act(() => host!.querySelector<HTMLElement>('[data-thread-id="t_broken"]')!.click());
      expect(opened).toEqual(['t_broken']);
      draw(row('t_broken', 'Whole again')); // Repaired with no new message: its time and counts are the same.
      expect(textOf('t_broken')).toContain('Whole again');
    } finally {
      console.error = error;
      restore();
    }
  });

/** The list with one row that cannot be drawn between two that can, and more of the list's own props. */
function broken(over: Partial<Parameters<typeof InboxList>[0]> = {}) {
  const restore = catchRenderErrorsInTests();
  const error = console.error;
  console.error = () => {};
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const draw = (middle: InboxListRow) =>
    act(() =>
      root!.render(
        <SidebarProvider>
          <div className="pn-inbox">
            <InboxList {...({ title: 'Inbox', path: null, sections: [{ id: 'new', label: 'New', threads: [row('t_a', 'First words'), middle] }], filtered: false, narrow: false, phone: false, selectedThreadId: null, onOpen: () => {}, lit: new Set(), pinned: new Set(), ...over } as unknown as Parameters<typeof InboxList>[0])} />
          </div>
        </SidebarProvider>,
      ),
    );
  const bad = { ...row('t_broken', 'x'), questions: null } as unknown as InboxListRow;
  return { draw, bad, at: (id: string) => host!.querySelector<HTMLElement>(`[data-thread-id="${id}"]`)!, done: () => { act(() => root?.unmount()); root = null; console.error = error; restore(); } };
}

for (const [name, over] of [['wide', {}], ['narrow', { narrow: true }], ['phone', { phone: true }]] as const) {
  test.skipIf(!hasDom)(`a bare row's right-click opens the row menu, ${name}`, () => {
    const list = broken({ ...over, onRowAction: () => {} });
    try {
      list.draw(list.bad);
      for (const id of ['t_a', 't_broken']) {
        const press = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 5, clientY: 5 });
        act(() => void list.at(id).dispatchEvent(press));
        expect({ id, ours: press.defaultPrevented }).toEqual({ id, ours: true });
        act(() => void document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      }
    } finally {
      list.done();
    }
  });

  test.skipIf(!hasDom)(`a picked bare row says so, as any row does, ${name}`, () => {
    const list = broken({ ...over, bulk: { markAllRead: () => {}, host: {} } as never });
    const press = (id: string, more: object) => act(() => void list.at(id).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...more })));
    const said = (id: string) => ({ pressed: list.at(id).getAttribute('aria-pressed'), look: list.at(id).classList.contains('ib-picked'), box: (list.at(id).closest('[data-row]') ?? list.at(id)).querySelector('.ib-pick-box')?.hasAttribute('data-on') });
    try {
      list.draw(list.bad);
      press('t_a', { metaKey: true });
      expect(said('t_broken')).toEqual({ pressed: 'false', look: false, box: false });
      press('t_broken', { metaKey: true });
      expect(said('t_broken')).toEqual({ pressed: 'true', look: true, box: true });
      expect(said('t_broken')).toEqual(said('t_a'));
      press('t_broken', { metaKey: true });
      expect(said('t_broken')).toEqual({ pressed: 'false', look: false, box: false });
    } finally {
      list.done();
    }
  });
}

test.skipIf(!hasDom)("a wide bare row's title stands in the cell every wide row's title has", () => {
  const list = broken();
  try {
    list.draw(list.bad);
    const cell = (id: string) => {
      const title = list.at(id).querySelector('.ib-title')!.parentElement!;
      return { place: [...list.at(id).children].indexOf(title), style: title.classList[0] };
    };
    expect(cell('t_broken')).toEqual(cell('t_a'));
  } finally {
    list.done();
  }
});

test.skipIf(!hasDom)('the keyboard stays on a row that turns bare, stays bare, and draws again', async () => {
  const list = broken();
  try {
    list.draw(row('t_broken', 'Whole'));
    list.at('t_broken').focus();
    for (const [next, bare] of [[list.bad, true], [{ ...list.bad, message_count: 9 }, true], [row('t_broken', 'Whole again'), false]] as const) {
      list.draw(next);
      await act(async () => {});
      expect(list.at('t_broken').hasAttribute('data-bare-row')).toBe(bare);
      expectFocusOn(list.at('t_broken'));
    }
  } finally {
    list.done();
  }
});
