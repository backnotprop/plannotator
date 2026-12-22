/**
 * Attachments of any kind in the window (DOM_TESTS=1 for the rendering
 * tests): an image shows inline in the message AND as a tile with its
 * thumbnail, both from the attachment's own image route; a PDF, a plain
 * file and a kind this window does not know are Download links; the image
 * pane draws the image and a comment box. And the feedback a Send carries:
 * an image comment names its marked-up copy, a code comment its lines.
 */
import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAnnotationRecord, InboxAttachmentState } from '@plannotator/core/inbox-types';
import { attachmentFeedback, codeCommentAnnotation, imageCommentAnnotation } from './attachments';
import { inboxImageSrcResolver } from './images';
import { parseSheet } from '../ui/scripts/build-inbox-thread-css';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { AttachmentPane } = (hasDom ? await import('./components/AttachmentPane') : {}) as typeof import('./components/AttachmentPane');
const { AttachmentTiles } = (hasDom ? await import('./components/AttachmentTiles') : {}) as typeof import('./components/AttachmentTiles');

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
});

async function render(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(node);
  });
}

const base = {
  named_path: null,
  sent_sha256: 'a'.repeat(64),
  sent_at: '2026-10-10T10:00:00.000Z',
  sent_mtime: '2026-10-10T10:00:00.000Z',
  message_id: 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ',
  changed_since_sent: false,
  unavailable: null,
};

function file(id: string, name: string, kind: string, extra: Partial<InboxAttachmentState> = {}): InboxAttachmentState {
  return {
    ...base,
    id,
    name,
    path: `/work/api/${name}`,
    kind: kind as InboxAttachmentState['kind'],
    size: 81_000,
    current: { sha256: 'a'.repeat(64), size: 81_000, mtime: base.sent_mtime },
    ...extra,
  };
}

const shot = file('att_01K7AAAAAAAAAAAAAAAAAAAAAA', 'checkout.png', 'image', { media_type: 'image/png', width: 1280, height: 800 });
const spec = file('att_01K7BBBBBBBBBBBBBBBBBBBBBB', 'payments-api.pdf', 'pdf', { media_type: 'application/pdf' });
const zip = file('att_01K7CCCCCCCCCCCCCCCCCCCCCC', 'fixtures.zip', 'file');
// A kind a newer Inbox might write: this window treats it as a file to download.
const future = file('att_01K7DDDDDDDDDDDDDDDDDDDDDD', 'clip.holo', 'hologram');

test.skipIf(!hasDom)('an image shows inline in the message and as a tile with its thumbnail, both from its image route', async () => {
  const opened: string[] = [];
  await render(<AttachmentTiles attachments={[shot, spec]} annotationCounts={new Map([[shot.path, 2]])} onOpen={(a) => opened.push(a.id)} />);
  const route = `/api/inbox/attachments/${shot.id}/image`;
  const inline = host!.querySelector<HTMLButtonElement>(`[data-gallery-image="${shot.id}"]`)!;
  expect(inline).not.toBeNull();
  // (happy-dom fails every image load, so the frame's src is read off the frame.)
  // A frame is a few hundred pixels wide: the 1280-wide picture loads as a copy 800 wide.
  expect(inline.querySelector('.ib-gal-frame')!.getAttribute('data-src')).toBe(`${route}?h=${'a'.repeat(64)}&w=800`);
  expect(inline.getAttribute('aria-label')).toBe('View checkout.png, PNG image, 2 comments');
  expect(inline.textContent).toContain('1280 × 800');
  const tile = host!.querySelector<HTMLButtonElement>(`button[data-attachment-id="${shot.id}"]`)!;
  // The 30-pixel icon loads a copy 128 wide, not the 1280-wide picture (images.ts `drawnImageUrl`).
  expect(tile.querySelector('.ib-thumb img')!.getAttribute('src')).toBe(`${route}?h=${'a'.repeat(64)}&w=128`);
  await act(async () => inline.click());
  await act(async () => tile.click());
  expect(opened).toEqual([shot.id, shot.id]);
});

