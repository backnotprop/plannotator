/** DESIGN ONLY (not for merge): mounts the real Threads list with made-up threads and asks into the open panel. */
import { createRoot } from 'react-dom/client';
import { CoordinatorList } from './CoordinatorList';
import { panelGroups, type CoordinatorLine, type CoordinatorLines } from './useCoordinatorLines';
import { coordinatorPlaceOf } from '../../shared/inbox/coordinator-groups';
import type { GridThreadIn } from '../../shared/inbox/grid';
import type { InboxCoordinator, InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';

const NOW = Date.now();
const MIN = 60_000;
const iso = (ago: number) => new Date(NOW - ago).toISOString();
const pull = (n: number, state: 'open' | 'merged') => ({ key: `gh:harbor/web#${n}`, label: `#${n}`, state, added_at: iso(50 * MIN), read_at: state === 'merged' ? iso(10 * MIN) : null, checks: 'passing', review: null });

function line(id: string, name: string, host: string, over: Record<string, unknown>): CoordinatorLine {
  const thread = {
    id, name, machine: null, agent: { key: `a_${id}`, name: host, host }, agentState: 'working', agentHere: true, agentEndedAt: null,
    terminal: null, running: false, created_at: iso(60 * MIN), last_agent_at: iso(2 * MIN), section: 'quiet', waiting_since: null, prompt: null,
    open: 0, actions: 0, sent: null, session_ended: false, pulls: [], rowPull: null, steps: null, seen: null, nudge: null, hidden: false, ...over,
  } as unknown as GridThreadIn;
  const row = { thread_id: id, thread_name: name, subject: name, last_at: iso(MIN), project: { id: 'prj_harbor', name: 'harbor' }, project_id: 'prj_harbor', questions: { open: 0 } } as unknown as CoordinatorLine['row'];
  return { id, row, thread, machine: null, place: coordinatorPlaceOf(thread, NOW), entry: { thread_id: id, how: 'started', from_message_id: 'msg_say', added_at: iso(60 * MIN) } } as CoordinatorLine;
}

const LINES = [
  line('msg_hooks', 'Webhook retries', 'claude-code', { open: 1, prompt: 'Retry on 429, or return the error?', steps: { done: 3, total: 5, doing: null, at: iso(MIN) } }),
  line('msg_login', 'Safari login loop', 'codex', { agentState: 'ended', session_ended: true, agentEndedAt: iso(20 * MIN) }),
  line('msg_csv', '(boat, Codex) Invoice CSV export', 'codex', { running: true, steps: { done: 2, total: 6, doing: null, at: iso(MIN) } }),
  line('msg_board', 'Webhook delivery log', 'codex', { running: true }),
  line('msg_dark', 'Email templates', 'claude-code', { agentState: 'idle', last_agent_at: iso(40 * MIN) }),
  line('msg_search', 'Search index', 'claude-code', { agentState: 'idle', pulls: [pull(88, 'open')] }),
  line('msg_rename', 'Teams to Groups', 'codex', { agentState: 'ended', pulls: [pull(81, 'merged')] }),
];
const ask = (n: number, key: string, name: string, state: InboxCoordinatorAsk['state'], ...threads: string[]): InboxCoordinatorAsk => ({ key, name, state, message_id: `msg_01KC0000000000000000000${100 - n}`, ...(threads.length ? { threads } : {}) });
const ASKS = [
  ask(1, 'hooks', 'Retry failed webhooks', 'in-progress', 'msg_board', 'msg_hooks'),
  ask(2, 'audit', 'Audit log for admins', 'in-progress'),
  ask(3, 'csv', 'Export invoices as CSV', 'in-progress', 'msg_csv'),
  ask(4, 'login', 'Fix the Safari login loop', 'in-progress', 'msg_login'),
  ask(5, 'search', 'Faster project search', 'in-progress', 'msg_search'),
  ask(6, 'dark', 'Dark mode for emails', 'in-progress', 'msg_dark'),
  ask(7, 'rename', 'Rename Teams to Groups', 'in-progress', 'msg_rename'),
  ask(8, 'node', 'Upgrade the API to Node 24', 'complete'),
];
const lines: CoordinatorLines = { lines: LINES, byId: new Map(LINES.map((l) => [l.id, l])), groups: panelGroups(LINES) };
const coordinator = { id: 'coo_01KBZ0000000000000000000AB', thread_id: 'msg_chat', name: 'Release desk', created_at: iso(MIN), managed: LINES.map((l) => l.entry), asks: ASKS } as InboxCoordinator;

let mounted: { unmount(): void; host: HTMLElement } | null = null;
(globalThis as Record<string, unknown>).__stage = (look: string) => {
  (globalThis as Record<string, unknown>).__askLook = look;
  mounted?.unmount();
  mounted?.host.remove();
  const real = document.querySelector<HTMLElement>('.ib-co-dock .ib-co-panel:not(.ib-co-worker) > [data-coordinator-list]')!;
  const panel = real.parentElement!;
  panel.style.display = 'none';
  const host = document.createElement('div');
  host.className = panel.className;
  host.dataset.stage = look;
  panel.after(host);
  const root = createRoot(host);
  root.render(<CoordinatorList coordinator={coordinator} lines={lines} onOpen={() => {}} onJumpToAsk={() => {}} />);
  mounted = { unmount: () => root.unmount(), host };
  const n = document.querySelector('.ib-co-dock .ib-co-tabs .ib-co-n');
  if (n) n.textContent = String(LINES.length);
};
