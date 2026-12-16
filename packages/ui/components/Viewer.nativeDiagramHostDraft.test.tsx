/**
 * `Viewer` `onNativeDiagramHostDraft` (DOM_TESTS=1), through the REAL Viewer under `NativeDiagramProvider`: a page
 * with a paragraph and a native diagram fence, host-owned notes.
 *
 * Failures to catch: a host that drafts native diagram comments itself loses the Viewer's own comment box for the
 * rest of the page (what `onHostDraft` does); a part offers no Comment, or its draft goes nowhere; a text
 * selection's comment is handed to the host; with `onHostDraft` as well, a draft goes to both or to the wrong
 * one; under `commentsReadOnly`, or with frame notes, a part still drafts to the host; without the prop, any change.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Annotation, HostDraft } from '../types';

const hasDom = typeof document !== 'undefined';
const viewerModule = hasDom ? await import('./Viewer') : null;
const parserModule = hasDom ? await import('../utils/parser') : null;
const nativeProvider = hasDom ? await import('./diagram/NativeDiagramProvider') : null;

const NATIVE_SOURCE = JSON.stringify({
  id: 'route', title: 'Service route', columns: [
    { id: 'client', title: 'Client', sections: [{ id: 'queue', title: 'Queue', content: 'Requests' }] },
    // A summary, so a click shows the part's card (a bare part opens its comment straight away).
    { id: 'server', title: 'Server', sub: 'Answers requests' },
  ],
  links: [{ id: 'request', from: 'client', to: 'server', label: 'Request' }],
});
const MARKDOWN = ['Every request waits in the queue before the server takes it.', '', '```plannotator-diagram', NATIVE_SOURCE, '```', ''].join('\n');

type ViewerProps = React.ComponentProps<typeof import('./Viewer')['Viewer']>;
type HostOptions = Partial<Pick<ViewerProps, 'nativeDiagramNotes' | 'onHostDraft' | 'onNativeDiagramHostDraft' | 'commentsReadOnly'>>;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  if (hasDom) document.body.replaceChildren();
});

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

async function until<T>(read: () => T | null | undefined, what: string): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const value = read();
    if (value) return value;
    await settle();
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function mount(options: HostOptions, added: Annotation[] = []): Promise<HTMLElement> {
  const { Viewer } = viewerModule!;
  const { NativeDiagramProvider } = nativeProvider!;
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(
      <NativeDiagramProvider>
        <Viewer
          blocks={parserModule!.parseMarkdownToBlocks(MARKDOWN)}
          markdown={MARKDOWN}
          annotations={[]}
          onAddAnnotation={(a) => { added.push(a); }}
          onEditAnnotation={() => {}}
          onDeleteAnnotation={() => {}}
          onSelectAnnotation={() => {}}
          selectedAnnotationId={null}
          mode="selection"
          inputMethod="drag"
          taterMode={false}
          stickyActions={false}
          disableCodePathValidation
          {...options}
        />
      </NativeDiagramProvider>,
    );
  });
  await settle();
  await until(() => host!.querySelector('[data-diagram-block="plannotator-diagram"] [data-native-hit]'), 'the native diagram');
  return host;
}

const buttonNamed = (scope: ParentNode, name: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label') === name || b.textContent === name) ?? null;

/** Press a part of the drawing; its card (with Comment, when offered) opens. */
async function openPart(el: HTMLElement, name: string): Promise<HTMLElement> {
  const part = await until(() => buttonNamed(el, name), `the part "${name}"`);
  await act(async () => part.click());
  await settle();
  return until(() => el.querySelector<HTMLElement>('.ndr-card'), 'the part card');
}

async function closeCard(card: HTMLElement): Promise<void> {
  await act(async () => card.querySelector<HTMLElement>('[aria-label="Close references"]')?.click());
  await settle();
}

const article = () => document.querySelector<HTMLElement>('article')!;
const toolbarNames = () => [...document.querySelectorAll<HTMLButtonElement>('.annotation-toolbar button')].map((b) => b.getAttribute('aria-label') ?? b.title);

