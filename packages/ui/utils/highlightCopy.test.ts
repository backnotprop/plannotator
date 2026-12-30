/**
 * writeHighlightCopy: Ctrl+C / Cmd+C while a highlight stands in for the
 * person's selection (DOM-gated, DOM_TESTS=1).
 *
 * Failures to catch: the person's own selection (text selected in a field, or
 * anywhere in the page) loses to the highlight, a caret-only field (the empty
 * composer) copies nothing, a field that is not the composer (a reply box)
 * loses its own copy, another handler's copy is overwritten, or the copy
 * grows an html part (rich text is the toolbar button's alone, #2191).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { HIGHLIGHT_COMPOSER_ATTR, useHighlightCopy, writeHighlightCopy } from './highlightCopy';
import { resetCopyShimmer, setCopyShimmer } from './copyShimmer';

const hasDom = typeof document !== 'undefined';

afterEach(() => {
  if (!hasDom) return;
  document.body.replaceChildren();
  window.getSelection()?.removeAllRanges();
});

/** A copy event fired at `target`, recording what a handler writes. */
function copyAt(target: EventTarget, prevented = false) {
  const data = new Map<string, string>();
  const event = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, 'clipboardData', { value: { setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? '' } });
  Object.defineProperty(event, 'target', { value: target });
  if (prevented) event.preventDefault();
  return { event, data };
}

/** A field in the comment composer (CommentPopover's root), or, with `parent`, elsewhere. */
function textarea(value: string, start: number, end: number, parent?: HTMLElement) {
  const area = document.createElement('textarea');
  area.value = value;
  if (parent) {
    parent.appendChild(area);
  } else {
    const composer = document.createElement('div');
    composer.setAttribute('data-comment-popover', 'true');
    composer.appendChild(area);
    document.body.appendChild(composer);
  }
  area.focus();
  area.setSelectionRange(start, end);
  return area;
}

describe.if(hasDom)('writeHighlightCopy', () => {
  test('an empty composer (caret only) copies the highlighted text', () => {
    const { event, data } = copyAt(textarea('', 0, 0));
    expect(writeHighlightCopy(event, 'two, four and eight')).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect([...data.keys()]).toEqual(['text/plain']);
    expect(data.get('text/plain')).toBe('two, four and eight');
  });

  test('typed text with a caret but nothing selected still copies the highlight', () => {
    const { event, data } = copyAt(textarea('Why three?', 10, 10));
    writeHighlightCopy(event, 'two, four and eight');
    expect(data.get('text/plain')).toBe('two, four and eight');
  });

  test('text selected in the field copies natively', () => {
    const { event, data } = copyAt(textarea('Why three?', 4, 9));
    expect(writeHighlightCopy(event, 'two, four and eight')).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(data.size).toBe(0);
  });

  test('a selection in the page copies natively', () => {
    const p = document.createElement('p');
    p.textContent = 'The person picked these words';
    document.body.appendChild(p);
    const range = document.createRange();
    range.selectNodeContents(p);
    window.getSelection()!.addRange(range);
    const { event } = copyAt(document.body);
    expect(writeHighlightCopy(event, 'two, four and eight')).toBe(false);
    expect(event.defaultPrevented).toBe(false);
  });

  test('a copy another handler took is left alone', () => {
    const { event, data } = copyAt(document.body, true);
    expect(writeHighlightCopy(event, 'two, four and eight')).toBe(false);
    expect(data.size).toBe(0);
  });

  test('a field outside the composer keeps its own copy, even with only a caret', () => {
    const { event, data } = copyAt(textarea('A reply', 7, 7, document.body));
    expect(writeHighlightCopy(event, 'two, four and eight')).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(data.size).toBe(0);
  });

  test('an editable region outside the composer keeps its own copy', () => {
    const editor = document.createElement('div');
    editor.contentEditable = 'true';
    editor.textContent = 'notes';
    document.body.appendChild(editor);
    const { event } = copyAt(editor);
    expect(writeHighlightCopy(event, 'two, four and eight')).toBe(false);
    expect(event.defaultPrevented).toBe(false);
  });

  test('a field in a composer that carries the composer attribute copies the highlight', () => {
    const composer = document.createElement('div');
    composer.setAttribute(HIGHLIGHT_COMPOSER_ATTR, '');
    document.body.appendChild(composer);
    const { event, data } = copyAt(textarea('', 0, 0, composer));
    expect(writeHighlightCopy(event, 'return 4;')).toBe(true);
    expect(data.get('text/plain')).toBe('return 4;');
  });

  test('a button in the page (no field, no selection) copies the highlight', () => {
    const button = document.createElement('button');
    document.body.appendChild(button);
    const { event, data } = copyAt(button);
    expect(writeHighlightCopy(event, 'two, four and eight')).toBe(true);
    expect(data.get('text/plain')).toBe('two, four and eight');
  });
});

