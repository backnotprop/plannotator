/**
 * The Inbox assistant in the window (assistant/assistantStore.ts): with its experimental switch off nothing of it draws
 * or reads (no Settings section, no "Inbox assistant" in To, no request); on and turned on, To offers it and picking
 * it closes the list with To naming it; a thread it placed shows its one line.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import type { InboxExperimentalSettings } from '../api';

const hasDom = typeof document !== 'undefined';
const store = (hasDom ? await import('./assistantStore') : {}) as typeof import('./assistantStore');
const { AssistantSettings } = (hasDom ? await import('./AssistantSettings') : {}) as typeof import('./AssistantSettings');
const { RoutedLine } = (hasDom ? await import('./RoutedLine') : {}) as typeof import('./RoutedLine');
const { ToPicker } = (hasDom ? await import('../compose/ToPicker') : {}) as typeof import('../compose/ToPicker');
const { HERE } = (hasDom ? await import('../compose/toMachines') : {}) as typeof import('../compose/toMachines');
const { AssistantSwitchRow } = (hasDom ? await import('./AssistantSwitchRow') : {}) as typeof import('./AssistantSwitchRow');
const { AssistantMark } = (hasDom ? await import('./AssistantMark') : {}) as typeof import('./AssistantMark');
const { experimentalOfFrame } = (hasDom ? await import('../capabilities') : {}) as typeof import('../capabilities');

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;
const asked: string[] = [];

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  root = null;
  globalThis.fetch = realFetch;
  asked.length = 0;
});

function stubFetch() {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    asked.push(url);
    if (url.includes('/api/inbox/assistant')) return Response.json({ assistant: { agent: 'claude-code' } });
    return Response.json({ projects: [], home: '/w', launch: null });
  }) as typeof fetch;
}

function Harness({ on, onClose, draftTo, preselect }: { on: boolean; onClose: () => void; draftTo?: { host: string }; preselect?: boolean }) {
  store.useAssistantSwitchFromSettings({ experimental: on ? ({ assistant: { on: true, env: null } } as never) : ({} as never) });
  const picked = store.useAssistantTo(draftTo, preselect);
  return (
    <div className="pn-inbox">
      <AssistantSettings />
      <ToPicker groups={[]} selected={null} home={null} phone={false} onPick={() => {}} onClose={onClose} assistant />
      <output data-to={picked ? 'assistant' : 'none'} />
    </div>
  );
}

async function draw(on: boolean, onClose = () => {}) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<Harness on={on} onClose={onClose} />));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
}

test.skipIf(!hasDom)('switch off: no Settings section, no To row, and nothing is asked of the Inbox', async () => {
  stubFetch();
  await draw(false);
  expect(host!.querySelector('[data-settings-assistant]')).toBeNull();
  expect(host!.querySelector('[data-compose-assistant]')).toBeNull();
  expect(host!.textContent).not.toContain('Inbox assistant');
  // Nothing at all: not its own route, and not the agents' read its Settings section makes when on.
  expect(asked).toEqual([]);
});

test.skipIf(!hasDom)('a draft saved with To = Inbox assistant opens with it picked again', async () => {
  stubFetch();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<Harness on={true} onClose={() => {}} draftTo={store.ASSISTANT_DRAFT_TO} />));
  expect(host.querySelector('output')!.getAttribute('data-to')).toBe('assistant');
});

test.skipIf(!hasDom)('switch on and turned on: Settings shows it, To offers it, and picking it names it in To', async () => {
  stubFetch();
  let closed = 0;
  await draw(true, () => closed++);
  expect(host!.querySelector('[data-settings-assistant]')).not.toBeNull();
  const row = host!.querySelector<HTMLElement>('[data-compose-assistant]');
  expect(row).not.toBeNull();
  expect(host!.querySelector('output')!.getAttribute('data-to')).toBe('none');
  await act(async () => row!.click());
  expect(closed).toBe(1);
  expect(host!.querySelector('output')!.getAttribute('data-to')).toBe('assistant');
});

test.skipIf(!hasDom)("To's arrows reach the Inbox assistant row as any other row, and Enter picks it", async () => {
  stubFetch();
  let closed = 0;
  await draw(true, () => closed++);
  const input = host!.querySelector<HTMLInputElement>('[data-compose-picker] input')!;
  await act(async () => void input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  const row = host!.querySelector<HTMLElement>('[data-compose-assistant]')!;
  expect(row.getAttribute('aria-selected')).toBe('true');
  expect(input.getAttribute('aria-activedescendant')).toBe(row.id);
  await act(async () => void input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  expect(closed).toBe(1);
  expect(host!.querySelector('output')!.getAttribute('data-to')).toBe('assistant');
});

test.skipIf(!hasDom)("only a plain New message on this computer offers it: not a Board card's or a swarm's To, nor To opened on another computer", async () => {
  stubFetch();
  await draw(true);
  expect(host!.querySelector('[data-compose-assistant]')).not.toBeNull();
  const machine = (key: string, self: boolean) => ({ key, machine: self ? null : key, name: self ? '' : 'Studio', self, asleep: false, since: null, home: null, groups: [], launch: null, notice: null });
  const elsewhere = document.createElement('div');
  document.body.append(elsewhere);
  const other = createRoot(elsewhere);
  // As the Board's New card and swarm's Add an agent draw it: no `assistant`.
  await act(async () => other.render(<div className="pn-inbox"><ToPicker groups={[]} selected={null} home={null} phone={false} onPick={() => {}} onClose={() => {}} /></div>));
  expect(elsewhere.querySelector('[data-compose-assistant]')).toBeNull();
  // New message's To, opened on a linked computer: the assistant places only here.
  await act(async () => other.render(<div key="opened-again" className="pn-inbox"><ToPicker groups={[]} selected={null} home={null} phone={false} onPick={() => {}} onClose={() => {}} assistant machines={[machine(HERE, true), machine('studio', false)]} opensOn="studio" /></div>));
  expect(elsewhere.querySelector('[data-compose-assistant]')).toBeNull();
  await act(async () => other.unmount());
  elsewhere.remove();
});

test.skipIf(!hasDom)('a thread it placed says where from and why; one it could not place says so', async () => {
  const msg = (routed_by: InboxMessageWire['routed_by']) => ({ id: 'msg_1', thread_id: 'msg_1', routed_by }) as unknown as InboxMessageWire;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<RoutedLine messages={[msg({ why: 'It owns the harbor tests', placed: true })]} />));
  expect(host.textContent).toBe('Sent here by Inbox assistant: It owns the harbor tests');
  await act(async () => root!.render(<RoutedLine messages={[msg({ why: 'The assistant did not answer in time.', placed: false })]} />));
  expect(host.querySelector('[data-routed-by="waiting"]')).not.toBeNull();
  await act(async () => root!.render(<RoutedLine messages={[msg(undefined)]} />));
  expect(host.textContent).toBe('');
});

/**
 * Settings → Capabilities → Experimental's Inbox assistant row, wired as App wires it: its press saves the switch, the
 * settings the save answers come back, and the window adopts them. The Inbox now always reports the switch, off too.
 */
