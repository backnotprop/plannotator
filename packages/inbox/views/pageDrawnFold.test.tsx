/**
 * A message whose own html block draws its pictures by name (experimental `views`; DOM_TESTS=1): those pictures
 * are not laid out a second time at the foot. The attachments line waits closed and one press lays them out; a
 * file the page does not name stays as it is. Decided from the block's text, so a name built in script is not
 * seen (its picture stays laid out), and with the switch off the foot is today's.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { AttachmentTiles } = (hasDom ? await import('../components/AttachmentTiles') : {}) as typeof import('../components/AttachmentTiles');
const { useViewsOnFromSettings } = (hasDom ? await import('./viewsOn') : {}) as typeof import('./viewsOn');

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  // The switch is the module's own: put it back off.
  await act(async () => root?.render(<Switch on={false} />));
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function Switch({ on, children }: { on: boolean; children?: React.ReactNode }) {
  useViewsOnFromSettings({ experimental: { views: { on } } } as never);
  return <>{children}</>;
}

const MESSAGE = 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ';
function file(id: string, name: string, kind: string): InboxAttachmentState {
  return {
    id, name, kind: kind as InboxAttachmentState['kind'], path: `/work/harbor/${name}`, named_path: null, size: 30_000,
    sent_sha256: 'a'.repeat(64), sent_at: '2026-12-15T10:00:00.000Z', sent_mtime: '2026-12-15T10:00:00.000Z',
    message_id: MESSAGE, changed_since_sent: false, unavailable: null, current: null,
    ...(kind === 'image' ? { media_type: 'image/png', width: 1600, height: 1067 } : {}),
  };
}

const one = file('att_01K7AAAAAAAAAAAAAAAAAAAAAA', 'harbor-001.png', 'image');
const two = file('att_01K7BBBBBBBBBBBBBBBBBBBBBB', 'harbor-002.png', 'image');
const extra = file('att_01K7CCCCCCCCCCCCCCCCCCCCCC', 'harbor-003.png', 'image');
const notes = file('att_01K7DDDDDDDDDDDDDDDDDDDDDD', 'notes.pdf', 'pdf');
const files = [one, two, extra, notes];

const page = (html: string) => ({ author: { kind: 'agent' }, body: `Pick any.\n\n\`\`\`html\n${html}\n\`\`\`\n` });
const named = page('<img src="harbor-001.png"><img src=\'./harbor-002.png?v=2\'>');

async function render(on: boolean, message: { author: { kind: string }; body: string }) {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<Switch on={on}><AttachmentTiles attachments={files} annotationCounts={new Map()} onOpen={() => {}} pageOf={message} /></Switch>);
  });
}

const tileNames = () => [...host!.querySelectorAll('.ib-att-t .ib-nm')].map((n) => n.textContent);
const galleryIds = () => [...host!.querySelectorAll('[data-gallery-image]')].map((n) => n.getAttribute('data-gallery-image'));

test.skipIf(!hasDom)('the pictures the page names wait behind the closed line; one press lays them out; the rest stay', async () => {
  await render(true, named);
  const line = host!.querySelector<HTMLButtonElement>('[data-page-drawn-fold]')!;
  expect(line).not.toBeNull();
  expect(line.getAttribute('aria-expanded')).toBe('false');
  expect(line.textContent).toContain('4 attachments');
  // The same fold as elsewhere: a whole-row button with the Inbox's chevron.
  expect(line.hasAttribute('data-fold-row')).toBe(true);
  expect(line.querySelector('.ib-fold-chev')).not.toBeNull();
  expect(tileNames()).toEqual(['harbor-003.png', 'notes.pdf']);
  expect(galleryIds()).toEqual([extra.id]);
  await act(async () => line.click());
  expect(line.getAttribute('aria-expanded')).toBe('true');
  expect(tileNames()).toEqual(['harbor-001.png', 'harbor-002.png', 'harbor-003.png', 'notes.pdf']);
  expect(galleryIds()).toEqual([one.id, two.id, extra.id]);
});

test.skipIf(!hasDom)('a page that builds its names in script is not seen: every file stays laid out, no fold', async () => {
  await render(true, page('<div id="g"></div><script>for (var i = 1; i < 3; i++) { var img = new Image(); img.src = "harbor-00" + i + ".png"; g.append(img); }</script>'));
  expect(host!.querySelector('[data-page-drawn-fold]')).toBeNull();
  expect(tileNames()).toEqual(['harbor-001.png', 'harbor-002.png', 'harbor-003.png', 'notes.pdf']);
});

test.skipIf(!hasDom)('with the switch off the foot is today’s, whatever the page names', async () => {
  await render(false, named);
  expect(host!.querySelector('[data-page-drawn-fold]')).toBeNull();
  expect(host!.querySelector('.ib-attach-h')!.tagName).toBe('DIV');
  expect(tileNames()).toEqual(['harbor-001.png', 'harbor-002.png', 'harbor-003.png', 'notes.pdf']);
});
