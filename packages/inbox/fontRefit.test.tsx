/**
 * A font pick (Settings → General → Appearance → Font; inboxFont.ts) measures the window's fitted layouts again, at
 * once and once more after the new font has applied, as a text size change does. They key their fit on
 * `useInboxTypeKey()`: the list's counts column beside the pins (InboxList.tsx), a phone thread's header
 * (Thread.tsx), and the other headers and rows that fit words the same way.
 *
 * The failure this catches: a fit keyed on the text size alone, so after a font pick the column and the header keep
 * widths measured in the old font until a reload; and a re-measure only on the pick's own render, which can still
 * read the old font. Also that nothing is measured again while the font stays at Theme Default.
 *
 * happy-dom has no layout: boxes are stubbed, and what is checked is whether each fit read its boxes again.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server: fetch is stubbed.
 */
import { afterEach, expect, spyOn, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxListRow, InboxListSection, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import { PHONE_QUERY } from './phone';

const hasDom = typeof document !== 'undefined';
const { InboxList } = (hasDom ? await import('./components/InboxList') : {}) as typeof import('./components/InboxList');
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const font = (hasDom ? await import('./inboxFont') : {}) as typeof import('./inboxFont');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-10-20T09:00:00.000Z' };
const AGENT: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };

function listRow(n: number, open: number, actions: number): InboxListRow {
  return {
    thread_id: `msg_${n}`,
    project_id: PROJECT.id,
    subject: `Thread ${n}`,
    author: AGENT,
    created_at: '2026-10-10T10:00:00.000Z',
    last_at: '2026-10-10T10:00:00.000Z',
    last_author: 'agent',
    message_count: 1,
    resolved_at: null,
    questions: { open, picked: 0, stopped: false, holds_up: [], prompt: null, actions },
    waiting_on_person: open > 0,
    project: { id: PROJECT.id, name: PROJECT.name },
    thread_name: null,
    section: 'waiting',
    unread: false,
    answered_not_sent: false,
    waiting_since: null,
    unseen: 0,
    sent: null,
    guide: false,
  } as InboxListRow;
}

const SECTIONS: InboxListSection[] = [{ id: 'waiting', label: 'Waiting on you', threads: [listRow(0, 24, 12), listRow(1, 2, 1)] }];

const THREAD: InboxThread = {
  thread_id: 'msg_H1',
  project: PROJECT,
  subject: 'harbor: fix the deploy',
  thread_name: null,
  resolved_at: null,
  messages: [
    {
      id: 'msg_H1',
      project_id: PROJECT.id,
      thread_id: 'msg_H1',
      reply_to: null,
      author: AGENT,
      subject: 'harbor: fix the deploy',
      subject_question: null,
      body: 'The deploy is fixed.',
      created_at: '2026-10-20T18:10:00.000Z',
      resolved_at: null,
      idempotency_key: null,
    },
  ],
};

const OPENED = { section: 'quiet', unseen: 0, answered_not_sent: false, resolved_at: null, read_at: null, agent_after_archive: false, unread: false, sent: null, snoozed: null } as unknown as InboxListRow;

let root: Root | null = null;
let host: HTMLElement | null = null;
const restore: (() => void)[] = [];
/** Boxes read since the last clear, by what they belong to. */
let cellReads = 0;
let headReads = 0;

function rect(left: number, width: number): DOMRect {
  return { left, right: left + width, width, x: left, y: 0, top: 0, bottom: 20, height: 20, toJSON: () => ({}) } as DOMRect;
}

/** The boxes: a counts cell 84px at the right, its parts 40px each, a phone header 390px and its parts; nothing else
 * has one (so the list keeps its wide rows, as in fitCountsColumn.test.tsx). */