function SwitchHarness({ initial }: { initial: { on: boolean; env: boolean | null } }) {
  const [experimental, setExperimental] = useState<InboxExperimentalSettings>({ assistant: initial });
  store.useAssistantSwitchFromSettings({ experimental });
  return (
    <div className="pn-inbox">
      <AssistantSwitchRow experimental={experimental} onToggleExperimental={(next, feature) => feature === 'assistant' && setExperimental({ assistant: { on: next, env: null } })} />
      <AssistantSettings />
      <ToPicker groups={[]} selected={null} home={null} phone={false} onPick={() => {}} onClose={() => {}} assistant />
    </div>
  );
}

async function drawSwitch(initial: { on: boolean; env: boolean | null }) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<SwitchHarness initial={initial} />));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
}
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)));

test.skipIf(!hasDom)('the Experimental switch: off by default nothing of it draws or reads; on shows its section and To row; off again hides both', async () => {
  stubFetch();
  await drawSwitch({ on: false, env: null });
  const sw = () => host!.querySelector<HTMLButtonElement>('[data-settings-assistant-switch] [role="switch"]')!;
  expect(sw().getAttribute('aria-checked')).toBe('false');
  expect(host!.querySelector('[data-settings-assistant]')).toBeNull();
  expect(host!.querySelector('[data-compose-assistant]')).toBeNull();
  expect(asked.filter((url) => url.includes('/api/inbox/assistant'))).toEqual([]);

  await act(async () => sw().click());
  await settle();
  expect(sw().getAttribute('aria-checked')).toBe('true');
  expect(host!.querySelector('[data-settings-assistant]')).not.toBeNull();
  expect(host!.querySelector('[data-compose-assistant] [data-assistant-mark]')).not.toBeNull();

  await act(async () => sw().click());
  await settle();
  expect(host!.querySelector('[data-settings-assistant]')).toBeNull();
  expect(host!.querySelector('[data-compose-assistant]')).toBeNull();
});

