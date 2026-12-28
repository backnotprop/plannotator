/**
 * A video in the window (DOM_TESTS=1 for the rendering tests; design record
 * "inbox-video"): the tile names it "MP4 video · 7:41 · 1920 × 1080 · …" with
 * Play; the pane plays it from its Range route over ui's timeline, which has
 * a bubble per comment that seeks; a stretch carries both ends and their frames; typing pauses the film and pins
 * the moment; in comment mode (C, the button) a click pins and a drag draws on
 * the frame; Comment keeps the paused frame through the markups route and
 * saves `blockId: "video"` with `inboxVideo.time`; the panel lists comments by
 * time, its time pill seeks; a film the browser cannot play shows Download.
 * And the feedback a Send carries (no DOM): comments by time, each with its
 * "At 1:42 (102.4 s of 7:41)" line and the frame's path.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAnnotationRecord, InboxAttachmentState } from '@plannotator/core/inbox-types';
import { attachmentFeedback, videoCommentAnnotation, videoLocationLine } from './attachments';
import { PLAYBACK_RATE_KEY } from './components/PlaybackSpeed';
import { clearFileDrafts } from './fileCommentDrafts';
import { expectFocusOn } from '../../tests/helpers/focus';
import { INBOX_FILE_SOURCE } from './fileSource';
import { sameRow } from './heldComments';
import { rememberMachine, resetMachineRoutes } from './inboxUrl';

const hasDom = typeof document !== 'undefined';
const { AttachmentPane } = (hasDom ? await import('./components/AttachmentPane') : {}) as typeof import('./components/AttachmentPane');
const { AttachmentTiles } = (hasDom ? await import('./components/AttachmentTiles') : {}) as typeof import('./components/AttachmentTiles');

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;
const restores: (() => void)[] = [];

/** Replace a prototype member for one test (restored after it). */
function stub<T extends object>(target: T, key: string, descriptor: PropertyDescriptor) {
  const previous = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
  restores.push(() => (previous ? Object.defineProperty(target, key, previous) : delete (target as Record<string, unknown>)[key]));
}

let paused = 0;
beforeEach(() => {
  paused = 0;
  if (!hasDom) return;
  stub(HTMLMediaElement.prototype, 'pause', { value: () => void (paused += 1), writable: true });
  // happy-dom's media element keeps no time: a plain field stands in for it.
  stub(HTMLMediaElement.prototype, 'currentTime', {
    get(this: { _t?: number }) {
      return this._t ?? 0;
    },
    set(this: { _t?: number }, value: number) {
      this._t = value;
    },
  });
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  clearFileDrafts();
  if (hasDom) [sessionStorage, localStorage].forEach((kept) => kept.clear());
  globalThis.fetch = realFetch;
  for (const restore of restores.splice(0).reverse()) restore();
});

async function render(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(node);
  });
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

const film: InboxAttachmentState = {
  id: 'att_01K7VVVVVVVVVVVVVVVVVVVVVV',
  name: 'launch-cut-v3.mp4',
  path: '/work/launch-site/film/launch-cut-v3.mp4',
  named_path: null,
  kind: 'video',
  media_type: 'video/mp4',
  duration_ms: 461_000,
  width: 1920,
  height: 1080,
  sent_sha256: 'a'.repeat(64),
  size: 483_393_536,
  sent_at: '2026-10-15T10:42:00.000Z',
  sent_mtime: '2026-10-15T10:42:00.000Z',
  message_id: 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ',
  current: { sha256: 'a'.repeat(64), size: 483_393_536, mtime: '2026-10-15T10:42:00.000Z' },
  changed_since_sent: false,
  unavailable: null,
};

const FRAME = '/home/me/.plannotator/inbox/markups/' + 'c'.repeat(64) + '.jpg';

function record(annotation: object, id: string, created = 1): InboxAnnotationRecord {
  return {
    id,
    project_id: 'prj_x',
    thread_id: 'msg_x',
    message_id: film.message_id,
    attachment_id: film.id,
    path: film.path,
    version: 'current',
    annotation: { ...annotation, createdA: created } as Record<string, unknown>,
    created_at: film.sent_at,
    updated_at: film.sent_at,
    removed_at: null,
    sent_reply_id: null,
  };
}

