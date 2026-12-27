/**
 * A file the agent asked the person to approve, in the window (DOM_TESTS=1): its tile's second line says where it
 * stands, and the file's header has the review's verdict control (Approve; Send Feedback once there is a comment)
 * with no native title, sending the digest of the bytes the pane drew; a quiet "Approved" once it went; the
 * Inbox's refusal of a changed file shows its words. Any other file has none of it.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Annotation } from '@plannotator/ui/types';
import { fileDraftKey } from './fileCommentDrafts';
import { clearHeldComments, heldComments, keepHeldComment } from './heldComments';
import { keepNotSaved, saveComment, useThreadComments } from './unsavedComments';
import type { InboxAnnotationRecord, InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { AttachmentView, OutboxView } from './api';
import { rememberMachine, resetMachineRoutes } from './inboxUrl';
import { publishWindowOutbox } from './windowOutbox';

const hasDom = typeof document !== 'undefined';
const { AttachmentTiles } = (hasDom ? await import('./components/AttachmentTiles') : {}) as typeof import('./components/AttachmentTiles');
const { AttachmentApproval } = (hasDom ? await import('./components/AttachmentApproval') : {}) as typeof import('./components/AttachmentApproval');

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  window.localStorage.clear();
});

async function render(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(node);
  });
}

const SENT = 'a'.repeat(64);
const SHOWN = 'b'.repeat(64);

function spec(extra: Partial<InboxAttachmentState> = {}): InboxAttachmentState {
  return {
    id: 'att_01K7BBBBBBBBBBBBBBBBBBBBBB',
    message_id: 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ',
    name: 'billing-retry-spec.md',
    path: '/work/harbor/docs/billing-retry-spec.md',
    named_path: null,
    kind: 'markdown',
    size: 1_100,
    sent_sha256: SENT,
    sent_at: '2026-12-09T18:00:00.000Z',
    sent_mtime: '2026-12-09T18:00:00.000Z',
    current: { sha256: SENT, size: 1_100, mtime: '2026-12-09T18:00:00.000Z' },
    changed_since_sent: false,
    unavailable: null,
    needs_approval: true,
    ...extra,
  };
}

const view = (attachment: InboxAttachmentState): AttachmentView => ({ serverSession: 's', attachment, version: 'current', text: '# Billing retry spec\n', html: null, content_sha256: SHOWN });

const comment = (attachment: InboxAttachmentState): InboxAnnotationRecord =>
  ({ id: 'ann_1', thread_id: 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ', message_id: attachment.message_id, attachment_id: attachment.id, path: attachment.path, version: 'current', annotation: { id: 'a1', type: 'COMMENT', originalText: 'Four tries', text: 'Make it five', blockId: 'b1', startOffset: 0, endOffset: 10, createdA: 0 }, created_at: '2026-12-09T18:01:00.000Z', removed_at: null, sent_reply_id: null }) as unknown as InboxAnnotationRecord;

function header(attachment: InboxAttachmentState, records: InboxAnnotationRecord[] = [], readOnly = false) {
  return <AttachmentApproval thread="msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ" attachment={attachment} version="current" view={view(attachment)} records={records} projectRoot="/work/harbor" readOnly={readOnly} />;
}

test.skipIf(!hasDom)("the tile's second line says where a gated file stands; any other file keeps its kind line", async () => {
  const lines = async (attachment: InboxAttachmentState) => {
    await render(<AttachmentTiles attachments={[attachment]} annotationCounts={new Map()} onOpen={() => {}} />);
    const line = host!.querySelector('.ib-att-text > :not(.ib-nm)')!;
    const out = { text: line.textContent, state: line.getAttribute('data-approval') };
    act(() => root?.unmount());
    host?.remove();
    return out;
  };
  expect(await lines(spec({ approval: 'waiting' }))).toEqual({ text: 'Needs your approval', state: 'waiting' });
  expect(await lines(spec({ approval: 'approved' }))).toEqual({ text: 'Approved', state: 'approved' });
  expect(await lines(spec({ approval: 'approved_earlier' }))).toEqual({ text: 'Approved an earlier version', state: 'approved_earlier' });
  const plain = await lines(spec({ needs_approval: undefined }));
  expect(plain.state).toBeNull();
  expect(plain.text).toContain('Markdown');
});

test.skipIf(!hasDom)('Approve sends the verdict on the bytes the pane drew, with no native title, then reads Approved', async () => {
  const posts: { url: string; body: Record<string, any> }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    posts.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) });
    return new Response(JSON.stringify({ reply: { id: 'msg_reply' }, questions: [], replayed: false }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  await render(header(spec({ approval: 'waiting' })));
  const primary = host!.querySelector<HTMLButtonElement>('[data-decision-primary]')!;
  expect(primary.textContent).toContain('Approve');
  expect(primary.hasAttribute('title')).toBe(false);
  await act(async () => primary.click());
  const sent = posts.find((post) => post.url.endsWith('/reply'))!;
  expect(sent.url).toContain('msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ');
  expect(sent.body.attachment_verdict).toEqual({ attachment_id: 'att_01K7BBBBBBBBBBBBBBBBBBBBBB', sha256: SHOWN, verdict: 'approved' });
  expect(sent.body.words).toBe('I approved billing-retry-spec.md.');
  expect(host!.querySelector('[data-decision-primary]')).toBeNull();
  expect(host!.querySelector('[data-approval-done]')?.textContent).toBe('Approved');
});

test.skipIf(!hasDom)('Approve on a file a newer version replaced says so, with the way to open it', async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: 'The file changed since you opened it. Read this version, then approve.', code: 'attachment_version_changed', field: 'attachment_verdict' }), { status: 409, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;
  const file = spec({ approval: 'waiting' });
  const newer = spec({ approval: 'waiting', id: 'att_01K7CCCCCCCCCCCCCCCCCCCCCC', sent_at: '2026-12-09T19:00:00.000Z' });
  const opened: string[] = [];
  const at = (attachment: InboxAttachmentState) => (
    <AttachmentApproval files={[attachment, newer]} onOpenNewer={(one) => opened.push(one.id)} thread="msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ" attachment={attachment} version="current" view={view(attachment)} records={[]} projectRoot="/work/harbor" readOnly={false} />
  );
  await render(at(file));
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-decision-primary]')!.click());
  // The refusal reads the thread's files again: this one waits no longer.
  await act(async () => root!.render(at({ ...file, approval: undefined })));
  expect(host!.querySelector('[role="alert"]')?.textContent ?? '').toContain('A newer version arrived');
  act(() => host!.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
  expect(opened).toEqual([newer.id]);
});

test.skipIf(!hasDom)('a comment on the file turns Approve into Send Feedback, and its comment rides the verdict', async () => {
  const posts: Record<string, any>[] = [];
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    posts.push(JSON.parse(String(init?.body ?? '{}')));
    return new Response(JSON.stringify({ reply: { id: 'msg_reply' }, questions: [], replayed: false }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const file = spec({ approval: 'waiting' });
  await render(header(file, [comment(file)]));
  const primary = host!.querySelector<HTMLButtonElement>('[data-decision-primary]')!;
  expect(primary.textContent).toMatch(/Send Feedback/i);
  await act(async () => primary.click());
  expect(posts[0]!.attachment_verdict.verdict).toBe('changes_requested');
  expect(posts[0]!.annotation_ids).toEqual(['ann_1']);
  expect(posts[0]!.words).toBe('I reviewed billing-retry-spec.md and I am asking for changes: my comment is below.');
});

test.skipIf(!hasDom)("the Inbox's refusal of a changed file shows its words and the control stays", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: 'The file changed since you opened it. Read this version, then approve.', code: 'attachment_version_changed' }), { status: 409, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;
  await render(header(spec({ approval: 'waiting' })));
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-decision-primary]')!.click());
  expect(host!.querySelector('[role="alert"]')?.textContent).toBe('The file changed since you opened it. Read this version, then approve.');
  expect(host!.querySelector('[data-decision-primary]')).not.toBeNull();
});

test.skipIf(!hasDom)('an approved file reads a quiet Approved; a read-only window, a file approved earlier, or an ungated file has no control', async () => {
  await render(header(spec({ approval: 'approved' })));
  expect(host!.querySelector('[data-approval-done]')?.textContent).toBe('Approved');
  expect(host!.querySelector('button')).toBeNull();
  for (const attachment of [spec({ approval: 'waiting' }), spec({ approval: 'approved_earlier' }), spec({ needs_approval: undefined })]) {
    act(() => root?.unmount());
    host?.remove();
    await render(header(attachment, [], attachment.approval === 'waiting'));
    expect(host!.innerHTML).toBe('');
  }
});

test.skipIf(!hasDom)('a comment on the file that was not saved is saved before the verdict that carries it; still not saved, it stops the verdict', async () => {
  const file = spec({ approval: 'waiting' });
  const thread = 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ';
  const made = comment(file).annotation as unknown as Annotation;
  const posts: { url: string; body: Record<string, any> }[] = [];
  let down = true;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    posts.push({ url: String(url), body });
    if (String(url).endsWith('/annotations')) return down ? new Response('{}', { status: 500 }) : Response.json({ annotation: { ...comment(file), id: made.id } });
    return Response.json({ reply: { id: 'msg_reply' }, questions: [], replayed: false });
  }) as typeof fetch;
  clearHeldComments();
  keepNotSaved({ thread, attachment: file.id, version: 'current', path: file.path, message: file.message_id }, made, null);
  const none: InboxAnnotationRecord[] = [];
  const Header = () => header(file, useThreadComments(thread, none));
  await render(<Header />);
  const press = () => act(async () => {
    host!.querySelector<HTMLButtonElement>('[data-decision-primary]')!.click();
    await new Promise((r) => setTimeout(r, 30));
  });
  await press();
  expect(posts.map((post) => post.url.split('/').pop())).toEqual(['annotations']);
  expect(host!.querySelector('[data-approval-error]')?.textContent).toBe('The comment on “Four tries” was not saved.');
  down = false;
  await press();
  expect(posts.map((post) => post.url.split('/').pop())).toEqual(['annotations', 'annotations', 'reply']);
  expect(posts[2]!.body.annotation_ids).toEqual([made.id]);
  clearHeldComments();
});

test.skipIf(!hasDom)('a comment held for a linked computer rides the verdict; refused there, the person hears it and has the control back', async () => {
  const file = spec({ approval: 'waiting' });
  const thread = 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ';
  const laptop = `ibx_01K${'0'.repeat(22)}S`;
  const made = comment(file).annotation as unknown as Annotation;
  const posts: { url: string; body: Record<string, any> }[] = [];
  const entry = (body: Record<string, any>, refused = false) =>
    ({ key: body.idempotency_key, machine: laptop, route: 'annotation' in body ? 'annotations' : `messages/${thread}/reply`, thread, state: refused ? 'refused' : 'queued', queued_at: file.sent_at, settled_at: null, status: null, answer: refused ? { error: 'That file is gone on Laptop.' } : null, notice: refused ? { kind: 'refused', at: file.sent_at } : null, dismissed: false }) as unknown as OutboxView;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({});
    const body = JSON.parse(String(init.body));
    posts.push({ url: String(url), body });
    return Response.json({ outbox: entry(body), machine: { id: laptop, name: 'Laptop', state: 'offline' } }, { status: 202, headers: { 'X-Plannotator-Outbox': 'queued' } });
  }) as typeof fetch;
  clearHeldComments();
  rememberMachine([thread, file.id], laptop);
  saveComment({ thread, attachment: file.id, version: 'current', path: file.path, message: file.message_id }, made);
  const none: InboxAnnotationRecord[] = [];
  const Header = () => header(file, useThreadComments(thread, none));
  await render(<Header />);
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));
  await settle();
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-decision-primary]')!.click());
  await settle();
  expect(posts.map((post) => post.url.split('/').pop())).toEqual(['annotations', 'reply']);
  expect(posts[1]!.body.annotation_ids).toEqual([made.id]);
  expect(posts[1]!.body.feedback).toContain('Make it five');
  expect(host!.querySelector('[data-approval-held]')).not.toBeNull();
  await act(async () => publishWindowOutbox(new Map(posts.map((post) => [post.body.idempotency_key, entry(post.body, true)]))));
  await settle();
  expect(host!.querySelector('[data-approval-error]')?.textContent).toBe('Not delivered: That file is gone on Laptop.');
  expect(host!.querySelector('[data-decision-primary]')?.textContent).toMatch(/Send Feedback/i);
  publishWindowOutbox(undefined);
  resetMachineRoutes();
  clearHeldComments();
});

test.skipIf(!hasDom)('a comment held for a linked computer and still in its box goes with the verdict; one refused there already stops it', async () => {
  const file = spec({ approval: 'waiting' });
  const thread = 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ';
  const laptop = `ibx_01K${'0'.repeat(22)}S`;
  const made = comment(file).annotation as unknown as Annotation;
  const key = fileDraftKey(file.id, 'current');
  const entry = (state: string) => ({ key: 'held-1', machine: laptop, route: 'annotations', thread, state, queued_at: file.sent_at, settled_at: null, status: null, answer: null, notice: null, dismissed: false }) as unknown as OutboxView;
  const none: InboxAnnotationRecord[] = [];
  const Header = () => header(file, useThreadComments(thread, none));
  const replies: Record<string, any>[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({});
    if (String(url).endsWith('/annotations')) return Response.json({ error: 'Gone.' }, { status: 422 });
    replies.push(JSON.parse(String(init.body)));
    return Response.json({ reply: { id: 'msg_reply' }, questions: [], replayed: false });
  }) as typeof fetch;
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));
  try {
    for (const state of ['refused', 'queued']) {
      clearHeldComments();
      rememberMachine([thread, file.id], laptop);
      publishWindowOutbox(new Map([['held-1', entry(state)]]));
      keepHeldComment(key, { annotation: made, key: 'held-1', row: { text: 'Make it five', markup: null, files: [], on: 'text' }, at: Date.now(), boxed: true });
      await render(<Header />);
      expect(host!.querySelector('[data-decision-primary]')?.textContent).toMatch(/Send Feedback/i);
      await act(async () => host!.querySelector<HTMLButtonElement>('[data-decision-primary]')!.click());
      await settle();
      expect(heldComments(key)).toEqual([]);
      if (state === 'refused') {
        expect(replies).toEqual([]);
        expect(host!.querySelector('[data-approval-error]')?.textContent).toBe('The comment on “Four tries” was not saved. Gone.');
      } else expect(replies.map((body) => body.annotation_ids)).toEqual([[made.id]]);
      act(() => root?.unmount());
      host?.remove();
    }
  } finally {
    publishWindowOutbox(undefined);
    resetMachineRoutes();
    clearHeldComments();
  }
});