/** Select `phrase` in the page's text and let the viewer hear the pointer go up. */
async function select(phrase: string): Promise<void> {
  const walker = document.createTreeWalker(article(), NodeFilter.SHOW_TEXT);
  let node: Text | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent?.includes(phrase)) { node = n as Text; break; }
  const at = node!.textContent!.indexOf(phrase);
  const range = document.createRange();
  range.setStart(node!, at);
  range.setEnd(node!, at + phrase.length);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  await act(async () => { article().dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true })); });
  await settle();
}

describe.if(hasDom)('Viewer onNativeDiagramHostDraft', () => {
  test('a part’s Comment drafts to the host, and a text selection still gets the Viewer’s own comment box', async () => {
    const drafts: (HostDraft | null)[] = [];
    const added: Annotation[] = [];
    const el = await mount({ nativeDiagramNotes: 'host', onNativeDiagramHostDraft: (d) => drafts.push(d) }, added);

    const card = await openPart(el, 'panel Server');
    await act(async () => buttonNamed(card, 'Comment')!.click());
    await settle();
    expect(drafts).toHaveLength(1);
    const draft = drafts[0]!;
    expect(draft.intent).toBe('compose');
    expect(draft.label).toBe('Server');
    expect(draft.annotation.blockId).toBe(el.querySelector('[data-diagram-block="plannotator-diagram"]')!.getAttribute('data-block-id')!);
    expect(draft.annotation.diagramAnchor).toBeDefined();
    // Host-owned notes: no editor opens in the drawing.
    expect(el.querySelector('.ndr-card textarea')).toBeNull();
    await act(async () => draft.cancel());

    await select('waits in the queue');
    expect(toolbarNames()).toContain('Comment');
    // The page's own comment box: nothing more went to the host.
    expect(drafts).toHaveLength(1);
    expect(added).toEqual([]);
  });

  test('with onHostDraft as well, onHostDraft gets the part’s draft as before and this one gets nothing', async () => {
    const page: (HostDraft | null)[] = [];
    const scoped: (HostDraft | null)[] = [];
    const el = await mount({ nativeDiagramNotes: 'host', onHostDraft: (d) => page.push(d), onNativeDiagramHostDraft: (d) => scoped.push(d) });
    const card = await openPart(el, 'panel Server');
    await act(async () => buttonNamed(card, 'Comment')!.click());
    await settle();
    expect(page.filter((d) => d !== null)).toHaveLength(1);
    expect(scoped).toEqual([]);
  });

  test('under commentsReadOnly a part offers no Comment and nothing is drafted', async () => {
    const drafts: (HostDraft | null)[] = [];
    const el = await mount({ nativeDiagramNotes: 'host', commentsReadOnly: true, onNativeDiagramHostDraft: (d) => drafts.push(d) });
    const card = await openPart(el, 'panel Server');
    expect(buttonNamed(card, 'Comment')).toBeNull();
    expect(drafts).toEqual([]);
  });

  test('with frame notes it is ignored: the part’s Comment opens the editor in the drawing, as without it', async () => {
    const drafts: (HostDraft | null)[] = [];
    const el = await mount({ onNativeDiagramHostDraft: (d) => drafts.push(d) });
    const card = await openPart(el, 'panel Server');
    await act(async () => buttonNamed(card, 'Comment')!.click());
    await settle();
    expect(el.querySelector('.ndr-card textarea')).not.toBeNull();
    expect(drafts).toEqual([]);
  });

  test('absent: host notes offer no Comment on a part, and a text selection gets the Viewer’s own comment box', async () => {
    const el = await mount({ nativeDiagramNotes: 'host' });
    const card = await openPart(el, 'panel Server');
    expect(buttonNamed(card, 'Comment')).toBeNull();
    await closeCard(card);
    await select('waits in the queue');
    expect(toolbarNames()).toContain('Comment');
  });
});
