/**
 * The Skills button's slash (`insertSkillSlash`), which a host other than the Inbox calls; the Inbox's Thread.tsx
 * `openSkillsFromBox` keeps its own copy of the same rule. Each case is what that copy types for the same words and
 * caret: `/` at the start or after a space or a line break, ` /` after a word, with the field focused first, and
 * nothing once the box's field is another one. Failures this catches: the two copies drifting apart (a slash glued to
 * a word, so no skill list opens; a doubled space), a slash typed into a field that is no longer the box's, or one
 * typed before the field has focus (the browser types it elsewhere).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { expectFocusNotOn } from '../../../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { insertSkillSlash } = (hasDom ? await import('./openSkillsFromBox') : {}) as typeof import('./openSkillsFromBox');

type Exec = (command: string, ui: boolean, value: string) => boolean;
/** What the field was asked to type, and whether it had focus then. happy-dom has no execCommand: the browser's typing. */
let typed: string[] = [];
let fields: HTMLTextAreaElement[] = [];

beforeEach(() => {
  if (!hasDom) return;
  typed = [];
  (document as unknown as { execCommand: Exec }).execCommand = (command, _ui, value) => {
    typed.push(`${command}:${document.activeElement === fields[0] ? 'field' : 'elsewhere'}:${value}`);
    return true;
  };
});

afterEach(() => {
  if (!hasDom) return;
  delete (document as unknown as { execCommand?: unknown }).execCommand;
  for (const field of fields) field.remove();
  fields = [];
});

function field(value: string, caret: number): HTMLTextAreaElement {
  const el = document.createElement('textarea');
  document.body.append(el);
  el.value = value;
  el.setSelectionRange(caret, caret);
  fields.push(el);
  return el;
}

test.skipIf(!hasDom)('types what Thread.tsx types for the same words and caret, into the focused field', () => {
  const cases: [value: string, caret: number, slash: string][] = [
    ['', 0, '/'],
    ['Check the totals', 16, ' /'],
    ['Check the totals ', 17, '/'],
    ['Check the totals\n', 17, '/'],
    ['Check the totals', 5, ' /'],
    ['Check the totals', 6, '/'],
    ['Check the totals', 0, '/'],
  ];
  const got = cases.map(([value, caret]) => {
    typed = [];
    for (const old of fields) old.remove();
    fields = [];
    const el = field(value, caret);
    insertSkillSlash(el, { current: el });
    return typed.join(' | ');
  });
  expect(got).toEqual(cases.map(([, , slash]) => `insertText:field:${slash}`));
});

test.skipIf(!hasDom)('types nothing once the box holds another field; with no ref it types into the one given', () => {
  const el = field('Check the totals', 16);
  const other = document.createElement('textarea');
  insertSkillSlash(el, { current: other });
  insertSkillSlash(el, { current: null });
  expect(typed).toEqual([]);
  expectFocusNotOn(el, 'the field that is no longer the box');
  insertSkillSlash(el);
  expect(typed).toEqual(['insertText:field: /']);
});