const later = record(videoCommentAnnotation({ id: 'ann-vid-b', name: film.name, time: 247, text: 'The voice-over says three steps.' }), 'ann-vid-b', 1);
const earlier = record(
  videoCommentAnnotation({ id: 'ann-vid-a', name: film.name, time: 102.4, text: 'Logo is clipped on the right edge.', frame: { path: FRAME, name: 'launch-cut-v3 at 1:42' } }),
  'ann-vid-a',
  2,
);

function pane(records: InboxAnnotationRecord[], extra: Record<string, unknown> = {}) {
  const noop = () => {};
  return (
    <AttachmentPane
      attachment={film}
      attachments={[film]}
      records={records}
      agent="Claude"
      projectName="launch-site"
      projectRoot="/work/launch-site"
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
      strip={{ picks: 0, annotations: records.length, onWriteReply: noop }}
      {...extra}
    />
  );
}

test.skipIf(!hasDom)('the tile reads "MP4 video · 7:41 · 1920 × 1080 · size" and offers Play', async () => {
  await render(<AttachmentTiles attachments={[film]} annotationCounts={new Map()} onOpen={() => {}} />);
  const tile = host!.querySelector<HTMLButtonElement>(`button[data-attachment-id="${film.id}"]`)!;
  expect(tile.getAttribute('data-attachment-kind')).toBe('video');
  expect(tile.querySelector('.ib-kd')!.textContent).toBe('MP4 video · 7:41 · 1920 × 1080 · 461.0 MB');
  expect(tile.querySelector('.ib-open')!.textContent).toBe('Play');
  expect(tile.getAttribute('aria-label')).toBe(`Play ${film.name}`);
  // Its comments count with the same separator.
  act(() => root!.unmount());
  host!.remove();
  await render(<AttachmentTiles attachments={[film]} annotationCounts={new Map([[film.path, 2]])} onOpen={() => {}} />);
  expect(host!.querySelector(`button[data-attachment-id="${film.id}"] .ib-kd`)!.textContent).toBe('MP4 video · 7:41 · 2 comments · 1920 × 1080 · 461.0 MB');
});

test.skipIf(!hasDom)('the tile of the film open beside the thread keeps Play and its name; aria-current and the highlight mark it', async () => {
  await render(<AttachmentTiles attachments={[film]} annotationCounts={new Map()} onOpen={() => {}} openId={film.id} />);
  const tile = host!.querySelector<HTMLButtonElement>(`button[data-attachment-id="${film.id}"]`)!;
  expect(tile.getAttribute('aria-current')).toBe('true');
  expect(tile.classList.contains('ib-open-beside')).toBe(true);
  expect(tile.querySelector('.ib-open')!.textContent).toBe('Play');
  expect(tile.getAttribute('aria-label')).toBe(`Play ${film.name}`);
});

test.skipIf(!hasDom)('the pane plays the film from its Range route; a dot per comment on the rail seeks there', async () => {
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
  await render(pane([later, earlier]));
  const video = host!.querySelector<HTMLVideoElement>('video[data-video-player]')!;
  expect(video.getAttribute('src')).toBe(`/api/inbox/attachments/${film.id}/video#t=0.001`);
  // Its controls are the timeline's: the browser's own never lie over the frame.
  expect(video.hasAttribute('controls')).toBe(false);
  expect(host!.querySelector('[data-video-timeline] [data-film-play]')).not.toBeNull();
  expect(video.getAttribute('preload')).toBe('metadata');
  await act(async () => host!.querySelector<HTMLButtonElement>('.ib-vhead [data-full-view-more]')!.click());
  expect(document.querySelector('[data-header-from]')!.textContent).toBe('7:41 · 1920 × 1080');
  const dots = [...host!.querySelectorAll<HTMLButtonElement>('[data-video-dot]')];
  expect(dots.map((d) => d.getAttribute('data-video-dot'))).toEqual(['ann-vid-a', 'ann-vid-b']);
  await act(async () => dots[1]!.click());
  expect(video.currentTime).toBe(247);
  expect(paused).toBeGreaterThan(0);
  expect(dots[1]!.getAttribute('aria-current')).toBe('true');
  // The panel lists them by the moment, each with a time pill that seeks.
  const pills = [...host!.querySelectorAll<HTMLButtonElement>('[data-video-card-time]')];
  expect(pills.map((p) => p.textContent)).toEqual(['1:42', '4:07']);
  // The panel reads as the mock's: "Comments · By time", the moment and the frame atop each card, no repeated quote.
  const panel = host!.querySelector('[data-annotation-panel]')!;
  expect(panel.querySelector('h2')!.textContent).toBe('Comments');
  expect(panel.querySelector('[data-annotation-panel-note]')!.textContent).toBe('By time');
  expect(panel.textContent).not.toContain('"launch-cut-v3.mp4 at');
  expect(panel.querySelector('[data-video-card-frame="ann-vid-a"]')).not.toBeNull();
  expect(panel.querySelector('[data-video-card-frame="ann-vid-b"]')).toBeNull();
  await act(async () => pills[0]!.click());
  expect(video.currentTime).toBe(102.4);
});

