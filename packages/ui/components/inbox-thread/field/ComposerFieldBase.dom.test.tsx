/**
 * ui's composer field as a host other than the Inbox gets it.
 *
 * - With no `parts`: the words follow typing, `@` stays plain text (no picker, no status line, even with `tags`
 *   given), and the `/` list draws its own icon on every row, a Plannotator built-in's too.
 * - With a host's own tags part: its picker opens on `@`, and the field's status line says the host's `words`.
 * - `enterPicks` (a box whose Enter sends): Enter on a name being typed takes the list's first row and never reaches
 *   the host; a whole skill name, or a bare `/`, reaches it. Without it, a list nobody arrowed into takes no Enter.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SkillCatalogEntry } from '../../../utils/skillReferences';
import type { FieldParts, FieldTags, FieldTagsPart, FieldWords, TagOption } from '../reply/types';

const hasDom = typeof document !== 'undefined';
const { ComposerFieldBase } = (hasDom ? await import('./ComposerFieldBase') : {}) as typeof import('./ComposerFieldBase');
const catalog = (hasDom ? await import('../../../utils/skillCatalog') : {}) as typeof import('../../../utils/skillCatalog');

const SKILLS: SkillCatalogEntry[] = [
  { name: 'side', root: 'plannotator', description: 'A side question', humanOnly: true },
  { name: 'readback', root: 'claude', description: 'Read it back', humanOnly: false },
];
const HELPER: TagOption = { id: 'ses_ada', label: 'Ada', group: 'Helpers', agent: 'Helper', detail: 'idle', host: 'helper', owner: false, wakes: true, taggable: true, project: null };
const TAGS: FieldTags = { options: [HELPER], onChange: () => {} };

/** A host's own `@` picker: its rows by label. */
const HOST_TAGS: FieldTagsPart = {
  people: (options) => options.map((o) => ({ id: o.id, label: o.label, kind: 'agent' as const, detail: o.detail, canOpen: true })),
  pickedWords: (option) => `${option.label} tagged`,
  updateWords: 'update it',
  Picker: ({ id, menu }) => (
    <ul id={id} role="listbox" data-host-picker="">
      {menu.items.map((item) => (
        <li key={item.id}>{item.label}</li>
      ))}
    </ul>
  ),
  Notes: () => null,
};

let root: Root | null = null;
let host: HTMLElement | null = null;
let changes: string[] = [];
/** The keys no list took. */
let hostKeys: string[] = [];

beforeEach(() => {
  if (!hasDom) return;
  changes = [];
  hostKeys = [];
  catalog.resetSkillCatalogCache();
  catalog.setSkillCatalogTransport(async () => SKILLS);
});

afterEach(async () => {
  if (!hasDom) return;
  if (root) await act(async () => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  catalog.resetSkillCatalogTransport();
  catalog.resetSkillCatalogCache();
  document.body.replaceChildren();
});

function Field({ parts, words, enterPicks }: { parts?: FieldParts; words?: Partial<FieldWords>; enterPicks?: boolean }) {
  const [value, setValue] = useState('');
  return (
    <ComposerFieldBase
      value={value}
      onChange={(next) => {
        changes.push(next);
        setValue(next);
      }}
      placeholder="Write"
      ariaLabel="Write"
      destination="your note"
      tags={TAGS}
      parts={parts}
      words={words}
      enterPicks={enterPicks}
      onKeyDown={(event) => void hostKeys.push(event.key)}
    />
  );
}

async function open(props: { parts?: FieldParts; words?: Partial<FieldWords>; enterPicks?: boolean } = {}): Promise<HTMLTextAreaElement> {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<Field {...props} />);
  });
  await act(async () => {}); // the catalog's fetch
  const field = host.querySelector('textarea')!;
  await act(async () => field.focus());
  return field;
}

async function type(el: HTMLTextAreaElement, keys: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  for (const ch of keys) {
    const at = el.selectionStart;
    await act(async () => {
      setter.call(el, el.value.slice(0, at) + ch + el.value.slice(at));
      el.setSelectionRange(at + 1, at + 1);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
      document.dispatchEvent(new Event('selectionchange'));
    });
  }
}

const tagLive = () => document.querySelector('[data-tag-live]');

test.skipIf(!hasDom)('with no parts, the words follow typing and @ stays plain text', async () => {
  const field = await open();
  await type(field, 'hi @A');
  expect(field.value).toBe('hi @A');
  expect(changes.at(-1)).toBe('hi @A');
  expect(document.querySelector('[data-host-picker], [role="listbox"]')).toBeNull();
  expect(tagLive()).toBeNull();
});

test.skipIf(!hasDom)('with no parts, the / list draws its own icon on every row, a built-in’s too', async () => {
  await type(await open(), '/');
  for (const name of ['side', 'readback']) {
    const row = document.querySelector(`[data-skill-item="${name}"]`);
    expect(row).not.toBeNull();
    expect(row!.querySelector('svg')).not.toBeNull();
    expect(row!.querySelector('[data-plannotator-mark]')).toBeNull();
  }
});

test.skipIf(!hasDom)('a host’s tags part opens on @, and the status line says the host’s words', async () => {
  await type(await open({ parts: { tags: HOST_TAGS }, words: { tagsCount: (count) => `${count} helpers here` } }), '@');
  expect(document.querySelector('[data-host-picker]')?.textContent).toBe('Ada');
  expect(tagLive()?.textContent).toBe('1 helpers here');
});

async function enter(el: HTMLTextAreaElement) {
  await act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))));
  return { value: el.value, reached: hostKeys.splice(0).length };
}

test.skipIf(!hasDom)('where Enter sends, a name being typed takes the first row: the half name never reaches the host', async () => {
  const el = await open({ parts: { tags: HOST_TAGS }, enterPicks: true });
  await type(el, 'ask /read');
  expect(await enter(el)).toEqual({ value: 'ask /readback ', reached: 0 });
  // Picked: the next Enter is the host's.
  expect((await enter(el)).reached).toBe(1);
  await type(el, '@Ad');
  const tagged = await enter(el);
  expect([tagged.value.trim(), tagged.reached]).toEqual(['ask /readback @Ada', 0]);
  expect((await enter(el)).reached).toBe(1);
});

test.skipIf(!hasDom)('where Enter sends, a whole skill name and a bare slash are the host’s Enter', async () => {
  const el = await open({ enterPicks: true });
  await type(el, '/');
  expect((await enter(el)).reached).toBe(1);
  await type(el, 'readback');
  expect(await enter(el)).toEqual({ value: '/readback', reached: 1 });
});

test.skipIf(!hasDom)('elsewhere a list nobody arrowed into takes no Enter', async () => {
  const el = await open({ parts: { tags: HOST_TAGS } });
  await type(el, '/read');
  expect(await enter(el)).toEqual({ value: '/read', reached: 1 });
});
