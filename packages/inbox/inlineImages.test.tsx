/**
 * An image a message's text shows opens in the thread's one viewer
 * (approval "inbox-image-viewer", 2026-10-15): the message body as the thread
 * draws it (MessageBody over ui's Viewer). A captured image (`inline_images`)
 * is a button: a click, Enter or Space hands its record to the thread, which
 * opens it in the file viewer; markdown and raw HTML alike. An image with no
 * captured record yet (a later read of the thread captures it) is a button
 * too and opens in the plain lightbox, so a click always opens something. The
 * browser proof is tests/e2e/inbox-image-viewer.spec.ts.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxInlineImage, InboxMessageWire } from '@plannotator/core/inbox-types';
import { resetImageSrcResolver, setImageSrcResolver } from '@plannotator/ui/components/ImageThumbnail';
import { inboxImageSrcResolver, inlineImageRefFromSrc, fitMessageImageElement } from './images';
import { noteThreadMarks } from './data/artifactMarks';
import { forgetFilmSizesInMemory } from './parts/MessageBody/filmPlace';

const hasDom = typeof document !== 'undefined';
const { MessageBody } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

let root: Root | null = null;
let host: HTMLElement | null = null;

// happy-dom fires `error` for an <img> whose URL it cannot reach, and the body
// then draws a refused image as its alt text: a loopback server answers every
// image path with a 1x1 GIF, and the page's URL points at it. A test that
// wants a failure dispatches `error` itself.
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

const ID = 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ';

function image(id: string, ref: string): InboxInlineImage {
  return {
    id,
    ref,
    path: `/work/shop/${ref}`,
    named_path: null,
    name: ref.split('/').pop()!,
    kind: 'image',
    sent_sha256: 'a'.repeat(64),
    size: 10,
    sent_at: '2026-10-15T11:22:00.000Z',
    sent_mtime: '2026-10-15T11:20:00.000Z',
    media_type: 'image/png',
  };
}

const B = image('att_01K7BBBBBBBBBBBBBBBBBBBBBB', 'design/b.png');
const C = image('att_01K7CCCCCCCCCCCCCCCCCCCCCC', 'design/c.png');

function message(body: string, inline: InboxInlineImage[]): InboxMessageWire {
  return {
    id: ID,
    project_id: 'prj_01K7PPPPPPPPPPPPPPPPPPPPPP',
    thread_id: ID,
    reply_to: null,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude' },
    subject: 'Checkout',
    body,
    created_at: '2026-10-15T11:22:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    inline_images: inline,
    questions: [],
  } as unknown as InboxMessageWire;
}

async function render(body: string, inline: InboxInlineImage[], opened: InboxInlineImage[]) {
  setImageSrcResolver(inboxImageSrcResolver);
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
  });
  await redraw(body, inline, opened);
}

async function redraw(body: string, inline: InboxInlineImage[], opened: InboxInlineImage[]) {
  await act(async () => {
    root!.render(
      <MessageBody
        message={message(body, inline)}
        projectRoot="/work/shop"
        onOpenAttachment={() => {}}
        onOpenInlineImage={(img) => opened.push(img)}
        readOnly={false}
        answers={new Map()}
        onPick={() => {}}
        footerFor={() => null}
      />,
    );
  });
}

test('the src the body drew reads back to the ref as written, only for that message', () => {
  expect(inlineImageRefFromSrc(`/api/inbox/messages/${ID}/image?path=${encodeURIComponent('my shots/b.png')}`, ID)).toBe('my shots/b.png');
  expect(inlineImageRefFromSrc(`/api/inbox/messages/msg_other/image?path=b.png`, ID)).toBeNull();
  expect(inlineImageRefFromSrc('/api/inbox/attachments/att_x/image', ID)).toBeNull();
});

const lightbox = () => document.querySelector<HTMLElement>('[data-image-lightbox]');
/** The lightbox's ⋯, then Open in viewer (absent: the row is not there). */
const openInViewer = async () => {
  await act(async () => document.querySelector<HTMLButtonElement>('[data-lightbox-more] > button')!.click());
  return document.querySelector<HTMLButtonElement>('[data-lightbox-open-viewer]');
};
async function escape() {
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
}