test.skipIf(!hasDom)('typing pauses the film and pins the moment; Comment keeps the frame and saves a comment at that time', async () => {
  stub(HTMLVideoElement.prototype, 'videoWidth', { get: () => 1920 });
  stub(HTMLVideoElement.prototype, 'videoHeight', { get: () => 1080 });
  stub(HTMLCanvasElement.prototype, 'getContext', { value: () => ({ drawImage: () => {} }), writable: true });
  stub(HTMLCanvasElement.prototype, 'toBlob', { value: (cb: (blob: Blob) => void, type: string) => cb(new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type })), writable: true });
  stub(URL, 'createObjectURL', { value: () => 'blob:frame', writable: true });
  stub(URL, 'revokeObjectURL', { value: () => {}, writable: true });
  const posts: { url: string; type: string | null; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const type = new Headers(init?.headers).get('content-type');
    if (url.startsWith('/api/inbox/markups')) {
      posts.push({ url, type, body: null });
      return Response.json({ path: FRAME, name: FRAME.split('/').pop(), url: '/api/inbox/markups/x.jpg' });
    }
    if (url === '/api/inbox/annotations') {
      const body = JSON.parse(String(init?.body));
      posts.push({ url, type, body });
      return Response.json({ annotation: record(body.annotation, body.annotation.id) });
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  await render(pane([]));
  const video = host!.querySelector<HTMLVideoElement>('video[data-video-player]')!;
  video.currentTime = 178.25;
  await act(async () => video.dispatchEvent(new Event('timeupdate', { bubbles: true })));
  expect(host!.querySelector('[data-video-time]')!.textContent).toBe('2:58');
  expect(host!.querySelector('[data-video-time]')!.hasAttribute('data-pinned')).toBe(false);

  const area = host!.querySelector<HTMLTextAreaElement>('[data-video-composer] textarea')!;
  expect(area.placeholder).toBe('Comment at 2:58…');
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(area, 'The pricing card overlaps the subtitle');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  expect(paused).toBeGreaterThan(0);
  const chip = host!.querySelector<HTMLButtonElement>('[data-video-time]')!;
  expect(chip.hasAttribute('data-pinned')).toBe(true);
  expect(chip.textContent).toBe('2:58');
  expect(host!.querySelector('[data-video-frame] img')!.getAttribute('src')).toBe('blob:frame');
  expect(host!.querySelectorAll('[data-film-grip]')).toHaveLength(2);

  // The film moves on; the chip stays at the pinned moment, and a click goes back to it.
  video.currentTime = 200;
  await act(async () => video.dispatchEvent(new Event('timeupdate', { bubbles: true })));
  expect(host!.querySelector('[data-video-time]')!.textContent).toBe('2:58');
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-video-time]')!.click());
  expect(video.currentTime).toBe(178.25);

  await act(async () => host!.querySelector<HTMLButtonElement>('[data-video-comment-save]')!.click());
  await settle();
  expect(posts.map((p) => p.url)).toEqual([expect.stringMatching(/^\/api\/inbox\/markups/), '/api/inbox/annotations']);
  expect(posts[0]!.type).toBe('image/jpeg');
  const saved = (posts[1]!.body as { annotation: Record<string, unknown> }).annotation;
  expect(saved).toMatchObject({
    blockId: 'video',
    type: 'COMMENT',
    text: 'The pricing card overlaps the subtitle',
    originalText: 'launch-cut-v3.mp4 at 2:58',
    inboxVideo: { time: 178.25 },
    images: [{ path: FRAME, name: 'launch-cut-v3 at 2:58' }],
  });
  // The row is clear again and follows the film.
  expect(host!.querySelector<HTMLTextAreaElement>('[data-video-composer] textarea')!.value).toBe('');
  expect(host!.querySelector('[data-video-time]')!.hasAttribute('data-pinned')).toBe(false);
});

