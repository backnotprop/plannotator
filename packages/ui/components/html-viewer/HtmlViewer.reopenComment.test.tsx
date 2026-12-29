/**
 * `ViewerHandle.reopenComment` on HtmlViewer: a host that kept a comment being
 * written when its file closed puts it back. The viewer asks the bridge to pin
 * the element again (`restore-draft`), and the selection the bridge answers
 * with, stamped with the request's id, opens the composer holding the words.
 * Nothing found: the bridge says so and `onMissing` runs. The viewer half is
 * driven with posted messages; the bridge half evaluates the shipped
 * `restoreDraft` out of the bridge's string with small fakes.
 *
 * DOM-gated (the viewer half): run with DOM_TESTS=1.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Annotation } from '../../types';
import { AnnotationType } from '../../types';
import type { ViewerHandle } from '../Viewer';
import { commentBoxDrafts, resetCommentDrafts } from '../../utils/commentDraftStore';
import { BRIDGE_PROTOCOL_VERSION, BRIDGE_SCRIPT } from './bridge-script';

const hasDom = typeof document !== 'undefined';
const htmlViewerModule = hasDom ? await import('./HtmlViewer') : null;

const mountedRoots: Array<{ unmount: () => void }> = [];
afterEach(async () => {
  if (!hasDom) return;
  await act(async () => {
    for (const root of mountedRoots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  resetCommentDrafts();
});

const anchor = { selector: 'p:nth-of-type(1)', tagName: 'p', text: 'Pinpoint target' };
const kept: Annotation = {
  id: 'html-ann-kept',
  blockId: '',
  startOffset: 0,
  endOffset: 0,
  type: AnnotationType.COMMENT,
  text: 'Words not saved yet',
  originalText: 'Pinpoint target',
  createdA: 1,
  htmlAnchor: anchor,
};

describe.if(hasDom)('HtmlViewer reopenComment', () => {
  async function mount(options: { ready?: boolean; readOnly?: boolean; onHostDraft?: (draft: unknown) => void; draftScope?: string; page?: string } = {}) {
    const HtmlViewer = htmlViewerModule!.HtmlViewer;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    mountedRoots.push(root);
    const handle = React.createRef<ViewerHandle>();
    const added: Annotation[] = [];
    await act(async () => {
      root.render(
        <HtmlViewer
          ref={handle}
          rawHtml={options.page ?? '<html><body><p>Pinpoint target</p></body></html>'}
          draftScope={options.draftScope}
          annotations={[]}
          onAddAnnotation={(ann) => added.push(ann)}
          onSelectAnnotation={() => {}}
          selectedAnnotationId={null}
          mode="selection"
          inputMethod="pinpoint"
          readOnly={options.readOnly}
          {...(options.onHostDraft ? { onHostDraft: options.onHostDraft as never } : {})}
        />,
      );
    });
    const iframe = host.querySelector<HTMLIFrameElement>('iframe');
    if (!iframe?.contentWindow) throw new Error('HTML iframe missing');
    const posted: Array<Record<string, unknown>> = [];
    (iframe.contentWindow as unknown as { postMessage: (data: unknown) => void }).postMessage = (data: unknown) => {
      if (data && typeof data === 'object') posted.push(data as Record<string, unknown>);
    };
    const fromBridge = (data: Record<string, unknown>) =>
      act(async () => {
        window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow, data }));
      });
    const ready = () => fromBridge({ type: 'plannotator-bridge-ready', protocolVersion: BRIDGE_PROTOCOL_VERSION });
    if (options.ready !== false) await ready();
    const restores = () => posted.filter((m) => m.type === 'plannotator-bridge-restore-draft');
    return { handle, added, posted, restores, fromBridge, ready };
  }

  const selectionFor = (restoreId: unknown) => ({
    type: 'plannotator-bridge-selection',
    text: 'Pinpoint target',
    rect: { top: 10, left: 10, width: 120, height: 24 },
    anchor,
    pinpoint: true,
    targetKey: 'ht-1',
    restoreId,
  });
  const composerText = () => document.querySelector<HTMLTextAreaElement>('[data-comment-popover] textarea')?.value;

  // Failure to catch: a kept comment that never comes back, or comes back empty.
  test('a pin comes back: the bridge is asked by anchor, and its answer opens the composer holding the words', async () => {
    const { handle, restores, fromBridge } = await mount();
    let missing = 0;
    expect(handle.current!.reopenComment!(kept, () => (missing += 1))).toBe(true);
    expect(restores()).toHaveLength(1);
    expect(restores()[0]).toMatchObject({ anchor, text: 'Pinpoint target' });
    await fromBridge(selectionFor(restores()[0]!.id));
    expect(composerText()).toBe('Words not saved yet');
    expect(missing).toBe(0);
  });

  /** Another press: the bridge gives each its own key, and the pointer is never on the same pixel. */
  let presses = 1;
  const press = (at: object = anchor) => ({ ...selectionFor(undefined), targetKey: `ht-${++presses}`, anchor: { ...at, point: { x: presses / 100, y: 0.5 } } });
  const key = (name: string, init: KeyboardEventInit = {}) =>
    act(async () => {
      document.querySelector('[data-comment-popover] textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }));
    });
  const type = (words: string) =>
    act(async () => {
      const box = document.querySelector<HTMLTextAreaElement>('[data-comment-popover] textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, words);
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });

  // Failure to catch: words set aside with Escape that no press on the same thing brings back, or that another thing's does.
  for (const draftScope of ['inbox-file:a', undefined]) {
    test(`words closed with Escape are back at the next press on the same element, ${draftScope ? 'in a scope' : 'without one'}, and gone once saved`, async () => {
      const { added, fromBridge } = await mount({ draftScope });
      await fromBridge(press());
      await type('Set aside');
      await key('Escape');
      expect(composerText()).toBeUndefined();
      await fromBridge(press({ ...anchor, selector: 'p:nth-of-type(2)' }));
      expect(composerText()).toBe('');
      await key('Escape');
      await fromBridge(press());
      expect(composerText()).toBe('Set aside');
      await key('Enter', { metaKey: true });
      expect(added.map((one) => one.text)).toEqual(['Set aside']);
      await fromBridge(press());
      expect(composerText()).toBe('');
    });
  }

  test('the words of one page are not on the same element of another', async () => {
    const one = await mount();
    await one.fromBridge(press());
    await type('On the first page');
    await key('Escape');
    const two = await mount({ page: '<html><body><p>Pinpoint target</p><p>More</p></body></html>' });
    await two.fromBridge(press());
    expect(composerText()).toBe('');
  });

  // Failure to catch: the words of either box dropped or written twice when both wait on one element.
  test('a comment put back joins the words waiting there, once; closed with Escape it is back at the next press', async () => {
    const { handle, restores, fromBridge } = await mount({ draftScope: 'inbox-file:a' });
    await fromBridge(press());
    await type('Waiting');
    await key('Escape');
    for (const _ of [1, 2]) {
      handle.current!.reopenComment!(kept);
      await fromBridge(selectionFor(restores().at(-1)!.id));
      expect(composerText()).toBe('Waiting\n\nWords not saved yet');
      await key('Escape');
    }
    await fromBridge(press());
    expect(composerText()).toBe('Waiting\n\nWords not saved yet');
    await type('');
    await key('Escape');
    await fromBridge(press());
    expect(composerText()).toBe('');
  });

  test('words kept under a key of one press or one reopening, from before, are back', async () => {
    const old = (at: string, text: string) => commentBoxDrafts.set(`html:inbox-file:a:html-selection:${at}`, { text, images: [] });
    old('ht-1:Pinpoint target', 'One');
    old('ht-4:Pinpoint target:reopen:reopen-m1abc-0', 'Two');
    old('ht-2:Another Pinpoint target', 'Not this');
    commentBoxDrafts.set('html:inbox-file:b:html-selection:ht-1:Pinpoint target', { text: 'Nor this', images: [] });
    const { fromBridge } = await mount({ draftScope: 'inbox-file:a' });
    await fromBridge(press());
    expect(composerText()).toBe('One\n\nTwo');
  });

  // Failure to catch: a text selection's comment (no anchor) not reopening, or opening the toolbar instead.
  test('a text selection comes back by its words, straight to the composer', async () => {
    const { handle, restores, fromBridge } = await mount();
    const selection: Annotation = { ...kept, htmlAnchor: undefined, originalText: 'Pinpoint' };
    expect(handle.current!.reopenComment!(selection)).toBe(true);
    expect('anchor' in restores()[0]!).toBe(false);
    expect(restores()[0]!.text).toBe('Pinpoint');
    await fromBridge({ type: 'plannotator-bridge-selection', text: 'Pinpoint', rect: { top: 1, left: 1, width: 40, height: 12 }, restoreId: restores()[0]!.id });
    expect(composerText()).toBe('Words not saved yet');
    expect(document.querySelector('.annotation-toolbar')).toBeNull();
  });

  // Failure to catch: an ordinary selection opening with words a host asked to put back elsewhere.
  test('only the answer to the request carries the words: another selection opens as it always has', async () => {
    const { handle, restores, fromBridge } = await mount();
    handle.current!.reopenComment!(kept);
    await fromBridge(selectionFor(undefined));
    expect(composerText()).toBe('');
    expect(restores()).toHaveLength(1);
  });

  // Failure to catch: a bridge that never answers (an older cached asset ignores restore-draft) keeping the words
  // from the host for good, or its late answer opening a composer the host no longer expects.
  test('no answer: after a few seconds onMissing runs, and a late answer is let go', async () => {
    const { handle, restores, posted, fromBridge } = await mount();
    let missing = 0;
    handle.current!.reopenComment!(kept, () => (missing += 1));
    const id = restores()[0]!.id;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3200));
    });
    expect(missing).toBe(1);
    await fromBridge(selectionFor(id));
    expect(document.querySelector('[data-comment-popover]')).toBeNull();
    expect(posted.some((m) => m.type === 'plannotator-bridge-cancel-selection')).toBe(true);
  });

  // Failure to catch: words lost without the host knowing, when the page no longer has the element.
  test('nothing found: onMissing runs once, and nothing opens', async () => {
    const { handle, restores, fromBridge } = await mount();
    let missing = 0;
    handle.current!.reopenComment!(kept, () => (missing += 1));
    const id = restores()[0]!.id;
    await fromBridge({ type: 'plannotator-bridge-restore-draft-missing', id });
    await fromBridge({ type: 'plannotator-bridge-restore-draft-missing', id });
    expect(missing).toBe(1);
    expect(document.querySelector('[data-comment-popover]')).toBeNull();
  });

  // Failure to catch: a request made right after mount being dropped before the bridge can hear it.
  test('asked before the bridge is ready, it is posted once it is', async () => {
    const { handle, restores, ready } = await mount({ ready: false });
    expect(handle.current!.reopenComment!(kept)).toBe(true);
    expect(restores()).toHaveLength(0);
    await ready();
    expect(restores()).toHaveLength(1);
  });

  // Failure to catch: a read-only page (comments off) or a global comment pinning something.
  test('read-only, or a comment with nothing to pin, opens nothing', async () => {
    const readOnly = await mount({ readOnly: true });
    expect(readOnly.handle.current!.reopenComment!(kept)).toBe(false);
    expect(readOnly.restores()).toHaveLength(0);
    const viewer = await mount();
    expect(viewer.handle.current!.reopenComment!({ ...kept, type: AnnotationType.GLOBAL_COMMENT })).toBe(false);
    expect(viewer.handle.current!.reopenComment!({ ...kept, htmlAnchor: undefined, originalText: '' })).toBe(false);
    expect(viewer.restores()).toHaveLength(0);
  });

  // Failure to catch: a host that composes (a phone) getting a "selection" draft it would not open.
  test('a host that composes is handed the draft to compose', async () => {
    const drafts: Array<{ intent: string; annotation: Annotation }> = [];
    const { handle, restores, fromBridge } = await mount({ onHostDraft: (draft) => draft && drafts.push(draft as never) });
    handle.current!.reopenComment!({ ...kept, htmlAnchor: undefined });
    await fromBridge({ type: 'plannotator-bridge-selection', text: 'Pinpoint target', rect: { top: 1, left: 1, width: 40, height: 12 }, restoreId: restores()[0]!.id });
    expect(drafts.map((d) => d.intent)).toEqual(['compose']);
    expect(document.querySelector('[data-comment-popover]')).toBeNull();
  });
});

