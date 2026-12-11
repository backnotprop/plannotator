/**
 * The comment card used alone, as a host that lays cards out itself uses it (DOM-gated): no panel around it.
 *
 * What these catch: a slot that stops rendering or lands outside its place, a click in the host's header or foot that
 * selects the card, the words drawn when the host said it draws them (`parts.text: false`), the package's own pencil
 * or edit box showing for a host that passes no `onEdit`, any scroll the card makes by itself (the panel scrolls to the
 * selected card; the card must not), a ref that does not reach the outer element the host measures, a selection the
 * card keeps on its own, a role the host cannot set, two cards sharing an edit, a redraw of a card whose props did
 * not change (a host memoises per thread), any request or browser storage the card makes without `onEdit` (and, with
 * it, that opening the edit box seeds the shared settings store), a Global comment that ignores `bodyOnGlobal` or
 * draws the host's body without it, Enter / Space that stop selecting a focused card or select from inside the
 * header slot, and edit box keys that differ from the panel's.
 *
 * Assertions compare booleans and strings, never elements.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React, { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { indexQuestionBlocks } from '@plannotator/core/question-block';
import { AnnotationCard, type AnnotationCardProps } from './AnnotationCard';
import { AnnotationPanel } from './AnnotationPanel';
import { QuestionBlock } from './blocks/QuestionBlock';
import { AnnotationType, type Annotation } from '../types';
import { parseMarkdownToBlocks } from '../utils/parser';
import { describeCommentSubmitKeys, pressKey, typeInto } from '../test-setup/commentSubmitKeys';

const hasDom = typeof document !== 'undefined';

const ann = (over: Partial<Annotation> & { id: string }): Annotation => ({
  blockId: 'b1',
  startOffset: 0,
  endOffset: 5,
  type: AnnotationType.COMMENT,
  originalText: 'the retry loop',
  text: 'Back off two, four and eight seconds.',
  createdA: Date.now() - 60_000,
  author: 'Ada Novak',
  ...over,
});

let root: Root | null = null;
let host: HTMLElement | null = null;

async function mount(ui: React.ReactElement): Promise<HTMLElement> {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(ui);
  });
  return host;
}

async function redraw(ui: React.ReactElement) {
  await act(async () => root!.render(ui));
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  if (hasDom) document.body.replaceChildren();
});

const card = (el: ParentNode, id: string) => el.querySelector<HTMLElement>(`[data-annotation-id="${id}"]`)!;

/** Every way the page could scroll, counted. */
let scrolls: string[] = [];
let restore: Array<() => void> = [];
function spyOn(owner: object, name: string, label: string) {
  const target = owner as Record<string, unknown>;
  const had = Object.prototype.hasOwnProperty.call(target, name);
  const original = target[name];
  target[name] = function (this: unknown, ...args: unknown[]) {
    scrolls.push(label);
    return typeof original === 'function' ? (original as (...a: unknown[]) => unknown).apply(this, args) : undefined;
  };
  restore.push(() => {
    if (had) target[name] = original;
    else delete target[name];
  });
}

