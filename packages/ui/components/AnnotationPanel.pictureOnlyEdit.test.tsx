/**
 * A comment can be only a picture (the owner, 2026-11-29: "I shouldn't have to
 * actually write text for it to actually work"), so editing one that carries a
 * picture may clear its words: the card's Save stays on, on a document comment
 * and on a code comment alike. A comment with no picture still needs words.
 * REAL AnnotationPanel, DOM-gated.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { AnnotationPanel } from './AnnotationPanel';
import { AnnotationType, type Annotation, type CodeAnnotation } from '../types';

const hasDom = typeof document !== 'undefined';
const PICTURE = { path: '/tmp/shots/header.png', name: 'header' };

const card = (id: string, images?: Annotation['images']): Annotation => ({
  id,
  blockId: 'b1',
  startOffset: 0,
  endOffset: 5,
  type: AnnotationType.COMMENT,
  text: 'Too tall.',
  originalText: `quote ${id}`,
  createdA: 1700000000000 + id.length,
  ...(images ? { images } : {}),
});
const code = (id: string, images?: CodeAnnotation['images']): CodeAnnotation =>
  ({ id, type: 'comment' as never, filePath: 'a.ts', lineStart: 2, lineEnd: 2, side: 'new', text: 'Rename this.', createdAt: 1, ...(images ? { images } : {}) }) as CodeAnnotation;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  if (hasDom) document.body.replaceChildren();
});

async function mountEditing(id: string, edits: Array<[string, Partial<Annotation>]>) {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(
      <AnnotationPanel
        isOpen
        blocks={[]}
        annotations={[card('pictured', [PICTURE]), card('plain')]}
        codeAnnotations={[code('codePictured', [PICTURE]), code('codePlain')]}
        selectedId={null}
        onSelect={() => {}}
        onDelete={() => {}}
        onEdit={(at, updates) => { edits.push([at, updates]); }}
        onEditCodeAnnotation={(at, updates) => { edits.push([at, { text: updates.text }]); }}
        reopenEdit={{ id, text: '' }}
      />,
    );
  });
  await act(async () => {});
}

const saveOf = (id: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(`[data-annotation-id="${id}"] button`)].find((button) => button.textContent === 'Save') ?? null;

describe.if(hasDom)('editing a comment down to its picture', () => {
  for (const id of ['pictured', 'codePictured']) {
    test(`${id}: Save is on with no words, and saves the empty words`, async () => {
      const edits: Array<[string, Partial<Annotation>]> = [];
      await mountEditing(id, edits);
      const save = saveOf(id);
      expect(save).not.toBeNull();
      expect(save!.disabled).toBe(false);
      await act(async () => save!.click());
      expect(edits).toEqual([[id, { text: '' }]]);
    });
  }

  for (const id of ['plain', 'codePlain']) {
    test(`${id}: with no picture, Save waits for words`, async () => {
      await mountEditing(id, []);
      expect(saveOf(id)?.disabled).toBe(true);
    });
  }
});