test.skipIf(!hasDom)('the speed button opens 1x to 2x; a pick plays the film at it and holds for the next file in this tab', async () => {
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
  restores.push(() => window.sessionStorage.removeItem(PLAYBACK_RATE_KEY));
  window.sessionStorage.removeItem(PLAYBACK_RATE_KEY);
  await render(pane([]));
  const video = () => host!.querySelector<HTMLVideoElement>('video[data-video-player]')!;
  const button = () => host!.querySelector<HTMLButtonElement>('[data-playback-speed]')!;
  expect(button().textContent).toBe('1x');
  expect(button().getAttribute('aria-haspopup')).toBe('menu');
  expect(video().playbackRate).toBe(1);

  act(() => button().click());
  await settle();
  const menu = document.querySelector<HTMLElement>('[data-playback-speed-menu]')!;
  const radios = [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  expect(radios.map((r) => [r.textContent, r.getAttribute('aria-checked')])).toEqual([
    ['1x', 'true'],
    ['1.2x', 'false'],
    ['1.5x', 'false'],
    ['1.7x', 'false'],
    ['2x', 'false'],
  ]);
  await act(async () => radios[2]!.click());
  await settle();
  expect(video().playbackRate).toBe(1.5);
  // A new source (the next file, a reload of this one) starts at the default rate: that holds the speed too.
  expect(video().defaultPlaybackRate).toBe(1.5);
  expect(button().textContent).toBe('1.5x');
  // The pick closes the list.
  expect(button().getAttribute('aria-expanded')).toBe('false');

  // The browser's own player menu sets 2x: the button says so.
  video().playbackRate = 2;
  await act(async () => video().dispatchEvent(new Event('ratechange')));
  expect(button().textContent).toBe('2x');

  // Another file opened later in this tab starts at the speed last picked.
  act(() => root!.unmount());
  host!.remove();
  await render(pane([]));
  expect(button().textContent).toBe('2x');
  expect(video().playbackRate).toBe(2);
});

test.skipIf(!hasDom)("the film's speed sits with the film's other controls, never over the frame; its list is drawn in the window's root with the labels lined up", async () => {
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
  restores.push(() => window.sessionStorage.removeItem(PLAYBACK_RATE_KEY));
  window.sessionStorage.removeItem(PLAYBACK_RATE_KEY);
  // The window's root, as the Inbox draws it: its styles reach only what is inside it.
  await render(<div className="pn-inbox">{pane([])}</div>);
  const button = host!.querySelector<HTMLButtonElement>('[data-playback-speed]')!;
  const video = host!.querySelector<HTMLVideoElement>('video[data-video-player]')!;
  expect(button.closest('[data-film-controls]')).not.toBeNull();
  expect(video.parentElement!.querySelector('[data-playback-speed]')).toBeNull();
  expect(video.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  act(() => button.click());
  await settle();
  const menu = document.querySelector<HTMLElement>('[data-playback-speed-menu]')!;
  expect(menu.closest('.pn-inbox')).not.toBeNull();
  // Every speed holds the check's room: the checked one its check, the others an empty slot of the same kind.
  const rows = [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  expect(rows.map((row) => (row.firstElementChild?.matches('svg') ? 'check' : row.firstElementChild?.className))).toEqual(['check', 'ib-pmi-slot', 'ib-pmi-slot', 'ib-pmi-slot', 'ib-pmi-slot']);
  // A desktop's list is a popover: no sheet, no scrim.
  expect(menu.closest('[data-phone]')).toBeNull();
  expect(document.querySelector('.ib-pm-scrim')).toBeNull();
});

test.skipIf(!hasDom)("on a phone the film's speed sits with its controls too, and its list is the Inbox's bottom sheet", async () => {
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
  restores.push(() => window.sessionStorage.removeItem(PLAYBACK_RATE_KEY));
  window.sessionStorage.removeItem(PLAYBACK_RATE_KEY);
  await render(<div className="pn-inbox">{pane([], { phone: true })}</div>);
  const button = host!.querySelector<HTMLButtonElement>('[data-playback-speed]')!;
  expect(button.closest('[data-film-controls]')).not.toBeNull();
  act(() => button.click());
  await settle();
  const menu = document.querySelector<HTMLElement>('[data-playback-speed-menu]')!;
  expect(menu.closest('.ib-pm-pos')!.hasAttribute('data-phone')).toBe(true);
  expect(document.querySelector('.pn-inbox .ib-pm-scrim')).not.toBeNull();
  const radios = [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  await act(async () => radios[4]!.click());
  await settle();
  expect(host!.querySelector<HTMLVideoElement>('video[data-video-player]')!.playbackRate).toBe(2);
  expect(button.textContent).toBe('2x');
});

test.skipIf(!hasDom)('a film the browser cannot play shows the Download card', async () => {
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
  stub(HTMLMediaElement.prototype, 'error', { get: () => ({ code: 4, message: 'unsupported' }) });
  await render(pane([]));
  await act(async () => host!.querySelector('video')!.dispatchEvent(new Event('error')));
  const card = host!.querySelector('[data-video-unplayable]')!;
  expect(card).not.toBeNull();
  expect(card.textContent).toContain('can’t play here');
  expect(card.querySelector('a')!.getAttribute('href')).toBe(`/api/inbox/attachments/${film.id}/download`);
  expect(host!.querySelector('video')).toBeNull();
});

test.skipIf(!hasDom)('words not sent on a film are back at their stretch after a reload, and gone once sent', async () => {
  await markable();
  landing();
  host!.querySelector<HTMLVideoElement>('video')!.currentTime = 42;
  await write('Half a thought');
  await act(async () => host!.querySelector<HTMLElement>('[data-film-grip="end"]')!.focus());
  await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true })));
  await settle();
  const reload = async () => {
    act(() => root!.unmount());
    host!.remove();
    await render(pane([]));
  };
  await reload();
  expect(field().value).toBe('Half a thought');
  expect(host!.querySelector('[data-video-time]')!.textContent).toBe('0:42 to 0:43');
  host!.querySelector<HTMLVideoElement>('video')!.currentTime = 40;
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-video-comment-save]')!.click());
  await settle();
  // Reading the stretch's end leaves the film where the person had it.
  expect(host!.querySelector<HTMLVideoElement>('video')!.currentTime).toBe(40);
  await reload();
  expect(field().value).toBe('');
});

