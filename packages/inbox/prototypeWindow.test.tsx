/**
 * A question's prototypes on the card and in the window (approval
 * "inbox-question-tradeoffs"):
 * - the card: "Try prototypes" ("Try prototype" for one page) hangs from the
 *   options' tray; picture tiles keep only their zoom (no ▷ on a tile: the tab is the one way in); the
 *   option lines leave the meaning line, and Pros and Cons sit in a closed
 *   "Trade-offs" table with no Recommended tag;
 * - the window: it opens on the recommended option's page, ‹ › skip options
 *   with no page, and Pick picks (the card stays unsent) then closes after
 *   a beat.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 * The window's app pages ask the API, answered here as a stopped app (the
 * plain line); the bar is what is checked.
 */
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxInlineImage, InboxMessageWire } from '@plannotator/core/inbox-types';
import { resetImageSrcResolver, setImageSrcResolver } from '@plannotator/ui/components/ImageThumbnail';
import { inboxImageSrcResolver } from './images';

const hasDom = typeof document !== 'undefined';
const { MessageBody } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const { PrototypeWindow, PICK_CLOSE_MS, openingOption, followPrototypeLink, optionForLink } = (hasDom ? await import('./components/PrototypeWindow') : {}) as typeof import('./components/PrototypeWindow');

let root: Root | null = null;
let host: HTMLElement | null = null;

// The tiles' pictures load from a loopback server (a 1x1 GIF for every path), so happy-dom draws them as tiles.
const GIF = Uint8Array.from(atob('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=='), (c) => c.charCodeAt(0));
let images: ReturnType<typeof Bun.serve> | null = null;
let savedUrl = '';
beforeAll(() => {
  if (!hasDom) return;
  images = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(GIF, { headers: { 'Content-Type': 'image/gif' } }) });
  savedUrl = window.location.href;
  (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(`http://127.0.0.1:${images.port}/`);
});
afterAll(() => {
  if (!hasDom) return;
  if (savedUrl) (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(savedUrl);
  images?.stop(true);
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  resetImageSrcResolver();
});

async function mount(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(node);
  });
}

const ID = 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ';
const app = (n: string) => ({ kind: 'app' as const, siteId: `liv_000000000000000${n}`, url: `http://localhost:4000/checkout?v=${n}` });

function picture(id: string, ref: string): InboxInlineImage {
  return { id, ref, path: `/work/shop/${ref}`, named_path: null, name: ref.split('/').pop()!, kind: 'image', sent_sha256: 'a'.repeat(64), size: 10, sent_at: '', sent_mtime: '', media_type: 'image/png' };
}

