/**
 * The mark of a file being worked on: it went out between an edit and its save, stayed after the end, or ran for ever
 * when the end never came (the line was down). Newer text that could not be read left the old one there as if current,
 * and saves that came faster than a slow line reads never landed. An agent that only read the file was named its editor.
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { AttachmentView } from '../api';
import type { InboxFileSource } from '../fileSource';
import type { FileStage } from '../fileStage';

const hasDom = typeof document !== 'undefined';
const { useLiveFile } = (hasDom ? await import('./useLiveFile') : {}) as typeof import('./useLiveFile');
const { CardWords, FileCardLive } = (hasDom ? await import('./fileCard') : {}) as typeof import('./fileCard');
const { useAttachmentView } = (hasDom ? await import('../thread/useAttachmentView') : {}) as typeof import('../thread/useAttachmentView');
const { InboxApiError } = (hasDom ? await import('../api') : {}) as typeof import('../api');
const { takeRunStepsFrame } = (hasDom ? await import('../data/runSteps') : {}) as typeof import('../data/runSteps');
const { InboxFileSourceProvider } = (hasDom ? await import('../fileSource') : {}) as typeof import('../fileSource');
const { attachmentBlocks } = (hasDom ? await import('../attachments') : {}) as typeof import('../attachments');

const attachment = { id: 'att_01MAZJNB4JJDXREQJE9JKRGSQY', kind: 'markdown', name: 'plan.md' } as unknown as InboxAttachmentState;
const viewOf = (text: string) => ({ attachment, version: 'current', text, content_sha256: text }) as unknown as AttachmentView;
const agent = { host: 'claude-code', name: 'Claude Code' };
const edits = { agent, reads: false };
let disk = viewOf('They swap at ten.');
let composing = false;
let spoken: string[] = [];

function Pane() {
  const [view, show] = useState(disk);
  const [scroll, setScroll] = useState<HTMLElement | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const blocks = attachmentBlocks('markdown', view.text, 'plan.md');
  const { layer } = useLiveFile({ attachment, view, kind: 'markdown', on: true, blocks, scroll, area, show, failed: () => {}, announce: (text) => spoken.push(text), holding: () => composing });
  return (
    <div ref={area}>
      <div ref={setScroll}>
        {blocks.map((block) => <p key={block.id} data-block-id={block.id}>{block.content}</p>)}
        {layer}
      </div>
    </div>
  );
}

let root: Root | null = null;
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  document.body.replaceChildren();
});

const said = (file: object) => act(async () => takeRunStepsFrame(JSON.stringify({ launch_id: attachment.id, file })));
const pass = (ms: number) => act(async () => void (await new Promise((done) => setTimeout(done, ms))));
const marked = () => document.querySelector('.ib-live-presence')!.hasAttribute('data-on');

/** The pane's own read and the live one together, as AttachmentPane has them. */
function WholePane({ stage, sha }: { stage: FileStage; sha: string }) {
  const file = { ...attachment, unavailable: null, current: { sha256: sha } } as unknown as InboxAttachmentState;
  const { view, error, tooLarge, showNewer, failed, refreshRef } = useAttachmentView(stage, file, 'current');
  const [scroll, setScroll] = useState<HTMLElement | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const blocks = view ? attachmentBlocks('markdown', view.text, 'plan.md') : [];
  const { refresh, layer } = useLiveFile({ attachment: file, view, kind: 'markdown', on: view !== null, blocks, scroll, area, show: showNewer, failed, announce: () => {}, holding: () => composing });
  refreshRef.current = refresh;
  return (
    <div ref={area}>
      {error && <p role="alert">{error}</p>}
      {tooLarge && <p>Download</p>}
      <div ref={setScroll}>
        {blocks.map((block) => <p key={block.id} data-block-id={block.id}>{block.content}</p>)}
        {view && layer}
      </div>
    </div>
  );
}

async function open(view: InboxFileSource['view'] = async () => disk) {
  composing = false;
  spoken = [];
  disk = viewOf('They swap at ten.');
  const host = document.body.appendChild(document.createElement('div'));
  const source = { view } as unknown as InboxFileSource;
  await act(async () => {
    root = createRoot(host);
    root.render(<InboxFileSourceProvider source={source}><Pane /></InboxFileSourceProvider>);
  });
}

test.skipIf(!hasDom)('the mark holds through a save and goes at the end', async () => {
  await open();
  await said({ state: 'working', ...edits, left: 35_000, old: 'They swap at ten.' });
  disk = viewOf('They swap at ten. Then at noon.');
  await said({ state: 'saved', sha256: disk.content_sha256, ...edits, left: 35_000 });
  await pass(200);
  expect(document.body.textContent).toContain('Then at noon.');
  expect(marked()).toBe(true);
  await said({ state: 'still' });
  expect(marked()).toBe(false);
});

test.skipIf(!hasDom)('an end that never came runs out in the window', async () => {
  await open();
  await said({ state: 'working', ...edits, left: 300, old: 'They swap at ten.' });
  expect(marked()).toBe(true);
  await pass(2_000);
  expect(marked()).toBe(false);
});

test.skipIf(!hasDom)('a save nobody works on brings its text and no mark', async () => {
  await open();
  disk = viewOf('They swap at nine.');
  await said({ state: 'saved', sha256: disk.content_sha256 });
  await pass(200);
  expect(document.body.textContent).toContain('at nine.');
  expect(marked()).toBe(false);
});

