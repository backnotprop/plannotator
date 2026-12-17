/**
 * An open file whose read got no answer (the line was down, the Inbox stopped for a moment) said "The file could not
 * be opened." until it was closed and opened again (QA 0.29.39's offline round: code, CSV, a file named in a message).
 * It now reads again once the line is back and draws in place. A server's own answer (gone, too large) is not asked
 * again.
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import { InboxApiError, type AttachmentView } from '../api';
import type { FileStage } from '../fileStage';

const hasDom = typeof document !== 'undefined';
const { useAttachmentView } = (hasDom ? await import('./useAttachmentView') : {}) as typeof import('./useAttachmentView');

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const attachment = { id: 'att_app', kind: 'code', name: 'app.ts', unavailable: null, current: { sha256: 'a'.repeat(64) } } as unknown as InboxAttachmentState;
const view = { attachment, version: 'current', text: 'export const total = (a: number, b: number) => a + b; // Adds two numbers', html: null } as unknown as AttachmentView;

function stageAnswering(answers: Array<() => Promise<AttachmentView>>) {
  let reads = 0;
  const stage = { drawKept: () => null, read: () => answers[Math.min(reads++, answers.length - 1)]!() } as unknown as FileStage;
  return { stage, reads: () => reads };
}

function Pane({ stage }: { stage: FileStage }) {
  const { view: shown, error } = useAttachmentView(stage, attachment, 'current');
  return <div>{error ? <p data-error="">{error}</p> : shown ? <pre data-text="">{shown.text}</pre> : null}</div>;
}

function mount(stage: FileStage) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<Pane stage={stage} />);
  });
}

async function settle() {
  for (let i = 0; i < 10; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

test.skipIf(!hasDom)('an open file whose read got no answer reads again when the line comes back, and draws in place of the notice', async () => {
  const { stage, reads } = stageAnswering([() => Promise.reject(new TypeError('Failed to fetch')), () => Promise.resolve(view)]);
  mount(stage);
  await settle();
  expect(host!.querySelector('[data-error]')?.textContent).toBe('The file could not be opened.');
  await act(async () => window.dispatchEvent(new Event('online')));
  await settle();
  expect(reads()).toBe(2);
  expect(host!.querySelector('[data-error]')).toBe(null);
  expect(host!.querySelector('[data-text]')?.textContent).toContain('Adds two numbers');
});

test.skipIf(!hasDom)("the server's own answer stays: it is not asked again when the line comes back", async () => {
  const { stage, reads } = stageAnswering([() => Promise.reject(new InboxApiError(404, 'not_found', 'The file is gone.')), () => Promise.resolve(view)]);
  mount(stage);
  await settle();
  await act(async () => window.dispatchEvent(new Event('online')));
  await settle();
  expect(reads()).toBe(1);
  expect(host!.querySelector('[data-error]')?.textContent).toBe('The file is gone.');
});
