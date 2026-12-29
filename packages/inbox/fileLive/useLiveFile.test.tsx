/**
 * An agent says it is done a moment before its save is on screen: its mark went out in between and came back with the
 * save. The mark now holds until that save has landed, and goes after a few seconds when none comes.
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { AttachmentView } from '../api';
import type { InboxFileSource } from '../fileSource';

const hasDom = typeof document !== 'undefined';
const { useLiveFile } = (hasDom ? await import('./useLiveFile') : {}) as typeof import('./useLiveFile');
const { takeRunStepsFrame } = (hasDom ? await import('../data/runSteps') : {}) as typeof import('../data/runSteps');
const { InboxFileSourceProvider } = (hasDom ? await import('../fileSource') : {}) as typeof import('../fileSource');
const { attachmentBlocks } = (hasDom ? await import('../attachments') : {}) as typeof import('../attachments');

const attachment = { id: 'att_01MAZJNB4JJDXREQJE9JKRGSQY', kind: 'markdown', name: 'plan.md' } as unknown as InboxAttachmentState;
const viewOf = (text: string) => ({ attachment, version: 'current', text, content_sha256: text }) as unknown as AttachmentView;
const agent = { host: 'claude-code', name: 'Claude Code' };
let disk = viewOf('They swap at ten.');

function Pane() {
  const [view, show] = useState(disk);
  const [scroll, setScroll] = useState<HTMLElement | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const blocks = attachmentBlocks('markdown', view.text, 'plan.md');
  const { layer } = useLiveFile({ attachment, view, kind: 'markdown', on: true, blocks, scroll, area, show, announce: () => {}, holding: () => false });
  return (
    <div ref={area}>
      <div ref={setScroll}>
        {blocks.map((block) => <p key={block.id} data-block-id={block.id}>{block.content}</p>)}
        {layer}
      </div>
    </div>
  );
}

let root: Root | null = null;
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  document.body.replaceChildren();
});

const said = (file: object) => act(async () => takeRunStepsFrame(JSON.stringify({ launch_id: attachment.id, file })));
const pass = (ms: number) => act(async () => void (await new Promise((done) => setTimeout(done, ms))));
const editing = () => document.querySelector('.ib-live-presence')!.hasAttribute('data-editing');
const marked = () => document.querySelector('.ib-live-presence')!.hasAttribute('data-on');

async function open() {
  disk = viewOf('They swap at ten.');
  const host = document.body.appendChild(document.createElement('div'));
  const source = { view: async () => disk } as unknown as InboxFileSource;
  await act(async () => {
    root = createRoot(host);
    root.render(<InboxFileSourceProvider source={source}><Pane /></InboxFileSourceProvider>);
  });
}

test.skipIf(!hasDom)('the mark holds from the claim to its save', async () => {
  await open();
  await said({ state: 'editing', agent, old: 'They swap at ten.' });
  await said({ state: 'still' });
  await pass(500);
  expect(editing()).toBe(true);
  disk = viewOf('They swap at ten. Then at noon.');
  await said({ state: 'saved', sha256: disk.content_sha256, agent });
  await pass(200);
  expect(document.body.textContent).toContain('Then at noon.');
  expect(editing()).toBe(false);
  expect(marked()).toBe(true);
});

test.skipIf(!hasDom)('a claim no save follows goes after a few seconds', async () => {
  await open();
  await said({ state: 'editing', agent, old: 'They swap at ten.' });
  await said({ state: 'still' });
  await pass(2_700);
  expect(marked()).toBe(true);
  await pass(500);
  expect(marked()).toBe(false);
});
