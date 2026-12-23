/** A thread of two agents, and the sessions its reply can tag, for the reply box's tests. */
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import type { TaggableSession } from '../api';

export const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-11-01T10:00:00.000Z' };
const FERN = { id: 'prj_2', name: 'fern-api', root: '/work/fern-api' };
const CLAUDE = { kind: 'agent' as const, host: 'claude-code', session: 'ses_claude', name: null };
const PI = { kind: 'agent' as const, host: 'pi', session: 'ses_pi', name: null };
export const M1 = 'msg_01M4H6G73M9H3Z32T859E72DPY';
export const M2 = 'msg_01M4H7AAAAAAAAAAAAAAAAAAAA';

function agentMessage(id: string, author: InboxMessageWire['author'], minute: number): InboxMessageWire {
  return {
    id,
    project_id: PROJECT.id,
    thread_id: M1,
    reply_to: id === M1 ? null : M1,
    author,
    subject: id === M1 ? 'Retry queue' : null,
    body: `Message ${id.slice(-4)}.`,
    created_at: `2026-11-01T10:${String(minute).padStart(2, '0')}:00.000Z`,
    resolved_at: null,
    idempotency_key: null,
    wakes: true,
  };
}
export const TWO_AGENTS = (): InboxThread => ({ thread_id: M1, project: PROJECT, subject: 'Retry queue', thread_name: null, resolved_at: null, messages: [agentMessage(M1, CLAUDE, 41), agentMessage(M2, PI, 45)] });

function session(id: string, host: string, extra: Partial<TaggableSession> = {}): TaggableSession {
  return { session: id, host, kind: 'live', name: null, project: { id: PROJECT.id, name: PROJECT.name, root: PROJECT.root }, started_at: null, last_at: '2026-11-01T10:50:00.000Z', busy: false, idle_since: null, taggable: true, owner: false, wrote_thread: false, ...extra };
}
/** The thread's two agents; a running Claude Code in fern-api; an MCP reader; a session on an older Plannotator. */
export const TAGGABLE = [
  session('ses_claude', 'claude-code', { owner: true, wrote_thread: true }),
  session('ses_pi', 'pi', { wrote_thread: true }),
  session('ses_fern', 'claude-code', { project: FERN }),
  session('ses_reader', 'codex', { kind: 'mcp' }),
  session('ses_old', 'opencode', { taggable: false }),
];
