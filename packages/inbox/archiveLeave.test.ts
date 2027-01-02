/**
 * A thread the person archives leaves the list at once (archiveLeave.ts, the owner's ruling of 2026-11-29): only its
 * row goes, the others keep their order; the open thread closes once the write lands (beside other panes its own
 * pane closes instead); Undo puts the row back between the same neighbours and opens nothing; a refused write puts
 * it back; a settle in the gap before the list read lands never draws it again; and where the thread covers the list
 * (a phone, a narrow window), Back from a thread the list no longer has takes its row away.
 *
 * The whole window over a real Inbox (the row menu, the thread's own Archive, the phone's Back) is rowMenu.test.tsx;
 * a real browser is tests/e2e/inbox-row-menu.spec.ts.
 */
import { describe, expect, test } from 'bun:test';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import { inboxApi } from './api';
import { archiveLeave, keepLeft, leftOnBack, noticeLatest, rowsBack } from './archiveLeave';
import { InboxHeldError } from './outboxReceipt';
import { archiveWrites } from './archiveWrites';
import { bulkWrites, type BulkHost } from './bulkWrites';
import { heldNotice, settleOwn } from './held';

const row = (id: string, section: InboxListRow['section'], minute: number) =>
  ({ thread_id: id, subject: `Subject ${id}`, section, last_at: `2026-11-29T10:${String(minute).padStart(2, '0')}:00Z`, last_author: 'person', sent: null, unseen: 0, resolved_at: null, project: { id: 'prj_harbor', name: 'harbor' } }) as unknown as InboxListRow;

/** Waiting: w1, w2, w3 (held out of time order: w3 is the newest); Quiet: q1. */
const list = (): InboxListSection[] => [
  { id: 'waiting', label: 'Waiting on you', threads: [row('w1', 'waiting', 5), row('w2', 'waiting', 4), row('w3', 'waiting', 9)] },
  { id: 'quiet', label: 'Quiet', threads: [row('q1', 'quiet', 1)] },
];
const order = (sections: readonly InboxListSection[] | null) => (sections ?? []).map((s) => `${s.id}:${s.threads.map((r) => r.thread_id).join(',')}`);
const flush = () => new Promise((done) => setTimeout(done, 5));

/** The window's list on screen, with App.tsx's `setShown` (every list set keeps out the rows still leaving). */
function screen(initial: InboxListSection[], route: { thread?: string | null } = {}, beside = false) {
  const leaving = new Set<string>();
  const ref = { current: initial as InboxListSection[] | null };
  let slides = 0;
  let closes = 0;
  const setShown = (next: InboxListSection[] | null | ((current: InboxListSection[] | null) => InboxListSection[] | null)) => {
    ref.current = keepLeft(typeof next === 'function' ? next(ref.current) : next, leaving);
  };
  const routeRef = { current: route };
  const leave = archiveLeave({
    shownRef: ref,
    setShown,
    armSlide: () => void (slides += 1),
    leaving,
    routeRef,
    closeThread: () => {
      closes += 1;
      routeRef.current = { ...routeRef.current, thread: null };
    },
    panesBeside: () => beside,
  });
  return { ref, setShown, leave, leaving, routeRef, slides: () => slides, closes: () => closes };
}