/*
 * useHighlightCopy's marks (the copy shimmer, utils/copyShimmer). Failures to
 * catch: naming the marks changes what the copy writes (or whether it takes
 * the event); the marks get no light after a highlight copy; the light plays
 * when the copy was the person's own; a throwing getMarks breaks the copy.
 */
describe.if(hasDom)('useHighlightCopy with marks', () => {
  const restorers: Array<() => void> = [];
  let root: Root | null = null;
  let frames: FrameRequestCallback[] = [];
  const actFlag = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

  function override(target: object, key: string, value: unknown): void {
    const original = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { value, configurable: true, writable: true });
    restorers.push(() => {
      if (original) Object.defineProperty(target, key, original);
      else delete (target as Record<string, unknown>)[key];
    });
  }

  /** Two yellow marks with a line each, frames run on `flush`, animations that never end on their own. */
  function stage() {
    document.body.innerHTML = '<p><mark id="m1">two, four</mark> and <mark id="m2">eight</mark></p><button id="b">x</button>';
    frames = [];
    override(window, 'requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    override(window, 'cancelAnimationFrame', () => {});
    override(HTMLElement.prototype, 'getClientRects', function (this: HTMLElement) {
      const top = this.id === 'm1' ? 100 : this.id === 'm2' ? 125 : -1;
      return top < 0 ? [] : [{ left: 10, right: 110, top, bottom: top + 20, width: 100, height: 20, x: 10, y: top }];
    });
    override(HTMLElement.prototype, 'animate', () => ({ finished: new Promise(() => {}), cancel() {} }));
    setCopyShimmer(true);
    return [document.getElementById('m1')!, document.getElementById('m2')!];
  }

  const flush = () => {
    const due = frames;
    frames = [];
    for (const cb of due) cb(performance.now());
  };

  async function mount(text: string, getMarks?: () => readonly Element[] | null | undefined) {
    actFlag.IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const mounted = createRoot(host);
    root = mounted;
    function Host() {
      useHighlightCopy(text, getMarks);
      return null;
    }
    await act(async () => mounted.render(createElement(Host)));
  }

  async function unmount() {
    const mounted = root;
    root = null;
    if (mounted) await act(async () => mounted.unmount());
  }

  /** A Cmd+C with focus on a button: what reached the clipboard, and whether the page took the event. */
  function pressCopy() {
    const data = new Map<string, string>();
    const event = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', { value: { setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? '' } });
    document.getElementById('b')!.dispatchEvent(event);
    return { taken: event.defaultPrevented, written: Object.fromEntries(data) };
  }

  afterEach(async () => {
    await unmount();
    resetCopyShimmer();
    while (restorers.length) restorers.pop()!();
    delete actFlag.IS_REACT_ACT_ENVIRONMENT;
  });

  test('the marks get the light, and the clipboard gets exactly what it got without them', async () => {
    const marks = stage();
    await mount('two, four and eight');
    const without = pressCopy();
    flush();
    expect(marks[0]!.style.getPropertyValue('background-image')).toBe('');
    await unmount();

    await mount('two, four and eight', () => marks);
    const withMarks = pressCopy();
    expect(withMarks).toEqual(without);
    expect(withMarks).toEqual({ taken: true, written: { 'text/plain': 'two, four and eight' } });
    flush();
    for (const m of marks) expect(m.style.getPropertyValue('background-image')).toContain('linear-gradient');
  });

  test('a copy of the person\'s own selection plays nothing over the marks, and does not ask for them', async () => {
    const marks = stage();
    let asked = 0;
    await mount('two, four and eight', () => {
      asked++;
      return marks;
    });
    const range = document.createRange();
    range.selectNodeContents(marks[1]!);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    expect(pressCopy()).toEqual({ taken: false, written: {} });
    flush();
    expect(asked).toBe(0);
    expect(marks[0]!.style.getPropertyValue('background-image')).toBe('');
  });

  test('a getMarks that throws leaves the copy as it was', async () => {
    stage();
    await mount('two, four and eight', () => {
      throw new Error('boom');
    });
    expect(pressCopy()).toEqual({ taken: true, written: { 'text/plain': 'two, four and eight' } });
    flush();
  });
});