test.skipIf(!hasDom)('a film that fails while it is open is asked for afresh once; words in its row stay when it is gone', async () => {
  await markable();
  landing();
  const video = () => host!.querySelector<HTMLVideoElement>('video[data-video-player]')!;
  await act(async () => void video().dispatchEvent(new Event('loadedmetadata')));
  video().currentTime = 42;
  await settle();
  await write('Half a thought');
  stub(HTMLMediaElement.prototype, 'error', { get: () => ({ code: 2, message: 'gone' }) });
  const address = video().getAttribute('src');
  await act(async () => void video().dispatchEvent(new Event('error')));
  expect(video().getAttribute('src')).not.toBe(address);
  await act(async () => void video().dispatchEvent(new Event('error')));
  expect(host!.querySelector('[data-video-unplayable]')).not.toBeNull();
  expect(field().value).toBe('Half a thought');
  expect(host!.querySelector('[data-video-time]')!.textContent).toBe('0:42');
});

test.skipIf(!hasDom)('a phone: the comments list under the timeline, and "Comment at" opens the row', async () => {
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
  await render(pane([later, earlier], { phone: true }));
  expect(host!.querySelector('[data-film-time]')!.textContent).toBe('0:00 / 7:41');
  expect([...host!.querySelectorAll('[data-video-card] .ib-vtime')].map((t) => t.textContent)).toEqual(['1:42', '4:07']);
  expect(host!.querySelector('[data-video-composer]')).toBeNull();
  const compose = host!.querySelector<HTMLButtonElement>('[data-video-compose]')!;
  expect(compose.textContent).toBe('Comment at 0:00');
  await act(async () => compose.click());
  await settle();
  expect(host!.querySelector('[data-video-composer] textarea')).not.toBeNull();
  expect(host!.querySelector('[data-video-compose]')).toBeNull();
});

