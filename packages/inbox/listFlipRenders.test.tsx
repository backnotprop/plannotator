/**
 * The list beside an open thread changes width. Count the rows that actually
 * redraw their contents, both with and without browser layout skipping.
 *
 * The rows drawn are named by React's own commit hook (the one React DevTools uses, as messageRedraws.test.tsx):
 * a component counts when it performed work in a commit, and a subtree React reused whole is skipped. A Profiler
 * around the list counts the commits the flip takes.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { listFilled } from './listFilled.fixtures';
import { expectFocusOn } from '../../tests/helpers/focus';
import { afterEach, describe, expect, test } from 'bun:test';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';

/** The thread id of each ListRow drawn while `counting`: one entry per draw. */
let drawn: string[] = [];
/** The commit each of those draws was in. */
let drawnIn: number[] = [];
let commit = 0;
let counting = false;
type Fiber = { tag: number; flags: number; type: unknown; memoizedProps: unknown; child: Fiber | null; sibling: Fiber | null; alternate: Fiber | null };
const nameOf = (type: unknown): string | null => {
  if (typeof type === 'function') return (type as { displayName?: string; name?: string }).displayName || type.name || null;
  if (type && typeof type === 'object' && 'type' in type) return nameOf((type as { type: unknown }).type);
  return null;
};
/** Function and simple memo components; flag 1 is React's PerformedWork. ListRow is a memo with its own compare, so its body is a function fiber. */
function walk(fiber: Fiber | null) {
  for (let f = fiber; f; f = f.sibling) {
    if ((f.tag === 0 || f.tag === 15) && (f.flags & 1) === 1 && nameOf(f.type) === 'ListRow') {
      drawn.push((f.memoizedProps as { row: InboxListRow }).row.thread_id);
      drawnIn.push(commit);
    }
    if (f.child && !(f.alternate && f.alternate.child === f.child)) walk(f.child);
  }
}
if (hasDom) {
  (globalThis as Record<string, unknown>).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    isDisabled: false,
    renderers: new Map(),
    inject: () => 1,
    onScheduleFiberRoot() {},
    onCommitFiberRoot(_id: number, root: { current: Fiber }) {
      if (counting) {
        commit++;
        walk(root.current.child);
      }
    },
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
  };
}
const React = (hasDom ? await import('react') : {}) as typeof import('react');
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { InboxList } = (hasDom ? await import('./components/InboxList') : {}) as typeof import('./components/InboxList');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

/** Rows in the list. */
const N = 300;

function row(i: number): InboxListRow {
  const id = `msg_${String(i).padStart(4, '0')}`;
  return {
    thread_id: id,
    project_id: `prj_${i % 4}`,
    subject: `Row ${i}: scale check`,
    author: { kind: 'agent', host: 'claude-code', session: `ses_${i}`, name: null },
    created_at: '2026-10-10T10:00:00.000Z',
    last_at: new Date(Date.parse('2026-10-10T10:00:00.000Z') - i * 60_000).toISOString(),
    last_author: 'agent',
    message_count: 1,
    resolved_at: null,
    questions: { open: 1, picked: 0, stopped: false, holds_up: [], prompt: null },
    waiting_on_person: true,
    project: { id: `prj_${i % 4}`, name: ['harbor', 'fern-api', 'quill-docs', 'ledger'][i % 4]! },
    thread_name: null,
    section: 'waiting',
    unread: true,
    answered_not_sent: false,
    waiting_since: null,
    unseen: 0,
    sent: null,
    guide: false,
  };
}

const SECTIONS: InboxListSection[] = [{ id: 'waiting', label: 'Waiting on you', threads: Array.from({ length: N }, (_, i) => row(i)) }];

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
const stored = new Map<string, string>();

afterEach(() => {
  counting = false;
  drawn = [];
  drawnIn = [];
  if (!hasDom) return;
  React.act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  resetStorageBackend();
});