test.skipIf(!hasDom)("a click, Enter or Space on a picture opens the lightbox over the message's pictures, markdown and raw HTML alike; Open in viewer opens a captured one's record", async () => {
  const opened: InboxInlineImage[] = [];
  const body = ['Two directions:', '', '![B](design/b.png)', '', '<p><img src="design/c.png" alt="C"></p>', '', '![gone](design/gone.png)'].join('\n');
  await render(body, [B, C], opened);
  const img = (alt: string) => host!.querySelector<HTMLImageElement>(`img[alt="${alt}"]`)!;
  // Each captured image is a button named for its file.
  expect(img('B').getAttribute('role')).toBe('button');
  expect(img('B').tabIndex).toBe(0);
  expect(img('B').getAttribute('aria-label')).toBe('Open b.png, B');
  expect(img('B').getAttribute('data-inline-image')).toBe(B.id);
  expect(img('C').getAttribute('data-inline-image')).toBe(C.id);
  // Not captured yet: a button too, with no record.
  expect(img('gone').getAttribute('role')).toBe('button');
  expect(img('gone').getAttribute('aria-label')).toBe('Open gone.png, gone');
  expect(img('gone').getAttribute('data-inline-image')).toBeNull();

  await act(async () => img('B').click());
  expect(lightbox()!.getAttribute('aria-label')).toBe('B, image 1 of 3');
  expect(opened).toEqual([]);
  { const row = await openInViewer(); await act(async () => row!.click()); }
  expect(opened.map((i) => i.id)).toEqual([B.id]);
  expect(lightbox()).toBeNull();
  await act(async () => img('C').click());
  expect(lightbox()!.getAttribute('aria-label')).toBe('C, image 2 of 3');
  await escape();
  expect(lightbox()).toBeNull();
  // Not captured yet: in the set, with no Open in viewer.
  await act(async () => img('gone').click());
  expect(lightbox()!.getAttribute('aria-label')).toBe('gone, image 3 of 3');
  expect(await openInViewer()).toBeNull();
  // The ⋯ list first, then the lightbox.
  await escape();
  await escape();
  for (const key of ['Enter', ' ']) {
    await act(async () => {
      img('C').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
    expect(lightbox()!.getAttribute('aria-label')).toBe('C, image 2 of 3');
    await escape();
  }
  expect(opened.map((i) => i.id)).toEqual([B.id]);
});

// A thread of 245 messages with 89 screenshots of 3840 by 2242 held 1.5 GB of decoded pictures (its tab died):
// a captured picture wider than the body draws loads as a copy 1600 wide (`?w=1600`), laid out at its own width,
// and still opens the original's record.
test.skipIf(!hasDom)('a captured picture wider than 1600 loads as a smaller copy at its own width; a narrower or uncaptured one as it is', async () => {
  const opened: InboxInlineImage[] = [];
  const wide = { ...image('att_01K7DDDDDDDDDDDDDDDDDDDDDD', 'shots/wide.png'), width: 3840, height: 2242 };
  const narrow = { ...image('att_01K7EEEEEEEEEEEEEEEEEEEEEE', 'shots/narrow.png'), width: 1200, height: 800 };
  const body = ['![wide](shots/wide.png)', '', '![narrow](shots/narrow.png)', '', '<p><img src="shots/wide.png" alt="raw"></p>', '', '![later](shots/later.png)'].join('\n');
  await render(body, [wide, narrow], opened);
  const img = (alt: string) => host!.querySelector<HTMLImageElement>(`img[alt="${alt}"]`)!;
  const route = (ref: string) => `/api/inbox/messages/${ID}/image?path=${encodeURIComponent(ref)}`;
  const sent = `h=${'a'.repeat(64)}`;
  expect(img('wide').getAttribute('src')).toBe(`${route('shots/wide.png')}&${sent}&w=1600`);
  expect(img('wide').getAttribute('width')).toBe('3840');
  expect(img('wide').getAttribute('decoding')).toBe('async');
  expect(img('raw').getAttribute('src')).toBe(`${route('shots/wide.png')}&${sent}&w=1600`);
  expect(img('raw').getAttribute('width')).toBe('3840');
  expect(img('narrow').getAttribute('src')).toBe(`${route('shots/narrow.png')}&${sent}`);
  expect(img('narrow').hasAttribute('width')).toBe(false);
  expect(img('later').getAttribute('src')).toBe(route('shots/later.png'));
  // The copy is still the captured picture: Open in viewer opens its record (the viewer shows the original).
  expect(img('wide').getAttribute('data-inline-image')).toBe(wide.id);
  await act(async () => img('wide').click());
  { const row = await openInViewer(); await act(async () => row!.click()); }
  expect(opened.map((i) => i.id)).toEqual([wide.id]);
  // The agent wrote other bytes at that path: once a read of the thread's files says so, the address names them (a
  // browser that kept the sent bytes for good never draws them for it again); back to the sent bytes, the sent hash.
  const now = 'b'.repeat(64);
  const files = (changed: boolean) => ({ inline_images: [{ ...wide, changed_since_sent: changed, current: { sha256: changed ? now : wide.sent_sha256, size: 1, mtime: '' } }] });
  await act(async () => noteThreadMarks('thr_01K7AAAAAAAAAAAAAAAAAAAAAA', files(true)));
  expect(img('wide').getAttribute('src')).toBe(`${route('shots/wide.png')}&h=${now}&w=1600`);
  expect(img('narrow').getAttribute('src')).toBe(`${route('shots/narrow.png')}&${sent}`);
  await act(async () => noteThreadMarks('thr_01K7AAAAAAAAAAAAAAAAAAAAAA', files(false)));
  expect(img('wide').getAttribute('src')).toBe(`${route('shots/wide.png')}&${sent}&w=1600`);
});

test.skipIf(!hasDom)('a picture loaded as a smaller copy is measured as the original; a size the agent wrote is the box it asked for', () => {
  const tall = document.createElement('img');
  tall.setAttribute('src', `/api/inbox/messages/${ID}/image?path=t.png&w=1600`);
  tall.setAttribute('width', '2400');
  Object.defineProperty(tall, 'naturalWidth', { value: 1600 });
  Object.defineProperty(tall, 'naturalHeight', { value: 6400 });
  expect(fitMessageImageElement(tall)).toEqual({ width: 2400, height: 9600 });
  expect(tall.getAttribute('data-ib-fit')).toBe('long');
  expect(tall.style.getPropertyValue('--ib-nw')).toBe('2400');
  expect(tall.style.getPropertyValue('--ib-nh')).toBe('9600');
  // A width the agent wrote on a picture it did not ask a copy of: that wide, the picture's own shape.
  const sized = document.createElement('img');
  sized.setAttribute('src', `/api/inbox/messages/${ID}/image?path=s.png`);
  sized.setAttribute('width', '200');
  Object.defineProperty(sized, 'naturalWidth', { value: 400 });
  Object.defineProperty(sized, 'naturalHeight', { value: 300 });
  expect(fitMessageImageElement(sized)).toEqual({ width: 200, height: 150 });
  expect(sized.getAttribute('data-ib-fit')).toBe('');
  // Nothing loaded and nothing recorded: left as ui drew it.
  const unknown = document.createElement('img');
  expect(fitMessageImageElement(unknown)).toBeNull();
  expect(unknown.hasAttribute('data-ib-fit')).toBe(false);
});

const sized = (id: string, ref: string, width: number, height: number): InboxInlineImage => ({ ...image(id, ref), width, height });
const WINDOW_SHOT = sized('att_01K7WWWWWWWWWWWWWWWWWWWWW1', 'shots/window.png', 2880, 1800);
const PAGE_SHOT = sized('att_01K7WWWWWWWWWWWWWWWWWWWWW2', 'shots/page.png', 800, 4000);
const ICON_SHOT = sized('att_01K7WWWWWWWWWWWWWWWWWWWWW3', 'shots/icon.png', 48, 48);

test.skipIf(!hasDom)("a picture's box is held from its recorded size before it loads; one with no record waits for its load", async () => {
  const body = ['![window](shots/window.png)', '', '![icon](shots/icon.png)', '', '![later](shots/later.png)'].join('\n');
  await render(body, [WINDOW_SHOT, ICON_SHOT], []);
  const img = (alt: string) => host!.querySelector<HTMLImageElement>(`img[alt="${alt}"]`)!;
  // Nothing has loaded (happy-dom gives an image no pixels): the box is the record's.
  expect(img('window').naturalWidth).toBe(0);
  expect(img('window').getAttribute('data-ib-fit')).toBe('');
  expect(img('window').style.getPropertyValue('--ib-nw')).toBe('2880');
  expect(img('window').style.getPropertyValue('--ib-nh')).toBe('1800');
  expect(img('icon').style.getPropertyValue('--ib-nw')).toBe('48');
  // Whole pictures get no control.
  expect(host!.querySelector('[data-ib-imgmore]')).toBeNull();
  // No record: as today until it loads, then the rule.
  expect(img('later').hasAttribute('data-ib-fit')).toBe(false);
  Object.defineProperty(img('later'), 'naturalWidth', { value: 1200 });
  Object.defineProperty(img('later'), 'naturalHeight', { value: 800 });
  await act(async () => void img('later').dispatchEvent(new Event('load')));
  expect(img('later').getAttribute('data-ib-fit')).toBe('');
  expect(img('later').style.getPropertyValue('--ib-nw')).toBe('1200');
});

test.skipIf(!hasDom)('a very long picture shows its top with "Show all", a button of its own that opens it in place; the picture still opens', async () => {
  const opened: InboxInlineImage[] = [];
  await render('![The whole cart page](shots/page.png)\n\nAfter.', [PAGE_SHOT], opened);
  const img = host!.querySelector<HTMLImageElement>('img[alt="The whole cart page"]')!;
  expect(img.getAttribute('data-ib-fit')).toBe('long');
  expect(img.hasAttribute('data-ib-cut')).toBe(true);
  const button = () => host!.querySelector<HTMLButtonElement>('[data-ib-imgmore] > button')!;
  expect(button().getAttribute('aria-label')).toBe('Show all of The whole cart page');
  expect(button().getAttribute('aria-expanded')).toBe('false');
  // The control adds no words to the body: what is copied or quoted is what the agent wrote.
  expect(host!.querySelector('.ib-body')!.textContent).not.toContain('Show');
  // Show all is not a click on the picture: nothing opens, the picture is whole in place.
  await act(async () => button().click());
  expect(opened).toEqual([]);
  expect(img.hasAttribute('data-ib-open')).toBe(true);
  expect(button().getAttribute('aria-label')).toBe('Show less of The whole cart page');
  expect(button().getAttribute('aria-expanded')).toBe('true');
  // A click on the picture still opens it.
  await act(async () => img.click());
  expect(lightbox()!.getAttribute('aria-label')).toBe('The whole cart page');
  { const row = await openInViewer(); await act(async () => row!.click()); }
  expect(opened.map((i) => i.id)).toEqual([PAGE_SHOT.id]);
  // It stays open until the person closes it.
  await act(async () => window.dispatchEvent(new Event('resize')));
  expect(img.hasAttribute('data-ib-open')).toBe(true);
  await act(async () => button().click());
  expect(img.hasAttribute('data-ib-open')).toBe(false);
  expect(button().getAttribute('aria-label')).toBe('Show all of The whole cart page');
  expect(host!.querySelectorAll('[data-ib-imgmore]')).toHaveLength(1);
});

test.skipIf(!hasDom)('a picture with no alt text is "this picture"; a long one that fits under the cap has no control', async () => {
  const strip = sized('att_01K7WWWWWWWWWWWWWWWWWWWWW4', 'shots/strip.png', 60, 240);
  await render('![](shots/page.png)\n\n![strip](shots/strip.png)', [PAGE_SHOT, strip], []);
  const buttons = [...host!.querySelectorAll<HTMLButtonElement>('[data-ib-imgmore] > button')];
  expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Show all of this picture']);
  expect(host!.querySelector<HTMLImageElement>('img[alt="strip"]')!.hasAttribute('data-ib-cut')).toBe(false);
});

test.skipIf(!hasDom)("a question's Shows picture opens in the lightbox over the card's pictures, in the kept files", async () => {
  await render([':::question', 'Which page?', 'Shows: ![B](design/b.png)', 'Shows: ![C](design/c.png)', '- [ ] Yes', '- [ ] No', ':::'].join('\n'), [B, C], []);
  await act(async () => void host!.querySelector<HTMLImageElement>('[data-question-seen-open] img')!.dispatchEvent(new Event('load')));
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-question-seen-open]')!.click());
  expect(lightbox()!.getAttribute('aria-label')).toBe('B, image 1 of 2');
  expect(lightbox()!.querySelector('img')!.getAttribute('src')).toContain(B.id);
  await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })));
  expect(lightbox()!.getAttribute('aria-label')).toBe('C, image 2 of 2');
});

