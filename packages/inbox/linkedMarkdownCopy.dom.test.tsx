/**
 * A linked .md opened from an attached document is a file, not a plan: its copy
 * control says "Copy file", as every other Inbox file pane does, never "Copy plan".
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
// The Viewer reads `window` at module-eval time.
const { LinkedMarkdown } = (hasDom ? await import('./components/LinkedMarkdown') : { LinkedMarkdown: null }) as typeof import('./components/LinkedMarkdown');

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

test.skipIf(!hasDom)('a linked markdown page offers Copy file, never Copy plan', async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(
      <LinkedMarkdown
        page={{ serverSession: 's1', path: '/work/harbor/docs/setup.md', name: 'setup.md', url: null, html: null, text: '# Setup\n\nRun it.\n', relative: 'docs/setup.md', hash: '' }}
        attachmentId="att_01K7AAAAAAAAAAAAAAAAAAAAAA"
        onOpenLink={() => {}}
      />,
    );
  });
  const labels = [...host.querySelectorAll('button')].map((b) => b.textContent?.trim() ?? '');
  const titles = [...host.querySelectorAll('button')].map((b) => b.getAttribute('title') ?? '');
  expect(labels).toContain('Copy file');
  expect(labels).not.toContain('Copy plan');
  expect(titles).not.toContain('Copy plan');
});
