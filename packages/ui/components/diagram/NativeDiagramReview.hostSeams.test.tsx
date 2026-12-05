/**
 * Host seams on native diagram review (DOM_TESTS=1): a host that shows comments as its own cards beside the page.
 *
 * Failures to catch: a host cannot find a comment's pin or hear that pins moved, so its cards drift off them;
 * with host-owned notes a note or an editor still opens inside the drawing, a pin press does not say which
 * comment, or a dropped draft leaves its part lit; a comment is tied to the wrong fence, or to two; the pop-out
 * leaves the host's themed ancestor or has no room for the host's cards. And with none of these options, any
 * change at all.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, type ComponentProps, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DiagramSpec } from '@plannotator/diagrams';
import { AnnotationType, type Annotation, type Block, type HostDraft } from '../../types';
import { NativeDiagramReview, type NativeDiagramAnchor, type NativeDiagramReviewProps } from './NativeDiagramReview';
import { NativeDiagramBlock, nativeReviewAnchor } from './NativeDiagramBlock';
import { NativeDiagramProvider } from './NativeDiagramProvider';
import { nativeDiagramPinInContainer } from './diagramMarks';
import { nativeDiagramSpecId } from './nativeDiagramSpecId';
import { expectFocusOn } from '../../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const viewerMod = hasDom ? await import('../Viewer') : null;
const Viewer = viewerMod?.Viewer as typeof import('../Viewer')['Viewer'];

const spec = (id: string): DiagramSpec => ({
  id, title: 'Service route', columns: [
    { id: 'client', title: 'Client', sections: [{ id: 'queue', title: 'Queue', content: 'Requests' }] },
    { id: 'server', title: 'Server' },
  ],
  links: [{ id: 'request', from: 'client', to: 'server', label: 'Request' }],
});
const source = JSON.stringify(spec('route'));
const client: NativeDiagramAnchor = { kind: 'panel', id: 'client', title: 'Client', x: .25, y: .75 };
const server: NativeDiagramAnchor = { kind: 'panel', id: 'server', title: 'Server', x: .5, y: .5 };
const gone: NativeDiagramAnchor = { kind: 'panel', id: 'removed', title: 'Removed', x: .5, y: .5 };
const comments = [
  { id: 'c-client', text: 'Retry here?', anchor: client },
  { id: 'c-server', text: 'Who owns this?', anchor: server },
  { id: 'c-gone', text: 'Part was removed', anchor: gone },
];
const annotation = (id: string, blockId: string, anchor: NativeDiagramAnchor, createdA = 1): Annotation => ({
  id, blockId, startOffset: 0, endOffset: 0, type: AnnotationType.COMMENT, originalText: anchor.title,
  text: `Note ${id}`, diagramAnchor: nativeReviewAnchor(anchor), createdA,
});
const fence = (id: string, content: string, order = 0): Block => ({ id, type: 'code', language: 'plannotator-diagram', content, order, startLine: 1 + order * 10 });
const frames = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 40)));

describe.if(hasDom)('native diagram review: host seams', () => {
  let root: Root | null = null;
  let host: HTMLElement;
  // Pans and zoom steps land at once under reduced motion, so "once per frame" counts moves, not an ease's frames.
  let restoreMotion = () => {};
  beforeEach(() => {
    const device = (window as unknown as { happyDOM: { settings: { device: { prefersReducedMotion: string } } } }).happyDOM.settings.device;
    const was = device.prefersReducedMotion;
    device.prefersReducedMotion = 'reduce';
    restoreMotion = () => { device.prefersReducedMotion = was; };
  });
  afterEach(async () => {
    restoreMotion();
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    document.body.innerHTML = '';
  });
  async function render(element: ReactNode) {
    if (!root) {
      host = document.createElement('div'); document.body.appendChild(host);
      root = createRoot(host);
    }
    await act(async () => { root!.render(element); });
  }
  async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 200 && !check(); i++) await act(() => new Promise(r => setTimeout(r, 10)));
    if (!check()) throw new Error(`timed out waiting for ${what}`);
  }
  async function review(props: Partial<NativeDiagramReviewProps> = {}) {
    await render(<NativeDiagramReview source={source} comments={comments} {...props} />);
    await until(() => !!host.querySelector('[data-native-pin]'), 'the pins');
  }
  const pin = (id: string, within: ParentNode = host) => nativeDiagramPinInContainer(within, id);
  const partHit = (label: string, within: ParentNode = host) => {
    const focus = [...within.querySelectorAll<HTMLElement>('[data-native-focus]')].find(b => b.getAttribute('aria-label') === label)!;
    return within.querySelector(`[data-native-hit="${focus.dataset.nativeFocus}"]`)!;
  };
  const buttonNamed = (name: string, within: ParentNode = host) =>
    [...within.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === name || b.textContent === name);

  // (a) Pin to comment id.
  test('a comment’s pin is found by its id; a comment whose part is gone, or an unknown id, finds nothing', async () => {
    await review();
    expect(pin('c-client')?.getAttribute('aria-label')).toBe('Comment 1 on Client');
    expect(pin('c-server')?.getAttribute('aria-label')).toBe('Comment 2 on Server');
    expect(pin('c-gone')).toBeNull();
    expect(pin('nobody')).toBeNull();
    // An id with quotes or brackets cannot break the query.
    await review({ comments: [{ id: 'a"] b', text: 'x', anchor: client }] });
    expect(pin('a"] b')?.getAttribute('aria-label')).toBe('Comment 1 on Client');
  });

  test('pins-move: called once the pins are drawn, once per frame for several pans, and not when nothing moved', async () => {
    let calls = 0;
    await review({ onPinsMove: () => { calls++; } });
    await frames();
    expect(calls).toBe(1);
    const canvas = host.querySelector<HTMLElement>('[data-diagram-canvas]')!;
    const key = (k: string) => canvas.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    const before = pin('c-client')!.style.left;
    await act(async () => { key('ArrowLeft'); key('ArrowLeft'); key('+'); });
    expect(pin('c-client')!.style.left).not.toBe(before);
    await frames();
    expect(calls).toBe(2);
    // A render that moves nothing (a new callback, the same pins) says nothing.
    await review({ onPinsMove: () => { calls += 100; } });
    await frames();
    expect(calls).toBe(2);
  });

  test('pins-move: the pop-out’s pins report as popout, and closing it reports inline', async () => {
    const views: string[] = [];
    const block = fence('block-0', source);
    await render(<NativeDiagramBlock block={block} annotations={[annotation('c-client', 'block-0', client)]}
      onPinsMove={view => views.push(view)} />);
    await until(() => !!pin('c-client'), 'the inline pin');
    await frames();
    expect(views).toEqual(['inline']);
    await act(async () => buttonNamed('Expand diagram')!.click());
    const popout = () => document.querySelector<HTMLElement>('[data-diagram-popout]');
    await until(() => !!popout() && !!pin('c-client', popout()!), 'the pop-out pin');
    await frames();
    expect(views).toEqual(['inline', 'popout']);
    await act(async () => { popout()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await until(() => !popout(), 'the pop-out to close');
    await frames();
    expect(views).toEqual(['inline', 'popout', 'inline']);
  });

  // (b) Host-owned notes.
  test('host notes: a pin press selects that comment, outlines its pin and lights its part; no note or editor opens', async () => {
    const selected: (string | null)[] = [];
    await review({ notes: 'host', onSelectComment: id => selected.push(id), onEditComment: () => {}, onDeleteComment: () => {} });
    const first = pin('c-client')!;
    // A keyboard reaches it as a button named for its comment.
    expect(first.tagName).toBe('BUTTON');
    expect(first.tabIndex).toBe(0);
    await act(async () => first.focus());
    expectFocusOn(first);
    await act(async () => first.click());
    expect(selected).toEqual(['c-client']);
    expect(host.querySelector('.ndr-card')).toBeNull();
    expect(host.querySelector('[role=dialog]')).toBeNull();
    expect(host.querySelector('textarea')).toBeNull();
    expect(buttonNamed('Edit')).toBeUndefined();
    expect(first.getAttribute('aria-pressed')).toBe('true');
    expect(first.hasAttribute('aria-expanded')).toBe(false);
    expect(pin('c-server')!.getAttribute('aria-pressed')).toBe('false');
    expect(partHit('panel Client').getAttribute('data-selected')).toBe('pinned');
    // Pressed again: let go.
    await act(async () => first.click());
    expect(selected).toEqual(['c-client', null]);
    expect(first.getAttribute('aria-pressed')).toBe('false');
    expect(partHit('panel Client').hasAttribute('data-selected')).toBe(false);
  });

  test('host notes: the host’s selection lights the pin and part and opens nothing; clearing it lets go', async () => {
    await review({ notes: 'host', selectedCommentId: null, onEditComment: () => {} });
    await review({ notes: 'host', selectedCommentId: 'c-server', onEditComment: () => {} });
    expect(pin('c-server')!.getAttribute('aria-pressed')).toBe('true');
    expect(partHit('panel Server').getAttribute('data-selected')).toBe('pinned');
    expect(host.querySelector('.ndr-card')).toBeNull();
    // A comment elsewhere on the page.
    await review({ notes: 'host', selectedCommentId: 'a-text-comment', onEditComment: () => {} });
    expect(pin('c-server')!.getAttribute('aria-pressed')).toBe('false');
    expect(partHit('panel Server').hasAttribute('data-selected')).toBe(false);
  });

  test('host notes: a part’s Comment goes to the host only, and without a host composer there is no Comment', async () => {
    await review({ notes: 'host', onCreateComment: () => {} });
    await act(async () => buttonNamed('panel Server')!.click());
    expect(host.querySelector('.ndr-card')).not.toBeNull();
    expect(buttonNamed('Comment')).toBeUndefined();
    let requested: NativeDiagramAnchor | undefined;
    await review({ notes: 'host', onCreateComment: () => {}, onRequestComment: a => { requested = a; } });
    await act(async () => buttonNamed('Comment')!.click());
    expect(requested).toMatchObject({ kind: 'panel', id: 'server' });
    expect(host.querySelector('textarea')).toBeNull();
  });

  test('host notes: a drafted part stays lit until the host cancels the draft, or until the drafted comment is added', async () => {
    const block = fence('block-0', source);
    let draft: HostDraft | null = null;
    const show = (annotations: Annotation[]) => render(<NativeDiagramBlock block={block} annotations={annotations} notes="host"
      onHostDraft={d => { draft = d; }} />);
    await show([]);
    await until(() => !!host.querySelector('[data-native-focus]'), 'the drawing');
    // Server has no references and no summary: its click hands it straight to the host's composer.
    const comment = async () => {
      await act(async () => buttonNamed('panel Server')!.click());
    };
    await comment();
    expect(host.querySelector('.ndr-card')).toBeNull();
    expect(partHit('panel Server').getAttribute('data-selected')).toBe('pinned');
    await act(async () => draft!.cancel());
    expect(partHit('panel Server').hasAttribute('data-selected')).toBe(false);

    await comment();
    const drafted = draft!.annotation;
    expect(partHit('panel Server').getAttribute('data-selected')).toBe('pinned');
    await show([{ ...drafted, text: 'Saved by the host' }]);
    expect(partHit('panel Server').hasAttribute('data-selected')).toBe(false);
    expect(pin(drafted.id)?.getAttribute('aria-label')).toBe('Comment 1 on Server');
  });

  test('host composer with Ask AI: a bare part’s click still opens its card, with Comment (to the host) and Ask AI', async () => {
    const block = fence('block-0', source);
    let draft: HostDraft | null = null;
    const asked: string[] = [];
    await render(<NativeDiagramBlock block={block} annotations={[]} notes="host" onHostDraft={d => { draft = d; }}
      onAskAI={(question, context) => { asked.push(`${context?.text}: ${question}`); }} />);
    await until(() => !!host.querySelector('[data-native-focus]'), 'the drawing');
    // Server has no references and no summary; the host's box cannot hold Ask AI, so the card opens as on main.
    await act(async () => buttonNamed('panel Server')!.click());
    const card = host.querySelector('.ndr-card')!;
    expect(card).not.toBeNull();
    expect([...card.querySelectorAll('.ndr-actions button')].map(b => b.textContent)).toEqual(['Comment', 'Ask AI']);
    expect(draft).toBeNull();
    await act(async () => buttonNamed('Comment', card)!.click());
    expect(draft!.annotation.diagramAnchor).toMatchObject({ id: 'server' });
    await act(async () => draft!.cancel());
    await act(async () => buttonNamed('panel Server')!.click());
    await act(async () => buttonNamed('Ask AI', host.querySelector('.ndr-card')!)!.click());
    expect(host.querySelector('[role=dialog][aria-label="Ask AI"]')).not.toBeNull();
  });

  test('host composer through the Viewer (onNativeDiagramHostDraft) with the document’s Ask AI: a bare part keeps Ask AI', async () => {
    const drafts: (HostDraft | null)[] = [];
    await render(<NativeDiagramProvider>
      <Viewer blocks={[fence('block-0', source)]} markdown={`\`\`\`plannotator-diagram\n${source}\n\`\`\``} annotations={[]} onAddAnnotation={() => {}}
        onSelectAnnotation={() => {}} selectedAnnotationId={null} mode="selection" taterMode={false}
        nativeDiagramNotes="host" onNativeDiagramHostDraft={d => drafts.push(d)} onAskAI={() => {}} />
    </NativeDiagramProvider>);
    await until(() => !!host.querySelector('[data-native-focus]'), 'the drawing');
    await act(async () => buttonNamed('panel Server')!.click());
    const card = host.querySelector('.ndr-card')!;
    expect(card).not.toBeNull();
    expect([...card.querySelectorAll('.ndr-actions button')].map(b => b.textContent)).toEqual(['Comment', 'Ask AI']);
    expect(drafts.filter(Boolean)).toHaveLength(0);
  });

  test('absent options: a pin opens its note with Edit in the frame and its markup is today’s', async () => {
    let edited = '';
    await review({ onEditComment: (id, text) => { edited = id + text; } });
    const first = pin('c-client')!;
    expect(first.getAttribute('data-native-pin')).toBe('0');
    expect(first.getAttribute('aria-expanded')).toBe('false');
    expect(first.hasAttribute('aria-pressed')).toBe(false);
    await act(async () => first.click());
    expect(first.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('[role=dialog]')?.textContent).toContain('Retry here?');
    await act(async () => buttonNamed('Edit')!.click());
    expect(host.querySelector('textarea')?.value).toBe('Retry here?');
    expect(edited).toBe('');
  });

  // (c) Fence matching, (d) pop-out container, (e) the pop-out's host column: through the Viewer.
  const viewerProps = {
    markdown: '', onAddAnnotation: () => {}, onSelectAnnotation: () => {}, selectedAnnotationId: null,
    mode: 'comment' as const, taterMode: false, disableCodePathValidation: true,
  };
  const twoFences = [fence('block-0', JSON.stringify(spec('alpha')), 0), fence('block-1', JSON.stringify(spec('beta')), 1)];
  const fenceEl = (id: string) => host.querySelector<HTMLElement>(`[data-diagram-block][data-block-id="${id}"]`)!;
  async function viewer(props: Partial<ComponentProps<typeof Viewer>>, ready: () => boolean) {
    await render(<NativeDiagramProvider><Viewer {...viewerProps} blocks={twoFences} annotations={[]} {...props} /></NativeDiagramProvider>);
    await until(ready, 'the fences to draw');
  }

  test('fence matching: the host names each comment’s fence by spec id; one comment is never on two fences; none is unanchored', async () => {
    const stored = new Map([['moved', 'beta'], ['twice', 'alpha'], ['lost', 'nowhere']]);
    const asked: { id: string; blockId: string; specs: (string | undefined)[] }[] = [];
    const unanchored = new Set<string>();
    const blocks = [...twoFences, fence('block-2', JSON.stringify(spec('alpha')), 2), fence('block-3', '{ not json', 3)];
    await viewer({
      blocks,
      // Every row still says block-0: its fence moved, or the page changed above it.
      annotations: [annotation('moved', 'block-0', client), annotation('twice', 'block-0', server), annotation('lost', 'block-0', client)],
      nativeDiagramMatch: ({ annotation: a, anchor, blockId }, fences) => {
        asked.push({ id: a.id, blockId, specs: fences.map(f => f.specId) });
        expect(anchor.family).toBe('plannotator-diagram');
        return fences.find(f => f.specId === stored.get(a.id))?.blockId;
      },
      onRestoreReport: r => r.unanchored.forEach(id => unanchored.add(id)),
    }, () => host.querySelectorAll('[data-native-focus]').length > 0 && !!nativeDiagramPinInContainer(host, 'moved'));
    expect(asked.slice(0, 3)).toEqual([
      { id: 'moved', blockId: 'block-0', specs: ['alpha', 'beta', 'alpha', undefined] },
      { id: 'twice', blockId: 'block-0', specs: ['alpha', 'beta', 'alpha', undefined] },
      { id: 'lost', blockId: 'block-0', specs: ['alpha', 'beta', 'alpha', undefined] },
    ]);
    expect(nativeDiagramPinInContainer(fenceEl('block-1'), 'moved')).not.toBeNull();
    expect(nativeDiagramPinInContainer(fenceEl('block-0'), 'moved')).toBeNull();
    await until(() => !!nativeDiagramPinInContainer(fenceEl('block-0'), 'twice'), 'the first alpha fence’s pin');
    expect(host.querySelectorAll('[data-native-comment="twice"]')).toHaveLength(1);
    expect(nativeDiagramPinInContainer(host, 'lost')).toBeNull();
    expect([...unanchored]).toEqual(['lost']);
  });

  test('absent matching: a comment belongs to the fence named by its blockId, and one naming no fence is unanchored', async () => {
    const unanchored = new Set<string>();
    await viewer({
      annotations: [annotation('on-1', 'block-1', client), annotation('stale', 'block-9', client)],
      onRestoreReport: r => r.unanchored.forEach(id => unanchored.add(id)),
    }, () => !!nativeDiagramPinInContainer(host, 'on-1'));
    expect(nativeDiagramPinInContainer(fenceEl('block-1'), 'on-1')).not.toBeNull();
    expect(host.querySelectorAll('[data-native-comment]')).toHaveLength(1);
    expect([...unanchored]).toEqual(['stale']);
  });

  test('pop-out container: the pop-out portals into the host’s themed element; absent, into the body', async () => {
    const themed = document.createElement('div');
    themed.className = 'harbor-theme';
    document.body.appendChild(themed);
    const ready = () => host.querySelectorAll('[data-native-focus]').length > 0;
    await viewer({ blocks: [twoFences[0]], nativeDiagramPopoutContainer: themed }, ready);
    await act(async () => buttonNamed('Expand diagram')!.click());
    await until(() => !!document.querySelector('[data-diagram-popout]'), 'the pop-out');
    expect(themed.querySelector('[data-diagram-popout]')).not.toBeNull();
    await act(async () => root!.unmount());
    root = null;

    await viewer({ blocks: [twoFences[0]] }, ready);
    await act(async () => buttonNamed('Expand diagram')!.click());
    await until(() => !!document.querySelector('[data-diagram-popout]'), 'the pop-out');
    expect(themed.querySelector('[data-diagram-popout]')).toBeNull();
    expect(host.querySelector('[data-diagram-popout]')).toBeNull();
  });

  test('pop-out aside: the host’s column sits beside the drawing, knows its fence, can close it; pins are found and reported there', async () => {
    const moves: string[] = [];
    let ctx: { blockId: string; specId?: string; close: () => void } | undefined;
    await viewer({
      blocks: [twoFences[1]], annotations: [annotation('c1', 'block-1', client)], nativeDiagramNotes: 'host',
      onNativeDiagramPinsMove: (blockId, view) => moves.push(`${blockId}:${view}`),
      renderNativeDiagramAside: c => { ctx = c; return <ol aria-label="Harbor comments"><li>Note c1</li></ol>; },
    }, () => !!nativeDiagramPinInContainer(host, 'c1'));
    expect(ctx).toBeUndefined();
    await act(async () => buttonNamed('Expand diagram')!.click());
    const popout = () => document.querySelector<HTMLElement>('[data-diagram-popout]');
    await until(() => !!popout() && !!nativeDiagramPinInContainer(popout()!, 'c1'), 'the pop-out pin');
    await frames();
    const expanded = popout()!.querySelector('.ndr-expanded')!;
    expect(expanded.classList.contains('ndr-expanded-with-aside')).toBe(true);
    const aside = expanded.querySelector('[data-native-aside]')!;
    expect(aside.previousElementSibling?.classList.contains('ndr')).toBe(true);
    expect(aside.querySelector('[aria-label="Harbor comments"]')?.textContent).toBe('Note c1');
    expect(ctx).toMatchObject({ blockId: 'block-1', specId: 'beta' });
    expect(moves).toContain('block-1:popout');
    await act(async () => ctx!.close());
    expect(popout()).toBeNull();
  });

  test('absent aside: the pop-out is the drawing alone, as before', async () => {
    await viewer({ blocks: [twoFences[0]] }, () => host.querySelectorAll('[data-native-focus]').length > 0);
    await act(async () => buttonNamed('Expand diagram')!.click());
    await until(() => !!document.querySelector('[data-diagram-popout] .ndr-expanded .ndr'), 'the pop-out drawing');
    const expanded = document.querySelector('[data-diagram-popout] .ndr-expanded')!;
    expect(expanded.className).toBe('ndr-expanded');
    expect(expanded.querySelector('[data-native-aside]')).toBeNull();
    expect(expanded.children).toHaveLength(1);
  });

  test('nativeDiagramSpecId reads the JSON’s own id, and nothing from bad JSON', () => {
    expect(nativeDiagramSpecId(JSON.stringify(spec('beta')))).toBe('beta');
    expect(nativeDiagramSpecId('{ "title": "No id" }')).toBeUndefined();
    expect(nativeDiagramSpecId('{ "id": 7 }')).toBeUndefined();
    expect(nativeDiagramSpecId('{ nope')).toBeUndefined();
  });
});