test.skipIf(!hasDom)("a question's picture choices are left alone: no box of the message rule, no Show all", async () => {
  const body = [':::question', 'Which page?', '', '- [ ] A — ![A](shots/page.png) the long one', '- [ ] B — ![B](shots/window.png) the wide one', ':::'].join('\n');
  await render(body, [PAGE_SHOT, WINDOW_SHOT], []);
  const pictures = [...host!.querySelectorAll<HTMLImageElement>('img[data-question-picture]')];
  expect(pictures.length).toBeGreaterThanOrEqual(2);
  for (const picture of pictures) {
    expect(picture.hasAttribute('data-ib-fit')).toBe(false);
    expect(picture.style.getPropertyValue('--ib-nw')).toBe('');
  }
  expect(host!.querySelector('[data-ib-imgmore]')).toBeNull();
});

test.skipIf(!hasDom)('an image that fails to load is its alt text and opens nothing, markdown and raw HTML alike; a data: image is not a button', async () => {
  const opened: InboxInlineImage[] = [];
  const body = ['![gone](design/gone.png)', '', '<p><img src="design/raw.png" alt="raw gone"></p>', '', '![dot](data:image/gif;base64,R0lGODlhAQABAAAAACw=)'].join('\n');
  await render(body, [], opened);
  for (const alt of ['gone', 'raw gone']) {
    const failed = host!.querySelector<HTMLImageElement>(`img[alt="${alt}"]`)!;
    expect(failed.getAttribute('role')).toBe('button');
    await act(async () => {
      failed.dispatchEvent(new Event('error'));
    });
    // No broken-image icon: the image is gone, and its alt text shows in a quiet chip.
    expect(host!.querySelector(`img[alt="${alt}"]`)).toBeNull();
  }
  const chips = [...host!.querySelectorAll<HTMLElement>('[data-image-unavailable]')];
  expect(chips.map((chip) => chip.textContent)).toEqual(['goneTry again', 'raw gone']);
  for (const chip of chips) await act(async () => chip.click());
  expect(document.querySelector('[data-image-lightbox]')).toBeNull();
  const dot = host!.querySelector<HTMLImageElement>('img[alt="dot"]')!;
  expect(dot.getAttribute('role')).toBeNull();
  await act(async () => dot.click());
  expect(document.querySelector('[data-image-lightbox]')).toBeNull();
  expect(opened).toEqual([]);
});