function stubBoxes(): void {
  const boxes = spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.closest('.ib-cq')) cellReads++;
    if (this.parentElement?.classList.contains('ib-phead')) headReads++;
    if (this.classList.contains('ib-cq')) return rect(916, 84);
    if (this.parentElement?.classList.contains('ib-cq')) return rect(900, 40);
    if (this.classList.contains('ib-phead')) return rect(0, 390);
    if (this.parentElement?.classList.contains('ib-phead')) return rect(0, 30);
    return rect(0, 0);
  });
  const rects = spyOn(Element.prototype, 'getClientRects').mockImplementation(() => [rect(0, 1)] as unknown as DOMRectList);
  restore.push(() => {
    boxes.mockRestore();
    rects.mockRestore();
  });
}

function stubFetch(): void {
  const saved = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({})) as unknown as typeof fetch;
  restore.push(() => {
    globalThis.fetch = saved;
  });
}

function phoneQuery(): void {
  const saved = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: query === PHONE_QUERY,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  restore.push(() => {
    window.matchMedia = saved;
  });
}

/** Lets a frame and the fonts' ready go by. */
async function frames(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
}

function mount(): Root {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  return root;
}

afterEach(async () => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  act(() => font.resetInboxFontForTests());
  await frames();
  for (const undo of restore.splice(0).reverse()) undo();
  cellReads = 0;
  headReads = 0;
});

const drawList = () =>
  act(() => {
    root!.render(
      <SidebarProvider>
        <div className="pn-inbox">
          <InboxList title="Inbox" path={null} sections={SECTIONS} filtered={false} narrow={false} selectedThreadId={null} notice={null} onShowNew={() => {}} onOpen={() => {}} pinned={new Set(['msg_0'])} />
        </div>
      </SidebarProvider>,
    );
  });

test.skipIf(!hasDom)('a font pick fits the counts column beside the pins again, at once and once the font has applied', async () => {
  stubFetch();
  stubBoxes();
  mount();
  drawList();
  await frames();
  expect(cellReads).toBeGreaterThan(0);

  // At Theme Default nothing measures it again: not a new render, not time passing.
  cellReads = 0;
  drawList();
  await frames();
  expect(cellReads).toBe(0);

  // Settings → Font → Monospace: on the pick's render, with no new list read.
  act(() => void font.chooseFont('monospace'));
  expect(cellReads).toBeGreaterThan(0);
  // And again once the font has applied, the first measure may have read the old one.
  cellReads = 0;
  await frames();
  expect(cellReads).toBeGreaterThan(0);

  // Then it rests.
  cellReads = 0;
  drawList();
  await frames();
  expect(cellReads).toBe(0);
});

test.skipIf(!hasDom)("a font pick fits a phone thread's header again, at once and once the font has applied", async () => {
  stubFetch();
  stubBoxes();
  phoneQuery();
  mount();
  const draw = () =>
    act(() => {
      root!.render(
        <ThreadPane
          thread={THREAD}
          sent={null}
          onQuestions={() => {}}
          onChanged={async () => {}}
          onClose={() => {}}
          file={null}
          onOpenFile={() => {}}
          onOpenGuide={() => {}}
          row={OPENED}
          drawn="quiet"
          onMarkRead={() => {}}
          onMarkUnread={() => {}}
          onSnooze={() => {}}
          onUnsnooze={() => {}}
          onPin={async () => {}}
          onArtifacts={() => {}}
          onFull={() => {}}
          phone
        />,
      );
    });
  draw();
  await frames();
  expect(host!.querySelector('.ib-phead')).not.toBeNull();
  expect(headReads).toBeGreaterThan(0);

  // At Theme Default a render that changes nothing the header draws measures nothing.
  headReads = 0;
  draw();
  await frames();
  expect(headReads).toBe(0);

  act(() => void font.chooseFont('monospace'));
  expect(headReads).toBeGreaterThan(0);
  headReads = 0;
  await frames();
  expect(headReads).toBeGreaterThan(0);

  headReads = 0;
  draw();
  await frames();
  expect(headReads).toBe(0);
});