describe('the rows leave at once', () => {
  // The failure this guards: an archived row stayed on screen, faded, until the list settled (the old R7 rule).
  test('only the archived row goes, with the slide; every other row keeps its order', () => {
    const s = screen(list());
    const before = s.leave.leave(['w2']);
    expect(order(s.ref.current)).toEqual(['waiting:w1,w3', 'quiet:q1']);
    expect(order(before)).toEqual(order(list()));
    expect(s.slides()).toBe(1);
  });

  // The failure this guards: the close's settle read a list that still had the thread (its write not landed, or the
  // list read after it not back yet) and drew the row again for a moment.
  test('a settle in the gap keeps a leaving row out; once the read has landed it no longer does', () => {
    const s = screen(list());
    s.leave.leave(['w2']);
    s.setShown((current) => settleOwn(current!, list()));
    expect(order(s.ref.current)).toEqual(['waiting:w3,w1', 'quiet:q1']);
    s.leave.done(['w2']);
    s.setShown(list());
    expect(order(s.ref.current)).toEqual(order(list()));
  });

  test('Undo: the row comes back between the same neighbours, even after the list settled around it', () => {
    const s = screen(list());
    const before = s.leave.leave(['w2']);
    // The list settled meanwhile (another close): w3 went to the top by its time.
    s.setShown([{ id: 'waiting', label: 'Waiting on you', threads: [row('w3', 'waiting', 9), row('w1', 'waiting', 5)] }, list()[1]!]);
    s.leave.back(before, ['w2']);
    // When it left, w3 followed it: it goes back in just before w3. Nothing else moves.
    expect(order(s.ref.current)).toEqual(['waiting:w2,w3,w1', 'quiet:q1']);
    // Undo with the list as it was: exactly the old order.
    const t = screen(list());
    const was = t.leave.leave(['w1', 'w3']);
    t.leave.back(was, ['w1', 'w3']);
    expect(order(t.ref.current)).toEqual(order(list()));
  });

  test('rowsBack takes the row as the list now has it (the unarchived state), else as it was drawn', () => {
    const before = list();
    const fresh = { ...row('w2', 'waiting', 4), subject: 'fresh' } as InboxListRow;
    const now = [{ ...before[0]!, threads: [before[0]!.threads[0]!, before[0]!.threads[2]!] }, { ...before[1]!, threads: [fresh, ...before[1]!.threads] }];
    const back = rowsBack(now, before, ['w2']);
    expect(order(back)).toEqual(order(before));
    expect(back[0]!.threads[1]).toBe(fresh);
    expect(rowsBack(now.slice(0, 1).concat([before[1]!]), before, ['w2'])[0]!.threads[1]).toBe(before[0]!.threads[1]!);
  });
});

describe('the open thread', () => {
  test('archived: it closes; another open thread, or panes side by side, it does not', () => {
    const s = screen(list(), { thread: 'w2' });
    s.leave.closeOpen(['w1']);
    expect(s.closes()).toBe(0);
    s.leave.closeOpen(['w2']);
    expect(s.closes()).toBe(1);
    const beside = screen(list(), { thread: 'w2' }, true);
    beside.leave.closeOpen(['w2']);
    expect(beside.closes()).toBe(0);
  });
});

describe('Back where the thread covers the list (a phone, a narrow window)', () => {
  // The failure this guards: archive in the thread, then ‹ Inbox: the row was still there, faded, because Back looked
  // the thread up in the fresh list, did not find it, and did nothing.
  test('a thread the list no longer has: its row leaves, nothing else moves', () => {
    const shown = list();
    const latest = [{ ...shown[0]!, threads: [shown[0]!.threads[0]!, shown[0]!.threads[2]!] }, shown[1]!];
    expect(order(leftOnBack(shown, latest, 'w2'))).toEqual(['waiting:w1,w3', 'quiet:q1']);
    expect(leftOnBack(shown, shown, 'w2')).toBeNull();
    expect(leftOnBack(shown, latest, 'elsewhere')).toBeNull();
  });
});

describe('"N new · Show" while the rows leave (app/useListView.ts reads the latest list through `noticeLatest`)', () => {
  // Rows whose last word is an agent's, never opened in this tab: a thread the list on screen lacks reads as news.
  const agents = (): InboxListSection[] => list().map((s) => ({ ...s, threads: s.threads.map((r) => ({ ...r, last_author: 'agent', questions: { open: 0, picked: 0 } }) as InboxListRow) }));
  const bar = (shown: readonly InboxListSection[] | null, latest: InboxListSection[], leaving: ReadonlySet<string>) => {
    const read = noticeLatest(latest, leaving);
    return { count: heldNotice(shown!, read, new Set()).count };
  };

  // The failure this guards: until the list read after the write, the latest list still had the archived thread, so
  // "1 new · Show" flashed in and, with the list at its top, pushed every other row down by the bar and back.
  test('a Waiting row archived from its menu, never opened here, the list at its top: no bar, no other row moves', () => {
    const s = screen(agents());
    s.leave.leave(['w2']);
    // The latest list has not caught up: read as it is, that would be one new thread.
    expect(heldNotice(s.ref.current!, agents(), new Set()).count).toBe(1);
    expect(bar(s.ref.current, agents(), s.leaving)).toEqual({ count: 0 });
    expect(order(s.ref.current)).toEqual(['waiting:w1,w3', 'quiet:q1']);
    // The read lands without it: still no bar once the rows are no longer leaving.
    s.leave.done(['w2']);
    const caughtUp = agents().map((sec) => ({ ...sec, threads: sec.threads.filter((r) => r.thread_id !== 'w2') }));
    expect(bar(s.ref.current, caughtUp, s.leaving)).toEqual({ count: 0 });
  });

  test('Archive all on a band: no "N new" while the writes are on their way', async () => {
    const s = screen(agents());
    const host = {
      rowOf: (id: string) => agents().flatMap((sec) => sec.threads).find((r) => r.thread_id === id),
      rowWrites: { draw: () => ({ failed: () => {}, done: () => {} }) },
      setShown: s.setShown,
      shownRef: s.ref,
      latestRef: { current: null },
      routeRef: s.routeRef,
      listCovered: () => false,
      armSlide: () => {},
      afterWrite: async () => {},
      showToast: () => {},
      dismissAbout: () => {},
      say: () => {},
      warnSetAside: async () => true,
      restoreSnooze: async () => {},
      sortPriority: () => {},
      leave: s.leave,
      closeThread: () => {},
      openThread: () => {},
    } as unknown as BulkHost;
    const lands: (() => void)[] = [];
    await withResolve(
      () => new Promise<void>((done) => lands.push(done)),
      async () => {
        const going = bulkWrites(host).archiveAll(agents()[0]!.threads);
        await flush();
        expect(order(s.ref.current)).toEqual(['waiting:', 'quiet:q1']);
        expect(bar(s.ref.current, agents(), s.leaving)).toEqual({ count: 0 });
        for (const land of lands) land();
        await going;
      },
    );
  });
});

