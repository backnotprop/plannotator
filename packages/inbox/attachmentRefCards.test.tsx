/**
 * Issue and PR hover cards in an open Markdown attachment (issue 4549), as in a message body: resting on a ref opens
 * its card, and with the Inbox's click to pin a plain click pins the card instead of going to GitHub; Escape closes it.
 *
 * What regresses: a ref in a Markdown file that shows nothing on hover (the pane never mounted the cards, or mounted
 * them before its scroller existed); a click that navigates away instead of pinning; the cards lost when another
 * Markdown file opens in the same pane; a plain-text file that starts drawing cards.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ForgeRefCardResult } from '@plannotator/core/forge-ref-card';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import { REF_CARD_DELAY_MS } from '@plannotator/ui/components/RefHoverCard';
import { setRefCardTransport } from '@plannotator/ui/utils/refCard';
import { REF_CARD_PROSE_ATTR, setRefCardClick } from '@plannotator/ui/utils/refCardClick';

const hasDom = typeof document !== 'undefined';
// The pane pulls in the Viewer, which reads `window` at module-eval time.
const { AttachmentPane } = (hasDom ? await import('./components/AttachmentPane') : {}) as typeof import('./components/AttachmentPane');

const PR = 'https://github.com/harbor/fern-api/pull/12';
const ISSUE = 'https://github.com/harbor/fern-api/issues/7';

function answer(kind: 'pull' | 'issue', number: number, title: string): ForgeRefCardResult {
  return {
    ok: true,
    fetchedAt: 0,
    data: {
      platform: 'github',
      kind,
      repo: 'harbor/fern-api',
      number,
      url: `https://github.com/harbor/fern-api/${kind === 'pull' ? 'pull' : 'issues'}/${number}`,
      title,
      state: 'open',
      author: null,
      createdAt: '2026-11-01T00:00:00Z',
      updatedAt: '2026-11-02T00:00:00Z',
      closedAt: null,
      labels: [],
      assignees: [],
      comments: 0,
      body: '',
      bodyCut: false,
      lastComment: null,
      linked: [],
    },
  } as ForgeRefCardResult;
}

function file(id: string, name: string, kind: string): InboxAttachmentState {
  return {
    id,
    name,
    path: `/work/harbor/${name}`,
    named_path: null,
    kind: kind as InboxAttachmentState['kind'],
    sent_sha256: 'a'.repeat(64),
    size: 1000,
    sent_at: '2026-11-26T10:00:00.000Z',
    sent_mtime: '2026-11-26T10:00:00.000Z',
    message_id: 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ',
    current: { sha256: 'a'.repeat(64), size: 1000, mtime: '2026-11-26T10:00:00.000Z' },
    changed_since_sent: false,
    unavailable: null,
  };
}

const notes = file('att_01K7AAAAAAAAAAAAAAAAAAAAAA', 'release-notes.md', 'markdown');
const plan = file('att_01K7BBBBBBBBBBBBBBBBBBBBBB', 'plan.md', 'markdown');
const log = file('att_01K7CCCCCCCCCCCCCCCCCCCCCC', 'build.txt', 'text');
const TEXT = `# Release notes\n\nThe retry fix is ${PR}, and it closes harbor/fern-api#7.\n`;

let root: Root | null = null;
let host: HTMLElement | null = null;
let asked: string[] = [];
/** Clicks on a link that reached the window un-prevented: the link would have navigated. Each is prevented here. */
let followed: string[] = [];
const realFetch = globalThis.fetch;
const onWindowClick = (e: Event) => {
  const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
  if (a && !e.defaultPrevented) followed.push(a.href);
  e.preventDefault();
};

