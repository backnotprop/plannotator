/**
 * Unsent comment words a host controls (DOM_TESTS=1), through the REAL Viewer, highlighter, picture viewer and diagram
 * card: `resetCommentDrafts()` and the host store (`configurePlannotatorUI({ commentDraftStore })`).
 *
 * Failures to catch:
 * - the next person opens a box on the same words, the same picture region or the same diagram part and sees the
 *   last person's words;
 * - a "Draft" mark from the last session is painted on the next mount;
 * - a box left open across the reset writes the last person's words back when it closes;
 * - with a host store, a box on words, a picture or a diagram part keeps its words in this window's memory instead,
 *   does not read them back from the store, or leaves them there after a Comment or a discard;
 * - a key the host store sees carries the document's words, its address or a part's label.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Annotation } from '../types';
import { resetCommentCardPolicy, setCommentCardEnabled, setVisibleCommentDrafts } from '../utils/commentCardPolicy';

const hasDom = typeof document !== 'undefined';
const viewerModule = hasDom ? await import('./Viewer') : null;
const parserModule = hasDom ? await import('../utils/parser') : null;
const popoverModule = hasDom ? await import('./CommentPopover') : null;
const { DiagramComposer } = hasDom ? await import('./diagram/DiagramComposer') : ({} as typeof import('./diagram/DiagramComposer'));
const { CommentDraftScopeContext } = await import('../utils/commentDraftScope');
const { configurePlannotatorUI } = await import('../configure');
const { setCommentDraftStore, commentDraftHostKey } = await import('../utils/commentDraftStore');
import type { CommentDraftStore, StoredCommentDraft } from '../utils/commentDraftStore';
const { CommentDraftHostContext } = await import('./CommentDraftHost');
import type { CommentDraftHost, HostCommentDraft } from './CommentDraftHost';

const PHRASE = 'waits for an event';
const MARKDOWN = [
  '# Routines',
  '',
  `The routine ${PHRASE} that only fires on a refund.`,
  '',
  '![Job status colors](figures/status-colors.png)',
  '',
].join('\n');
const STAGE = { left: 0, top: 0, width: 1000, height: 600 };

let root: Root | null = null;
let host: HTMLElement | null = null;
let originalRects: typeof HTMLElement.prototype.getClientRects | undefined;

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

beforeEach(() => {
  if (!hasDom) return;
  originalRects = HTMLElement.prototype.getClientRects;
  HTMLElement.prototype.getClientRects = function (this: HTMLElement) {
    if (this.tagName === 'MARK') return [new DOMRect(120, 40, 140, 20)] as unknown as DOMRectList;
    return originalRects!.call(this);
  };
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  resetCommentCardPolicy();
  setCommentDraftStore(null);
  if (hasDom) {
    if (originalRects) HTMLElement.prototype.getClientRects = originalRects;
    document.body.replaceChildren();
    window.getSelection()?.removeAllRanges();
  }
});

let docs = 0;
async function mountViewer(again = false): Promise<HTMLElement> {
  if (!again) docs += 1;
  const Viewer = viewerModule!.Viewer;
  function Host() {
    const [annotations, setAnnotations] = useState<Annotation[]>([]);
    return (
      <Viewer
        blocks={parserModule!.parseMarkdownToBlocks(MARKDOWN)}
        markdown={MARKDOWN}
        annotations={annotations}
        onAddAnnotation={(a) => setAnnotations((list) => [...list, a])}
        onSelectAnnotation={() => {}}
        selectedAnnotationId={null}
        mode="comment"
        inputMethod="drag"
        taterMode={false}
        stickyActions={false}
        disableCodePathValidation
        imageLightboxStepping
        imageRegionComments
        sourceInfo={`/docs/reset-${docs}.md`}
      />
    );
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<Host />);
  });
  await settle();
  return host!;
}

async function unmountViewer(): Promise<void> {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
}

async function selectPhrase(container: HTMLElement): Promise<void> {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let node: Text | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.textContent?.includes(PHRASE)) { node = n as Text; break; }
  }
  if (!node) throw new Error('phrase not found');
  const start = node.textContent!.indexOf(PHRASE);
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, start + PHRASE.length);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const article = node.parentElement!.closest('article') ?? container;
  await act(async () => { article.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true })); });
  await settle();
}

const popover = () => document.querySelector<HTMLElement>('[data-comment-popover]');
const badges = () => [...document.querySelectorAll('[data-comment-draft-badge]')];
const draftMarks = (container: HTMLElement) => [...container.querySelectorAll('mark.annotation-highlight.comment-draft')];

async function typeInto(field: HTMLTextAreaElement, words: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(field, words);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function closeBox(): Promise<void> {
  const chevron = popover()!.querySelector<HTMLButtonElement>('[data-comment-card-close]')
    ?? popover()!.querySelector<HTMLButtonElement>('button[title="Close"]');
  await act(async () => chevron!.click());
  await settle();
}

async function press(el: HTMLElement, key: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  });
  await settle();
}

async function pointer(target: HTMLElement, type: string, x: number, y: number) {
  await act(async () => {
    target.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: x, clientY: y, button: 0, pointerType: 'mouse', bubbles: true, cancelable: true }));
  });
}

/** Open the picture viewer, give the stage a box and the image its own size, turn on Region. */
async function openRegionTool(): Promise<HTMLElement> {
  const image = document.querySelector<HTMLImageElement>('article img.cursor-zoom-in')!;
  await act(async () => image.click());
  await settle();
  const stage = document.querySelector<HTMLElement>('[data-lightbox-stage]')!;
  stage.getBoundingClientRect = () =>
    ({ ...STAGE, right: STAGE.width, bottom: STAGE.height, x: 0, y: 0, toJSON() {} }) as DOMRect;
  const img = stage.querySelector<HTMLImageElement>('[data-lightbox-image]')!;
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 2000 });
  Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 1000 });
  await act(async () => { img.dispatchEvent(new Event('load')); });
  const region = document.querySelector<HTMLButtonElement>('[data-region-tool="region"]')!;
  await act(async () => region.click());
  return stage;
}