// A tab with dozens of big screenshots died of decoding them at full size: where the window draws a picture small,
// it asks for a smaller copy; a picture that is already small, or of unknown size, loads as it is.
test.skipIf(!hasDom)('the gallery and the tile icons load a big picture as a smaller copy, lazily and decoded async', async () => {
  const big = file('att_01K7EEEEEEEEEEEEEEEEEEEEEE', 'wide.png', 'image', { media_type: 'image/png', width: 3840, height: 2242 });
  const small = file('att_01K7FFFFFFFFFFFFFFFFFFFFFF', 'small.png', 'image', { media_type: 'image/png', width: 640, height: 400 });
  const unknown = file('att_01K7GGGGGGGGGGGGGGGGGGGGGG', 'unknown.png', 'image', { media_type: 'image/png' });
  await render(<AttachmentTiles attachments={[big, small, unknown]} annotationCounts={new Map()} onOpen={() => {}} />);
  // (happy-dom fails every image load, so the gallery's src is read off its frame.)
  const gallery = (a: InboxAttachmentState) => host!.querySelector(`[data-gallery-image="${a.id}"] .ib-gal-frame`)!.getAttribute('data-src');
  const icon = (a: InboxAttachmentState) => host!.querySelector(`button[data-attachment-id="${a.id}"] .ib-thumb img`)!;
  const route = (a: InboxAttachmentState) => `/api/inbox/attachments/${a.id}/image?h=${'a'.repeat(64)}`;
  expect(gallery(big)).toBe(`${route(big)}&w=800`);
  expect(icon(big).getAttribute('src')).toBe(`${route(big)}&w=128`);
  expect(gallery(small)).toBe(route(small));
  expect(icon(small).getAttribute('src')).toBe(`${route(small)}&w=128`);
  expect(gallery(unknown)).toBe(route(unknown));
  expect(icon(unknown).getAttribute('src')).toBe(route(unknown));
  for (const img of host!.querySelectorAll('.ib-thumb img')) {
    expect(img.getAttribute('loading')).toBe('lazy');
    expect(img.getAttribute('decoding')).toBe('async');
  }
});

test.skipIf(!hasDom)('a PDF, a plain file and an unknown kind are Download links, never opened in the window', async () => {
  await render(<AttachmentTiles attachments={[spec, zip, future]} annotationCounts={new Map()} onOpen={() => {}} />);
  for (const attachment of [spec, zip, future]) {
    const link = host!.querySelector<HTMLAnchorElement>(`[data-attachment-id="${attachment.id}"]`)!;
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe(`/api/inbox/attachments/${attachment.id}/download`);
    expect(link.getAttribute('download')).toBe(attachment.name);
    expect(link.getAttribute('data-attachment-kind')).toBe(attachment === spec ? 'pdf' : 'file');
  }
  expect(host!.querySelector('[data-image-gallery]')).toBeNull();
  // A changed or missing current file downloads the version that was sent.
  act(() => root!.unmount());
  host!.remove();
  await render(<AttachmentTiles attachments={[{ ...zip, unavailable: { code: 'attachment_missing', message: 'gone' }, current: null }]} annotationCounts={new Map()} onOpen={() => {}} />);
  expect(host!.querySelector(`[data-attachment-id="${zip.id}"]`)!.getAttribute('href')).toBe(`/api/inbox/attachments/${zip.id}/download?version=sent`);
});

test.skipIf(!hasDom)('the image pane draws the image from its route and offers a comment box with Mark up; no text is fetched', async () => {
  const fetched: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    fetched.push(String(input));
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  const noop = () => {};
  await render(
    <AttachmentPane
      attachment={shot}
      attachments={[shot]}
      records={[]}
      agent="Claude Code"
      projectName="api"
      projectRoot="/work/api"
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
    />,
  );
  expect(host!.querySelector('.ib-imgstage')!.getAttribute('data-src')).toBe(`/api/inbox/attachments/${shot.id}/image?h=${'a'.repeat(64)}`);
  expect(host!.querySelector('[data-image-composer] textarea')).not.toBeNull();
  // Mark up is its pencil alone (the person, 2026-12-16): named for screen readers, no words drawn beside it.
  const markupButton = host!.querySelector('[data-markup-open]')!;
  expect([markupButton.getAttribute('aria-label'), markupButton.textContent, markupButton.querySelectorAll('svg').length]).toEqual(['Mark up', '', 1]);
  await act(async () => host!.querySelector<HTMLButtonElement>('.ib-vhead [data-full-view-more]')!.click());
  expect(document.querySelector('[data-attachment-download]')!.getAttribute('href')).toBe(`/api/inbox/attachments/${shot.id}/download`);
  // An image is never read as text.
  expect(fetched.filter((url) => url.includes('/view'))).toEqual([]);
});

