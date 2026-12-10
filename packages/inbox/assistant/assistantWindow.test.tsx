/**
 * The Inbox assistant in the window (assistant/assistantStore.ts): with its experimental switch off nothing of it draws
 * or reads (no Settings section, no "Inbox assistant" in To, no request); on and turned on, To offers it and picking
 * it closes the list with To naming it; a thread it placed shows its one line.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const store = (hasDom ? await import('./assistantStore') : {}) as typeof import('./assistantStore');
const { AssistantSettings } = (hasDom ? await import('./AssistantSettings') : {}) as typeof import('./AssistantSettings');
const { RoutedLine } = (hasDom ? await import('./RoutedLine') : {}) as typeof import('./RoutedLine');
const { ToPicker } = (hasDom ? await import('../compose/ToPicker') : {}) as typeof import('../compose/ToPicker');
const { HERE } = (hasDom ? await import('../compose/toMachines') : {}) as typeof import('../compose/toMachines');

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
    if (url.includes('/api/inbox/assistant')) return Response.json({ assistant: { on: true, agent: 'claude-code', looked_at: null, looking: false } });
    return Response.json({ projects: [], home: '/w', launch: null });
  }) as typeof fetch;
}

function Harness({ on, onClose, draftTo }: { on: boolean; onClose: () => void; draftTo?: { host: string } }) {
  store.useAssistantSwitchFromSettings({ experimental: on ? ({ assistant: { on: true, env: null } } as never) : ({} as never) });
  const picked = store.useAssistantTo(draftTo);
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

test.skipIf(!hasDom)('a look around that could not run says why in Settings, not "Looking around" for ever', async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(String(input));
    if (String(input).includes('/api/inbox/assistant')) return Response.json({ assistant: { on: true, agent: 'claude-code', looked_at: null, looking: false, look_error: "/w/scratch isn't a trusted folder yet." } });
    return Response.json({ projects: [], home: '/w', launch: null });
  }) as typeof fetch;
  await draw(true);
  await act(async () => store.readAssistant());
  const line = host!.querySelector('[data-assistant-look]')!;
  expect(line.getAttribute('data-assistant-look')).toBe('failed');
  expect(line.textContent).toContain("isn't a trusted folder yet");
  expect(line.textContent).not.toContain('Looking around');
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