describe.if(hasDom)('the list beside an opened thread', () => {
  async function setup(initial: string | null = null) {
    stored.clear();
    setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
    host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.append(host);
    root = createRoot(host);
    let commits = 0;
    // As App draws it: `narrow` and the selected thread change together when a thread opens.
    const draw = (open: string | null, sections = SECTIONS) =>
      root!.render(
        <SidebarProvider>
          <main className="ib-main">
            <React.Profiler id="list" onRender={() => void (commits += counting ? 1 : 0)}>
              <InboxList title="Inbox" path={null} sections={sections} filtered={false} narrow={open !== null} selectedThreadId={open} notice={null} onShowNew={() => {}} onOpen={() => {}} />
            </React.Profiler>
          </main>
        </SidebarProvider>,
      );
    React.act(() => draw(initial));
    await listFilled(host);
    expect(host.querySelectorAll('.ib-lbody .ib-row[data-thread-id]').length).toBe(initial ? 0 : N);
    expect(host.querySelectorAll('.ib-lbody .ib-nrow[data-thread-id]').length).toBe(initial ? N : 0);

    // A redraw with nothing changed draws no row: the memo holds, so the count below is the flip's alone.
    counting = true;
    React.act(() => draw(initial));
    expect(drawn).toEqual([]);

    return { draw, commits: () => commits };
  }

  test('without browser skipping the fallback redraws each row once plus selection', async () => {
    const { draw, commits } = await setup();
    const before = commits();
    const opened = SECTIONS[0]!.threads[200]!.thread_id;
    React.act(() => draw(opened));
    expect(host!.querySelectorAll('.ib-lbody .ib-nrow[data-thread-id]').length).toBe(N);
    expect(host!.querySelectorAll('.ib-lbody .ib-row[data-thread-id]').length).toBe(0);
    // Selection, then one layout switch with no follow-up row commit.
    expect(commits() - before).toBeLessThanOrEqual(2);
    expect(new Set(drawn).size).toBe(N);
    expect(drawn.filter((id) => id !== opened).length).toBe(N - 1);
    expect(drawn.filter((id) => id === opened).length).toBe(2);
    expect(drawn.length).toBe(N + 1);
    drawn = [];
    const returning = commits();
    React.act(() => draw(null));
    expect(commits() - returning).toBeLessThanOrEqual(2);
    expect(host!.querySelectorAll('.ib-lbody .ib-row[data-thread-id]').length).toBe(N);
    expect(drawn.filter((id) => id !== opened).length).toBe(N - 1);
  });

  test('Back from a direct link changes every visible row with the width measurement', async () => {
    const { draw, commits } = await setup(SECTIONS[0]!.threads[0]!.thread_id);
    const buttons = [...host!.querySelectorAll<HTMLButtonElement>('.ib-nrow')];
    for (const button of buttons) button.checkVisibility = () => true;
    const before = commits();
    React.act(() => draw(null));
    expect(commits() - before).toBeLessThanOrEqual(2);
    expect(buttons.every((button) => button.isConnected && button.classList.contains('ib-row'))).toBe(true);
    expect(new Set(drawn).size).toBe(N);
  });

  test('Back changes every row in the commit that widens the column, with no layout of the old rows at the new width', async () => {
    const real = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this.classList.contains('ib-listcol') ? ({ width: this.classList.contains('ib-narrow') ? 380 : 1300 } as DOMRect) : real.call(this);
    };
    try {
      const { draw } = await setup();
      React.act(() => draw(SECTIONS[0]!.threads[0]!.thread_id));
      expect(host!.querySelectorAll('.ib-lbody .ib-nrow[data-thread-id]').length).toBe(N);
      drawn = [];
      drawnIn = [];
      const before = commit;
      React.act(() => draw(null));
      expect(host!.querySelectorAll('.ib-lbody .ib-row[data-thread-id]').length).toBe(N);
      expect(new Set(drawn).size).toBe(N);
      expect(new Set(drawnIn)).toEqual(new Set([before + 1]));
    } finally {
      HTMLElement.prototype.getBoundingClientRect = real;
    }
  });

  test('opening and Back skip distant layouts, keep live text and cancel obsolete swaps', async () => {
    const { draw } = await setup();
    const buttons = [...host!.querySelectorAll<HTMLButtonElement>('.ib-row')];
    const open = buttons[0]!, next = buttons[1]!, far = buttons[190]!, last = buttons[N - 1]!;
    // The first two rows are in view. The browser lays out another on a jump.
    for (const button of buttons) button.checkVisibility = () => button === open || button === next;
    const saved = globalThis.ResizeObserver;
    const watching = new Map<Element, ResizeObserverCallback>();
    globalThis.ResizeObserver = class implements ResizeObserver {
      constructor(private callback: ResizeObserverCallback) {}
      observe(el: Element) { watching.set(el, this.callback); }
      unobserve(el: Element) { watching.delete(el); }
      disconnect() { for (const [el, cb] of watching) if (cb === this.callback) watching.delete(el); }
    };
    try {
      React.act(() => draw(open.dataset.threadId!));
      expect(new Set(drawn)).toEqual(new Set([open.dataset.threadId!, next.dataset.threadId!]));
      expect(open.classList.contains('ib-nrow')).toBe(true);
      expect(next.classList.contains('ib-nrow')).toBe(true);
      expect(far.textContent).toContain('Row 190');
      expect(watching.has(last)).toBe(true);
      // The width can wait, but an update to a skipped row cannot. Find should see it immediately.
      const changed = SECTIONS.map(section => ({
        ...section,
        threads: section.threads.map((item, index) => index === 190 ? { ...item, subject: 'Updated while out of view' } : item),
      }));
      React.act(() => draw(open.dataset.threadId!, changed));
      expect(far.textContent).toContain('Updated while out of view');
      const reveal = watching.get(far)!;
      React.act(() => {
        far.focus();
        reveal([{ target: far, contentRect: { width: 380 } } as unknown as ResizeObserverEntry], {} as ResizeObserver);
      });
      expectFocusOn(far);
      expect(far.classList.contains('ib-nrow')).toBe(true);
      expect(watching.has(far)).toBe(false);
      drawn = [];
      React.act(() => draw(null, changed));
      expect(new Set(drawn)).toEqual(new Set([open.dataset.threadId!, next.dataset.threadId!, far.dataset.threadId!]));
      expect(far.classList.contains('ib-row')).toBe(true);
      expect(watching.has(last)).toBe(false);
      React.act(() => reveal([{ target: last, contentRect: { width: 380 } } as unknown as ResizeObserverEntry], {} as ResizeObserver));
      expect(last.classList.contains('ib-row')).toBe(true);
    } finally {
      globalThis.ResizeObserver = saved;
    }
  });
});
