/**
 * Naming a new session in New message's To (compose/StartName.tsx): the words "New Claude Code session" are a field.
 * The real ComposeDialog, and the name kept through the Inbox's real faces route (packages/server/inbox-agent-faces.ts)
 * on a temp folder behind a fetch stand-in, as the sidebar's Rename… keeps it; no Inbox is started.
 *
 * What this catches: a typed name that never reaches the started session (not kept, kept under another id, or not
 * shown as its name once the agents' list has it); an empty field that sends or keeps anything today's start did not;
 * switching Claude Code to Codex losing the name; a name the Inbox would refuse sent with the message anyway; Enter in
 * the field sending; a session started on another machine named on this one.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAgent } from '@plannotator/core/inbox-types';
import { createInboxAgentFacesFile } from '../shared/inbox/agent-faces';
import { createInboxAgentFaces } from '../server/inbox-agent-faces';
import { expectFocusOn } from '../../tests/helpers/focus';
import type { ComposeRequest } from './compose/ComposeDialog';

const hasDom = typeof document !== 'undefined';
if (hasDom) (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://127.0.0.1:4000/');
const { ComposeDialog } = (hasDom ? await import('./compose/ComposeDialog') : {}) as typeof import('./compose/ComposeDialog');
const faces = (hasDom ? await import('./agents/agentFaces') : {}) as typeof import('./agents/agentFaces');
const { agentNamesNow } = (hasDom ? await import('./agents/agentNames') : {}) as typeof import('./agents/agentNames');
const { setInboxAgents } = (hasDom ? await import('./agentsList') : {}) as typeof import('./agentsList');
const labels = (hasDom ? await import('./sessionLabels') : {}) as typeof import('./sessionLabels');

const PROJECT = { id: 'prj_harbor', name: 'harbor', root: '/Users/me/work/harbor', exists: true };
const LAUNCH = 'lch_harbor1';

let root: Root | null = null;
let host: HTMLElement | null = null;
let realFetch: typeof fetch;
/** The faces route's POSTs, with the path they went to. */
let posted: { path: string; body: Record<string, unknown> }[] = [];
let starts: { to: unknown }[] = [];

beforeEach(() => {
  if (!hasDom) return;
  realFetch = globalThis.fetch;
  posted = [];
  starts = [];
  window.localStorage.clear();
  setInboxAgents(null);
  faces.resetAgentFaces();
  labels.setSessionLabels({});
  const dir = join(mkdtempSync(join(tmpdir(), 'pn-start-name-dom-')), 'inbox');
  const file = createInboxAgentFacesFile(dir, () => {});
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const route = createInboxAgentFaces({ file, serverSession: 'srv', readBody: async (req) => (await req.json()) as Record<string, unknown>, json }).route;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    if (init?.method === 'POST' && url.pathname.endsWith('/agent-faces')) posted.push({ path: url.pathname, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    // Another machine's faces (`/api/inbox/m/<machine>/agent-faces`) are that machine's: answered as its route would.
    const local = new URL(url.pathname.replace(/^\/api\/inbox\/m\/[^/]+\//, '/api/inbox/'), url);
    const req = new Request(local, { method: init?.method ?? 'GET', ...(init?.body ? { body: init.body } : {}) });
    return (await route(req, local)) ?? json({ error: 'not here' }, 404);
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  setInboxAgents(null);
  faces.resetAgentFaces();
});

const inDialog = <T extends Element = HTMLElement>(selector: string) => document.querySelector('dialog[data-compose]')!.querySelector<T>(selector);
const field = () => inDialog<HTMLInputElement>('input[data-compose-start-name]');

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** What a thread's author line and the `@` picker read for a session. */
function Probe({ session }: { session: string }) {
  return <i data-probe-label={labels.labelOf(labels.useSessionLabels(), session) ?? ''} />;
}

async function open(phone = false, request: ComposeRequest = {}, throughApi = false) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <>
        <ComposeDialog
          request={request}
          phone={phone}
          current={{ id: PROJECT.id, root: PROJECT.root, name: PROJECT.name }}
          lastSent={null}
          home="/Users/me"
          onSent={() => {}}
          onSaved={() => {}}
          onDeleted={() => {}}
          onClose={() => {}}
          transport={throughApi ? undefined : {
            sessions: async () => ({
              serverSession: 's',
              home: '/Users/me',
              projects: [],
              launch: { agents: [{ agent: 'claude-code', name: 'Claude Code' }, { agent: 'codex', name: 'Codex' }], projects: [PROJECT], scratch: { root: '/Users/me/scratch' } },
            }),
            startThread: async (input) => {
              starts.push({ to: input.to });
              // The Inbox's answer to a launch names it (inbox-compose.ts `launch: { id, state }`).
              return { thread_id: 'thr_1', launch: { id: LAUNCH, state: 'starting' } } as unknown as { thread_id: string };
            },
            drafts: false,
            uploads: false,
          }}
        />
        <Probe session="ses_started" />
      </>,
    );
  });
  await until(() => inDialog('[data-compose-to]:not([data-loading])') !== null, 'To');
}