/** The single action as the window runs it (archiveWrites.ts), over the list above, with the Inbox's resolve stubbed. */
async function withResolve<T>(answer: (id: string, on: boolean) => Promise<unknown>, run: () => Promise<T>): Promise<T> {
  const real = inboxApi.resolve;
  inboxApi.resolve = answer as typeof inboxApi.resolve;
  try {
    return await run();
  } finally {
    inboxApi.resolve = real;
  }
}

function single(route: { thread?: string | null }) {
  const s = screen(list(), route);
  const toasts: { lead: string; name?: string; detail?: string; about?: string; onUndo?: () => void }[] = [];
  /** What each Unarchive closed the toasts about. */
  const dismissed: (string | undefined)[] = [];
  const errors: unknown[] = [];
  const written: string[][] = [];
  /** The list on screen as each list read after a write starts (`afterWrite`). */
  const atRead: string[][] = [];
  const said: string[] = [];
  const { archive } = archiveWrites({
    rowOf: (id) => list().flatMap((sec) => sec.threads).find((r) => r.thread_id === id),
    shownRef: s.ref,
    routeRef: s.routeRef,
    rowWrites: { draw: () => ({ failed: () => {}, done: () => {}, settled: Promise.resolve() }) } as never,
    leave: s.leave,
    afterWrite: async (ids = []) => {
      written.push([...ids]);
      atRead.push(order(s.ref.current));
    },
    showError: (cause) => void errors.push(cause),
    showToast: (toast) => void toasts.push(toast),
    dismissAbout: (about) => void dismissed.push(about),
    say: (text) => void said.push(text),
    restoreSnooze: async () => {},
  });
  return { s, archive, toasts, dismissed, errors, written, atRead, said };
}

