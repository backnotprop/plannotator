/**
 * An emptied suggestion means "remove these lines" (#4797), in the code-review
 * line composer (DOM-gated, DOM_TESTS=1).
 *
 * Failures to catch: emptying the prefilled suggestion leaves Add Comment
 * disabled (the deletion is dropped again); the removal is saved as no
 * suggestion, or without the lines it removes; a comment that never opened
 * the suggestion box gains a suggestion; editing a saved removal loses it.
 */
import { afterEach, expect, test } from 'bun:test';
import React, { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { CodeAnnotation } from '@plannotator/ui/types';
import type { ToolbarHostHandle } from './ToolbarHost';

const hasDom = typeof document !== 'undefined';
const hostModule = hasDom ? await import('./ToolbarHost') : null;

const PATCH = [
  'diff --git a/retry.ts b/retry.ts',
  '--- a/retry.ts',
  '+++ b/retry.ts',
  '@@ -1,2 +1,4 @@',
  ' export function retry() {',
  '+  console.log("attempt");',
  '+  console.log("sleeping");',
  ' }',
  '',
].join('\n');
const LINES = '  console.log("attempt");\n  console.log("sleeping");';

type Added = { text?: string; suggestedCode?: string; originalCode?: string };
type Edited = Added & { id: string };

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  if (hasDom) document.body.replaceChildren();
});

async function mount(added: Added[], edited: Edited[] = []) {
  const ToolbarHost = hostModule!.ToolbarHost;
  const ref = createRef<ToolbarHostHandle>();
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(
      <ToolbarHost
        ref={ref}
        patch={PATCH}
        filePath="retry.ts"
        isFocused
        onLineSelection={() => {}}
        onAddAnnotation={(_type, text, suggestedCode, originalCode) => { added.push({ text, suggestedCode, originalCode }); }}
        onEditAnnotation={(id, text, suggestedCode, originalCode) => { edited.push({ id, text, suggestedCode, originalCode }); }}
      />,
    );
  });
  return ref;
}

async function settle() {
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

async function selectLines(ref: React.RefObject<ToolbarHostHandle | null>) {
  await act(async () => ref.current!.handleLineSelectionEnd({ start: 2, end: 3, side: 'additions' } as never));
  await settle();
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  if (!found) throw new Error(`no "${label}" button`);
  return found;
}

function suggestionBox(): HTMLTextAreaElement {
  const box = document.querySelector<HTMLTextAreaElement>('textarea.suggested-code-input');
  if (!box) throw new Error('no suggestion box');
  return box;
}

async function type(area: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(area, value);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function click(target: HTMLElement) {
  await act(async () => { target.click(); });
  await settle();
}

test.skipIf(!hasDom)('emptying the prefilled suggestion enables Add Comment and saves a removal of the lines', async () => {
  const added: Added[] = [];
  const ref = await mount(added);
  await selectLines(ref);
  await click(button('Add suggested code'));
  expect(suggestionBox().value).toBe(LINES);

  await type(suggestionBox(), '');
  expect(suggestionBox().placeholder).toBe('Remove these lines');
  expect(document.querySelectorAll('.suggestion-diff.removal .suggestion-diff-struck')).toHaveLength(2);
  expect(button('Add Comment').disabled).toBe(false);

  await click(button('Add Comment'));
  expect(added).toEqual([{ text: undefined, suggestedCode: '', originalCode: LINES }]);
});

test.skipIf(!hasDom)('whitespace left in the box is still a removal', async () => {
  const added: Added[] = [];
  const ref = await mount(added);
  await selectLines(ref);
  await click(button('Add suggested code'));
  await type(suggestionBox(), '  \n');
  await click(button('Add Comment'));
  expect(added).toEqual([{ text: undefined, suggestedCode: '', originalCode: LINES }]);
});

test.skipIf(!hasDom)('a comment that never opened the suggestion box carries no suggestion', async () => {
  const added: Added[] = [];
  const ref = await mount(added);
  await selectLines(ref);
  expect(button('Add Comment').disabled).toBe(true);
  expect(document.querySelector('.suggestion-diff')).toBeNull();

  const comment = document.querySelector<HTMLTextAreaElement>('textarea')!;
  await type(comment, 'Drop the debug logs?');
  await click(button('Add Comment'));
  expect(added).toEqual([{ text: 'Drop the debug logs?', suggestedCode: undefined, originalCode: undefined }]);
});

test.skipIf(!hasDom)('editing a saved removal reopens the emptied box and keeps the removal', async () => {
  const edited: Edited[] = [];
  const ref = await mount([], edited);
  const removal: CodeAnnotation = {
    id: 'r1', type: 'comment', scope: 'line', filePath: 'retry.ts', lineStart: 2, lineEnd: 3, side: 'new',
    suggestedCode: '', originalCode: LINES, createdAt: 1,
  };
  await act(async () => ref.current!.startEdit(removal));
  await settle();
  expect(suggestionBox().value).toBe('');
  expect(button('Update').disabled).toBe(false);

  await click(button('Update'));
  expect(edited).toEqual([{ id: 'r1', text: undefined, suggestedCode: '', originalCode: LINES }]);
});