test.skipIf(!hasDom)('an open picture or film its mark trashes, then removes, is drawn no more and takes no comment; Restore draws it again in place', async () => {
  const { noteThreadMarks } = await import('./data/artifactMarks');
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
  const noop = () => {};
  const cases = [
    { thread: 'thr_01K7TTTTTTTTTTTTTTTTTTTTTA', file: file('att_01K7TTTTTTTTTTTTTTTTTTTTTA', 'board.png', 'image', { media_type: 'image/png', width: 1280, height: 800 }), drawn: '.ib-imgstage' },
    { thread: 'thr_01K7TTTTTTTTTTTTTTTTTTTTTB', file: file('att_01K7TTTTTTTTTTTTTTTTTTTTTB', 'walkthrough.mp4', 'video', { media_type: 'video/mp4' }), drawn: 'video' },
  ];
  for (const { thread, file: shown, drawn } of cases) {
    await render(
      <AttachmentPane attachment={shown} attachments={[shown]} records={[]} agent="Claude Code" projectName="api" projectRoot="/work/api"
        version="current" onVersion={noop} full={false} onToggleFull={noop} focusId={null} readOnly={false} onSaved={noop}
        onRemoved={noop} onOpenAt={noop} onClose={noop} strip={{ picks: 0, annotations: 0, onWriteReply: noop }} />,
    );
    const mark = { key: shown.name, ids: [shown.id], also: [] };
    const away = () => host!.querySelector('[data-file-away]')?.getAttribute('data-file-away') ?? null;
    expect(host!.querySelector(drawn)).not.toBeNull();
    await act(async () => noteThreadMarks(thread, { artifact_marks: [{ ...mark, trashed_at: '2026-12-18T10:00:00.000Z' }] }));
    expect(host!.querySelector(drawn)).toBeNull();
    expect(away()).toBe('trashed');
    expect(host!.querySelector('[data-artifact-restore-line]')?.textContent).toBe('Restore');
    expect(host!.querySelector('[data-image-composer], [data-fcomp-field], textarea')).toBeNull();
    await act(async () => noteThreadMarks(thread, { artifact_marks: [{ ...mark, trashed_at: '2026-12-18T10:00:00.000Z', removed_at: '2026-12-18T11:00:00.000Z' }] }));
    expect(away()).toBe('removed');
    expect(host!.querySelector('[data-file-away] [data-file-mark]')?.textContent).toBe('Removed Dec 18');
    expect(host!.querySelector('[data-file-away] .ib-removed .ib-nm')?.textContent).toBe(shown.name);
    expect(host!.querySelector('[data-file-away] svg')).toBeNull();
    await act(async () => noteThreadMarks(thread, { artifact_marks: [mark] }));
    expect(away()).toBeNull();
    expect(host!.querySelector(drawn)).not.toBeNull();
    act(() => root?.unmount());
    host?.remove();
  }
});

