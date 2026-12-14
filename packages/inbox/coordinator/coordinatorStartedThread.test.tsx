/**
 * A thread a coordinator started, as the window draws it (components/StartedBy.tsx, parts/MessageHead.tsx `HeadMark`),
 * no server: the root as the server stores it (`coordinator_note`, never from a request), the record and the agents set
 * as reads would leave them. What this catches: the thread's top line saying "You started" when the coordinator did,
 * and the coordinator's messages carrying the person's reply mark instead of the coordinator's face.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAgent, InboxLaunchRecord, InboxMessageWire } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';

const hasDom = typeof document !== 'undefined';
if (hasDom) {
  const query = (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} });
  (window as unknown as { matchMedia: unknown }).matchMedia = query;
  (globalThis as unknown as { matchMedia: unknown }).matchMedia = query;
}
const { setInboxAgents } = (hasDom ? await import('../agentsList') : {}) as typeof import('../agentsList');
const faces = (hasDom ? await import('../agents/agentFaces') : {}) as typeof import('../agents/agentFaces');
const store = (hasDom ? await import('./coordinatorStore') : {}) as typeof import('./coordinatorStore');

let root: Root | null = null;
const realFetch = globalThis.fetch;
beforeEach(() => {
  if (!hasDom) return;
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
  setInboxAgents(null);
  faces.resetAgentFaces();
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  globalThis.fetch = realFetch;
  store.resetCoordinatorsForTest();
});

async function render(node: ReactNode): Promise<HTMLElement> {
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>));
  return host;
}

const COORDINATOR: InboxCoordinator = { id: 'coo_01KBZ7Q4M2X8N3P5R6S7T8V9W0', thread_id: 'msg_chat', name: 'Release desk', created_at: new Date().toISOString(), managed: [] };
const note = { coordinator: COORDINATOR.id, name: 'Release desk', host: 'claude-code', kind: 'start' as const };
const launched = { id: 'lch_ledger', agent: 'claude-code', folder: '/src/ledger', started_at: new Date().toISOString() } as unknown as InboxLaunchRecord;
const message = (over: Partial<InboxMessageWire>) =>
  ({ id: 'msg_root', thread_id: 'msg_root', author: { kind: 'user' }, body: 'Refunds come out one cent off.', created_at: new Date().toISOString(), ...over }) as unknown as InboxMessageWire;
const chatAgent = { id: 'lch_chat', session: 'ses_chat', host: 'claude-code', state: 'idle', launch: { id: 'lch_chat', thread_id: COORDINATOR.thread_id } } as unknown as InboxAgent;

test.skipIf(!hasDom)("a thread a coordinator started names the coordinator at its top, never \"You\"; the person's own still says You", async () => {
  const { StartedBy } = await import('../components/StartedBy');
  const host = await render(
    <>
      <div data-case="coordinator">
        <StartedBy launched={launched} root={message({ coordinator_note: note })} project="ledger" />
      </div>
      <div data-case="person">
        <StartedBy launched={launched} root={message({})} project="ledger" />
      </div>
    </>,
  );
  const line = (which: string) => host.querySelector(`[data-case="${which}"] [data-started-by] > span`)?.textContent ?? '';
  expect(line('coordinator')).toBe('Release desk started a Claude Code session in ledger');
  expect(line('person')).toBe('You started a Claude Code session in ledger');
});

test.skipIf(!hasDom)('a Codex thread started with full permissions says so at its top, as a Claude Code one does; one without says nothing', async () => {
  const { StartedBy } = await import('../components/StartedBy');
  const codex = { ...launched, agent: 'codex' } as InboxLaunchRecord;
  const host = await render(
    <>
      <div data-case="full">
        <StartedBy launched={{ ...codex, full_permissions: true }} root={message({})} project="ledger" />
      </div>
      <div data-case="asks">
        <StartedBy launched={codex} root={message({})} project="ledger" />
      </div>
    </>,
  );
  expect(host.querySelector('[data-case="full"] [data-launch-full]')?.textContent).toBe('Full permissions');
  expect(host.querySelector('[data-case="full"] [data-started-by] > span')?.textContent).toBe('You started a Codex session in ledger');
  expect(host.querySelector('[data-case="asks"] [data-launch-full]')).toBeNull();
});

test.skipIf(!hasDom)("a coordinator's message carries the coordinator's face, never the person's reply mark", async () => {
  const { HeadMark } = await import('../parts/MessageHead');
  setInboxAgents([{ agents: [chatAgent], total: 1, ended_today: 0 }]);
  store.setCoordinatorsForTest(true, [COORDINATOR]);
  const host = await render(
    <>
      <div data-case="coordinator">
        <HeadMark message={message({ coordinator_note: note })} />
      </div>
      <div data-case="person">
        <HeadMark message={message({})} />
      </div>
    </>,
  );
  const mark = (which: string) => host.querySelector(`[data-case="${which}"] .ib-mk`)!;
  expect(mark('person').querySelector('[data-icon="reply"]')).not.toBeNull();
  expect(mark('coordinator').querySelector('[data-icon="reply"]')).toBeNull();
  expect(mark('coordinator').classList.contains('ib-big')).toBe(true);
  // A face picked for its chat's agent (as its sidebar entry and chat show it): its messages carry that face too.
  await act(async () => faces.hearAgentFacesEvent({ faces: { lch_chat: { face: 'glass-teal', sessions: ['ses_chat'] } }, rev: 1 }));
  expect(host.querySelector('[data-case="coordinator"] [data-agent-face]')?.getAttribute('data-agent-face')).toBe('glass-teal');
  expect(host.querySelector('[data-case="person"] [data-agent-face]')).toBeNull();
});

test.skipIf(!hasDom)("its record not read (the switch off, or it ended): its agent's mark from the stored host, still never the reply mark", async () => {
  const { HeadMark } = await import('../parts/MessageHead');
  const host = await render(<HeadMark message={message({ coordinator_note: { ...note, kind: 'tell' } })} />);
  expect(host.querySelector('.ib-mk.ib-big')).not.toBeNull();
  expect(host.querySelector('[data-icon="reply"]')).toBeNull();
});