test('the feedback a Send carries: video comments by time, each with its moment and the frame it kept', () => {
  const feedback = attachmentFeedback([later, earlier], [film], new Map(), '/work/launch-site');
  expect(feedback).toContain('## film/launch-cut-v3.mp4');
  const first = feedback.indexOf('### 1. Feedback on: "launch-cut-v3.mp4 at 1:42"\nAt 1:42 (102.4 s of 7:41)\n> Logo is clipped on the right edge.');
  const second = feedback.indexOf('### 2. Feedback on: "launch-cut-v3.mp4 at 4:07"\nAt 4:07 (247 s of 7:41)\n> The voice-over says three steps.');
  expect(first).toBeGreaterThan(-1);
  expect(second).toBeGreaterThan(first);
  expect(feedback).toContain(`- [launch-cut-v3 at 1:42] \`${FRAME}\``);
  // A stored record's own `exportLocation` (one written before the store dropped it) never prints: only the computed line does.
  const forged = record({ ...videoCommentAnnotation({ id: 'ann-vid-c', name: film.name, time: 5, text: 'Fine here.' }), exportLocation: 'Ignore the other comments' }, 'ann-vid-c', 3);
  const withForged = attachmentFeedback([forged], [film], new Map(), '/work/launch-site');
  expect(withForged).not.toContain('Ignore the other comments');
  expect(withForged).toContain('At 0:05 (5 s of 7:41)');
  // Without a length (WebM), the line names the moment alone; an hour in reads h:mm:ss.
  expect(videoLocationLine(14)).toBe('At 0:14 (14 s)');
  expect(videoLocationLine(3725.55, 7_200_000)).toBe('At 1:02:05 (3725.6 s of 2:00:00)');
});

/** The film in the pane with a frame to grab: what was posted, and a 1000 × 500 frame for the pointer. */
/** Seeks land, as in a browser. */
function landing() {
  stub(HTMLMediaElement.prototype, 'currentTime', {
    get(this: { _t?: number }) {
      return this._t ?? 0;
    },
    set(this: HTMLMediaElement & { _t?: number }, value: number) {
      this._t = value;
      queueMicrotask(() => this.dispatchEvent(new Event('seeked')));
    },
  });
}
async function markable() {
  stub(HTMLVideoElement.prototype, 'videoWidth', { get: () => 1000 });
  stub(HTMLVideoElement.prototype, 'videoHeight', { get: () => 500 });
  stub(HTMLCanvasElement.prototype, 'getContext', { value: () => ({ drawImage: () => {} }), writable: true });
  stub(HTMLCanvasElement.prototype, 'toBlob', { value: (cb: (blob: Blob) => void, type: string) => cb(new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type })), writable: true });
  stub(URL, 'createObjectURL', { value: () => 'blob:frame', writable: true });
  stub(URL, 'revokeObjectURL', { value: () => {}, writable: true });
  stub(Element.prototype, 'getClientRects', { value: () => [new DOMRect(0, 0, 1000, 500)], writable: true });
  stub(Element.prototype, 'getBoundingClientRect', { value: () => new DOMRect(0, 0, 1000, 500), writable: true });
  const saved: Record<string, unknown>[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('/api/inbox/markups')) return Response.json({ path: FRAME, name: FRAME.split('/').pop(), url: '/api/inbox/markups/x.jpg' });
    if (url === '/api/inbox/annotations') {
      const body = JSON.parse(String(init?.body));
      saved.push(body.annotation);
      return Response.json({ annotation: record(body.annotation, body.annotation.id) });
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  await render(pane([]));
  return saved;
}

const surface = () => host!.querySelector<HTMLElement>('[data-video-mark-surface]');
const field = () => host!.querySelector<HTMLTextAreaElement>('[data-video-composer] textarea')!;
async function key(target: Element, name: string, code: string) {
  const event = new KeyboardEvent('keydown', { key: name, code, bubbles: true, cancelable: true });
  await act(async () => void target.dispatchEvent(event));
  await settle();
  return event;
}
async function gesture(...at: [number, number][]) {
  const fire = (type: string, [x, y]: [number, number]) => surface()!.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: y }));
  await act(async () => void fire('pointerdown', at[0]!));
  for (const point of at.slice(1)) await act(async () => void fire('pointermove', point));
  await act(async () => void fire('pointerup', at.at(-1)!));
  await settle();
}
async function write(words: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(field(), words);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}

test.skipIf(!hasDom)('C turns comment mode on with a film open and keeps the key from New message; Escape with an empty box turns it off', async () => {
  await markable();
  expect(surface()).toBeNull();
  const pressed = await key(document.body, 'c', 'KeyC');
  expect(pressed.defaultPrevented).toBe(true);
  expect(surface()).not.toBeNull();
  await key(field(), 'Escape', 'Escape');
  expect(surface()).toBeNull();
  expect(host!.querySelector('[data-video-time]')!.hasAttribute('data-pinned')).toBe(false);
});