// Approval "picture-choices-layout": the card is laid out before its pictures load, from the size the
// Inbox recorded when the message was sent. What regresses if this fails: the picture choices jump once
// their pictures load (the layout read the size from the loaded image), or a picture of an older message,
// sent before sizes were recorded, breaks the card instead of taking the default box.
test.skipIf(!hasDom)('a picture choice carries the size recorded when the message was sent, before it loads; one with no record carries none', async () => {
  const phone = { ...image('att_01K7PPPPPPPPPPPPPPPPPPPPPP', 'design/phone.png'), width: 1170, height: 2532 };
  const body = [':::question', 'Which header?', '', '- [ ] A — ![A](design/phone.png) title only', '- [ ] B — ![B](design/b.png) title and project', ':::'].join('\n');
  await render(body, [phone, B], []);
  const tiles = [...host!.querySelectorAll<HTMLElement>('[data-question-tile]')];
  expect(tiles).toHaveLength(2);
  const box = (tile: HTMLElement) => tile.querySelector<HTMLElement>('[data-question-tile-picture]')!;
  expect(box(tiles[0]!).style.getPropertyValue('--question-picture-ratio')).toBe('1170 / 2532');
  expect(tiles[0]!.getAttribute('data-question-tile-shape')).toBe('tall');
  // B's record has no size (an older message): no size, no shape; the window reserves its default box.
  expect(box(tiles[1]!).style.getPropertyValue('--question-picture-ratio')).toBe('');
  expect(tiles[1]!.hasAttribute('data-question-tile-shape')).toBe(false);
  expect(host!.querySelector('[data-question-tiles]')!.getAttribute('data-question-tiles-shape')).toBe('mixed');
});

