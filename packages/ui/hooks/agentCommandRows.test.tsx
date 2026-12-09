/**
 * A host's send-kind command rows in the `/` list: listed only as the box's first word, a disabled row is never picked,
 * a pick writes `/name ` and tells the host, and a recipient's own skills join the catalog under the person's own.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SkillCatalogEntry } from '../utils/skillReferences';

const hasDom = typeof document !== 'undefined';
const hook = (hasDom ? await import('./useSkillReferenceAutocomplete') : {}) as typeof import('./useSkillReferenceAutocomplete');
const catalog = (hasDom ? await import('../utils/skillCatalog') : {}) as typeof import('../utils/skillCatalog');

const own: SkillCatalogEntry = { name: 'tidy-up', root: 'claude', description: 'mine', humanOnly: false };
const command = (extra: Partial<SkillCatalogEntry> = {}): SkillCatalogEntry => ({ name: 'frobnicate', root: 'universal', description: 'Frobs', humanOnly: false, marks: true, source: 'Claude Code', firstWordOnly: true, ...extra });
const theirs: SkillCatalogEntry = { name: 'tidy-up', root: 'claude', description: 'theirs', humanOnly: false, source: 'Claude Code' };
const theirsOnly: SkillCatalogEntry = { name: 'agent-only', root: 'claude', description: 'theirs', humanOnly: false, source: 'Claude Code' };

let root: Root | null = null;
let host: HTMLElement | null = null;
let listed: SkillCatalogEntry[] = [];
let painted: string[] = [];
let picked: { name: string; text: string }[] = [];
let write: (text: string) => void = () => {};
let select: (index: number) => void = () => {};
let edit: () => void = () => {};

function Composer({ start, commands, extra }: { start: string; commands: SkillCatalogEntry[]; extra?: SkillCatalogEntry[] }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(start);
  write = setText;
  const result = hook.useSkillReferenceAutocomplete({
    text,
    setText,
    textareaRef: ref,
    enabled: true,
    commands,
    extraCatalog: extra,
    onCommand: (row, written) => picked.push({ name: row.name, text: written }),
  });
  listed = result.menu?.items ?? [];
  painted = result.referenceTokens.map((token) => token.entry.name);
  select = result.select;
  edit = () => result.onEdit();
  return <textarea ref={ref} value={text} onChange={(e) => setText(e.target.value)} onSelect={result.onSelect} />;
}

async function open(start: string, commands: SkillCatalogEntry[], extra?: SkillCatalogEntry[]) {
  catalog.setSkillCatalogTransport(async () => [own]);
  catalog.resetSkillCatalogCache();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<Composer start={start} commands={commands} extra={extra} />));
  await act(async () => {});
  const field = host.querySelector('textarea')!;
  await act(async () => {
    field.focus();
    field.setSelectionRange(start.length, start.length);
    edit();
  });
  return field;
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  picked = [];
  catalog.resetSkillCatalogTransport();
  catalog.resetSkillCatalogCache();
});

describe.if(hasDom)('send-kind command rows', () => {
  test('listed as the first word, not after other words', async () => {
    await open('/fro', [command()]);
    expect(listed.map((row) => row.name)).toEqual(['frobnicate']);
    await act(async () => root!.unmount());
    root = null;
    host?.remove();
    await open('please /fro', [command()]);
    expect(listed.map((row) => row.name)).toEqual([]);
  });

  test('a pick writes the name as the first word and tells the host', async () => {
    const field = await open('/fro', [command()]);
    await act(async () => select(0));
    expect(field.value).toBe('/frobnicate ');
    expect(picked).toEqual([{ name: 'frobnicate', text: '/frobnicate ' }]);
  });

  test('a disabled row is listed with its hint and picks nothing', async () => {
    const field = await open('/fro', [command({ disabled: 'A command sends only its words.' })]);
    expect(listed[0]!.disabled).toBe('A command sends only its words.');
    await act(async () => select(0));
    expect(field.value).toBe('/fro');
    expect(picked).toEqual([]);
  });

  test("the recipient's skills are listed and painted, and the person's own skill of the name stays", async () => {
    await open('/tidy', [], [theirs, theirsOnly]);
    expect(listed.map((row) => [row.name, row.description])).toEqual([['tidy-up', 'mine']]);
    await act(async () => write('use /agent-only now'));
    expect(painted).toEqual(['agent-only']);
  });
});