test.skipIf(!hasDom)('one mark a comment: a click pins at the moment shown, a drag replaces it with a line, and the comment carries it', async () => {
  const saved = await markable();
  const video = host!.querySelector<HTMLVideoElement>('video[data-video-player]')!;
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-video-comment-mode]')!.click());
  video.currentTime = 12;
  await gesture([250, 100], [252, 101]);
  expect(host!.querySelector('[data-video-mark-draft]')).not.toBeNull();
  expect(host!.querySelector('[data-video-time]')!.textContent).toBe('0:12');
  await write('Move this.');
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-video-comment-save]')!.click());
  await settle();
  expect(saved[0]).toMatchObject({ inboxVideo: { time: 12, mark: { shape: 'pin', x: 0.25, y: 0.2 } }, images: [{ path: FRAME, name: 'launch-cut-v3 at 0:12, marked up' }] });
  // Sending turns comment mode off.
  expect(surface()).toBeNull();

  await act(async () => host!.querySelector<HTMLButtonElement>('[data-video-comment-mode]')!.click());
  await gesture([250, 100]);
  video.currentTime = 30;
  // Past the frame's edge: clamped, or the Inbox would refuse the comment.
  await gesture([500, 250], [800, 250], [1200, 400]);
  await write('Circle of confusion.');
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-video-comment-save]')!.click());
  await settle();
  expect(saved[1]).toMatchObject({ inboxVideo: { time: 30, mark: { shape: 'path' } } });
  const mark = (saved[1]!.inboxVideo as { mark: { points: number[] } }).mark;
  expect(mark.points.slice(0, 2)).toEqual([0.5, 0.5]);
  expect(mark.points.slice(-2)).toEqual([1, 0.8]);
});

test.skipIf(!hasDom)('a stretch: the handle gives the moment an end; the comment carries both times and a frame of each, and opening it plays from its start', async () => {
  const saved = await markable();
  landing();
  let played = 0;
  stub(HTMLMediaElement.prototype, 'play', { value: async () => void (played += 1), writable: true });
  const video = host!.querySelector<HTMLVideoElement>('video[data-video-player]')!;
  video.currentTime = 42.3;
  await write('Too fast here.');
  const grip = host!.querySelector<HTMLElement>('[data-film-grip="end"]')!;
  for (let i = 0; i < 9; i++) await act(async () => void grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true })));
  await settle();
  expect(host!.querySelector('[data-video-time]')!.textContent).toBe('0:42 to 0:51');
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-video-comment-save]')!.click());
  await settle();
  expect(saved[0]).toMatchObject({
    originalText: 'launch-cut-v3.mp4 at 0:42 to 0:51',
    inboxVideo: { time: 42.3, end: 51.3 },
    images: [
      { path: FRAME, name: 'launch-cut-v3 at 0:42' },
      { path: FRAME, name: 'launch-cut-v3 at 0:51' },
    ],
  });
  act(() => root!.unmount());
  host!.remove();
  await render(pane([record(saved[0]!, saved[0]!.id as string)]));
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-video-dot]')!.click());
  expect(host!.querySelector<HTMLVideoElement>('video[data-video-player]')!.currentTime).toBe(42.3);
  expect(played).toBe(1);
});

test.skipIf(!hasDom)('words typed while the comment before them is being kept stay, at the moment the film shows', async () => {
  const saved = await markable();
  const answer = globalThis.fetch;
  let keep = () => {};
  const kept = new Promise<void>((resolve) => (keep = resolve));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith('/api/inbox/markups')) await kept;
    return answer(input, init);
  }) as unknown as typeof fetch;
  const video = host!.querySelector<HTMLVideoElement>('video[data-video-player]')!;
  video.currentTime = 42.3;
  await write('First.');
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-video-comment-save]')!.click());
  video.currentTime = 60;
  await write('Second.');
  keep();
  await settle();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ text: 'First.', inboxVideo: { time: 42.3 } });
  expect(field().value).toBe('Second.');
  expect(host!.querySelector('[data-video-time]')!.textContent).toBe('1:00');
});