test.skipIf(!hasDom)('a sound or a video the body shows is a native player in place, and a picture stays a picture', async () => {
  await render(['![B](design/b.png)', '', 'Listen: ![Voice note](notes/hi.m4a)', '', '![Demo](rec/demo.MOV)', '', '![](rec/untitled.webm)'].join('\n'), [B], []);
  expect(host!.querySelector('[data-inline-media][src$="untitled.webm"]')!.getAttribute('aria-label')).toBe('untitled.webm');
  const url = (path: string) => `/api/inbox/messages/${ID}/image?path=${encodeURIComponent(path)}`;
  // The picture names the bytes it draws (its kept copy); a player's address does not.
  expect(host!.querySelector<HTMLImageElement>('img[alt="B"]')!.getAttribute('src')).toBe(`${url('design/b.png')}&h=${B.sent_sha256}`);
  expect(host!.querySelectorAll('img')).toHaveLength(1);
  const audio = host!.querySelector<HTMLAudioElement>('audio')!;
  expect(audio.getAttribute('src')).toBe(url('notes/hi.m4a'));
  expect(audio.getAttribute('aria-label')).toBe('Voice note');
  expect(audio.hasAttribute('controls')).toBe(true);
  expect(audio.getAttribute('preload')).toBe('metadata');
  expect(audio.hasAttribute('autoplay')).toBe(false);
  const video = host!.querySelector<HTMLVideoElement>('video')!;
  expect(video.getAttribute('src')).toBe(url('rec/demo.MOV'));
  expect(video.getAttribute('aria-label')).toBe('Demo');
  expect(video.hasAttribute('playsinline')).toBe(true);
  expect(video.getAttribute('preload')).toBe('metadata');
  expect(video.hasAttribute('autoplay')).toBe(false);
});

