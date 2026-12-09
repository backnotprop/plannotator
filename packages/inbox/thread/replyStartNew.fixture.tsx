/**
 * The world of the "Start a new one" DOM tests (replyStartNew*.test.tsx): the real ThreadPane over a mocked fetch, a
 * two-agent thread (Claude Code asked, Pi wrote last) in harbor. `world` is what a test sets: the launch block the
 * sessions read carries (`launch`), the reply box's kept draft (`draft`), how many reply Sends are refused and with
 * which code (`refusals`, `refusal`), the thread it opens (`thread`) and the running sessions (`taggable`). `installStartNewWorld` registers the hooks.
 */
import { afterEach, beforeEach } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxReplyDraft, InboxThread } from '@plannotator/core/inbox-types';
import type { TaggableSession } from '../api';
import { setSessionLabels } from '../sessionLabels';

export const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');
const { replyDraftUnsaved } = (hasDom ? await import('../replyDraft') : {}) as typeof import('../replyDraft');

export const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-11-01T10:00:00.000Z' };
const CLAUDE = { kind: 'agent' as const, host: 'claude-code', session: 'ses_claude', name: null };
const PI = { kind: 'agent' as const, host: 'pi', session: 'ses_pi', name: null };
export const M1 = 'msg_01M4H6G73M9H3Z32T859E72DPY';
export const M2 = 'msg_01M4H7AAAAAAAAAAAAAAAAAAAA';

export function agentMessage(id: string, author: InboxMessageWire['author'], minute: number): InboxMessageWire {
  return { id, project_id: PROJECT.id, thread_id: M1, reply_to: id === M1 ? null : M1, author, subject: id === M1 ? 'Retry queue' : null, body: `Message ${id.slice(-4)}.`, created_at: `2026-11-01T10:${String(minute).padStart(2, '0')}:00.000Z`, resolved_at: null, idempotency_key: null, wakes: true };
}
export const TWO_AGENTS = (): InboxThread => ({ thread_id: M1, project: PROJECT, subject: 'Retry queue', thread_name: null, resolved_at: null, messages: [agentMessage(M1, CLAUDE, 41), agentMessage(M2, PI, 45)] });
function session(id: string, host: string, extra: Partial<TaggableSession> = {}): TaggableSession {
  return { session: id, host, kind: 'live', name: null, project: { id: PROJECT.id, name: PROJECT.name, root: PROJECT.root }, started_at: null, last_at: '2026-11-01T10:50:00.000Z', busy: false, idle_since: null, taggable: true, owner: false, wrote_thread: false, ...extra };
}
const TAGGABLE = [session('ses_claude', 'claude-code', { owner: true, wrote_thread: true }), session('ses_pi', 'pi', { wrote_thread: true })];
export const CLAUDE_AGENT = { agent: 'claude-code', name: 'Claude Code', scratch_trusted: true, choices: { models: ['opus', 'sonnet'], efforts: ['low', 'high'], effort_word: 'Effort', last: { model: 'opus', effort: 'high' } } };
export const CODEX_AGENT = { agent: 'codex', name: 'Codex', scratch_trusted: true };
export const launchOf = (agents: unknown[], extra: Record<string, unknown> = {}) => ({ agents, projects: [{ id: PROJECT.id, name: PROJECT.name, root: PROJECT.root, exists: true }], ...extra });

const LAUNCH_OFF = { error: 'Starting agents from the Inbox is off. Turn it on in Settings → Agents.', code: 'launch_off' };
export const world = {
  launch: null as unknown,
  /** How many reply Sends the mocked server refuses before it takes one, and with what. */
  refusals: 0,
  refusal: LAUNCH_OFF as { error: string; code: string },
  draft: null as Partial<InboxReplyDraft> | null,
  thread: TWO_AGENTS,
  /** The running sessions (`/taggable`, `/sessions`): Claude Code (the thread's owner) and Pi. */
  taggable: TAGGABLE,
  posted: [] as { path: string; body: Record<string, unknown> }[],
};
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