test.skipIf(!hasDom)('a removed file is one struck line, with no frame, Open or menu; a file in the trash keeps its box and Restore', async () => {
  const { noteThreadMarks } = await import('./data/artifactMarks');
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
  const thread = 'thr_01K7RRRRRRRRRRRRRRRRRRRRRR';
  const live = file('att_01K7RRRRRRRRRRRRRRRRRRRRRA', 'board.png', 'image', { media_type: 'image/png', width: 960, height: 600 });
  const trashed = file('att_01K7RRRRRRRRRRRRRRRRRRRRRB', 'board-old.png', 'image', { media_type: 'image/png', width: 960, height: 600 });
  const picture = file('att_01K7RRRRRRRRRRRRRRRRRRRRRC', 'night-shift.png', 'image', { media_type: 'image/png', width: 960, height: 600 });
  const log = file('att_01K7RRRRRRRRRRRRRRRRRRRRRD', 'replay.log', 'file');
  const film = file('att_01K7RRRRRRRRRRRRRRRRRRRRRE', 'walkthrough.mp4', 'video', { media_type: 'video/mp4' });
  const at = '2026-12-18T10:00:00.000Z', gone = '2026-12-18T11:00:00.000Z';
  noteThreadMarks(thread, { artifact_marks: [
    { key: trashed.name, ids: [trashed.id], also: [], trashed_at: at },
    ...[picture, log, film].map((f) => ({ key: f.name, ids: [f.id], also: [], trashed_at: at, removed_at: gone })),
  ] });
  const files = [live, trashed, picture, log, film];
  const pinOf = (a: InboxAttachmentState) => ({ threadId: thread, key: a.name });
  for (const placement of ['foot', 'header', 'coordinator'] as const) {
    await render(<AttachmentTiles attachments={files} annotationCounts={new Map()} onOpen={() => {}} pinOf={pinOf} placement={placement} />);
    for (const f of [picture, log, film]) {
      const lines = host!.querySelectorAll(`[data-removed-line][data-attachment-id="${f.id}"]`);
      expect(lines.length).toBe(1);
      const line = lines[0]!;
      expect(line.querySelector('.ib-nm')?.textContent).toBe(f.name);
      expect(line.querySelector('[data-file-mark]')?.textContent).toBe('Removed Dec 18');
      expect(line.querySelector('button, a, svg, img, .ib-open, .ib-gal-frame')).toBeNull();
      expect(line.parentElement!.querySelector(`[aria-label="More: ${f.name}"]`)).toBeNull();
      expect(host!.querySelector(`button[data-attachment-id="${f.id}"], a[data-attachment-id="${f.id}"], [data-open-in-tile="${f.id}"]`)).toBeNull();
    }
    const inGallery = host!.querySelector(`[data-gallery-image="${picture.id}"]`);
    if (placement === 'coordinator') expect(inGallery?.hasAttribute('data-removed-line')).toBe(true);
    else expect(inGallery).toBeNull();
    if (placement !== 'header') {
      const box = host!.querySelector(`[data-gallery-image="${trashed.id}"]`)!;
      expect(box.hasAttribute('data-gallery-gone')).toBe(true);
      expect(box.querySelector('.ib-gal-frame.ib-gal-gone')).not.toBeNull();
      expect(box.querySelector('[data-artifact-restore-line]')?.textContent).toBe('Restore');
    }
    if (placement !== 'coordinator') {
      expect(host!.querySelector(`.ib-att-gone[data-attachment-id="${trashed.id}"] [data-artifact-restore-line]`)?.textContent).toBe('Restore');
      expect(host!.querySelector(`[data-open-in-tile="${trashed.id}"] [aria-label="More: ${trashed.name}"]`)).not.toBeNull();
    }
    expect(host!.querySelectorAll('[data-removed-line]').length).toBe(3);
    act(() => root?.unmount());
    host?.remove();
    root = null;
  }
});

test.skipIf(!hasDom)('a text file too large to show (413 attachment_too_large) opens as the Download card', async () => {
  const log = file('att_01K7GGGGGGGGGGGGGGGGGGGGGG', 'worker.log', 'text');
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: 'worker.log is too large to show here.', code: 'attachment_too_large' }), {
      status: 413,
      headers: { 'Content-Type': 'application/json' },
    })) as unknown as typeof fetch;
  const noop = () => {};
  await render(
    <AttachmentPane
      attachment={log}
      attachments={[log]}
      records={[]}
      agent="Claude Code"
      projectName="api"
      projectRoot="/work/api"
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
    />,
  );
  await act(async () => {
    for (let i = 0; i < 100 && !host!.querySelector('[data-download-card]'); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  });
  const card = host!.querySelector('[data-download-card]')!;
  expect(card).not.toBeNull();
  expect(card.querySelector('a[download]')!.getAttribute('href')).toBe(`/api/inbox/attachments/${log.id}/download`);
  expect(host!.querySelector('[role="alert"]')).toBeNull();
});

function renderPane(attachment: InboxAttachmentState, options: { phone?: boolean; others?: InboxAttachmentState[]; records?: InboxAnnotationRecord[] } = {}) {
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
  const noop = () => {};
  return render(
    <AttachmentPane
      attachment={attachment}
      attachments={[attachment, ...(options.others ?? [])]}
      records={options.records ?? []}
      agent="Claude Code"
      projectName="api"
      projectRoot="/work/api"
      version="current"
      onVersion={noop}
      full={options.phone === true}
      fullLocked={options.phone === true}
      phone={options.phone}
      onToggleFull={noop}
      focusId={null}
      readOnly={false}
      onSaved={noop}
      onRemoved={noop}
      onOpenAt={noop}
      onClose={noop}
      strip={{ picks: 0, annotations: 0, onWriteReply: noop }}
    />,
  );
}

