/**
 * A font pick (Settings → General → Appearance → Font; inboxFont.ts) measures the window's fitted layouts again, at
 * once and once more after the new font has applied, as a text size change does. They key their fit on
 * `useInboxTypeKey()`: a phone thread's header (Thread.tsx), and the others that fit words the same way.
 *
 * The failure this catches: a fit keyed on the text size alone, so after a font pick the header keeps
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
import type { InboxAuthor, InboxListRow, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import { PHONE_QUERY } from './phone';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const font = (hasDom ? await import('./inboxFont') : {}) as typeof import('./inboxFont');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-10-20T09:00:00.000Z' };
const AGENT: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };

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
/** Header boxes read since the last clear. */
let headReads = 0;

function rect(left: number, width: number): DOMRect {
  return { left, right: left + width, width, x: left, y: 0, top: 0, bottom: 20, height: 20, toJSON: () => ({}) } as DOMRect;
}

/** The boxes: a phone header 390px and its parts; nothing else has one. */
function stubBoxes(): void {
  const boxes = spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.parentElement?.classList.contains('ib-phead')) headReads++;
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
  headReads = 0;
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
