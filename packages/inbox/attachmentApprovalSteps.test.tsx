/**
 * A file the agent asked to approve, as the person moves on (DOM_TESTS=1): the header's verdict belongs to one file,
 * so stepping to another never shows "Approved" (gated or not); a newer version takes "Approved" away from the
 * header as it does from the tile; a Mark read gives the tile its kind line back while the header keeps Approve; a
 * gated image in the gallery says where it stands; a verdict held for a linked computer that is away reads as held,
 * not Approved; a store check's wording never reaches the person.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { OutboxView } from '@plannotator/core/inbox-wire-models';
import type { AttachmentView } from './api';

const hasDom = typeof document !== 'undefined';
const { AttachmentTiles } = (hasDom ? await import('./components/AttachmentTiles') : {}) as typeof import('./components/AttachmentTiles');
const { approvalParts, approvalErrorLine } = (hasDom ? await import('./components/AttachmentApproval') : {}) as typeof import('./components/AttachmentApproval');
const { inboxApi, InboxApiError } = (hasDom ? await import('./api') : {}) as typeof import('./api');

let root: Root | null = null;
let host: HTMLElement | null = null;
const realReply = hasDom ? inboxApi.reply : null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  if (realReply) inboxApi.reply = realReply;
  window.localStorage.clear();
});

async function render(node: React.ReactNode) {
  if (!root) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  await act(async () => root!.render(node));
}

const SENT = 'a'.repeat(64);

function file(id: string, extra: Partial<InboxAttachmentState> = {}): InboxAttachmentState {
  return {
    id,
    message_id: 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ',
    name: `${id}.md`,
    path: `/work/harbor/docs/${id}.md`,
    named_path: null,
    kind: 'markdown',
    size: 1_100,
    sent_sha256: SENT,
    sent_at: '2026-12-09T18:00:00.000Z',
    sent_mtime: '2026-12-09T18:00:00.000Z',
    current: { sha256: SENT, size: 1_100, mtime: '2026-12-09T18:00:00.000Z' },
    changed_since_sent: false,
    unavailable: null,
    ...extra,
  };
}

const view = (attachment: InboxAttachmentState): AttachmentView => ({ serverSession: 's', attachment, version: 'current', text: '# Spec\n', html: null, content_sha256: SENT });
/** The header as AttachmentPane mounts it for the file on screen. */
const head = (attachment: InboxAttachmentState) => approvalParts({ thread: null, attachment, version: 'current', view: view(attachment), records: [], projectRoot: '/work/harbor', readOnly: false }, false).head;
const answered = () => {
  inboxApi.reply = (async () => ({ reply: { id: 'msg_reply' }, questions: [], replayed: false })) as unknown as typeof inboxApi.reply;
};
const press = async () => act(async () => host!.querySelector<HTMLButtonElement>('[data-decision-primary]')!.click());
const done = () => host!.querySelector('[data-approval-done]')?.textContent ?? null;

test.skipIf(!hasDom)('after Approve, stepping to another file shows that file as it stands: never "Approved"', async () => {
  answered();
  const a = file('spec', { needs_approval: true, approval: 'waiting' });
  await render(head(a));
  await press();
  expect(done()).toBe('Approved');
  // An ungated file: nothing in the header.
  await render(head(file('notes')));
  expect(host!.innerHTML).toBe('');
  // Another gated file that waits: its own Approve.
  await render(head(file('plan', { needs_approval: true, approval: 'waiting' })));
  expect(done()).toBeNull();
  expect(host!.querySelector('[data-decision-primary]')).not.toBeNull();
});

test.skipIf(!hasDom)('a newer version: the open file\'s header drops "Approved" once its tile reads "Approved an earlier version"', async () => {
  answered();
  const a = file('spec', { needs_approval: true, approval: 'waiting' });
  await render(head(a));
  await press();
  expect(done()).toBe('Approved');
  await render(head({ ...a, approval: 'approved_earlier' }));
  expect(done()).toBeNull();
  expect(host!.innerHTML).toBe('');
});

test.skipIf(!hasDom)('after a Mark read the tile reads its kind line, and the header still offers Approve', async () => {
  const aside = file('spec', { needs_approval: true, approval: 'waiting', approval_set_aside: true });
  await render(<AttachmentTiles attachments={[aside]} annotationCounts={new Map()} onOpen={() => {}} />);
  const line = host!.querySelector('.ib-att-text > :not(.ib-nm)')!;
  expect(line.getAttribute('data-approval')).toBeNull();
  expect(line.textContent).toContain('Markdown');
  await render(head(aside));
  expect(host!.querySelector('[data-decision-primary]')?.textContent).toContain('Approve');
});

test.skipIf(!hasDom)('a gated image in the gallery says where it stands, as its tile does', async () => {
  const image = file('mock', { name: 'mock.png', path: '/work/harbor/mock.png', kind: 'image', needs_approval: true, approval: 'waiting', width: 800, height: 600 });
  await render(<AttachmentTiles attachments={[image]} annotationCounts={new Map()} onOpen={() => {}} />);
  const caption = host!.querySelector('[data-gallery-image] .ib-gal-cap [data-approval]');
  expect(caption?.textContent).toBe('Needs your approval');
  expect(host!.querySelector('[data-gallery-image]')!.getAttribute('aria-label')).toContain('Needs your approval');
});

test.skipIf(!hasDom)('a verdict held for a linked computer reads as held, not "Approved", until it is sent', async () => {
  const held = { key: 'k', machine: 'ibx_x', route: 'messages/m/reply', state: 'queued', queued_at: '', settled_at: null, status: null, answer: null, notice: null, dismissed: false } as OutboxView;
  inboxApi.reply = (async () => ({ reply: null, questions: [], replayed: false, held })) as unknown as typeof inboxApi.reply;
  const a = file('spec', { needs_approval: true, approval: 'waiting' });
  await render(head(a));
  await press();
  expect(done()).toBeNull();
  expect(host!.querySelector('[data-approval-held]')?.textContent).toMatch(/^Sending to the other machine…$|^Will send when/);
  expect(host!.querySelector('[data-decision-primary]')).toBeNull();
  // Sent and recorded there: the Inbox's word is Approved.
  await render(head({ ...a, approval: 'approved' }));
  expect(done()).toBe('Approved');
});

test.skipIf(!hasDom)("a store check's refusal reads as the review's own line; a changed file, as the Inbox words it", () => {
  const store = new InboxApiError(400, 'validation_error', 'attachment_verdict: spec.md no longer waits for approval.', 'attachment_verdict');
  expect(approvalErrorLine(store)).toBe('Your verdict was not sent.');
  const changed = new InboxApiError(409, 'attachment_version_changed', 'The file changed since you opened it. Read this version, then approve.', 'attachment_verdict');
  expect(approvalErrorLine(changed)).toBe('The file changed since you opened it. Read this version, then approve.');
  expect(approvalErrorLine(new InboxApiError(503, 'machine_offline', 'Studio is away.'))).toBe('Studio is away.');
});