test.skipIf(!hasDom)('a video the Inbox keeps has "Open" under its player, into the lightbox; before its record lands it has none, and a click on the player opens nothing', async () => {
  const opened: InboxInlineImage[] = [];
  const body = ['The walkthrough:', '', '![Walkthrough](media/walkthrough.webm)', '', 'Listen: ![Standup](media/standup.wav)'].join('\n');
  await render(body, [B], opened);
  // Not captured yet: the button's place, nothing to press.
  expect(host!.querySelectorAll('[data-ib-media-open]:not([data-waiting])')).toHaveLength(0);

  const film: InboxInlineImage = { ...image('att_01K7FFFFFFFFFFFFFFFFFFFFFF', 'media/walkthrough.webm'), kind: 'video', media_type: 'video/webm' };
  await redraw(body, [B, film], opened);
  const video = host!.querySelector<HTMLVideoElement>('video[data-inline-media]')!;
  const open = video.nextElementSibling as HTMLElement;
  expect(open.hasAttribute('data-ib-media-open')).toBe(true);
  // Its words are not text of the body (a comment never quotes them).
  expect(open.classList.contains('annotation-exclude')).toBe(true);
  expect(open.textContent).toBe('');
  const button = open.querySelector('button')!;
  expect(button.getAttribute('aria-label')).toBe('Open walkthrough.webm');
  expect(button.getAttribute('data-label')).toBe('Open');
  // The sound has no record: no button.
  expect(host!.querySelectorAll('[data-ib-media-open]:not([data-waiting])')).toHaveLength(1);

  await act(async () => video.click());
  expect(opened).toEqual([]);
  await act(async () => button.click());
  expect(document.querySelector('[data-image-lightbox]')!.getAttribute('aria-label')).toStartWith('walkthrough.webm');
  expect(opened).toEqual([]);
  await act(async () => document.querySelector<HTMLButtonElement>('[data-lightbox-close]')!.click());
  // Across a redraw: one button, still under its player.
  await redraw(body, [B, film], opened);
  expect(host!.querySelectorAll('[data-ib-media-open]:not([data-waiting])')).toHaveLength(1);
  expect(host!.querySelector('video[data-inline-media]')!.nextElementSibling!.hasAttribute('data-ib-media-open')).toBe(true);
});