async function drawBox(stage: HTMLElement, from: [number, number], to: [number, number]): Promise<HTMLTextAreaElement> {
  await pointer(stage, 'pointerdown', from[0], from[1]);
  await pointer(stage, 'pointermove', (from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
  await pointer(stage, 'pointermove', to[0], to[1]);
  await pointer(stage, 'pointerup', to[0], to[1]);
  await settle();
  const el = document.querySelector<HTMLTextAreaElement>('[data-comment-popover] textarea');
  if (!el) throw new Error('region composer missing');
  return el;
}

async function showDiagramCard(scope: string, label: string): Promise<HTMLTextAreaElement> {
  const element = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  if (!root) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  await act(async () => root!.render(
    <CommentDraftScopeContext.Provider value={scope}>
      <DiagramComposer
        draft={{ primary: { element, target: { family: 'flowchart', kind: 'node', id: 'A', label } }, additional: [], sourceLine: [3, 3] }}
        anchorRect={{ left: 10, top: 10, width: 20, height: 20 }}
        hostWidth={800}
        sourceDirty={false}
        submitting={false}
        error={null}
        onSubmit={() => {}}
        onCancel={() => {}}
      />
    </CommentDraftScopeContext.Provider>,
  ));
  return document.querySelector<HTMLTextAreaElement>('[data-comment-card] textarea')!;
}

describe.if(hasDom)('resetCommentDrafts', () => {
  test('words on a selection: after the reset no Draft mark comes back and the same words open an empty box', async () => {
    setCommentCardEnabled(true);
    setVisibleCommentDrafts(true);
    let container = await mountViewer();
    await selectPhrase(container);
    await typeInto(popover()!.querySelector('textarea')!, 'Say which plans.');
    await closeBox();
    expect(badges()).toHaveLength(1);

    await unmountViewer();
    popoverModule!.resetCommentDrafts();
    container = await mountViewer(true);
    expect(badges()).toHaveLength(0);
    expect(draftMarks(container)).toHaveLength(0);
    await selectPhrase(container);
    expect(popover()!.querySelector('textarea')!.value).toBe('');
  });

  test('a box left open across the reset does not write its words back when it closes', async () => {
    let container = await mountViewer();
    await selectPhrase(container);
    await typeInto(popover()!.querySelector('textarea')!, 'Half a thought');
    popoverModule!.resetCommentDrafts();
    await closeBox();
    await unmountViewer();

    container = await mountViewer(true);
    await selectPhrase(container);
    expect(popover()!.querySelector('textarea')!.value).toBe('');
  });

  test('a picture region: after the reset the same box opens empty', async () => {
    await mountViewer();
    let stage = await openRegionTool();
    const first = await drawBox(stage, [100, 150], [300, 250]);
    await typeInto(first, 'the paused box should be grey');
    await press(first, 'Escape');
    // Kept, before the reset (the same box gives the words back).
    const kept = await drawBox(stage, [100, 150], [300, 250]);
    expect(kept.value).toBe('the paused box should be grey');
    await press(kept, 'Escape');

    await unmountViewer();
    popoverModule!.resetCommentDrafts();
    await mountViewer(true);
    stage = await openRegionTool();
    expect((await drawBox(stage, [100, 150], [300, 250])).value).toBe('');
  });

  test('a diagram part: after the reset its card opens empty', async () => {
    setCommentCardEnabled(true);
    await typeInto(await showDiagramCard('reset/plan.md', 'Start'), 'Start sooner.');
    await act(async () => root!.render(<></>));
    expect((await showDiagramCard('reset/plan.md', 'Start')).value).toBe('Start sooner.');
    await act(async () => root!.render(<></>));

    popoverModule!.resetCommentDrafts();
    expect((await showDiagramCard('reset/plan.md', 'Start')).value).toBe('');
  });
});

/** A host store over a Map (as one over local storage would be), logging every call. */
function fakeStore() {
  const entries = new Map<string, StoredCommentDraft>();
  const calls: Array<[string, string]> = [];
  const store: CommentDraftStore = {
    get: (key) => { calls.push(['get', key]); return entries.get(key); },
    set: (key, draft) => { calls.push(['set', key]); entries.set(key, draft); },
    delete: (key) => { calls.push(['delete', key]); entries.delete(key); },
    reset: () => { calls.push(['reset', '']); entries.clear(); },
  };
  const keysOf = (op: string) => [...new Set(calls.filter(([o]) => o === op).map(([, k]) => k))];
  return { store, entries, calls, keysOf };
}

describe.if(hasDom)('a host store for unsent comment words', () => {
  test('words on a selection: typed words go to `set` under a key with no document text, come back through `get`, and a Comment deletes them', async () => {
    const host = fakeStore();
    configurePlannotatorUI({ commentDraftStore: host.store });
    let container = await mountViewer();
    await selectPhrase(container);
    await typeInto(popover()!.querySelector('textarea')!, 'Say which plans.');
    const [key] = host.keysOf('set');
    expect(host.keysOf('set')).toHaveLength(1);
    expect(key).toMatch(/^comment:[0-9a-z]+\.[0-9a-z]+$/);
    expect(host.entries.get(key!)?.text).toBe('Say which plans.');
    await closeBox();
    await unmountViewer();

    // Not in this window's memory: with the store taken away, the same words open an empty box.
    setCommentDraftStore(null);
    container = await mountViewer(true);
    await selectPhrase(container);
    expect(popover()!.querySelector('textarea')!.value).toBe('');
    await closeBox();
    await unmountViewer();

    setCommentDraftStore(host.store);
    host.calls.length = 0;
    container = await mountViewer(true);
    await selectPhrase(container);
    const field = popover()!.querySelector('textarea')!;
    expect(field.value).toBe('Say which plans.');
    expect(host.keysOf('get')).toContain(key!);

    await press(field, 'Enter', { metaKey: true });
    expect(popover()).toBeNull();
    expect(host.keysOf('delete')).toContain(key!);
    expect(host.entries.size).toBe(0);

    popoverModule!.resetCommentDrafts();
    expect(host.keysOf('reset')).toHaveLength(1);
  });

  test('a picture region: the box keeps its words in the host store under a key without the picture address; Save deletes them', async () => {
    const host = fakeStore();
    setCommentDraftStore(host.store);
    await mountViewer();
    let stage = await openRegionTool();
    const first = await drawBox(stage, [100, 150], [300, 250]);
    await typeInto(first, 'the paused box should be grey');
    await press(first, 'Escape');
    const [key] = host.keysOf('set');
    expect(host.keysOf('set')).toHaveLength(1);
    expect(key).toMatch(/^comment:[0-9a-z]+\.[0-9a-z]+$/);
    expect(host.entries.get(key!)?.text).toBe('the paused box should be grey');

    setCommentDraftStore(null);
    const memory = await drawBox(stage, [100, 150], [300, 250]);
    expect(memory.value).toBe('');
    await press(memory, 'Escape');

    setCommentDraftStore(host.store);
    const back = await drawBox(stage, [100, 150], [300, 250]);
    expect(back.value).toBe('the paused box should be grey');
    expect(host.keysOf('get')).toContain(key!);
    await press(back, 'Enter', { metaKey: true });
    expect(host.keysOf('delete')).toContain(key!);
    expect(host.entries.size).toBe(0);
    await unmountViewer();
    await mountViewer(true);
    stage = await openRegionTool();
    expect((await drawBox(stage, [100, 150], [300, 250])).value).toBe('');
  });

  test('a diagram part: the card keeps its words in the host store under its documented key; the bin deletes them', async () => {
    setCommentCardEnabled(true);
    const host = fakeStore();
    setCommentDraftStore(host.store);
    await typeInto(await showDiagramCard('host/plan.md', 'Checkout'), 'Name the retry.');
    const expected = commentDraftHostKey('diagram', ['host/plan.md', 3, 'A', '', '', 'node', 'Checkout'].join('\u0000'));
    expect(host.keysOf('set')).toEqual([expected]);
    expect(expected).not.toContain('Checkout');
    expect(host.entries.get(expected)).toEqual({ text: 'Name the retry.', images: [] });
    await act(async () => root!.render(<></>));

    setCommentDraftStore(null);
    expect((await showDiagramCard('host/plan.md', 'Checkout')).value).toBe('');
    await act(async () => root!.render(<></>));

    setCommentDraftStore(host.store);
    expect((await showDiagramCard('host/plan.md', 'Checkout')).value).toBe('Name the retry.');
    expect(host.keysOf('get')).toContain(expected);
    const bin = document.querySelector<HTMLButtonElement>('[data-comment-card-discard]')!;
    await act(async () => bin.click());
    expect(host.keysOf('delete')).toContain(expected);
    expect(host.entries.size).toBe(0);
  });
});

const ANCHOR = { top: 120, bottom: 140, left: 300, right: 420, width: 120 } as DOMRect;
let boxes = 0;

/** A bare comment box (no Viewer) under `draftKey`, optionally global and inside a host's own draft context. */
async function openBox(draftKey: string, options: { onSubmit?: (text: string) => void; draftHost?: CommentDraftHost; isGlobal?: boolean } = {}) {
  const Popover = popoverModule!.CommentPopover;
  const box = (
    <Popover key={(boxes += 1)} anchorRect={ANCHOR} contextText={options.isGlobal ? '' : 'the words'} isGlobal={options.isGlobal}
      draftKey={draftKey} onSubmit={options.onSubmit ?? (() => {})} onClose={() => {}} />
  );
  if (!root) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  await act(async () => root!.render(options.draftHost
    ? <CommentDraftHostContext.Provider value={options.draftHost}>{box}</CommentDraftHostContext.Provider>
    : box));
  await settle();
  return popover()!.querySelector('textarea')!;
}

async function closeBare(): Promise<void> {
  await act(async () => root!.render(<></>));
}

describe.if(hasDom)('a host store that throws', () => {
  test('a store whose set throws (a full storage): the box keeps working, the words survive a close in memory, one warning', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const entries = new Map<string, StoredCommentDraft>();
      setCommentDraftStore({
        get: (key) => entries.get(key),
        set: () => { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); },
        delete: (key) => { entries.delete(key); },
        reset: () => entries.clear(),
      });
      const field = await openBox('quota:box');
      await typeInto(field, 'Say which plans.');
      await typeInto(field, 'Say which plans, and when.');
      expect(popover()!.querySelector('textarea')!.value).toBe('Say which plans, and when.');
      await closeBare();
      expect((await openBox('quota:box')).value).toBe('Say which plans, and when.');
      expect(warn.mock.calls.filter(([first]) => String(first).includes('comment draft store'))).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  test('a store whose get throws: the box opens empty instead of crashing', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      setCommentDraftStore({
        get: () => { throw new Error('storage is unavailable'); },
        set: () => {},
        delete: () => {},
        reset: () => {},
      });
      const field = await openBox('broken-get:box');
      expect(field.value).toBe('');
      await typeInto(field, 'Still typing.');
      expect(popover()!.querySelector('textarea')!.value).toBe('Still typing.');
    } finally {
      warn.mockRestore();
    }
  });
});