test.skipIf(!hasDom)("the card: the tab under the tray, no ▷ on a picture tile, and a closed Trade-offs table without the Recommended tag", async () => {
  const body = [
    ':::question',
    'Which checkout ships?',
    '- [ ] A · Classic — ![A](shots/a.png) today\'s layout',
    '    Pros: known',
    '    Cons: Pay below the fold',
    '    Prototype: http://localhost:4000/checkout?v=a',
    '- [ ] B · Total first — ![B](shots/b.png) the amount first',
    '    Pros: amount seen first',
    '    Prototype: http://localhost:4000/checkout?v=b',
    'Why: it tested better.',
    'Recommended: B · Total first',
    ':::',
  ].join('\n');
  const message = {
    id: ID,
    project_id: 'prj_01K7PPPPPPPPPPPPPPPPPPPPPP',
    thread_id: ID,
    reply_to: null,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude' },
    subject: 'Checkout',
    body,
    created_at: '2026-11-09T10:00:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    inline_images: [picture('att_01K7AAAAAAAAAAAAAAAAAAAAAA', 'shots/a.png'), picture('att_01K7BBBBBBBBBBBBBBBBBBBBBB', 'shots/b.png')],
    live_sites: [app('a'), app('b')].map((s) => ({ id: s.siteId, url: s.url, opened_by: 'agent', opened_at: '2026-11-09T10:00:00.000Z' })),
    questions: [],
  } as unknown as InboxMessageWire;
  const tried: string[] = [];
  setImageSrcResolver(inboxImageSrcResolver);
  await mount(
    <MessageBody
      message={message}
      projectRoot="/work/shop"
      onOpenAttachment={() => {}}
      onOpenInlineImage={() => {}}
      onOpenOptionSet={() => {}}
      onTryPrototype={(key) => tried.push(key)}
      readOnly={false}
      answers={new Map()}
      onPick={() => {}}
      footerFor={() => null}
    />,
  );
  const tiles = Array.from(host!.querySelectorAll<HTMLElement>('[data-question-tile]'));
  expect(tiles).toHaveLength(2);
  for (const tile of tiles) {
    // Only the zoom and Open in viewer: no play, no Try, nothing about a prototype on the tile.
    const buttons = Array.from(tile.querySelectorAll('button'));
    expect(buttons.map((b) => (b.hasAttribute('data-question-zoom') ? 'zoom' : b.hasAttribute('data-question-view') ? 'view' : 'other'))).toEqual(['zoom', 'view']);
    expect(tile.textContent).not.toMatch(/prototype|Prototype:|Pros:|Cons:/);
  }
  const tab = host!.querySelector<HTMLButtonElement>('[data-question-tray-host] > .ib-qtab-row > button[data-try-prototype]')!;
  // Two options' pages: plural.
  expect(tab.textContent).toBe('Try prototypes');
  expect(tab.closest('[data-question-tile]')).toBeNull();
  await act(async () => tab.click());
  expect(tried).toHaveLength(1);

  const toggle = host!.querySelector<HTMLButtonElement>('[data-question-tradeoffs-toggle]')!;
  const table = host!.querySelector<HTMLElement>('[data-question-tradeoffs]')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(table.hidden).toBe(true);
  // It sits under Why.
  const why = host!.querySelector('[data-question-part="why"]')!;
  expect(why.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await act(async () => toggle.click());
  expect(table.hidden).toBe(false);
  const rows = Array.from(table.querySelectorAll('[data-question-tradeoffs-row]')).map((r) => r.textContent);
  expect(rows).toEqual(['A · ClassicProsknownConsPay below the fold', 'B · Total firstProsamount seen firstCons-']);
  expect(table.textContent).not.toContain('Recommended');
});

test.skipIf(!hasDom)('the window opens on the recommended page; ‹ › skip an option with none; Pick picks, leaves it unsent and closes after a beat', async () => {
  const options = [
    { label: 'A · Classic', letter: 'A', lettered: true, recommended: false, page: app('a') },
    { label: 'B · Total first', letter: 'B', lettered: true, recommended: false, page: null },
    { label: 'C · Statement', letter: 'C', lettered: true, recommended: true, page: app('c') },
  ];
  const picks: string[] = [];
  let closed = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: 'Nothing answers.', code: 'live_not_answering' }), { status: 422, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;
  try {
    await mount(
      <PrototypeWindow
        threadId={ID}
        options={options}
        start={openingOption(options)}
        shared={false}
        picked={[]}
        readOnly={false}
        records={[]}
        attachments={[]}
        onSaved={() => {}}
        onPick={(label) => picks.push(label)}
        onClose={() => (closed += 1)}
      />,
    );
    const caption = () => host!.querySelector('[data-prototype-caption]')!.getAttribute('data-prototype-caption');
    const step = (dir: 'prev' | 'next') => host!.querySelector<HTMLButtonElement>(`[data-prototype-step="${dir}"]`)!;
    expect(caption()).toBe('C');
    expect(step('next').getAttribute('aria-disabled')).toBe('true');
    await act(async () => step('prev').click());
    // B has no page: one step back is A.
    expect(caption()).toBe('A');
    expect(step('prev').getAttribute('aria-disabled')).toBe('true');
    await act(async () => step('prev').click());
    expect(caption()).toBe('A');
    await act(async () => step('next').click());
    expect(caption()).toBe('C');

    const pick = host!.querySelector<HTMLButtonElement>('[data-prototype-pick]')!;
    await act(async () => pick.click());
    await act(async () => pick.click());
    expect(picks).toEqual(['C · Statement']);
    expect(pick.textContent).toContain('Picked');
    await act(async () => Bun.sleep(PICK_CLOSE_MS / 3));
    expect(closed).toBe(0);
    await act(async () => Bun.sleep(PICK_CLOSE_MS));
    expect(closed).toBe(1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// A link in a prototype's page works as in a tab (the owner, 2026-11-11: "I should be able to click and navigate").
// Before, the window's page handed every link to no one: its own switcher (`?variant=2`), a link to another
// option's page and a link to another site all did nothing.
test.if(hasDom)('a link in a prototype: the page itself with a query reloads it, or steps to the option at that query; another option steps; another site opens a tab', () => {
  const dir = '/work/roster/proto';
  const file = (id: string, name: string) => ({ id, path: `${dir}/${name}`, named_path: null, name, kind: 'html' }) as unknown as import('@plannotator/core/inbox-types').InboxAttachmentState;
  const files = [file('a1', '1-names.html'), file('a3', '3-unfold.html')];
  const reloads: Array<[string, string | undefined]> = [];
  const frame = { reload: (search: string, hash?: string) => (reloads.push([search, hash]), true) };
  const opened: string[] = [];
  const steps: string[] = [];
  // The window's options: 3-unfold.html at ?variant=4 is an option of its own; nothing else of it is.
  const onOpenPage = (id: string, start: string) => {
    const option = (id === 'a1' && start === '') || (id === 'a3' && start === '?variant=4#top');
    if (option) steps.push(`${id}${start}`);
    return option;
  };
  const realOpen = window.open;
  window.open = ((url: string) => (opened.push(url), null)) as typeof window.open;
  try {
    const follow = (href: string) => followPrototypeLink(href, frame, { attachment: files[1]!, html: '<p>page</p>', attachments: files }, onOpenPage);
    follow('?variant=2&n=3');
    follow('3-unfold.html?variant=4#top');
    follow('1-names.html');
    follow('https://example.com/docs');
    // Not attached and not an option: the window shows no other file, so nothing moves.
    follow('2-faces.html');
    follow('../../etc/passwd');
    expect(reloads).toEqual([['?variant=2&n=3', '']]);
    expect(steps).toEqual(['a3?variant=4#top', 'a1']);
    expect(opened).toEqual(['https://example.com/docs']);
  } finally {
    window.open = realOpen;
  }
});

// Two options showing one file at different queries (`Prototype: mock.html?variant=1`, `…?variant=2`): a link
// steps to the option at exactly that query; with no option there, the page itself reloads in place (undefined).
test.if(hasDom)('optionForLink: the option at that file and query, else the first option of another file', () => {
  const page = (attachmentId: string, start: string) => ({ kind: 'file' as const, attachmentId, name: 'mock.html', start });
  const option = (letter: string, p: ReturnType<typeof page> | null) => ({ label: letter, letter, lettered: false, recommended: false, page: p });
  const options = [option('A', page('m', '?variant=1')), option('B', page('m', '?variant=2')), option('C', null), option('D', page('o', ''))];
  const steps = [0, 1, 3];
  expect(optionForLink(options, steps, 'm', '?variant=2', 0)).toBe(1);
  expect(optionForLink(options, steps, 'm', '?variant=1', 1)).toBe(0);
  // A query no option has: the page itself reloads with it.
  expect(optionForLink(options, steps, 'm', '?variant=3', 0)).toBeUndefined();
  // The page itself by name with nothing after it: stay (a fresh load in place).
  expect(optionForLink(options, steps, 'm', '', 0)).toBeUndefined();
  // Another file by name: its first option.
  expect(optionForLink(options, steps, 'o', '', 0)).toBe(3);
  expect(optionForLink(options, steps, 'm', '', 3)).toBe(0);
});

test.skipIf(!hasDom)("a public page: framed through the Inbox's wrapper with open in a new tab, a whole-page Comment saved on the site, and one line when it refuses frames", async () => {
  const { prototypePageOf } = await import('./prototypes');
  const live_sites = [
    { id: 'liv_00000000000000aa', url: 'https://preview.example.com/a', web: true as const },
    { id: 'liv_00000000000000bb', url: 'https://preview.example.com/b', web: true as const, framed: false as const },
  ];
  const options = ['A', 'B'].map((letter) => ({
    label: letter,
    letter,
    lettered: false,
    recommended: false,
    page: prototypePageOf(`https://preview.example.com/${letter.toLowerCase()}`, { live_sites }, '/work'),
  }));
  const posted: { url: string; body: { annotation: { type: string; text: string } } }[] = [];
  const settings = (window as unknown as { happyDOM: { settings: { disableIframePageLoading: boolean } } }).happyDOM.settings;
  const loadedFrames = settings.disableIframePageLoading;
  settings.disableIframePageLoading = true;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    posted.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) });
    return new Response(JSON.stringify({ annotation: { id: 'x' } }), { headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
  try {
    await mount(
      <PrototypeWindow threadId={ID} options={options} start={0} shared={false} picked={[]} readOnly={false} records={[]} attachments={[]} onSaved={() => {}} onPick={() => {}} onClose={() => {}} />,
    );
    const frame = host!.querySelector<HTMLIFrameElement>('[data-prototype-web]')!;
    expect(frame.getAttribute('src')).toBe(`/api/inbox/threads/${ID}/live/liv_00000000000000aa/frame`);
    expect(host!.querySelector('[data-prototype-open]')!.getAttribute('href')).toBe('https://preview.example.com/a');
    expect(host!.querySelector('[data-prototype-annotate]')).toBeNull();

    await act(async () => host!.querySelector<HTMLButtonElement>('[data-prototype-comment]')!.click());
    const box = document.querySelector<HTMLTextAreaElement>('[data-comment-popover] textarea')!;
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value')!.set!;
    await act(async () => {
      setter.call(box, 'Pay should be bigger');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
    });
    expect(posted.map((p) => [p.url, p.body.annotation.type, p.body.annotation.text])).toEqual([
      [`/api/inbox/threads/${ID}/live/liv_00000000000000aa/annotations`, 'GLOBAL_COMMENT', 'Pay should be bigger'],
    ]);

    await act(async () => host!.querySelector<HTMLButtonElement>('[data-prototype-step="next"]')!.click());
    expect(host!.querySelector('[data-prototype-web]')).toBeNull();
    const line = host!.querySelector('[data-prototype-not-framed]')!;
    expect(line.textContent).toContain('preview.example.com');
    expect(line.querySelector('a')!.getAttribute('href')).toBe('https://preview.example.com/b');
  } finally {
    settings.disableIframePageLoading = loadedFrames;
    globalThis.fetch = realFetch;
  }
});