/** To's list, then its "Start new" row for `agent`. */
async function pickStart(agent: string) {
  act(() => inDialog('button[data-compose-to]')!.click());
  // A phone's list is a sheet, which may stand outside the dialog.
  const row = () => document.querySelector<HTMLElement>(`[data-compose-start="${agent}"]`);
  await until(() => row() !== null, `the ${agent} start row`);
  act(() => row()!.click());
  await until(() => field() !== null, 'the name field');
}

function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function send() {
  type(inDialog<HTMLTextAreaElement>('textarea')!, 'Take a second look at the rollback notes.');
  act(() => inDialog('[data-compose-send]')!.click());
}

test.skipIf(!hasDom)('starting a Board card sends its brief through the existing-card launch route', async () => {
  const card = { id: 'crd_backup', title: 'Check backups' };
  const project = { ...PROJECT, id: 'prj_dev', name: 'dev' };
  const api = globalThis.fetch;
  const launches: unknown[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/api/inbox/sessions') {
      return Response.json({
        serverSession: 's', home: '/Users/me', projects: [],
        launch: { agents: [{ agent: 'codex', name: 'Codex' }], projects: [PROJECT, project] },
      });
    }
    if (url.pathname === `/api/inbox/cards/${card.id}/launch`) {
      launches.push(JSON.parse(String(init?.body)));
      return Response.json({ thread_id: 'thr_1', launch: { id: LAUNCH, state: 'starting' } });
    }
    return api(input, init);
  }) as typeof fetch;
  await open(true, {
    card, body: 'Check backup coverage.', launchCard: true,
    start: { agent: 'codex', projectId: project.id, machine: null },
  }, true);
  await until(() => field()?.placeholder === 'New Codex session', 'the new session');
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => launches.length === 1, 'the card launch');
  expect(launches[0]).toMatchObject({ to: { launch: { agent: 'codex', project_id: project.id } }, body: 'Check backup coverage.' });
});

/** The started session in the agents' list, as the Inbox lists a launch (its id is the launch's). */
const listed = (agent = 'claude-code'): InboxAgent => ({ id: LAUNCH, session: 'ses_started', host: agent, project: { id: PROJECT.id, name: PROJECT.name }, state: 'working', waiting: 0, live: true, started_at: null, last_seen_at: null, launch: { id: LAUNCH, thread_id: 'thr_1', started: true, run: 'working', scratch: null } }) as InboxAgent;

test.skipIf(!hasDom)("a name typed over To's words is the started session's given name: kept by its launch as Rename… keeps it, and shown as its name once the list has it", async () => {
  await open();
  await pickStart('claude-code');
  expect(field()!.placeholder).toBe('New Claude Code session');
  expect(field()!.getAttribute('aria-label')).toBe('Name the new Claude Code session');
  type(field()!, '  Harbor   reviewer ');
  send();
  await until(() => posted.length === 1, 'the name kept');
  // The launch itself goes as it did; the name is the agent's given name, on its launch's id.
  expect(starts).toEqual([{ to: { launch: { agent: 'claude-code', project_id: PROJECT.id } } }]);
  expect(posted[0]).toEqual({ path: '/api/inbox/agent-faces', body: { agent: LAUNCH, sessions: [], name: 'Harbor reviewer' } });
  act(() => setInboxAgents([{ agents: [listed()], total: 1, ended_today: 0 }]));
  await until(() => agentNamesNow().get('ses_started') === 'Harbor reviewer', 'the session named');
  await until(() => document.querySelector('[data-probe-label]')!.getAttribute('data-probe-label') === 'Harbor reviewer', 'its messages named');
});