describe.if(hasDom)('resetCommentDrafts without a remount', () => {
  test('a box open at the reset empties on screen, and what is typed next is kept', async () => {
    const field = await openBox('open:box');
    await typeInto(field, 'The last person');
    await act(async () => popoverModule!.resetCommentDrafts());
    expect(popover()!.querySelector('textarea')!.value).toBe('');
    await typeInto(popover()!.querySelector('textarea')!, 'The next person');
    await closeBare();
    expect((await openBox('open:box')).value).toBe('The next person');
  });

  test('a mounted Viewer drops its Draft marks and badges at the reset', async () => {
    setCommentCardEnabled(true);
    setVisibleCommentDrafts(true);
    const container = await mountViewer();
    await selectPhrase(container);
    await typeInto(popover()!.querySelector('textarea')!, 'Say which plans.');
    await closeBox();
    expect(badges()).toHaveLength(1);
    expect(draftMarks(container).length).toBeGreaterThan(0);

    await act(async () => popoverModule!.resetCommentDrafts());
    await settle();
    expect(badges()).toHaveLength(0);
    expect(draftMarks(container)).toHaveLength(0);
    expect(container.querySelectorAll('mark.annotation-highlight')).toHaveLength(0);
  });

  test('a host-kept global draft: the write due 400 ms after typing never happens once a reset came', async () => {
    const writes: (HostCommentDraft | null)[] = [];
    const draftHost: CommentDraftHost = {
      read: async () => null,
      write: async (_key, draft) => { writes.push(draft); return 'saved'; },
    };
    const field = await openBox('global:reset', { draftHost, isGlobal: true });
    await typeInto(field, 'The last person');
    await act(async () => popoverModule!.resetCommentDrafts());
    await act(async () => { await new Promise((r) => setTimeout(r, 550)); });
    expect(writes.filter((w) => w?.text === 'The last person')).toHaveLength(0);
    expect(popover()!.querySelector('textarea')!.value).toBe('');

    // A host that resets and takes the view away at once: the box's last write on unmount is not the old words.
    await typeInto(popover()!.querySelector('textarea')!, 'Another last person');
    await act(async () => {
      popoverModule!.resetCommentDrafts();
      root!.render(<></>);
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 550)); });
    expect(writes.filter((w) => w?.text === 'Another last person')).toHaveLength(0);
  });

  test('a save that fails after the reset does not put the sent words back (restoreCommentDraft)', async () => {
    const sent: string[] = [];
    const field = await openBox('restore:box', { onSubmit: (text) => sent.push(text) });
    await typeInto(field, 'Sent before the reset');
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
    });
    expect(sent).toEqual(['Sent before the reset']);
    await closeBare();
    await act(async () => popoverModule!.resetCommentDrafts());
    popoverModule!.restoreCommentDraft('restore:box', 'Sent before the reset');
    expect((await openBox('restore:box')).value).toBe('');

    // Without a reset in between, a failed save still comes back, as before.
    const again = popover()!.querySelector('textarea')!;
    await typeInto(again, 'Sent now');
    await act(async () => {
      again.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
    });
    await closeBare();
    popoverModule!.restoreCommentDraft('restore:box', 'Sent now');
    expect((await openBox('restore:box')).value).toBe('Sent now');
  });
});