// Regresses: the film's box grows when its size arrives, under a press on "Open" and with the text below it.
test.skipIf(!hasDom)('a film has its place from the first draw, keeps it when its own size arrives, and has the right one the next time', async () => {
  window.localStorage.clear();
  forgetFilmSizesInMemory();
  const body = '![Walkthrough](media/walkthrough.webm)\n\nAfter it.';
  const film: InboxInlineImage = { ...image('att_01K7FFFFFFFFFFFFFFFFFFFFFF', 'media/walkthrough.webm'), kind: 'video', media_type: 'video/webm' };
  const player = () => host!.querySelector<HTMLVideoElement>('video[data-inline-media]')!;
  const place = () => [player().style.getPropertyValue('--ib-nw'), player().style.getPropertyValue('--ib-nh'), player().getAttribute('data-ib-fit')];
  const again = async (records: InboxInlineImage[]) => {
    act(() => root!.unmount());
    host!.remove();
    await render(body, records, []);
  };

  await render(body, [{ ...film, width: 1280, height: 720 }], []);
  expect(place()).toEqual(['1280', '720', '']);

  await again([film]);
  expect(place()).toEqual(['16', '9', 'unknown']);
  Object.defineProperties(player(), { videoWidth: { value: 600 }, videoHeight: { value: 800 } });
  await act(async () => void player().dispatchEvent(new Event('loadedmetadata')));
  await redraw(body, [film], []);
  expect(place()).toEqual(['16', '9', 'unknown']);

  forgetFilmSizesInMemory();
  await again([film]);
  expect(place()).toEqual(['600', '800', '']);
});

