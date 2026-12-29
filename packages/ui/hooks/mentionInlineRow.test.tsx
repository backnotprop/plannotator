/**
 * People drawn on one line at the end of the `@` list: Up and Down take the line as one row, Left and Right move along
 * it, and are the text's own keys everywhere else. DOM-gated (DOM_TESTS=1), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import React, { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { MentionPerson, MentionSource } from '../utils/mentions';

const hasDom = typeof document !== 'undefined';
const { useMentionAutocomplete } = (hasDom ? await import('./useMentionAutocomplete') : {}) as typeof import('./useMentionAutocomplete');

const person = (id: string, inline?: true): MentionPerson => ({ id, kind: 'agent', label: id, detail: null, canOpen: true, ...(inline ? { inline } : {}) });
const people = [person('one'), person('two'), person('A', true), person('B', true)];
const SOURCE: MentionSource = { people, match: () => people };

let root: Root | null = null;
let active: string | null = null;
let open = false;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
});

function Box() {
  const [text, setText] = useState('hi @');
  const ref = useRef<HTMLTextAreaElement>(null);
  const mention = useMentionAutocomplete({ text, setText, textareaRef: ref, source: SOURCE });
  open = mention.menu !== null;
  active = mention.menu?.activeIndex == null ? null : people[mention.menu.activeIndex]!.id;
  return <textarea ref={ref} value={text} onChange={(e) => (setText(e.target.value), mention.onSelect())} onSelect={mention.onSelect} onKeyDown={(e) => void mention.onKeyDown(e)} />;
}

test.skipIf(!hasDom)('the line is one row for Up and Down; Left and Right move along it and nowhere else', () => {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root!.render(<Box />));
  const box = host.querySelector('textarea')!;
  act(() => {
    box.focus();
    box.setSelectionRange(4, 4);
    box.dispatchEvent(new Event('select', { bubbles: true }));
  });
  const press = (key: string) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    act(() => void box.dispatchEvent(event));
    return [active, event.defaultPrevented];
  };
  expect(press('ArrowLeft')).toEqual([null, false]);
  expect(press('ArrowDown')).toEqual(['one', true]);
  expect(press('ArrowRight')).toEqual(['one', false]);
  press('ArrowDown');
  expect(press('ArrowDown')).toEqual(['A', true]);
  expect(press('ArrowRight')).toEqual(['B', true]);
  expect(press('ArrowRight')).toEqual(['B', true]);
  expect(press('ArrowUp')).toEqual(['two', true]);
  press('ArrowDown');
  expect(press('ArrowDown')).toEqual(['one', true]);
  expect(press('ArrowUp')).toEqual(['A', true]);
  press('ArrowRight');
  press('Enter');
  expect(box.value).toBe('hi @B ');
});

test.skipIf(!hasDom)('a picked name stays closed when a mark follows it with no space, and opens for a longer name', () => {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root!.render(<Box />));
  const box = host.querySelector('textarea')!;
  const put = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, value);
    box.setSelectionRange(value.length, value.length);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.dispatchEvent(new Event('select', { bubbles: true }));
  });
  put('hi @o');
  act(() => void box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
  act(() => void box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
  expect(box.value).toBe('hi @one ');
  for (const mark of ['.', ',', ':', '?', ')']) {
    put(`hi @one${mark}`);
    expect([mark, open]).toEqual([mark, false]);
  }
  put('hi @one2');
  expect(open).toBe(true);
});