function extractFunction(name: string): string {
  const start = BRIDGE_SCRIPT.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`bridge no longer defines ${name}`);
  let depth = 0;
  for (let i = BRIDGE_SCRIPT.indexOf('{', start); i < BRIDGE_SCRIPT.length; i += 1) {
    if (BRIDGE_SCRIPT[i] === '{') depth += 1;
    else if (BRIDGE_SCRIPT[i] === '}') {
      depth -= 1;
      if (depth === 0) return BRIDGE_SCRIPT.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces around ${name}`);
}

/** The shipped restoreDraft with fakes for what it calls. */
function bridgeRestore(world: { element: unknown; range: unknown; annotate: boolean; select: boolean }) {
  const calls: Array<{ fn: string; args: unknown[]; restoreId: unknown }> = [];
  const posted: Array<Record<string, unknown>> = [];
  const make = new Function(
    'world',
    'calls',
    'posted',
    `var PREFIX = 'plannotator-bridge-';
     var restoreDraftId = null;
     var window = { getSelection: function () { return { removeAllRanges: function () {}, addRange: function (r) { calls.push({ fn: 'addRange', args: [r], restoreId: restoreDraftId }); } }; } };
     function resolveAnchorElement(a) { calls.push({ fn: 'resolve', args: [a], restoreId: restoreDraftId }); return world.element; }
     function annotateElement(el, mode, via, point) { calls.push({ fn: 'annotate', args: [el, via, point], restoreId: restoreDraftId }); return world.annotate; }
     function findTextRange(text) { calls.push({ fn: 'find', args: [text], restoreId: restoreDraftId }); return world.range; }
     function handleSelection() { calls.push({ fn: 'select', args: [], restoreId: restoreDraftId }); return world.select; }
     function postToParent(m) { posted.push(m); }
     ${extractFunction('restoreDraft')}
     return { restoreDraft: restoreDraft, id: function () { return restoreDraftId; } };`,
  );
  return { api: make(world, calls, posted) as { restoreDraft: (data: unknown) => void; id: () => unknown }, calls, posted };
}

describe('the bridge answering restore-draft', () => {
  const element = { getBoundingClientRect: () => ({ left: 100, top: 50, width: 200, height: 20 }) };

  // Failure to catch: the pin coming back at another spot of the element, or without the id the host waits for.
  test('an anchor that resolves is pinned again at its point, under the request id', () => {
    const { api, calls, posted } = bridgeRestore({ element, range: null, annotate: true, select: false });
    api.restoreDraft({ id: 'r1', anchor: { ...anchor, point: { x: 0.25, y: 0.5 } }, text: 'Pinpoint target' });
    const pinned = calls.find((c) => c.fn === 'annotate')!;
    expect(pinned.args).toEqual([element, true, { x: 150, y: 60 }]);
    expect(pinned.restoreId).toBe('r1');
    expect(api.id()).toBeNull();
    expect(posted).toEqual([]);
  });

  // Failure to catch: an element replaced on the page losing a comment its words could still find.
  test('an anchor that no longer resolves falls back to selecting the words', () => {
    const range = { fake: true };
    const { api, calls, posted } = bridgeRestore({ element: null, range, annotate: false, select: true });
    api.restoreDraft({ id: 'r2', anchor, text: 'Pinpoint target' });
    expect(calls.map((c) => c.fn)).toEqual(['resolve', 'find', 'addRange', 'select']);
    expect(calls.find((c) => c.fn === 'select')!.restoreId).toBe('r2');
    expect(posted).toEqual([]);
  });

  // Failure to catch: the host waiting forever when nothing is there.
  test('nothing found says so', () => {
    const { api, posted } = bridgeRestore({ element: null, range: null, annotate: false, select: false });
    api.restoreDraft({ id: 'r3', anchor, text: 'Gone' });
    expect(posted).toEqual([{ type: 'plannotator-bridge-restore-draft-missing', id: 'r3' }]);
    api.restoreDraft({ text: 'no id' });
    expect(posted).toHaveLength(1);
  });
});