test.skipIf(!hasDom)('a raw <img> naming a sound or a video draws the player in place, the same element across a redraw; one that fails to load is the chip', async () => {
  const body = '<p>The run: <img src="rec/clip.mp4" alt="Clip"> and <img src="notes/hi.wav" alt="Voice"> end there.</p>\n\n![B](design/b.png)';
  await render(body, [B], []);
  const url = (path: string) => `/api/inbox/messages/${ID}/image?path=${encodeURIComponent(path)}`;
  expect(host!.querySelectorAll('img[alt="Clip"], img[alt="Voice"]')).toHaveLength(0);
  const video = host!.querySelector<HTMLVideoElement>('video[data-inline-media]')!;
  expect([video.getAttribute('src'), video.getAttribute('aria-label'), video.hasAttribute('controls'), video.hasAttribute('playsinline'), video.hasAttribute('autoplay')]).toEqual([url('rec/clip.mp4'), 'Clip', true, true, false]);
  const audio = host!.querySelector<HTMLAudioElement>('audio[data-inline-media]')!;
  expect([audio.getAttribute('src'), audio.getAttribute('aria-label'), audio.getAttribute('preload')]).toEqual([url('notes/hi.wav'), 'Voice', 'metadata']);
  await redraw(body, [{ ...B, width: 3200 }], []);
  expect(host!.querySelector('video[data-inline-media]')).toBe(video);
  expect(host!.querySelector('audio[data-inline-media]')).toBe(audio);
  await act(async () => {
    video.dispatchEvent(new Event('error'));
  });
  expect(host!.querySelector('[data-image-unavailable]')!.textContent).toBe('Clip');
  expect(video.hidden).toBe(true);
  expect(host!.textContent).toContain('end there.');
});

test.skipIf(!hasDom)('two copies of one raw clip both stay the same players across a redraw, and an element carrying the player attributes is ignored', async () => {
  const url = `/api/inbox/messages/${ID}/image?path=${encodeURIComponent('rec/clip.mp4')}`;
  const body = (alt: string) => `<p><span data-inline-media="video" data-inline-media-src="${url}">decoy</span> <img src="rec/clip.mp4" alt="${alt}"> and <img src="rec/clip.mp4" alt="Second"></p>\n\n![B](design/b.png)`;
  await render(body('Clip'), [B], []);
  const videos = [...host!.querySelectorAll<HTMLVideoElement>('video[data-inline-media]')];
  expect(videos).toHaveLength(2);
  expect(host!.querySelector('span[data-inline-media][data-inline-media-src]')!.hasAttribute('src')).toBe(false);
  await redraw(body('Clip'), [{ ...B, width: 3200 }], []);
  expect([...host!.querySelectorAll('video[data-inline-media]')].map((el, i) => el === videos[i])).toEqual([true, true]);
  expect(host!.querySelector('span[data-inline-media-src]')!.textContent).toBe('decoy');
  await redraw(body('Renamed'), [{ ...B, width: 3200 }], []);
  expect([...host!.querySelectorAll('video[data-inline-media]')].map((el, i) => el === videos[i])).toEqual([true, true]);
  expect(videos[0]!.getAttribute('aria-label')).toBe('Renamed');
});

test.skipIf(!hasDom)("ui's image rows stay out of a message body: its pictures keep the Inbox's own fit, one alone and several on a line", async () => {
  const body = ['![window](shots/window.png)', '', '![a](shots/window.png) ![b](shots/icon.png) ![c](shots/page.png)', '', '- ![d](shots/window.png) ![e](shots/icon.png)'].join('\n');
  await render(body, [WINDOW_SHOT, ICON_SHOT, PAGE_SHOT], []);
  const bodyEl = host!.querySelector('.ib-body')!;
  // ui would mark each of these paragraphs as a row (data-image-row) and cap or size its images with classes
  // that fight `.ib-body img[data-ib-fit]`: the 70vh cap would become 30rem, a row would squeeze each picture to 12rem.
  expect(bodyEl.querySelectorAll('[data-image-row]')).toHaveLength(0);
  const imageClasses = Array.from(bodyEl.querySelectorAll('*')).flatMap((el) => [...el.classList].filter((cls) => cls.startsWith('[&_img]')));
  expect(imageClasses).toEqual([]);
  // The Inbox's own fit is on every picture with a record.
  for (const alt of ['window', 'a', 'b', 'c', 'd', 'e']) expect(host!.querySelector(`img[alt="${alt}"]`)!.hasAttribute('data-ib-fit')).toBe(true);
});