beforeEach(() => {
  if (!hasDom) return;
  asked = [];
  followed = [];
  setRefCardTransport(async (href) => {
    asked.push(href);
    if (href === PR) return answer('pull', 12, 'Retry the upload on a dropped socket');
    if (href === ISSUE) return answer('issue', 7, 'Uploads fail on a slow network');
    return null;
  });
  // The Inbox turns click to pin on (configureUI `refCardClick`).
  setRefCardClick(true);
  window.addEventListener('click', onWindowClick);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const att = [notes, plan, log].find((a) => String(input).includes(a.id)) ?? notes;
    return new Response(JSON.stringify({ attachment: att, version: 'current', text: TEXT, html: null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  window.removeEventListener('click', onWindowClick);
  setRefCardTransport(null);
  setRefCardClick(false);
  globalThis.fetch = realFetch;
});

const noop = () => {};
function pane(attachment: InboxAttachmentState) {
  return (
    <AttachmentPane
      attachment={attachment}
      attachments={[notes, plan, log]}
      records={[]}
      agent="Claude Code"
      projectName="harbor"
      projectRoot="/work/harbor"
      // The thread's GitHub repo: a written `owner/repo#7` links to it.
      repo={{ display: 'harbor/fern-api', host: 'github.com' }}
      version="current"
      onVersion={noop}
      full={false}
      onToggleFull={noop}
      focusId={null}
      readOnly={false}
      onSaved={noop}
      onRemoved={noop}
      onOpenAt={noop}
      onClose={noop}
      strip={{ picks: 0, annotations: 0, onWriteReply: noop }}
    />
  );
}

/** The file's words drawn: the scroller holds its heading. */
async function shown(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 200 && !host!.querySelector('.ib-docscroll h1, [data-attachment-pane] pre, [data-code-view]'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  });
}

async function openPane(attachment: InboxAttachmentState) {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(pane(attachment));
  });
  await shown();
}

const settle = (ms = 0) => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, ms));
});
const ref = (href: string) => host!.querySelector<HTMLAnchorElement>(`.ib-docscroll a[href="${href}"]`);
const card = () => document.querySelector<HTMLElement>('[data-ref-card]');
async function rest(a: Element) {
  await act(async () => {
    a.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
  });
  await settle(REF_CARD_DELAY_MS + 100);
}
async function click(a: Element) {
  await act(async () => {
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
  });
  await settle();
}

test.skipIf(!hasDom)('resting on a PR link in a Markdown attachment opens its card', async () => {
  await openPane(notes);
  const a = ref(PR);
  expect(a?.hasAttribute(REF_CARD_PROSE_ATTR)).toBe(true);
  await rest(a!);
  expect(asked).toContain(PR);
  expect(card()?.querySelector('[data-ref-card-title]')?.textContent).toContain('Retry the upload on a dropped socket');
  expect(card()?.hasAttribute('data-ref-card-pinned')).toBe(false);
});

test.skipIf(!hasDom)('a click on an issue ref pins its card instead of going to GitHub; Escape closes it', async () => {
  await openPane(notes);
  const a = ref(ISSUE);
  expect(a).not.toBeNull();
  await click(a!);
  expect(followed).toEqual([]);
  expect(card()?.hasAttribute('data-ref-card-pinned')).toBe(true);
  expect(card()?.querySelector('[data-ref-card-title]')?.textContent).toContain('Uploads fail on a slow network');
  await act(async () => {
    a!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
  });
  expect(card()).toBeNull();
});

test.skipIf(!hasDom)('another Markdown file opened in the same pane keeps its cards', async () => {
  await openPane(notes);
  await act(async () => root!.render(pane(plan)));
  await settle(50);
  await shown();
  await rest(ref(PR)!);
  expect(card()?.querySelector('[data-ref-card-title]')?.textContent).toContain('Retry the upload on a dropped socket');
});

test.skipIf(!hasDom)("a pinned or open card goes when another Markdown file replaces the one under it", async () => {
  await openPane(notes);
  await click(ref(ISSUE)!);
  expect(card()?.hasAttribute('data-ref-card-pinned')).toBe(true);
  await act(async () => root!.render(pane(plan)));
  await settle(50);
  await shown();
  expect(card()).toBeNull();
  await rest(ref(PR)!);
  expect(card()).not.toBeNull();
  await act(async () => root!.render(pane(notes)));
  await settle(50);
  await shown();
  expect(card()).toBeNull();
});

test.skipIf(!hasDom)('a plain-text file draws no cards', async () => {
  await openPane(log);
  const a = host!.querySelector<HTMLAnchorElement>(`[data-attachment-pane] a[href="${PR}"]`);
  expect(a).not.toBeNull();
  await rest(a!);
  await click(a!);
  expect(card()).toBeNull();
  expect(asked).toEqual([]);
  expect(followed).toEqual([PR]);
});