/** Every request and every storage read or write, counted. */
let touches: string[] = [];
beforeEach(() => {
  if (!hasDom) return;
  scrolls = [];
  touches = [];
  restore = [];
  for (const name of ['scrollIntoView', 'scrollTo', 'scrollBy', 'scroll']) spyOn(Element.prototype, name, `Element.${name}`);
  for (const name of ['scrollTo', 'scrollBy', 'scroll']) spyOn(window, name, `window.${name}`);
  const savedFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    touches.push('fetch');
    return new Response('{}');
  }) as unknown as typeof fetch;
  restore.push(() => (globalThis.fetch = savedFetch));
  for (const name of ['getItem', 'setItem', 'removeItem', 'key', 'clear'] as const) {
    const original = Storage.prototype[name];
    (Storage.prototype as unknown as Record<string, unknown>)[name] = function (this: Storage, ...args: unknown[]) {
      touches.push(`${this === window.sessionStorage ? 'sessionStorage' : 'localStorage'}.${name}`);
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    };
    restore.push(() => ((Storage.prototype as unknown as Record<string, unknown>)[name] = original));
  }
  // document.cookie, read and written (the settings store's default storage). The test page is about:blank,
  // which keeps no cookie, so the writes are counted, not read back.
  let owner: object | null = document;
  while (owner && !Object.prototype.hasOwnProperty.call(owner, 'cookie')) owner = Object.getPrototypeOf(owner);
  const cookie = owner ? Object.getOwnPropertyDescriptor(owner, 'cookie') : undefined;
  if (owner && cookie?.get && cookie.set) {
    const { get, set } = cookie;
    Object.defineProperty(owner, 'cookie', {
      configurable: true,
      get(this: Document) {
        touches.push('cookie.get');
        return get.call(this);
      },
      set(this: Document, value: string) {
        touches.push(`cookie.set:${value.split('=')[0]}`);
        set.call(this, value);
      },
    });
    restore.push(() => Object.defineProperty(owner!, 'cookie', cookie));
  }
});
afterEach(() => {
  while (restore.length > 0) restore.pop()!();
});