export function installStartNewWorld() {
  beforeEach(() => {
    if (!hasDom) return;
    savedFetch = globalThis.fetch;
    Object.assign(world, { launch: null, refusals: 0, refusal: LAUNCH_OFF, draft: null, thread: TWO_AGENTS, taggable: TAGGABLE, posted: [] });
    setSessionLabels({});
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        world.posted.push({ path, body });
        if (path.endsWith('/draft')) return Response.json({ draft: { thread_id: M1, body: body.body, updated_at: new Date(Date.now() + world.posted.length).toISOString(), ...(body.recipients ? { recipients: body.recipients } : {}) } });
        if (path.endsWith('/reply') && world.refusals-- > 0) return Response.json(world.refusal, { status: 409 });
        if (path.endsWith('/reply')) return Response.json({ reply: {}, questions: [], replayed: false });
        return Response.json({ questions: [] });
      }
      if (path.endsWith('/draft')) return Response.json({ draft: world.draft ? { thread_id: M1, updated_at: '2026-11-01T10:50:00.000Z', ...world.draft } : null });
      if (path.includes('/taggable')) return Response.json({ serverSession: 's', owner: { host: 'claude-code', session: 'ses_claude' }, sessions: world.taggable });
      if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
      if (path.includes('/sessions')) {
        const sessions = world.taggable.map((t) => ({ session: t.session, host: t.host, started_at: t.last_at, last_seen_at: t.last_at, busy: false, idle_since: null, wrote_thread: t.wrote_thread }));
        return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions, ...(world.launch ? { launch: world.launch } : {}) });
      }
      if (path.startsWith('/api/inbox/skills')) return Response.json({ skills: [] });
      return Response.json({});
    }) as typeof fetch;
  });

  afterEach(async () => {
    if (!hasDom) return;
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    for (let i = 0; i < 100 && replyDraftUnsaved(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    const left = replyDraftUnsaved();
    globalThis.fetch = savedFetch;
    setSessionLabels({});
    if (left) throw new Error('the test left a reply draft save on its way, or words not saved');
  });
}

export const settle = (ms = 0) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));
export async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await settle(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}
/** The thread on screen (`world.thread`), with the reply box open; `words` typed in it unless null (a kept draft's). */
export async function openThread(phone: boolean, words: string | null = 'Take the dead-letter page.') {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<ThreadPane thread={world.thread()} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} phone={phone} />);
  });
  await settle();
  await settle();
  // A kept draft opens the box by itself: no Reply to press.
  const reply = [...host.querySelectorAll('.ib-pfoot button')].find((b) => b.textContent?.trim() === 'Reply') as HTMLButtonElement | undefined;
  if (reply) act(() => reply.click());
  await settle();
  const text = host.querySelector('textarea') as HTMLTextAreaElement;
  if (words !== null) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, words);
      text.dispatchEvent(new Event('input', { bubbles: true }));
      text.focus();
    });
  }
  return text;
}
export const openReply = (phone: boolean) => openThread(phone);

export const q = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
export const list = () => q('[data-recipient-list]');
export const startRows = () => [...document.querySelectorAll<HTMLElement>('[data-recipient-list] [data-recipient-start-new]')];
export const click = async (el: Element | null) => {
  if (!el) throw new Error('nothing to click');
  act(() => (el as HTMLElement).click());
  await settle();
};
export const key = async (el: EventTarget, name: string) => {
  act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));
  await settle();
};
export const send = async () => {
  await click([...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Send') ?? null);
  await until(() => world.posted.some((p) => p.path.endsWith('/reply')), 'the reply');
};
export const replyPost = () => world.posted.find((p) => p.path.endsWith('/reply'))!;
/** Anything posted other than the reply box's own draft saves. */
export const postedBeyondDrafts = () => world.posted.filter((p) => !p.path.endsWith('/draft'));
export const sendButton = () => q<HTMLButtonElement>('[data-reply-send]')!;

export async function openList() {
  await until(() => q('[data-recipient-chip]') !== null, 'the chip');
  const chip = q<HTMLButtonElement>('[data-recipient-chip]')!;
  await click(chip);
  await until(() => list() !== null, 'the list');
  return chip;
}