// Rows 47 and 61: a PDF takes no comments, so it has no panel beside it and no Comments count in a phone's full-screen toolbar.
test.skipIf(!hasDom)('a PDF has no comments panel or Comments button, unless other files have comments to list', async () => {
  await renderPane(spec);
  expect(host!.querySelector('[data-attachment-pane]')!.classList.contains('ib-nopanel')).toBe(true);
  act(() => root!.unmount());
  host!.remove();

  await renderPane(spec, { phone: true });
  expect(host!.querySelector('[data-download-card]')).not.toBeNull();
  expect(host!.querySelector('[data-full-view-comments]')).toBeNull();
  act(() => root!.unmount());
  host!.remove();

  // Another file's comment: the panel lists it, so a phone's toolbar keeps the count that opens it.
  const note = record(shot, imageCommentAnnotation({ id: 'ann-shot', name: 'checkout.png', text: 'Cut off.' }), 'ann-shot');
  await renderPane(spec, { phone: true, others: [shot], records: [note] });
  expect(host!.querySelector('[data-attachment-pane]')!.classList.contains('ib-nopanel')).toBe(false);
  const button = host!.querySelector<HTMLButtonElement>('[data-full-view-comments]')!;
  expect(button).not.toBeNull();
  expect(button.getAttribute('aria-label')).toMatch(/^Comments, \d+$/);
  const panel = host!.querySelector('.ib-apanel')!;
  expect(button.getAttribute('aria-controls')).toBe(panel.id);
  // The sheet's close, and Escape inside it, close it and give focus back to the button.
  await act(async () => button.click());
  expect(button.getAttribute('aria-expanded')).toBe('true');
  const close = panel.querySelector<HTMLButtonElement>('button[aria-label="Close the comments"]')!;
  await act(async () => close.click());
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expectFocusOn(button, 'the Comments button, after Close');
  await act(async () => button.click());
  await act(async () => {
    close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expectFocusOn(button, 'the Comments button, after Escape');
});

// Row 52: a 1×1 image was blown up to a block of one colour. A very wide picture shows whole, with no crop or fade, and
// never past its own size (the person, 2026-12-15; it was cropped to 4:1).
test.skipIf(!hasDom)('a tiny image draws at its own size in its thumbnail, and a very wide picture shows whole', async () => {
  const dot = file('att_01K7HHHHHHHHHHHHHHHHHHHHHH', 'dot.png', 'image', { media_type: 'image/png', width: 1, height: 1 });
  const pano = file('att_01K7JJJJJJJJJJJJJJJJJJJJJJ', 'pano.png', 'image', { media_type: 'image/png', width: 8000, height: 300 });
  await render(<AttachmentTiles attachments={[dot, pano, shot]} annotationCounts={new Map()} onOpen={() => {}} />);
  const thumb = (a: InboxAttachmentState) => host!.querySelector(`button[data-attachment-id="${a.id}"] .ib-thumb img`)!;
  expect(thumb(dot).hasAttribute('data-small')).toBe(true);
  expect(thumb(shot).hasAttribute('data-small')).toBe(false);
  const frame = (a: InboxAttachmentState) => host!.querySelector<HTMLElement>(`[data-gallery-image="${a.id}"] .ib-gal-frame`)!;
  expect(frame(pano).classList.contains('ib-wide')).toBe(true);
  expect(Number.parseFloat(frame(pano).style.aspectRatio)).toBeCloseTo(8000 / 300, 1);
  expect(frame(pano).closest<HTMLElement>('.ib-gal-w')!.style.maxWidth).toBe('min(100%, 8000px)');
  expect(readFileSync(join(import.meta.dir, 'inbox.css'), 'utf8')).not.toMatch(/ib-gal-frame\.ib-wide( img)?(::after)? \{[^}]*(cover|gradient)/);
  expect(frame(shot).classList.contains('ib-wide')).toBe(false);
});

// The phone rule that hid keyboard hints (`.ib-wide { display: none }`) also hid every wide picture's frame on a phone.
test.skipIf(!hasDom)("on a phone no display:none rule hides a wide picture's frame", async () => {
  const pano = file('att_01K7JJJJJJJJJJJJJJJJJJJJJJ', 'pano.png', 'image', { media_type: 'image/png', width: 8000, height: 300 });
  await render(<AttachmentTiles attachments={[pano, shot]} annotationCounts={new Map()} onOpen={() => {}} />);
  const frame = host!.querySelector<HTMLElement>(`[data-gallery-image="${pano.id}"] .ib-gal-frame`)!;
  expect(frame.classList.contains('ib-wide')).toBe(true);
  const hiding: string[] = [];
  parseSheet(readFileSync(join(import.meta.dir, 'inbox.css'), 'utf8')).walkAtRules('media', (media) => {
    if (!/max-width:\s*767px/.test(media.params)) return;
    media.walkRules((rule) => {
      if (!rule.nodes.some((node) => node.type === 'decl' && node.prop === 'display' && node.value === 'none')) return;
      hiding.push(...rule.selectors.filter((selector) => !selector.includes('::')));
    });
  });
  expect(hiding.length).toBeGreaterThan(0);
  // happy-dom cannot parse some selectors (a relative `:has(~ …)`): one of those counts if it names a class the frame has.
  const hides = (selector: string) => {
    try {
      return frame.closest(selector) !== null;
    } catch {
      return [...frame.classList].some((name) => new RegExp(`\\.${name}(?![\\w-])`).test(selector));
    }
  };
  expect(hiding.filter(hides)).toEqual([]);
});

function record(attachment: InboxAttachmentState, annotation: object, id: string): InboxAnnotationRecord {
  return {
    id,
    project_id: 'prj_x',
    thread_id: 'msg_x',
    message_id: attachment.message_id,
    attachment_id: attachment.id,
    path: attachment.path,
    version: 'current',
    annotation: annotation as Record<string, unknown>,
    created_at: base.sent_at,
    updated_at: base.sent_at,
    removed_at: null,
    sent_reply_id: null,
  };
}

test('the Send feedback carries an image comment with its marked-up copy, and a code comment with its lines', () => {
  const markupPath = `/home/me/.plannotator/inbox/markups/${'b'.repeat(64)}.png`;
  const code = file('att_01K7EEEEEEEEEEEEEEEEEEEEEE', 'retry.mjs', 'code');
  const outside = file('att_01K7FFFFFFFFFFFFFFFFFFFFFF', 'shot.png', 'image', { path: '/tmp/shots/shot.png' });
  const records = [
    record(shot, imageCommentAnnotation({ id: 'ann-img', name: 'checkout.png', text: 'The Pay button is cut off.', markup: { path: markupPath, name: 'checkout, marked up' } }), 'ann-img'),
    record(code, codeCommentAnnotation({ id: 'ann-code', lineStart: 12, lineEnd: 14, text: 'Five retries is too many.', code: 'export const MAX_ATTEMPTS = 5;\nexport const DELAY = 30;\nexport const JITTER = true;' }), 'ann-code'),
    record(outside, imageCommentAnnotation({ id: 'ann-out', name: 'shot.png', text: 'Wrong colour.' }), 'ann-out'),
  ];
  const feedback = attachmentFeedback(records, [shot, code, outside], new Map(), '/work/api');
  expect(feedback).toContain('## checkout.png');
  expect(feedback).toContain('The Pay button is cut off.');
  expect(feedback).toContain(`- [checkout, marked up] \`${markupPath}\``);
  expect(feedback).toContain('## retry.mjs');
  expect(feedback).toContain('(lines 12–14) Feedback on: "export const MAX_ATTEMPTS = 5; …"');
  expect(feedback).toContain('> Five retries is too many.');
  // A file attached from outside the project is named by its absolute path.
  expect(feedback).toContain('## /tmp/shots/shot.png');
});

test('a marked-up copy shows back through the Inbox route by its name only', () => {
  const name = `${'c'.repeat(64)}.png`;
  expect(inboxImageSrcResolver(`/home/me/.plannotator/inbox/markups/${name}`)).toBe(`/api/inbox/markups/${name}`);
  expect(inboxImageSrcResolver('/etc/passwd')).toBe('/api/image?path=%2Fetc%2Fpasswd');
});