// First in the file on purpose: the shared settings store loads once per process, on its first use, so only the
// first edit box opened in this file shows the defaults being written. Before it, nothing has used the store, so
// a card that read a setting would show up in the first test as a cookie read and writes.
describe.if(hasDom)('AnnotationCard alone: requests and browser storage', () => {
  test('without onEdit: no request, no Storage call and no cookie, drawn, selected, clicked, Enter and redrawn as a host draws it', async () => {
    const props: AnnotationCardProps = {
      annotation: ann({ id: 'a1', images: [{ path: '/tmp/shot.png', name: 'shot.png' }] }),
      onSelect: () => {},
      header: <button type="button">Edit</button>,
      body: <p>Host words</p>,
      footer: <button type="button">Reply</button>,
      parts: { text: false },
    };
    const el = await mount(<AnnotationCard {...props} />);
    await redraw(<AnnotationCard {...props} isSelected />);
    await act(async () => card(el, 'a1').click());
    await act(async () => {
      card(el, 'a1').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    // A Global comment drawn with the host's body too.
    await redraw(<AnnotationCard {...props} annotation={ann({ id: 'a1', type: AnnotationType.GLOBAL_COMMENT, originalText: '' })} bodyOnGlobal />);
    expect(touches.join(',')).toBe('');
    // Control: the spies see a read, and a cookie read.
    window.localStorage.getItem('x');
    void document.cookie;
    expect(touches.join(',')).toBe('localStorage.getItem,cookie.get');
  });

  test('with onEdit: opening the edit box reads the shared settings store, which on an unconfigured page writes its defaults as cookies', async () => {
    const el = await mount(<AnnotationCard annotation={ann({ id: 'a1' })} onEdit={() => {}} onDelete={() => {}} />);
    // Drawn with onEdit, not editing: nothing read or written yet.
    expect(touches.join(',')).toBe('');
    await act(async () => card(el, 'a1').querySelector<HTMLButtonElement>('.ml-auto button')!.click());
    expect(card(el, 'a1').querySelector('textarea') !== null).toBe(true);
    // The store's first use read the cookies and wrote every missing setting: the save key's default and a
    // generated name among them. No request.
    expect(touches.includes('cookie.get')).toBe(true);
    expect(touches.includes('cookie.set:plannotator-enter-saves-comment')).toBe(true);
    expect(touches.includes('cookie.set:plannotator-identity')).toBe(true);
    expect(touches.includes('fetch')).toBe(false);
  });
});

describe.if(hasDom)('AnnotationCard alone', () => {
  test('header, body and footer slots render in their places; a click in the header or foot does not select', async () => {
    let selected = 0;
    const el = await mount(
      <AnnotationCard
        annotation={ann({ id: 'a1' })}
        onSelect={() => (selected += 1)}
        header={<button type="button" data-test-pencil="">Edit</button>}
        body={<p data-test-body="">Rendered words</p>}
        footer={<button type="button" data-test-reply="">Reply</button>}
      />,
    );
    const root_ = card(el, 'a1');
    expect(root_.querySelector('[data-annotation-card-header] [data-test-pencil]') !== null).toBe(true);
    expect(root_.querySelector('[data-annotation-card-footer] [data-test-reply]') !== null).toBe(true);
    // The body sits between the header row and the foot.
    const body = root_.querySelector('[data-test-body]')!;
    expect(body.parentElement === root_).toBe(true);
    expect(body.compareDocumentPosition(root_.querySelector('[data-annotation-card-footer]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(async () => root_.querySelector<HTMLButtonElement>('[data-test-pencil]')!.click());
    await act(async () => root_.querySelector<HTMLButtonElement>('[data-test-reply]')!.click());
    expect(selected).toBe(0);
    await act(async () => (body as HTMLElement).click());
    expect(selected).toBe(1);
  });

  test('parts.type false: no type word in the header; the author still is', async () => {
    const el = await mount(<AnnotationCard annotation={ann({ id: 'a1' })} parts={{ type: false }} />);
    const header = card(el, 'a1').firstElementChild!.textContent ?? '';
    expect([header.includes('Comment'), header.includes('Ada Novak')]).toEqual([false, true]);
    await redraw(<AnnotationCard annotation={ann({ id: 'a1' })} />);
    expect((card(el, 'a1').firstElementChild!.textContent ?? '').startsWith('Comment')).toBe(true);
  });

  test('parts.text false: the words are not drawn, the host body is', async () => {
    const el = await mount(
      <AnnotationCard annotation={ann({ id: 'a1', text: 'Stored words' })} parts={{ text: false }} body={<p>Host words</p>} />,
    );
    const text = card(el, 'a1').textContent ?? '';
    expect(text.includes('Stored words')).toBe(false);
    expect(text.includes('Host words')).toBe(true);
    // Absent, the words are drawn.
    await redraw(<AnnotationCard annotation={ann({ id: 'a1', text: 'Stored words' })} />);
    expect((card(el, 'a1').textContent ?? '').includes('Stored words')).toBe(true);
  });

  test('no onEdit: no pencil and no edit box, even with an edit put back; no onDelete: no delete button', async () => {
    const el = await mount(<AnnotationCard annotation={ann({ id: 'a1' })} reopenEdit={{ id: 'a1', text: 'Kept' }} />);
    const root_ = card(el, 'a1');
    expect(root_.querySelectorAll('button').length).toBe(0);
    expect(root_.querySelector('textarea') === null).toBe(true);
    expect(root_.querySelector('.ml-auto') === null).toBe(true);
    // With onDelete only: the delete button, and still no pencil.
    await redraw(<AnnotationCard annotation={ann({ id: 'a1' })} onDelete={() => {}} />);
    expect(card(el, 'a1').querySelectorAll('.ml-auto button').length).toBe(1);
    // With onEdit too: the pencil, then the edit box.
    await redraw(<AnnotationCard annotation={ann({ id: 'a1' })} onDelete={() => {}} onEdit={() => {}} />);
    expect(card(el, 'a1').querySelectorAll('.ml-auto button').length).toBe(2);
  });

  test('the card never scrolls: mount, select, a growing body, a click, Enter', async () => {
    const draw = (isSelected: boolean, lines: number) => (
      <div style={{ height: 40, overflow: 'auto' }}>
        <AnnotationCard
          annotation={ann({ id: 'a1' })}
          isSelected={isSelected}
          onSelect={() => {}}
          body={<div>{Array.from({ length: lines }, (_, i) => <p key={i}>Line {i}</p>)}</div>}
          footer={<span>foot</span>}
        />
      </div>
    );
    const el = await mount(draw(false, 1));
    await redraw(draw(true, 1));
    await redraw(draw(true, 30));
    await redraw(draw(false, 30));
    await act(async () => card(el, 'a1').click());
    await act(async () => {
      card(el, 'a1').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(scrolls.join(',')).toBe('');
  });

  test('control: the scroll spy sees the panel scroll its selected card into view', async () => {
    await mount(<AnnotationPanel isOpen blocks={[]} annotations={[ann({ id: 'a1' })]} onSelect={() => {}} onDelete={() => {}} selectedId={null} />);
    await redraw(<AnnotationPanel isOpen blocks={[]} annotations={[ann({ id: 'a1' })]} onSelect={() => {}} onDelete={() => {}} selectedId="a1" />);
    expect(scrolls.includes('Element.scrollIntoView')).toBe(true);
  });

  test('the forwarded ref is the outer element, and stays it across redraws', async () => {
    const ref = createRef<HTMLDivElement>();
    const el = await mount(<AnnotationCard ref={ref} annotation={ann({ id: 'a1' })} body={<p>one</p>} />);
    const first = ref.current;
    expect(first === card(el, 'a1')).toBe(true);
    expect(typeof first!.getBoundingClientRect().height).toBe('number');
    await redraw(<AnnotationCard ref={ref} annotation={ann({ id: 'a1' })} isSelected body={<p>one and two</p>} />);
    expect(ref.current === first).toBe(true);
    expect(ref.current === card(el, 'a1')).toBe(true);
  });

  test('selected is the host\'s: a click asks, the look follows isSelected only', async () => {
    let asked = 0;
    const draw = (isSelected: boolean) => <AnnotationCard annotation={ann({ id: 'a1' })} isSelected={isSelected} onSelect={() => (asked += 1)} />;
    const el = await mount(draw(false));
    const ringed = () => card(el, 'a1').className.split(/\s+/).includes('ring-1');
    expect(ringed()).toBe(false);
    await act(async () => card(el, 'a1').click());
    expect(asked).toBe(1);
    expect(ringed()).toBe(false);
    await redraw(draw(true));
    expect(ringed()).toBe(true);
    await redraw(draw(false));
    expect(ringed()).toBe(false);
  });

  test('the host sets the outer role, tabindex and aria; default is a button in the tab order', async () => {
    const el = await mount(<AnnotationCard annotation={ann({ id: 'a1' })} />);
    expect(card(el, 'a1').getAttribute('role')).toBe('button');
    expect(card(el, 'a1').getAttribute('tabindex')).toBe('0');
    await redraw(<AnnotationCard annotation={ann({ id: 'a1' })} role="presentation" tabIndex={null} rootAria={{ 'aria-label': 'Comment by Ada Novak' }} />);
    expect(card(el, 'a1').getAttribute('role')).toBe('presentation');
    expect(card(el, 'a1').hasAttribute('tabindex')).toBe(false);
    expect(card(el, 'a1').getAttribute('aria-label')).toBe('Comment by Ada Novak');
    await redraw(<AnnotationCard annotation={ann({ id: 'a1' })} role={null} />);
    expect(card(el, 'a1').hasAttribute('role')).toBe(false);
  });

  test('two cards on one page do not share an edit', async () => {
    const el = await mount(
      <div>
        <AnnotationCard annotation={ann({ id: 'a1', text: 'First' })} onEdit={() => {}} onDelete={() => {}} />
        <AnnotationCard annotation={ann({ id: 'a2', text: 'Second' })} onEdit={() => {}} onDelete={() => {}} />
      </div>,
    );
    await act(async () => card(el, 'a1').querySelector<HTMLButtonElement>('.ml-auto button')!.click());
    expect(card(el, 'a1').querySelector('textarea')?.value).toBe('First');
    expect(card(el, 'a2').querySelector('textarea') === null).toBe(true);
    await act(async () => card(el, 'a2').querySelector<HTMLButtonElement>('.ml-auto button')!.click());
    expect(card(el, 'a2').querySelector('textarea')?.value).toBe('Second');
    expect(card(el, 'a1').querySelector('textarea')?.value).toBe('First');
  });

  test('memoised: a card whose props did not change is not drawn again; the one that changed is', async () => {
    const reads = new Map<string, number>();
    const counted = (a: Annotation) =>
      new Proxy(a, {
        get(target, key, receiver) {
          if (key === 'id') reads.set(target.id, (reads.get(target.id) ?? 0) + 1);
          return Reflect.get(target, key, receiver);
        },
      });
    const one = counted(ann({ id: 'a1' }));
    const two = counted(ann({ id: 'a2' }));
    const select = () => {};
    const parts = { text: false };
    const body = <p>words</p>;
    const draw = (selected: string | null) => (
      <div>
        <AnnotationCard annotation={one} isSelected={selected === 'a1'} onSelect={select} parts={parts} body={body} />
        <AnnotationCard annotation={two} isSelected={selected === 'a2'} onSelect={select} parts={parts} body={body} />
      </div>
    );
    await mount(draw(null));
    const before = { a1: reads.get('a1') ?? 0, a2: reads.get('a2') ?? 0 };
    expect(before.a1 > 0 && before.a2 > 0).toBe(true);
    await redraw(draw('a2'));
    expect(reads.get('a1') ?? 0).toBe(before.a1);
    expect((reads.get('a2') ?? 0) > before.a2).toBe(true);
    // Control: a new callback each render (what a host must not do) draws the card again.
    const after = reads.get('a1') ?? 0;
    await redraw(
      <div>
        <AnnotationCard annotation={one} onSelect={() => {}} parts={parts} body={body} />
      </div>,
    );
    expect((reads.get('a1') ?? 0) > after).toBe(true);
  });

  test('a question card in the foot stays the package\'s QuestionBlock and does not select the card', async () => {
    const blocks = parseMarkdownToBlocks(':::question\nWhere should conflicts live?\n\n- [ ] Local only\n- [ ] Server-side\n:::\n');
    const [q] = indexQuestionBlocks(blocks);
    let selected = 0;
    const el = await mount(
      <div className="pn-inbox">
        <AnnotationCard
          annotation={ann({ id: 'a1' })}
          onSelect={() => (selected += 1)}
          footer={<QuestionBlock blockId={q.blockId} indexed={q} total={1} />}
        />
      </div>,
    );
    const foot = card(el, 'a1').querySelector<HTMLElement>('[data-annotation-card-footer]')!;
    expect((foot.textContent ?? '').includes('Where should conflicts live?')).toBe(true);
    const option = Array.from(foot.querySelectorAll<HTMLElement>('label, button, input')).find((n) => (n.textContent ?? '').includes('Local only') || n.getAttribute('value') === 'Local only');
    expect(option !== undefined).toBe(true);
    await act(async () => option!.click());
    expect(selected).toBe(0);
  });

  test('Enter and Space on the focused card select it; a key inside the header slot does not', async () => {
    let selected = 0;
    const el = await mount(
      <AnnotationCard annotation={ann({ id: 'a1' })} onSelect={() => (selected += 1)} header={<button type="button" data-test-stamp="">Stamp</button>} />,
    );
    const root_ = card(el, 'a1');
    root_.focus();
    const enter = await pressKey(root_, 'Enter');
    expect(selected).toBe(1);
    expect(enter.defaultPrevented).toBe(true);
    await pressKey(root_, ' ');
    expect(selected).toBe(2);
    const stamp = root_.querySelector<HTMLButtonElement>('[data-test-stamp]')!;
    stamp.focus();
    await pressKey(stamp, 'Enter');
    await pressKey(stamp, ' ');
    expect(selected).toBe(2);
  });

  test('the edit box on a lone card: Escape cancels and keeps the stored words; an IME Escape only ends the composition', async () => {
    const saved: Array<Partial<Annotation>> = [];
    const el = await mount(<AnnotationCard annotation={ann({ id: 'a1', text: 'Stored' })} onEdit={(u) => saved.push(u)} />);
    await act(async () => card(el, 'a1').querySelector<HTMLButtonElement>('.ml-auto button')!.click());
    const field = () => card(el, 'a1').querySelector('textarea');
    await typeInto(field()!, 'Changed');
    let reachedDocument = 0;
    const spy = () => { reachedDocument += 1; };
    document.addEventListener('keydown', spy);
    try {
      await pressKey(field()!, 'Escape', { isComposing: true });
      await pressKey(field()!, 'Escape', { keyCode: 229 });
      expect(field()?.value).toBe('Changed');
      expect(reachedDocument).toBe(0);
    } finally {
      document.removeEventListener('keydown', spy);
    }
    await pressKey(field()!, 'Escape');
    expect(field() === null).toBe(true);
    expect(saved.length).toBe(0);
    expect((card(el, 'a1').textContent ?? '').includes('Stored')).toBe(true);
  });
});

// Global comments (no quoted text): the host's opt-in to draw its own body there.
const globalAnn = (over: Partial<Annotation> = {}) =>
  ann({ id: 'g1', type: AnnotationType.GLOBAL_COMMENT, originalText: '', text: 'Stored global words', ...over });

describe.if(hasDom)('AnnotationCard alone: bodyOnGlobal', () => {
  test('off (the default): a Global comment draws its words and never the body, whatever parts.text says', async () => {
    const el = await mount(<AnnotationCard annotation={globalAnn()} parts={{ text: false }} body={<p data-test-body="">Host body</p>} />);
    const absent = card(el, 'g1').outerHTML;
    expect(absent.includes('Stored global words')).toBe(true);
    expect(card(el, 'g1').querySelector('[data-test-body]') === null).toBe(true);
    await redraw(<AnnotationCard annotation={globalAnn()} parts={{ text: false }} body={<p data-test-body="">Host body</p>} bodyOnGlobal={false} />);
    expect(card(el, 'g1').outerHTML).toBe(absent);
  });

  test('on, with a body: the body is drawn and the words are not', async () => {
    const el = await mount(<AnnotationCard annotation={globalAnn()} body={<p data-test-body="">Host body</p>} bodyOnGlobal />);
    const text = card(el, 'g1').textContent ?? '';
    expect(card(el, 'g1').querySelector('[data-test-body]') !== null).toBe(true);
    expect(text.includes('Host body')).toBe(true);
    expect(text.includes('Stored global words')).toBe(false);
  });

  test('on, parts.text false and no body: no paragraph; parts.text absent and no body: the words', async () => {
    const el = await mount(<AnnotationCard annotation={globalAnn()} parts={{ text: false }} bodyOnGlobal />);
    expect(card(el, 'g1').querySelector('p') === null).toBe(true);
    expect((card(el, 'g1').textContent ?? '').includes('Stored global words')).toBe(false);
    await redraw(<AnnotationCard annotation={globalAnn()} bodyOnGlobal />);
    expect((card(el, 'g1').textContent ?? '').includes('Stored global words')).toBe(true);
  });

  test('on, without onEdit: no pencil and no edit box, even with an edit put back; with onEdit the box replaces the body', async () => {
    const body = <p data-test-body="">Host body</p>;
    const el = await mount(<AnnotationCard annotation={globalAnn()} parts={{ text: false }} body={body} bodyOnGlobal reopenEdit={{ id: 'g1', text: 'Kept' }} />);
    expect(card(el, 'g1').querySelectorAll('button').length).toBe(0);
    expect(card(el, 'g1').querySelector('textarea') === null).toBe(true);
    await redraw(<AnnotationCard annotation={globalAnn()} parts={{ text: false }} body={body} bodyOnGlobal onEdit={() => {}} />);
    await act(async () => card(el, 'g1').querySelector<HTMLButtonElement>('.ml-auto button')!.click());
    // parts.text false: the stored text is the host's stand-in, so the box starts empty.
    expect(card(el, 'g1').querySelector('textarea')?.value).toBe('');
    expect(card(el, 'g1').querySelector('[data-test-body]') === null).toBe(true);
  });
});

// The edit box's save key on a lone card, the same cases every comment composer runs (the panel's included).
let loneSaves = 0;
describeCommentSubmitKeys(
  'AnnotationCard alone: the edit box',
  async (text) => {
    loneSaves = 0;
    const el = await mount(<AnnotationCard annotation={ann({ id: 'a1', text })} onEdit={() => (loneSaves += 1)} />);
    await act(async () => card(el, 'a1').querySelector<HTMLButtonElement>('.ml-auto button')!.click());
    return { field: () => card(el, 'a1').querySelector('textarea')!, saves: () => loneSaves };
  },
  { skip: !hasDom },
);
