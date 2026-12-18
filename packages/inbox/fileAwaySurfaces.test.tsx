/** Every place that draws a file's picture follows the trash rule: in the trash, no picture; removed, its line or nothing. */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAttachmentState, InboxMessageWire } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const load = async () => ({
  ...(await import('./data/artifactMarks')),
  ...(await import('./coordinator/ReviewWall')),
  ...(await import('./coordinator/GoalPage')),
  ...(await import('./coordinator/ReplyContext')),
  ...(await import('./components/FileSwipeCard')),
  ...(await import('./components/ImageSwipePeek')),
});

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
});
async function render(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(node);
  });
}

const THREAD = 'thr_01K7SSSSSSSSSSSSSSSSSSSSSS';
const TRASHED = 'att_01K7SSSSSSSSSSSSSSSSSSSSSA', REMOVED = 'att_01K7SSSSSSSSSSSSSSSSSSSSSB', LIVE = 'att_01K7SSSSSSSSSSSSSSSSSSSSSC';
const at = '2026-12-18T10:00:00.000Z', gone = '2026-12-18T11:00:00.000Z';
async function marked() {
  const m = await load();
  m.noteThreadMarks(THREAD, { artifact_marks: [
    { key: 'old.png', ids: [TRASHED], also: [], trashed_at: at },
    { key: 'night.png', ids: [REMOVED], also: [], trashed_at: at, removed_at: gone },
  ] });
  return m;
}
const image = (id: string, name: string) => ({ id, name, kind: 'image', path: `/w/${name}`, size: 1, media_type: 'image/png', width: 800, height: 600 }) as unknown as InboxAttachmentState;

test.skipIf(!hasDom)("the Review wall's cover: no picture of a file in the trash or removed, its words instead", async () => {
  const { Cover } = await marked();
  for (const [id, words] of [[TRASHED, 'In trash'], [REMOVED, 'Removed Dec 18']] as const) {
    await render(<Cover item={{ id: 'r1', title: 'Board', views: [{ attachment_id: id, kind: 'image', side: null, width: 800, height: 600 }] }} size="standard" />);
    expect(host!.querySelector('img')).toBeNull();
    expect(host!.textContent).toBe(words);
    act(() => root?.unmount());
  }
  await render(<Cover item={{ id: 'r2', title: 'Board', views: [{ attachment_id: LIVE, kind: 'image', side: null, width: 800, height: 600 }] }} size="standard" />);
  expect(host!.querySelector('img')).not.toBeNull();
});

test.skipIf(!hasDom)("a goal's result picture: removed is its struck line, in the trash says so, neither drawn", async () => {
  const { Pictures } = await marked();
  await render(<Pictures pictures={[{ id: REMOVED, kind: 'image', name: 'night.png', thread_id: THREAD }] as never} done={false} />);
  expect(host!.querySelector('img')).toBeNull();
  expect(host!.querySelector('[data-removed-line] .ib-nm')?.textContent).toBe('night.png');
  expect(host!.querySelector('[data-file-mark]')?.textContent).toBe('Removed Dec 18');
  act(() => root?.unmount());
  await render(<Pictures pictures={[{ id: TRASHED, kind: 'image', name: 'old.png', thread_id: THREAD }] as never} done={false} />);
  expect(host!.querySelector('img')).toBeNull();
  expect(host!.querySelector('[data-artifact-restore-line]')?.textContent).toBe('Restore');
});

test.skipIf(!hasDom)("a reply's context: no thumbnail of a file in the trash or removed (too small for its line)", async () => {
  const { ReplyContext } = await marked();
  const message = { id: 'msg_01K7SSSSSSSSSSSSSSSSSSSSSS', created_at: at } as InboxMessageWire;
  for (const file of [TRASHED, REMOVED]) {
    await render(<ReplyContext originals={[{ message, text: 'Picture', picture: `/api/inbox/attachments/${file}/image`, file }]} name={() => 'Claude Code'} jump={() => {}} />);
    expect(host!.querySelector('img')).toBeNull();
    expect(host!.textContent).toContain('Picture');
    act(() => root?.unmount());
  }
});

test.skipIf(!hasDom)('the swipe card and the swipe peeks draw no picture of a file in the trash or removed', async () => {
  const { FileSwipeCard, peeksOf } = await marked();
  const steps = [image(LIVE, 'board.png'), image(TRASHED, 'old.png'), image(REMOVED, 'night.png')].map((attachment) => ({ attachment, sender: 'Claude Code', when: '' })) as never[];
  const swipe = { subscribe: () => () => {}, get: () => ({ dir: 1, phase: 'drag', progress: 0.5 }) } as never;
  for (const index of [0, 1]) {
    await render(<FileSwipeCard swipe={swipe} steps={steps} index={index} />);
    expect(host!.querySelector('[data-file-swipe-card]')).not.toBeNull();
    expect(host!.querySelector('img')).toBeNull();
    act(() => root?.unmount());
  }
  expect(peeksOf(steps, 1, null).map((p) => p.place)).toEqual(['previous']);
  expect(peeksOf(steps, 0, steps[2]).map((p) => p.place)).toEqual([]);
});