test.skipIf(!hasDom)('one switch: its own section has none, and with no agent saved it saves the one Runs as shows, so To offers it', async () => {
  const posted: unknown[] = [];
  let agent: string | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    asked.push(url);
    if (url.includes('/api/inbox/assistant')) {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { agent?: string };
        posted.push(body);
        agent = body.agent ?? agent;
      }
      return Response.json({ assistant: { agent } });
    }
    return Response.json({ projects: [], home: '/w', launch: { agents: [{ agent: 'codex', name: 'Codex', models: [] }], projects: [] } });
  }) as typeof fetch;
  await drawSwitch({ on: true, env: null });
  await settle();
  expect(host!.querySelector('[data-settings-assistant] [role="switch"]')).toBeNull();
  expect(host!.querySelectorAll('[role="switch"]')).toHaveLength(1);
  expect(posted).toEqual([expect.objectContaining({ agent: 'codex' })]);
  expect(host!.querySelector('[data-compose-assistant]')).not.toBeNull();
});

test.skipIf(!hasDom)('PLANNOTATOR_EXPERIMENTAL decides: the row is locked and says so, and the assistant is on as it says', async () => {
  stubFetch();
  await drawSwitch({ on: true, env: true });
  const row = host!.querySelector('[data-settings-assistant-switch]')!;
  expect(row.querySelector<HTMLButtonElement>('[role="switch"]')!.disabled).toBe(true);
  expect(row.textContent).toContain('PLANNOTATOR_EXPERIMENTAL turns it on.');
  expect(host!.querySelector('[data-settings-assistant]')).not.toBeNull();
});

test.skipIf(!hasDom)("another window's flip reaches this one: the capabilities frame keeps the assistant's switch", () => {
  expect(experimentalOfFrame({ decision_mode: { on: true, env: null }, assistant: { on: true, env: null } })?.assistant).toEqual({ on: true, env: null });
  expect(experimentalOfFrame({ decision_mode: { on: true, env: null }, assistant: { on: false, env: null } })?.assistant).toEqual({ on: false, env: null });
});

test.skipIf(!hasDom)('the moving mark pauses while it is off screen, and moves again once it is back', async () => {
  const realIO = globalThis.IntersectionObserver;
  let tellSeen: ((seen: boolean) => void) | null = null;
  globalThis.IntersectionObserver = class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      tellSeen = (seen) => callback([{ isIntersecting: seen }]);
    }
    observe() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  try {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<AssistantMark />));
    const mark = host.querySelector('[data-assistant-mark]')!;
    expect(mark.hasAttribute('data-paused')).toBe(false);
    await act(async () => tellSeen!(false));
    expect(mark.hasAttribute('data-paused')).toBe(true);
    await act(async () => tellSeen!(true));
    expect(mark.hasAttribute('data-paused')).toBe(false);
  } finally {
    globalThis.IntersectionObserver = realIO;
  }
});

test.skipIf(!hasDom)('a plain New message preselects Inbox assistant when the switch is on and an agent is configured', async () => {
  stubFetch();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<Harness on={true} onClose={() => {}} preselect />));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(host.querySelector('[data-to="assistant"]')).not.toBeNull();
});
