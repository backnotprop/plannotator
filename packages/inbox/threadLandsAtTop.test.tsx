/**
 * A landing on a message (a link to it, a search result, a decision card's "N files in this message") brings the
 * message into the thread's view. Centred, a message taller than the view (fifty pictures) showed only the middle of
 * its pictures: who sent it and what it asks were off screen. It lands at its top; a short message stays centred.
 * The thread pane alone, its layout sizes stood in for (happy-dom lays nothing out); no server.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-11-29T10:00:00.000Z' };
const ASKED = 'msg_01M4XXVG0ZCPSD10B1KPG7A6BA';
const REPLY = 'msg_01M4XXVG0ZCPSD10B1KPG7A6BB';
const VIEW = 760;

function thread(): InboxThread {
  const asked: InboxMessageWire = {
    id: ASKED,
    project_id: PROJECT.id,
    thread_id: ASKED,
    reply_to: null,
    author: { kind: 'agent', host: 'claude-code', name: 'Claude Code', session: 'ses_harbor' },
    subject: 'Which screens ship?',
    subject_question: null,
    body: 'Which of these screens ship this week?',
    created_at: '2026-11-29T17:00:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    wakes: true,
  };
  const later: InboxMessageWire = { ...asked, id: REPLY, reply_to: ASKED, subject: null, body: 'One more note.', created_at: '2026-11-29T17:05:00.000Z' };
  return { thread_id: ASKED, project: PROJECT, subject: asked.subject, thread_name: null, resolved_at: null, messages: [asked, later] };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedScroll: typeof Element.prototype.scrollIntoView;
let savedRect: typeof Element.prototype.getBoundingClientRect;
/** Every scrollIntoView: the element and how it was asked to align. */
let scrolled: { el: Element; block: ScrollLogicalPosition | undefined }[] = [];
/** The asking message's height in the stood-in layout. */
let messageHeight = 0;

beforeEach(() => {
  if (!hasDom) return;
  scrolled = [];
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
  savedScroll = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element, how?: boolean | ScrollIntoViewOptions) {
    scrolled.push({ el: this, block: typeof how === 'object' ? how.block : undefined });
  };
  savedRect = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const height = this.getAttribute('data-message-article') === ASKED ? messageHeight : this.classList.contains('ib-pbody') ? VIEW : 0;
    return { x: 0, y: 0, top: 0, left: 0, right: 800, bottom: height, width: 800, height, toJSON: () => ({}) } as DOMRect;
  };
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  Element.prototype.scrollIntoView = savedScroll;
  Element.prototype.getBoundingClientRect = savedRect;
});

/** The thread opened on its asking message (`msg=`, no question). */
async function land() {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
  });
  act(() => {
    root!.render(
      <div className="pn-inbox">
        <ThreadPane thread={thread()} sent={{ at: '2026-11-29T17:05:00.000Z', checked_at: null }} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} landing={{ messageId: ASKED, terms: [], questionKey: null }} onLanded={() => {}} />
      </div>,
    );
  });
  for (let i = 0; i < 8 && !scrolled.some((s) => s.el.getAttribute('data-message-article') === ASKED); i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
  const article = host.querySelector(`[data-message-article="${ASKED}"]`);
  expect(article).not.toBeNull();
  return { article: article!, landings: scrolled.filter((s) => s.el === article) };
}

test.skipIf(!hasDom)('a message taller than the view lands with its top in view', async () => {
  messageHeight = 5400;
  const { article, landings } = await land();
  expect(landings.map((s) => s.block)).toEqual(['start']);
  expectFocusOn(article, 'the landed message');
});

test.skipIf(!hasDom)('a message shorter than the view still lands centred', async () => {
  messageHeight = 300;
  const { article, landings } = await land();
  expect(landings.map((s) => s.block)).toEqual(['center']);
  expectFocusOn(article, 'the landed message');
});