describe('Archive, one thread (the thread’s ⋯ and foot, a row’s menu and swipe, Shift+E)', () => {
  test('held for a computer that is away: the row stays gone, and the toast says what it waits for, with Undo', async () => {
    const w = single({ thread: null });
    const held = new InboxHeldError({} as never, { name: 'MacBook', state: 'offline' } as never);
    await withResolve(async () => Promise.reject(held), async () => {
      expect(await w.archive('w2', 'w2', true)).toBe(true);
      await flush();
      expect(order(w.s.ref.current)).toEqual(['waiting:w1,w3', 'quiet:q1']);
      expect(w.errors).toEqual([]);
      expect(w.toasts[0]!.detail).toEndWith('when MacBook is back');
      w.toasts[0]!.onUndo!();
      await flush();
      expect(order(w.s.ref.current)).toEqual(order(list()));
    });
  });

  test('an agent wrote there just before it landed: the row is back, the thread stays open, and the toast is no "Archived"', async () => {
    const w = single({ thread: 'w2' });
    const fetched = globalThis.fetch;
    globalThis.fetch = (async () => Response.json({ thread: {}, skipped: 'thread_moved_on' })) as unknown as typeof fetch;
    try {
      expect(await w.archive('w2', 'w2', true)).toBe(false);
      await flush();
    } finally {
      globalThis.fetch = fetched;
    }
    expect(order(w.s.ref.current)).toEqual(order(list()));
    expect(w.toasts).toEqual([]);
    expect(w.errors).toMatchObject([{ code: 'thread_moved_on' }]);
  });

  test('the row is gone before the write answers; the open thread closes once it lands; Undo brings the row back and opens nothing', async () => {
    const w = single({ thread: 'w2' });
    let land!: () => void;
    const calls: string[] = [];
    await withResolve(
      (id, on) => {
        calls.push(`${on ? 'archive' : 'unarchive'} ${id}`);
        return on ? new Promise<void>((done) => (land = done)) : Promise.resolve();
      },
      async () => {
        const going = w.archive('w2', 'w2', true);
        expect(order(w.s.ref.current)).toEqual(['waiting:w1,w3', 'quiet:q1']);
        expect(w.s.closes()).toBe(0);
        land();
        expect(await going).toBe(true);
        expect(w.s.closes()).toBe(1);
        expect(w.toasts.map((t) => t.lead)).toEqual(['Archived']);
        // It closed, so the toast says which it was.
        expect(w.toasts[0]!.name).toBe('Subject w2');
        w.toasts[0]!.onUndo!();
        await flush();
        expect(calls).toEqual(['archive w2', 'unarchive w2']);
        expect(order(w.s.ref.current)).toEqual(order(list()));
        // One move: the row was back in its slot before the Unarchive's list read, which would otherwise draw it at
        // its sorted place first (w2 is older than w3) and only then move it.
        expect(w.atRead.at(-1)).toEqual(order(list()));
        // Nothing reopened: the route still names no thread.
        expect(w.s.routeRef.current.thread).toBeNull();
        expect(w.said).toEqual(['Unarchived.']);
        expect(w.dismissed).toEqual([w.toasts[0]!.about]);
      },
    );
  });

  test('from a row with another thread open: that thread stays open, and the toast names the archived one', async () => {
    const w = single({ thread: 'w1' });
    await withResolve(async () => ({}), async () => {
      await w.archive('w3', 'w3', true);
      expect(order(w.s.ref.current)).toEqual(['waiting:w1,w2', 'quiet:q1']);
      expect(w.s.closes()).toBe(0);
      expect(w.toasts[0]!.name).toBe('Subject w3');
    });
  });

  test('a refused write: the row comes back where it was, the thread stays open, and the error shows', async () => {
    const w = single({ thread: 'w2' });
    await withResolve(async () => Promise.reject(new Error('no')), async () => {
      expect(await w.archive('w2', 'w2', true)).toBe(false);
      expect(order(w.s.ref.current)).toEqual(order(list()));
      expect(w.s.closes()).toBe(0);
      expect(w.errors).toHaveLength(1);
      expect(w.toasts).toHaveLength(0);
    });
  });
});

describe('Archive on the picks (and a band’s Archive all, a drop on the Archive edge)', () => {
  test('the picked rows leave at once; a refused one comes back at its place; the open one closes; Undo puts the rest back', async () => {
    const s = screen(list(), { thread: 'w3' });
    const toasts: { onUndo?: () => void }[] = [];
    const atRead: string[][] = [];
    const host = {
      rowOf: () => undefined,
      rowWrites: { draw: () => ({ failed: () => {}, done: () => {} }) },
      setShown: s.setShown,
      shownRef: s.ref,
      latestRef: { current: null },
      routeRef: s.routeRef,
      listCovered: () => false,
      armSlide: () => {},
      afterWrite: async () => void atRead.push(order(s.ref.current)),
      showToast: (toast: { onUndo?: () => void }) => void toasts.push(toast),
      dismissAbout: () => {},
      say: () => {},
      warnSetAside: async () => true,
      restoreSnooze: async () => {},
      sortPriority: () => {},
      leave: s.leave,
      closeThread: () => {},
      openThread: () => {},
    } as unknown as BulkHost;
    await withResolve(
      async (id, on) => {
        if (id === 'w2' && on) throw new Error('That thread is gone.');
        return {};
      },
      async () => {
        const rows = list()[0]!.threads;
        const going = bulkWrites(host).archive(rows);
        expect(order(s.ref.current)).toEqual(['waiting:', 'quiet:q1']);
        await going;
        expect(order(s.ref.current)).toEqual(['waiting:w2', 'quiet:q1']);
        expect(s.closes()).toBe(1);
        toasts[0]!.onUndo!();
        await flush();
        expect(order(s.ref.current)).toEqual(order(list()));
        // One move: every row was back in its slot before the Undo's list read.
        expect(atRead.at(-1)).toEqual(order(list()));
      },
    );
  });
});