async function openWhole(read: () => Promise<AttachmentView>) {
  composing = false;
  disk = viewOf('They swap at ten.');
  const host = document.body.appendChild(document.createElement('div'));
  const source = { view: read } as unknown as InboxFileSource;
  const stage = { drawKept: () => null, read } as unknown as FileStage;
  const draw = (sha: string) => act(async () => root!.render(<InboxFileSourceProvider source={source}><WholePane stage={stage} sha={sha} /></InboxFileSourceProvider>));
  root = createRoot(host);
  await draw(disk.content_sha256!);
  await pass(20);
  expect(document.body.textContent).toContain('at ten.');
  return draw;
}

test.skipIf(!hasDom)('a file that grew too large gives way to its download, once no comment is being written on it', async () => {
  let answer = async () => disk;
  const draw = await openWhole(() => answer());
  answer = () => Promise.reject(new InboxApiError(413, 'attachment_too_large', 'Too large.'));
  composing = true;
  await draw('grown');
  await pass(300);
  expect(document.body.textContent).toBe('They swap at ten.');
  composing = false;
  await pass(500);
  expect(document.body.textContent).toBe('Download');
});

test.skipIf(!hasDom)('newer text that could not be read says so, and is read again when the line is back', async () => {
  let answer = async () => disk;
  const draw = await openWhole(() => answer());
  answer = () => Promise.reject(new TypeError('Failed to fetch'));
  await draw('newer');
  await pass(50);
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('The file could not be opened.');
  await act(async () => window.dispatchEvent(new Event('online')));
  await pass(50);
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
  disk = viewOf('They swap at noon.');
  answer = async () => disk;
  await pass(4_300);
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.textContent).toContain('at noon.');
}, 10_000);

test.skipIf(!hasDom)('saves faster than a slow line reads still land, and the last one is the text that stays', async () => {
  await open((_file, _version, signal) => new Promise((done, fail) => {
    const now = disk;
    const timer = setTimeout(() => done(now), 120);
    signal?.addEventListener('abort', () => (clearTimeout(timer), fail(signal.reason)));
  }));
  for (let i = 1; i <= 8; i++) {
    disk = viewOf(`They swap at ten. Save ${i}.`);
    await said({ state: 'saved', sha256: disk.content_sha256, ...edits, left: 35_000 });
    await pass(60);
  }
  expect(document.body.textContent).toContain('Save');
  await pass(1_500);
  expect(document.body.textContent).toContain('Save 8.');
}, 10_000);

test.skipIf(!hasDom)('newer text that waits is said once, however many saves come', async () => {
  await open();
  composing = true;
  for (let i = 1; i <= 3; i++) {
    disk = viewOf(`They swap at ten. Save ${i}.`);
    await said({ state: 'saved', sha256: disk.content_sha256, ...edits, left: 35_000 });
    await pass(50);
  }
  expect(spoken).toHaveLength(1);
  composing = false;
  await pass(1_000);
  expect(document.body.textContent).toContain('Save 3.');
}, 10_000);

test.skipIf(!hasDom)('beside a save, an agent that only reads is no editor, and one an older machine does not say it of is not named', async () => {
  const before = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    constructor(private seen: IntersectionObserverCallback) {}
    observe() { this.seen([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver); }
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  // happy-dom rejects a promise nobody holds when an animation is cancelled; browsers do not.
  const { cancel } = Animation.prototype;
  Animation.prototype.cancel = () => {};
  try {
    disk = viewOf('They swap at ten.');
    const file = { ...attachment, unavailable: null, sent_sha256: 'sent', current: null } as unknown as InboxAttachmentState;
    const host = document.body.appendChild(document.createElement('div'));
    const source = { view: async () => disk } as unknown as InboxFileSource;
    await act(async () => {
      root = createRoot(host);
      root.render(<InboxFileSourceProvider source={source}><Pane /><FileCardLive sent={file} on>{(card) => <p ref={card.box} data-card=""><CardWords card={card} own="Markdown, 2 KB" /></p>}</FileCardLive></InboxFileSourceProvider>);
    });
    const card = () => document.querySelector('[data-card]')!.textContent;
    const logo = () => document.querySelector('.ib-live-agent') !== null;
    let i = 0;
    const each = async (who: object) => {
      disk = viewOf(`They swap at ten. Save ${++i}.`);
      await said({ state: 'saved', sha256: disk.content_sha256, size: 1, mtime: `2026-01-01T00:00:0${i}Z`, ...who, left: 35_000 });
      await pass(700);
      return [card(), logo()];
    };
    expect(await each({ agent, reads: true })).toEqual(['Claude Code · reading', false]);
    expect(await each({ agent })).toEqual(['Markdown, 2 KB', false]);
    expect(await each({ agent, reads: false })).toEqual(['Claude Code · editing', true]);
    await said({ state: 'working', agent, reads: true, left: 35_000 });
    expect([card(), logo()]).toEqual(['Claude Code · reading', false]);
  } finally {
    act(() => root?.unmount());
    globalThis.IntersectionObserver = before;
    Animation.prototype.cancel = cancel;
  }
}, 10_000);
