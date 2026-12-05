/**
 * `resetCommentDrafts()` reaches a native diagram's comment and question editors (DOM_TESTS=1), through the REAL
 * `NativeDiagramReview`.
 *
 * Failures to catch: after a host's change of person, reopening a part's comment editor or the Ask AI box shows the
 * last person's unsent words, or an editor open at the time keeps them on screen.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DiagramSpec } from '@plannotator/diagrams';
import { NativeDiagramReview } from './NativeDiagramReview';
import { resetCommentDrafts } from '../../utils/commentDraftStore';

const hasDom = typeof document !== 'undefined';
const file = { kind: 'file', title: 'Configuration', path: 'src/config.ts', start: 8, end: 12 } as const;
const link = { kind: 'link', title: 'Protocol', url: 'https://example.org/protocol' } as const;
const spec: DiagramSpec = {
  id: 'review', title: 'Service route', columns: [
    { id: 'client', title: 'Client', refs: [file, link], sections: [{ id: 'queue', title: 'Queue', content: 'Requests' }] },
    { id: 'server', title: 'Server', refs: [{ ...file, url: 'https://example.org/versions/a/src/config.ts' }] },
  ], groups: [{ id: 'cluster', label: 'Cluster', members: ['server'] }],
  links: [{ id: 'request', from: 'client', to: 'server', label: 'Request' }],
};
const source = JSON.stringify(spec);

describe.if(hasDom)('native diagram review: resetCommentDrafts', () => {
  let root: Root;
  let host: HTMLElement;
  afterEach(async () => { if (root) await act(async () => root.unmount()); host?.remove(); });
  async function show() {
    host = document.createElement('div'); document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root.render(<NativeDiagramReview source={source} onCreateComment={() => {}} onAskAI={async () => true} />); });
    const until = Date.now() + 4000;
    while (!host.querySelector('[data-native-focus]') && Date.now() < until) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    }
  }
  function button(text: string) {
    const found = [...host.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === text || b.textContent === text);
    if (!found) throw new Error(`Missing button "${text}" in ${host.textContent}`);
    return found;
  }
  async function click(text: string) { await act(async () => button(text).click()); }
  async function type(text: string) {
    const input = host.querySelector('textarea')!;
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { set.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })); });
  }
  const escape = () => act(async () => {
    host.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });

  test('a part comment kept by Escape is gone after the reset; one open at the reset empties', async () => {
    await show();
    await click('panel Client, 2 references');
    await click('Protocol');
    await click('Comment');
    await type('Does the client retry?');
    await escape();
    await click('Comment');
    expect(host.querySelector('textarea')?.value).toBe('Does the client retry?');
    await escape();

    await act(async () => resetCommentDrafts());
    await click('Comment');
    expect(host.querySelector('textarea')?.value).toBe('');

    await type('Half a thought');
    await act(async () => resetCommentDrafts());
    expect(host.querySelector('textarea')?.value).toBe('');
  });

  test('an Ask AI question left unsent is gone after the reset', async () => {
    await show();
    await click('Ask AI');
    await type('What happens on a timeout?');
    await act(async () => resetCommentDrafts());
    expect(host.querySelector('textarea')?.value).toBe('');
  });
});