test.skipIf(!hasDom)("empty, the field reads today's words and the Send starts the session as today's did: nothing named, nothing more sent", async () => {
  await open();
  await pickStart('claude-code');
  expect(field()!.value).toBe('');
  type(field()!, '   ');
  send();
  await until(() => starts.length === 1, 'the send');
  expect(starts[0]).toEqual({ to: { launch: { agent: 'claude-code', project_id: PROJECT.id } } });
  await act(async () => await new Promise((r) => setTimeout(r, 30)));
  expect(posted).toEqual([]);
  expect(agentNamesNow().size).toBe(0);
});

test.skipIf(!hasDom)('switching Claude Code to Codex keeps the typed name, and the Codex session it starts takes it', async () => {
  await open();
  await pickStart('claude-code');
  type(field()!, 'Ledger nightly');
  await pickStart('codex');
  expect(field()!.value).toBe('Ledger nightly');
  expect(field()!.placeholder).toBe('New Codex session');
  send();
  await until(() => posted.length === 1, 'the name kept');
  expect((starts[0]!.to as { launch: { agent: string } }).launch.agent).toBe('codex');
  expect(posted[0]!.body).toEqual({ agent: LAUNCH, sessions: [], name: 'Ledger nightly' });
});

test.skipIf(!hasDom)('a name the Inbox would refuse stops the Send before anything goes, saying why; Enter in the field moves to the message and sends nothing', async () => {
  await open();
  await pickStart('claude-code');
  type(field()!, 'Fern‮api');
  send();
  await until(() => !!inDialog('[data-compose-error]')?.textContent, 'the error');
  expect(inDialog('[data-compose-error]')!.textContent).toBe("Nothing sent: the session's name must not contain bidirectional control characters.");
  expect(starts).toEqual([]);
  // The field says it is the one refused, and the caret is there to fix it.
  expect(field()!.getAttribute('aria-invalid')).toBe('true');
  expectFocusOn(field(), 'the name field');
  type(field()!, 'Fern api');
  expect(field()!.hasAttribute('aria-invalid')).toBe(false);
  field()!.focus();
  act(() => {
    field()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  expectFocusOn(inDialog('textarea'), 'the message');
  expect(starts).toEqual([]);
});

test.skipIf(!hasDom)('a press anywhere on the words (their mark, the padding round the field) puts the caret in the field; the arrow still opens the list', async () => {
  await open();
  await pickStart('claude-code');
  inDialog<HTMLTextAreaElement>('textarea')!.focus();
  const press = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })));
  press(inDialog('.ib-cp-toname')!);
  expectFocusOn(field(), 'the name field');
  inDialog<HTMLTextAreaElement>('textarea')!.focus();
  press(inDialog('.ib-cp-tomark')!);
  expectFocusOn(field(), 'the name field');
  act(() => inDialog('button[data-compose-to]')!.click());
  expect(inDialog('button[data-compose-to]')!.getAttribute('aria-expanded')).toBe('true');
});

test.skipIf(!hasDom)("on a phone the words over the foot's row are the field, and a name typed there names the session the same way", async () => {
  await open(true);
  await pickStart('claude-code');
  expect(field()!.closest('[data-compose-start-line]')).not.toBeNull();
  expect(field()!.placeholder).toBe('New Claude Code session');
  type(field()!, 'Quill docs pass');
  send();
  await until(() => posted.length === 1, 'the name kept');
  expect(posted[0]!.body).toEqual({ agent: LAUNCH, sessions: [], name: 'Quill docs pass' });
});

test.skipIf(!hasDom)('a session started on another machine is named on that machine, not this one', async () => {
  faces.keepStartedAgentName(LAUNCH, 'Harbor reviewer', 'mac-mini');
  await until(() => posted.length === 1, 'the name kept');
  expect(posted[0]).toEqual({ path: '/api/inbox/m/mac-mini/agent-faces', body: { agent: LAUNCH, sessions: [], name: 'Harbor reviewer' } });
});