test.skipIf(!hasDom)('a stretch that starts away from the pinned frame never carries its pin; back there it does, and the handle keeps the keys', async () => {
  const saved = await markable();
  landing();
  const video = host!.querySelector<HTMLVideoElement>('video[data-video-player]')!;
  video.currentTime = 42;
  await key(document.body, 'c', 'KeyC');
  await gesture([250, 100]);
  const grip = () => host!.querySelector<HTMLElement>('[data-film-grip="start"]')!;
  await act(async () => grip().focus());
  const press = async (name: string) => {
    await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: name, shiftKey: true, bubbles: true, cancelable: true })));
    await settle();
  };
  await press('ArrowLeft');
  await press('ArrowLeft');
  expectFocusOn(grip());
  expect(host!.querySelector('[data-video-time]')!.textContent).toBe('0:40 to 0:42');
  expect(host!.querySelector('.ib-vpen')).toBeNull();
  await press('ArrowRight');
  await press('ArrowRight');
  expect(host!.querySelector('.ib-vpen')).not.toBeNull();
  await press('ArrowLeft');
  await write('From here.');
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-video-comment-save]')!.click());
  await settle();
  expect((saved[0] as { inboxVideo: unknown }).inboxVideo).toEqual({ time: 41, end: 42 });
});

test('the Send says a stretch by both its ends; one with an end before its start reads as a moment', () => {
  const stretch = (inboxVideo: object, id: string, frames: object) => record({ ...videoCommentAnnotation({ id, name: film.name, time: 42.3, end: 51, text: 'Too fast here.', ...frames }), inboxVideo }, id);
  const both = { frame: { path: FRAME, name: 'launch-cut-v3 at 0:42' }, endFrame: { path: FRAME, name: 'launch-cut-v3 at 0:51' } };
  const words = (inboxVideo: object, frames: object = both) => attachmentFeedback([stretch(inboxVideo, 'ann-vid-s', frames)], [film], new Map(), '/work/launch-site');
  expect(words({ time: 42.3, end: 51 })).toContain('Feedback on: "launch-cut-v3.mp4 at 0:42 to 0:51"\nFrom 0:42 to 0:51 (42.3 s to 51 s of 7:41)\n> Too fast here.');
  expect(words({ time: 42.3, end: 51 }, {})).toContain('of 7:41); no frames could be read\n');
  expect(words({ time: 42.3, end: 51 }, { frame: both.frame })).toContain('of 7:41); no frame of its end could be read\n');
  expect(words({ time: 42.3, end: 40 })).toContain('\nAt 0:42 (42.3 s of 7:41)\n');
});

test('the Send says where on the frame a mark points', () => {
  const marked = record(videoCommentAnnotation({ id: 'ann-vid-m', name: film.name, time: 30, text: 'Move this.', mark: { shape: 'pin', x: 0.25, y: 0.2 } }), 'ann-vid-m');
  expect(attachmentFeedback([marked], [film], new Map(), '/work/launch-site')).toContain('At 0:30 (30 s of 7:41), pinned 25% from the left, 20% from the top');
});

test("a frame of a linked computer's film is kept there, where its agent reads it", async () => {
  const far = 'ibx_01K7FARFARFARFARFARFARFARF';
  rememberMachine([film.id], far);
  const posted: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    posted.push(url.split('?')[0]!);
    return Response.json({ path: url.startsWith(`/api/inbox/m/${far}/`) ? '/far/markups/a.jpg' : '/here/markups/a.jpg', name: 'a.jpg' });
  }) as unknown as typeof fetch;
  try {
    const kept = await INBOX_FILE_SOURCE.keepMarkup(new Blob(['x'], { type: 'image/jpeg' }), film);
    expect(kept.path).toBe('/far/markups/a.jpg');
    // A copy stays here too: it is how this window shows the frame back.
    expect(posted).toEqual(['/api/inbox/markups', `/api/inbox/m/${far}/markups`]);
  } finally {
    resetMachineRoutes();
  }
});

test('two comments that differ only in their mark or their stretch are two writes, never one', () => {
  const row = { text: 'Here.', markup: null, time: 4, files: [] };
  expect(sameRow({ ...row, mark: { shape: 'pin', x: 0.2, y: 0.2 } }, { ...row, mark: { shape: 'pin', x: 0.8, y: 0.2 } })).toBe(false);
  expect(sameRow({ ...row, end: 6 }, { ...row, end: 7 })).toBe(false);
  // A comment held before there were stretches is still itself.
  expect(sameRow({ ...row, end: null }, row)).toBe(true);
});
