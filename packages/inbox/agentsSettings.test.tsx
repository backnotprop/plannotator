/**
 * Settings → Agents (components/AgentsSettings.tsx; the approved
 * "inbox-agent-awareness" design, 08-09): one group per agent found, its
 * three switches and their states (connected, removed outside Plannotator,
 * the person's edited note, the OpenCode trap, no file for Cursor), the env
 * lock, "Agent's next session" after a change, and the agents not found
 * folded behind the harness picker. Requests go to a recording fetch.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { inboxToolCostText, type InboxAgentRow, type InboxAgentsModel } from '@plannotator/core/inbox-types';
import type { InboxLaunchSettings } from './api';
import { INBOX_ORCA_MISSING_SETTINGS, INBOX_ORCA_NOT_HERE_SETTINGS, INBOX_ORCA_TOO_OLD } from '@plannotator/core/inbox-launch-choice';
import { INBOX_REX_SERVER_AWAY_SETTINGS, INBOX_REX_SHARED_AGAIN, INBOX_T3_NOT_HERE_SETTINGS } from '@plannotator/core/inbox-run-line';

const hasDom = typeof document !== 'undefined';
const { AgentsSettings, repliesOf, offWords } = (hasDom ? await import('./components/AgentsSettings') : {}) as typeof import('./components/AgentsSettings');
const { readUsage, forgetUsageReads } = (hasDom ? await import('./usageReads') : {}) as typeof import('./usageReads');

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  if (hasDom) forgetUsageReads();
});

const tool = (id: InboxAgentRow['id'], label: string, over: Partial<InboxAgentRow> = {}): InboxAgentRow => ({
  id,
  label,
  detected: true,
  reach: { kind: 'tool', on: true, state: 'connected', path: null, locked: false, reason: null },
  reminder: { on: true, locked: false, needs_tool: false },
  note: null,
  ...over,
});
const mcp = (id: InboxAgentRow['id'], label: string, path: string, over: Partial<InboxAgentRow> = {}): InboxAgentRow => ({
  id,
  label,
  detected: true,
  reach: { kind: 'mcp', on: true, state: 'connected', path, locked: false, reason: null },
  reminder: null,
  note: null,
  ...over,
});
const note = (agent: string, over: object) => ({ agent, path: null, target: null, state: 'absent', create: false, created: false, reason: null, ...over }) as InboxAgentRow['note'];

function model(over: Partial<InboxAgentsModel> = {}): InboxAgentsModel {
  return {
    agents: [
      tool('claude-code', 'Claude Code', { note: note('claude-code', { path: '~/.claude/rules/plannotator-inbox.md', create: true }) }),
      mcp('codex', 'Codex', '~/.codex/config.toml', { note: note('codex', { path: '~/.codex/AGENTS.md', state: 'added' }) }),
      tool('pi', 'Pi', { note: note('pi', { path: '~/.pi/agent/CLAUDE.md', state: 'edited' }) }),
      tool('opencode', 'OpenCode', {
        note: note('opencode', { path: '~/.config/opencode/AGENTS.md', state: 'unavailable', reason: 'Creating this file would stop OpenCode 1 from reading your ~/.claude/CLAUDE.md.' }),
      }),
      mcp('cursor', 'Cursor', '~/.cursor/mcp.json', {
        reach: { kind: 'mcp', on: false, state: 'removed', path: '~/.cursor/mcp.json', locked: false, reason: null },
        note: note('cursor', { state: 'manual', reason: "Cursor keeps its rules in the app: copy the note into Customize → Rules yourself. Plannotator can't see, update or remove that copy." }),
      }),
      { ...mcp('amp', 'Amp', '~/.config/amp/settings.json'), detected: false },
    ],
    last_report: null,
    connecting: false,
    connect_env_off: false,
    tool_env: null,
    notes_offered: true,
    note_text: '<!-- plannotator-inbox:start v1 -->\nnote\n<!-- plannotator-inbox:end -->',
    ...over,
  };
}

function mount(start: InboxAgentsModel, launch?: InboxLaunchSettings) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  let current = start;
  const render = () =>
    root!.render(
      <AgentsSettings
        model={current}
        onModel={(next) => {
          current = next;
          render();
        }}
        context={{ command: ['/opt/plannotator', 'inbox', 'mcp'], mcpUrl: 'http://127.0.0.1:1/mcp', platform: 'mac' }}
        {...(launch ? { launch } : {})}
      />,
    );
  act(() => {
    root = createRoot(host!);
    render();
  });
  return host;
}

const group = (el: HTMLElement, id: string) => el.querySelector(`[data-agent="${id}"]`)!;
const rows = (el: Element) =>
  [...el.querySelectorAll('.ib-agrow')].map((r) => ({
    k: r.querySelector('.ib-agk')?.textContent,
    v: r.querySelector('.ib-agv')?.textContent,
    sw: (r.querySelector('[role="switch"]') as HTMLButtonElement | null)?.getAttribute('aria-checked') ?? null,
    sub: r.querySelector('.ib-agsub:not([data-agent-off])')?.textContent ?? null,
  }));
/** The off line under each row of a group, by row name (null: none). */
const offLines = (el: Element) =>
  Object.fromEntries([...el.querySelectorAll('.ib-agrow')].map((r) => [r.querySelector('.ib-agk')?.textContent, r.querySelector('[data-agent-off]')?.textContent ?? null]));

test.skipIf(!hasDom)('an agent that could not be connected says why on its row, and nothing when no reason is known', () => {
  const reach = { kind: 'mcp' as const, on: false, state: 'not_connected' as const, path: '~/.codex/config.toml', locked: false };
  const el = mount(
    model({
      agents: [
        mcp('codex', 'Codex', '', { reach: { ...reach, reason: 'codex mcp add exited with code 3 (boom: codex could not write its config (permission denied))' } }),
        mcp('gemini', 'Gemini CLI', '', { reach: { ...reach, reason: null } }),
      ],
    }),
  );
  expect(rows(group(el, 'codex'))[0]!.sub).toBe("Couldn't connect: codex mcp add exited with code 3: boom: codex could not write its config (permission denied).");
  expect(rows(group(el, 'gemini'))[0]!.sub).toBeNull();
});

test.skipIf(!hasDom)('one group per agent found, with its switches and the states the design names', () => {
  const el = mount(model());
  expect([...el.querySelectorAll('[data-agent]')].map((g) => g.getAttribute('data-agent'))).toEqual(['claude-code', 'codex', 'pi', 'opencode', 'cursor']);
  expect(group(el, 'claude-code').querySelector('.ib-agvia')?.textContent).toBe("Plannotator's plugin");
  expect(rows(group(el, 'claude-code'))).toEqual([
    { k: 'Reaches the Inbox', v: 'the plannotator_inbox tool', sw: 'true', sub: null },
    { k: 'Your replies', v: 'arrive as a new turn', sw: null, sub: null },
    { k: 'Reminder at session start', v: 'one line when a session starts', sw: 'true', sub: null },
    { k: 'Note in its instructions', v: '~/.claude/rules/plannotator-inbox.md · would createShow', sw: 'false', sub: null },
  ]);
  expect(rows(group(el, 'codex'))).toEqual([
    { k: 'Reaches the Inbox', v: 'plannotator-inbox in ~/.codex/config.toml', sw: 'true', sub: null },
    { k: 'Your replies', v: "seen when it checks the Inbox; it can't be woken", sw: null, sub: null },
    { k: 'Note in its instructions', v: '~/.codex/AGENTS.md · marked sectionShow', sw: 'true', sub: null },
  ]);
  expect(rows(group(el, 'pi'))[3]!.sub).toBe("You edited this note, so Plannotator won't update it. Turning it off removes it as you left it.");
  // Pi and OpenCode send the tool with every request: the measured cost sits under the switch (INBOX_TOOL_COST).
  expect(rows(group(el, 'pi'))[0]!.sub).toBe(`Adds the tool to every Pi request: ${inboxToolCostText('pi')}.`);
  expect(rows(group(el, 'opencode'))[0]!.sub).toBe(`Adds the tool to every OpenCode request: ${inboxToolCostText('opencode')}.`);
  const opencode = rows(group(el, 'opencode'))[3]!;
  expect(opencode.sw).toBeNull();
  expect(opencode.sub).toContain('OpenCode 1');
  expect(group(el, 'cursor').querySelector('.ib-agstate')?.textContent).toBe('Removed outside Plannotator');
  expect(rows(group(el, 'cursor'))).toEqual([
    { k: 'Reaches the Inbox', v: "plannotator-inbox is no longer in ~/.cursor/mcp.json. Plannotator won't add it back on its own; turn this on to add it.", sw: 'false', sub: null },
    { k: 'Note in its instructions', v: 'Customize → Rules in Cursor · copy yourselfShow note', sw: null, sub: "Cursor keeps its rules in the app: copy the note into Customize → Rules yourself. Plannotator can't see, update or remove that copy." },
  ]);
});

test.skipIf(!hasDom)('a switch saves that one change and says it applies to the agent\'s next session; Show opens the exact note', async () => {
  const el = mount(model());
  const sent: unknown[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    const next = model();
    next.agents[2] = tool('pi', 'Pi', { reminder: { on: false, locked: false, needs_tool: false }, note: next.agents[2]!.note });
    return new Response(JSON.stringify({ ...next, error: null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const reminder = group(el, 'pi').querySelectorAll('[role="switch"]')[1] as HTMLButtonElement;
  await act(async () => {
    reminder.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(sent).toEqual([{ agent: 'pi', reminder: false }]);
  expect(group(el, 'pi').querySelectorAll('[role="switch"]')[1]!.getAttribute('aria-checked')).toBe('false');
  expect(group(el, 'pi').querySelector('.ib-agpending')?.textContent).toBe("Pi's next session");

  const show = [...group(el, 'codex').querySelectorAll('button')].find((b) => b.textContent === 'Show')!;
  act(() => show.click());
  expect(group(el, 'codex').querySelector('pre')?.textContent).toBe('<!-- plannotator-inbox:start v1 -->\nnote\n<!-- plannotator-inbox:end -->');

  // Cursor's note is copied by hand: shown without the marker lines, which promise a removal that never happens there.
  const showCursor = [...group(el, 'cursor').querySelectorAll('button')].find((b) => b.textContent === 'Show note')!;
  act(() => showCursor.click());
  expect(group(el, 'cursor').querySelector('pre')?.textContent).toBe('note');
  expect(group(el, 'cursor').querySelector('.ib-cbox p')?.textContent).toBe("Copy this text into Customize → Rules in Cursor. Plannotator can't see, update or remove that copy.");
});

test.skipIf(!hasDom)('"Start agents from New thread": always shown, saves config.json\'s switch, and the launch rows follow it', async () => {
  const on: InboxLaunchSettings = { enabled: true, full_permissions: false, follows: null, scratch_dir: '/Users/me/.plannotator/scratch', scratch_dir_shown: '~/.plannotator/scratch' };
  const off: InboxLaunchSettings = { enabled: false, full_permissions: false };
  let state = on;
  const sent: { method: string; url: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    sent.push({ method, url, body });
    if (method === 'POST' && body && typeof body.enabled === 'boolean') state = body.enabled ? on : off;
    return new Response(JSON.stringify({ launch: state }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
  const el = mount(model(), on);
  await settle();
  const enabledRow = () => el.querySelector('[data-launch-enabled-row]');
  const launchRows = () => [!!el.querySelector('[data-launch-full-row]'), !!el.querySelector('[data-launch-scratch-row]')];
  // Its own group, first, above the agents.
  expect(el.querySelector('.ib-agents')!.firstElementChild!.hasAttribute('data-launch-enabled-group')).toBe(true);
  expect(enabledRow()!.getAttribute('data-launch-enabled-row')).toBe('on');
  // Every agent New thread can start, Oh My Pi (#3443), Antigravity, Muse Code, Grok Build and the ACP table's among them.
  expect(enabledRow()!.textContent).toContain('Claude Code, Codex, OpenCode, Pi, Oh My Pi, Vibe, Antigravity, Muse Code, Grok Build, Kiro, Copilot CLI, Devin CLI and Droid');
  expect(launchRows()).toEqual([true, true]);
  const press = async () => {
    await act(async () => (enabledRow()!.querySelector('[role="switch"]') as HTMLButtonElement).click());
    await settle();
  };

  await press();
  expect(sent.filter((r) => r.method === 'POST').map((r) => r.body)).toEqual([{ enabled: false }]);
  expect(sent.find((r) => r.method === 'POST')!.url).toContain('/api/inbox/launch/settings');
  expect(enabledRow()!.getAttribute('data-launch-enabled-row')).toBe('off');
  expect(enabledRow()!.querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('false');
  // Off: the rows for sessions you start hide; the switch stays to turn it back on.
  expect(launchRows()).toEqual([false, false]);

  await press();
  expect(sent.filter((r) => r.method === 'POST').map((r) => r.body)).toEqual([{ enabled: false }, { enabled: true }]);
  expect(enabledRow()!.getAttribute('data-launch-enabled-row')).toBe('on');
  expect(launchRows()).toEqual([true, true]);
});

test.skipIf(!hasDom)('"Start new sessions with full permissions": one switch in the New thread group for every agent, saved as before; Claude Code\'s own notes say they are its', async () => {
  const off: InboxLaunchSettings = { enabled: true, full_permissions: false, own_mode: false };
  let state = off;
  const sent: unknown[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if ((init?.method ?? 'GET') === 'POST') {
      sent.push(body);
      state = { ...state, full_permissions: body.full_permissions };
    }
    return new Response(JSON.stringify({ launch: state }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
  const el = mount(model(), off);
  await settle();
  const full = () => el.querySelector('[data-launch-full-row]')!;
  // In the group of "Start agents from New thread", never under Claude Code's own row.
  expect(full().closest('[data-launch-enabled-group]')).not.toBeNull();
  expect(group(el, 'claude-code').querySelector('[data-launch-full-row]')).toBeNull();
  expect(rows(full().parentElement!).find((r) => r.k === 'Start new sessions with full permissions')).toMatchObject({ v: 'Asks first', sw: 'false' });
  expect(full().textContent).toContain('Agents you start from New thread work without asking first.');
  expect(full().querySelector('[data-launch-claude-mode]')!.textContent).toBe('Claude Code: starts in auto mode.');
  expect(full().querySelector('[data-launch-full-none]')!.textContent).toBe('Pi never asks. T3 Code and Orca use their own setting.');

  await act(async () => (full().querySelector('[role="switch"]') as HTMLButtonElement).click());
  await settle();
  expect(sent).toEqual([{ full_permissions: true }]);
  expect(rows(full().parentElement!).find((r) => r.k === 'Start new sessions with full permissions')).toMatchObject({ v: 'Full permissions', sw: 'true' });
  // On: Claude Code's mode note goes (it starts in bypass mode like the others start without asking).
  expect(full().querySelector('[data-launch-claude-mode]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();

  // Never set and on because Claude Code's own settings say so; its bypass notice not accepted: each line is Claude Code's.
  const follows = mount(model(), { enabled: true, full_permissions: true, follows: 'claude', needs_consent: true });
  const lines = [...follows.querySelectorAll('[data-launch-full-row] .block')].map((line) => line.textContent);
  expect(lines.slice(0, -1).every((line) => line!.startsWith('Claude Code: '))).toBe(true);
  expect(follows.querySelector('[data-launch-follows]')!.textContent).toContain('Other agents ask first until then.');
});

test.skipIf(!hasDom)('"Start new agents in": only while Rex is open here or chosen; saves the choice; says which agents start in Rex, and when Rex is away', async () => {
  const base: InboxLaunchSettings = { enabled: true, full_permissions: false, rex_agents: ['claude-code', 'pi'] };
  // A person without Rex sees no change.
  expect(mount(model(), base).querySelector('[data-launch-start-in-row]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();
  let state: InboxLaunchSettings = { ...base, rex_here: true, start_in: 'inbox' };
  const posts: unknown[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if ((init?.method ?? 'GET') === 'POST') {
      posts.push(body);
      state = { ...state, start_in: body.start_in };
    }
    return new Response(JSON.stringify({ launch: state }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
  const el = mount(model(), state);
  await settle();
  const row = () => el.querySelector('[data-launch-start-in-row]')!;
  expect([...row().querySelectorAll('[data-launch-start-in]')].map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([
    ['In the background', 'true'],
    ['Rex', 'false'],
  ]);
  expect(row().textContent).toContain('Claude Code and Pi can start in Rex; Codex and OpenCode always start in the background.');
  expect(row().querySelector('[data-launch-rex-away]')).toBeNull();
  await act(async () => (row().querySelector('[data-launch-start-in="rex"]') as HTMLButtonElement).click());
  await settle();
  expect(posts).toEqual([{ start_in: 'rex' }]);
  expect(row().getAttribute('data-launch-start-in-row')).toBe('rex');
  // Rex chosen, then closed: the choice stays (to turn it back), and the row says what happens meanwhile.
  act(() => root?.unmount());
  host?.remove();
  const away = mount(model(), { ...base, rex_here: false, start_in: 'rex' });
  expect(away.querySelector('[data-launch-rex-away]')).not.toBeNull();
});

test.skipIf(!hasDom)('"Start new agents in" T3 Code: offered while T3 Code is on this computer or chosen; saves the choice; Rex\'s sentence with T3 Code\'s name; says when T3 Code isn\'t open', async () => {
  const base: InboxLaunchSettings = { enabled: true, full_permissions: false, rex_agents: ['claude-code', 'pi'], t3_agents: ['claude-code', 'pi', 'codex', 'opencode'] };
  // No T3 Code (and no Rex): no row.
  expect(mount(model(), { ...base, t3_here: false }).querySelector('[data-launch-start-in-row]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();
  let state: InboxLaunchSettings = { ...base, t3_here: true, t3_open: true, start_in: 'inbox' };
  const posts: unknown[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if ((init?.method ?? 'GET') === 'POST') {
      posts.push(body);
      // A save's answer never reads T3 Code: no `t3_here`, no `t3_open`.
      const { t3_here: _here, t3_open: _open, ...saved } = state;
      state = { ...state, start_in: body.start_in };
      return new Response(JSON.stringify({ launch: { ...saved, start_in: body.start_in } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ launch: state }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
  const el = mount(model(), state);
  await settle();
  const row = () => el.querySelector('[data-launch-start-in-row]')!;
  expect([...row().querySelectorAll('[data-launch-start-in]')].map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([
    ['In the background', 'true'],
    ['T3 Code', 'false'],
  ]);
  expect(row().querySelector('[data-launch-start-in-t3]')!.textContent).toBe('In T3 Code, each new agent runs as a thread of T3 Code for its project, and keeps running there after the Inbox closes. Claude Code, Pi, Codex and OpenCode can start in T3 Code.');
  await act(async () => (row().querySelector('[data-launch-start-in="t3"]') as HTMLButtonElement).click());
  await settle();
  expect(posts).toEqual([{ start_in: 't3' }]);
  expect(row().getAttribute('data-launch-start-in-row')).toBe('t3');
  // Kept across the save: T3 Code is open, so nothing says otherwise.
  expect(row().querySelector('[data-launch-t3-away]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();
  // Both here: three places, and only the chosen one's sentence.
  const both = mount(model(), { ...base, rex_here: true, t3_here: true, t3_open: true, start_in: 'rex' });
  expect([...both.querySelectorAll('[data-launch-start-in]')].map((b) => b.textContent)).toEqual(['In the background', 'Rex', 'T3 Code']);
  expect(both.querySelector('[data-launch-start-in-rex]')).not.toBeNull();
  expect(both.querySelector('[data-launch-start-in-t3]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();
  // T3 Code chosen, then closed: the choice stays, and the row says what happens meanwhile.
  const away = mount(model(), { ...base, t3_here: true, t3_open: false, start_in: 't3' });
  expect(away.querySelector('[data-launch-t3-away]')!.textContent).toBe(INBOX_T3_NOT_HERE_SETTINGS);
});

// The prep report: an Orca too old for a reply to its chat (the read says `orca_old`, inbox-launch-orca.ts `here`).
test.skipIf(!hasDom)('"Start new agents in" Orca, with an Orca too old for replies: the row says to update it, only while Orca is chosen', () => {
  const base: InboxLaunchSettings = { enabled: true, full_permissions: false, rex_agents: [], orca_agents: ['claude-code'], orca_here: true, orca_open: true };
  const old = mount(model(), { ...base, orca_old: true, start_in: 'orca' });
  expect(old.querySelector('[data-launch-orca-old]')!.textContent).toBe(INBOX_ORCA_TOO_OLD);
  act(() => root?.unmount());
  host?.remove();
  const elsewhere = mount(model(), { ...base, orca_old: true, start_in: 'inbox' });
  expect(elsewhere.querySelector('[data-launch-orca-old]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();
  const current = mount(model(), { ...base, start_in: 'orca' });
  expect(current.querySelector('[data-launch-orca-old]')).toBeNull();
});

// Orca the saved choice, but its command is not on this computer (`orca_here: false`): Orca stays offered and chosen,
// and the row says new agents start in the background; never the closed line, which needs `orca_open: false`.
test.skipIf(!hasDom)('"Start new agents in" Orca, with no Orca on this computer: still chosen, and the row says why agents start in the background', () => {
  const base: InboxLaunchSettings = { enabled: true, full_permissions: false, rex_agents: [], orca_agents: ['claude-code'], orca_here: false };
  const missing = mount(model(), { ...base, start_in: 'orca' });
  expect(missing.querySelector('[data-launch-start-in="orca"]')!.getAttribute('aria-pressed')).toBe('true');
  expect(missing.querySelector('[data-launch-orca-missing]')!.textContent).toBe(INBOX_ORCA_MISSING_SETTINGS);
  expect(missing.querySelector('[data-launch-orca-away]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();
  const here = mount(model(), { ...base, orca_here: true, orca_open: false, start_in: 'orca' });
  expect(here.querySelector('[data-launch-orca-missing]')).toBeNull();
  expect(here.querySelector('[data-launch-orca-away]')!.textContent).toBe(INBOX_ORCA_NOT_HERE_SETTINGS);
});

// OpenCode, Pi and Oh My Pi start in Orca only while their Inbox tool is on (`orca_agents`, inbox-launch.ts `orcaRuns`):
// flipping the switch reads the launch rows again, so the sentence follows without reopening Settings.
test.skipIf(!hasDom)('"Start new agents in" Orca: turning on Pi\'s Inbox tool reads the launch rows again, and Pi joins the agents Orca takes', async () => {
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
  let piOn = false;
  let reads = 0;
  const read = (): InboxLaunchSettings => ({ enabled: true, full_permissions: false, rex_agents: [], orca_here: true, orca_open: true, start_in: 'orca', orca_agents: piOn ? ['claude-code', 'pi', 'codex'] : ['claude-code', 'codex'] });
  globalThis.fetch = (async (_input: RequestInfo | URL, _init?: RequestInit) => {
    reads++;
    return new Response(JSON.stringify({ launch: read() }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const withPi = (on: boolean) => model({ agents: model().agents.map((row) => (row.id === 'pi' ? { ...row, tool: { on, locked: false } } : row)) });
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  const show = (m: InboxAgentsModel) => root!.render(<AgentsSettings model={m} onModel={() => {}} context={null} launch={read()} />);
  act(() => {
    root = createRoot(host!);
    show(withPi(false));
  });
  await settle();
  const sentence = () => host!.querySelector('[data-launch-start-in-orca]')!.textContent;
  expect(sentence()).toContain('Claude Code and Codex can start in Orca');
  const before = reads;
  piOn = true;
  act(() => show(withPi(true)));
  await settle();
  expect(reads).toBe(before + 1);
  expect(sentence()).toContain('Claude Code, Pi and Codex can start in Orca');
  // A change elsewhere in the model reads nothing again.
  act(() => show({ ...withPi(true), notes_offered: false }));
  await settle();
  expect(reads).toBe(before + 1);
});

test.skipIf(!hasDom)('"Start new agents in", Rex chosen and not here: the reason the read gives (a shared server is running, so never "isn\'t running"), kept across a save', async () => {
  const base: InboxLaunchSettings = { enabled: true, full_permissions: false, rex_agents: ['claude-code', 'pi'], start_in: 'rex', rex_here: false, rex_headless: true };
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
  const awayText = (el: HTMLElement) => el.querySelector('[data-launch-rex-away]')?.textContent ?? null;
  for (const [read, words] of [
    [{ ...base, rex_shared: true }, INBOX_REX_SHARED_AGAIN],
    [base, INBOX_REX_SERVER_AWAY_SETTINGS],
  ] as const) {
    const state: InboxLaunchSettings = read;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      // A save's answer never asks Rex: no `rex_here`, no `rex_shared`.
      if ((init?.method ?? 'GET') === 'POST') {
        const { rex_here: _here, rex_shared: _shared, ...saved } = state;
        return new Response(JSON.stringify({ launch: { ...saved, ...JSON.parse(String(init!.body)) } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ launch: state }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    const el = mount(model(), read);
    await settle();
    expect(awayText(el)).toBe(words);
    // A save (the full-permissions switch): its answer never says, so the read's reason stays.
    await act(async () => (el.querySelector('[data-launch-full-row] [role="switch"]') as HTMLButtonElement).click());
    await settle();
    expect(el.querySelector('[data-launch-full-row] [role="switch"]')!.getAttribute('aria-checked')).toBe('true');
    expect(awayText(el)).toBe(words);
    act(() => root?.unmount());
    host?.remove();
  }
});

test.skipIf(!hasDom)('"Start new agents in" goes by its own read: the window\'s settings model never says whether Rex is here (it never asks Rex)', async () => {
  const fromModel: InboxLaunchSettings = { enabled: true, full_permissions: false, rex_agents: ['claude-code', 'pi'], start_in: 'rex' };
  let read: InboxLaunchSettings = { ...fromModel, rex_here: true };
  globalThis.fetch = (async () => new Response(JSON.stringify({ launch: read }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
  // Rex chosen: before the read lands, no "Rex isn't open" (nothing says so yet); after, still none, as Rex is here.
  let el = mount(model(), fromModel);
  expect(el.querySelector('[data-launch-start-in-row]')).not.toBeNull();
  expect(el.querySelector('[data-launch-rex-away]')).toBeNull();
  await settle();
  expect(el.querySelector('[data-launch-rex-away]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();
  // The default choice, Rex here: the row comes with the read.
  read = { ...fromModel, start_in: 'inbox', rex_here: true };
  el = mount(model(), { ...fromModel, start_in: 'inbox' });
  expect(el.querySelector('[data-launch-start-in-row]')).toBeNull();
  await settle();
  expect(el.querySelector('[data-launch-start-in-row]')).not.toBeNull();
});

test.skipIf(!hasDom)('an older Windows Inbox did not offer launch: no switch or launch rows while off', () => {
  const el = mount(model(), { enabled: false, full_permissions: false, unsupported: true });
  expect(el.querySelector('[data-launch-enabled-row]')).toBeNull();
  expect(el.querySelector('[data-launch-full-row]')).toBeNull();
});

test.skipIf(!hasDom)('an older Windows Inbox with the experimental config opt-in still has its full permissions switch', () => {
  const el = mount(model(), { enabled: true, full_permissions: false, unsupported: true });
  expect(el.querySelector('[data-launch-enabled-row]')).toBeNull();
  const full = el.querySelector('[data-launch-full-row]');
  expect(full).not.toBeNull();
  expect(full!.querySelector('[role="switch"]')).not.toBeNull();
});

test.skipIf(!hasDom)('Windows offers the existing switch, naming only the agents this Inbox can start', () => {
  const el = mount(model(), { enabled: true, full_permissions: false, own_mode: true, supported_agents: ['claude-code', 'pi', 'codex'], scratch_dir_shown: '~/scratch' });
  const toggle = el.querySelector('[data-launch-enabled-row]');
  expect(toggle?.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true');
  expect(toggle?.textContent).toContain('Pi');
  expect(toggle?.textContent).toContain('Codex');
  expect(toggle?.textContent).toContain('Claude Code');
  expect(toggle?.textContent).not.toContain('OpenCode');
  expect(el.querySelector('[data-launch-claude-mode="own"]')).not.toBeNull();
});

test.skipIf(!hasDom)('the full permissions value says what starts without asking: every agent, none, or only Claude Code while it follows its own bypass setup', () => {
  const valueOf = (launch: InboxLaunchSettings) => {
    const el = mount(model(), launch);
    const row = rows(el.querySelector('[data-launch-full-row]')!.parentElement!).find((r) => r.k === 'Start new sessions with full permissions')!;
    act(() => root?.unmount());
    host?.remove();
    return [row.v, row.sw];
  };
  expect(valueOf({ enabled: true, full_permissions: true })).toEqual(['Full permissions', 'true']);
  expect(valueOf({ enabled: true, full_permissions: false })).toEqual(['Asks first', 'false']);
  expect(valueOf({ enabled: true, full_permissions: true, follows: 'shell' })).toEqual(['Claude Code only', 'true']);
  expect(valueOf({ enabled: true, full_permissions: true, follows: 'claude' })).toEqual(['Claude Code only', 'true']);
});

test.skipIf(!hasDom)('connected under another QWEN_HOME: shown off, where it is, and turning it on asks to move it here', async () => {
  const qwen = mcp('qwen', 'Qwen Code', '~/.qwen/settings.json', {
    reach: { kind: 'mcp', on: false, state: 'elsewhere', path: '~/.qwen/settings.json', locked: false, reason: null },
  });
  const el = mount(model({ agents: [qwen] }));
  const reach = rows(group(el, 'qwen'))[0]!;
  expect(reach.sw).toBe('false');
  expect(reach.v).toBe('Connected in ~/.qwen/settings.json. Turn on to move it here.');
  expect(group(el, 'qwen').textContent).toContain('Connected in another folder');
  const sent: unknown[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ ...model({ agents: [qwen] }), error: null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const button = group(el, 'qwen').querySelector('[role="switch"]') as HTMLButtonElement;
  await act(async () => {
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(sent).toEqual([{ agent: 'qwen', reach: true }]);
});

test.skipIf(!hasDom)('PLANNOTATOR_INBOX_TOOL locks the tool and reminder switches and says why', () => {
  const locked = model({ tool_env: false });
  locked.agents[0] = tool('claude-code', 'Claude Code', {
    reach: { kind: 'tool', on: false, state: 'off', path: null, locked: true, reason: null },
    reminder: { on: false, locked: true, needs_tool: true },
  });
  const el = mount(locked);
  expect(el.querySelector('[role="note"]')?.textContent).toContain('PLANNOTATOR_INBOX_TOOL=0 is set in this Inbox\'s environment');
  const switches = group(el, 'claude-code').querySelectorAll('[role="switch"]');
  expect([...switches].map((s) => (s as HTMLButtonElement).disabled)).toEqual([true, true]);
  expect(rows(group(el, 'claude-code'))[1]!.v).toBe('Needs the tool');
});

test.skipIf(!hasDom)('the agents not found fold behind the harness picker, editors included', () => {
  const el = mount(model());
  const more = [...el.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Not found on this computer'))!;
  expect(more.textContent).toBe('Not found on this computer1 agent · connect one yourself');
  expect(more.getAttribute('aria-expanded')).toBe('false');
  act(() => more.click());
  expect([...el.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toContain('VS Code');
});

test.skipIf(!hasDom)('Claude Code, Pi and OpenCode keep their Inbox tool switch when not found here; a found Pi without the extension shows it too', () => {
  const base = model();
  const notFound: InboxAgentRow = {
    ...tool('opencode', 'OpenCode'),
    detected: false,
    reach: { kind: 'manual', on: false, state: 'manual', path: null, locked: false, reason: null },
    tool: { on: false, locked: false },
    reminder: { on: false, locked: false, needs_tool: true },
  };
  const piCli: InboxAgentRow = { ...mcp('pi', 'Pi', '~/.pi/agent/mcp.json'), tool: { on: false, locked: false }, reminder: { on: false, locked: false, needs_tool: true } };
  const el = mount({ ...base, agents: [base.agents[1]!, piCli, notFound] });
  expect(group(el, 'opencode').querySelector('.ib-agstate')?.textContent).toBe('Not found on this computer');
  expect(group(el, 'opencode').querySelector('[aria-label="The Inbox tool: OpenCode"]')).not.toBeNull();
  expect(group(el, 'pi').querySelector('[aria-label="The Inbox tool: Pi"]')).not.toBeNull();
  expect(group(el, 'pi').querySelector('[aria-label="Reaches the Inbox: Pi"]')).not.toBeNull();
});

test.skipIf(!hasDom)('a second click while a change to that agent saves is ignored', async () => {
  const el = mount(model());
  let calls = 0;
  let release: () => void = () => {};
  globalThis.fetch = (async () => {
    calls += 1;
    await new Promise<void>((resolve) => (release = resolve));
    return new Response(JSON.stringify({ ...model(), error: null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
  const sw = group(el, 'codex').querySelector('[role="switch"]') as HTMLButtonElement;
  act(() => sw.click());
  expect(sw.getAttribute('aria-busy')).toBe('true');
  act(() => sw.click());
  expect(calls).toBe(1);
  await act(async () => {
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(sw.getAttribute('aria-busy')).toBeNull();
});

test.skipIf(!hasDom)('OpenCode with no AGENTS.md says "no file yet", never "would create"; PLANNOTATOR_INBOX_NOTES=0 says notes are off', () => {
  const el = mount(model({ notes_env_off: true }));
  expect(rows(group(el, 'opencode'))[3]!.v).toBe('~/.config/opencode/AGENTS.md · no file yetShow');
  expect([...el.querySelectorAll('[role="note"]')].map((n) => n.textContent).join(' ')).toContain('PLANNOTATOR_INBOX_NOTES=0 is set');
});

test.skipIf(!hasDom)('Claude Code\'s mod off: "Reaches the Inbox" says why in place of a switch that would do nothing; the reminder needs the tool', () => {
  const reason = "Plannotator's Claude Code mod is off (PLANNOTATOR_CLAUDE_MOD or claudeCodeMod), so Claude Code has no Inbox tool";
  const base = model();
  base.agents[0] = tool('claude-code', 'Claude Code', {
    reach: { kind: 'tool', on: false, state: 'off', path: null, locked: false, reason },
    tool: { on: false, locked: false, mod_off: true },
    reminder: { on: false, locked: false, needs_tool: true },
  });
  const el = mount(base);
  const [reach, reminder] = rows(group(el, 'claude-code'));
  expect(reach).toEqual({ k: 'Reaches the Inbox', v: 'the plannotator_inbox tool', sw: null, sub: reason });
  expect(reminder!.v).toBe('Needs the tool');
  expect((group(el, 'claude-code').querySelectorAll('[role="switch"]')[0] as HTMLButtonElement).disabled).toBe(true);
});

test.skipIf(!hasDom)('Claude Code connected yourself through MCP: shown, never switched (Plannotator does not own that entry)', () => {
  const base = model();
  base.agents[0] = mcp('claude-code', 'Claude Code', '~/.claude.json');
  const el = mount(base);
  expect(rows(group(el, 'claude-code'))[0]).toEqual({ k: 'Reaches the Inbox', v: 'plannotator-inbox in ~/.claude.json', sw: null, sub: null });
});

test.skipIf(!hasDom)('Your replies: a new turn through Plannotator\'s own tool, seen when it checks for an MCP agent or OpenCode 1, nothing for an agent that does not reach the Inbox', () => {
  const el = mount(
    model({
      agents: [
        tool('claude-code', 'Claude Code'),
        mcp('codex', 'Codex', '~/.codex/config.toml'),
        tool('opencode', 'OpenCode', { plugin: { installed: true, generation: '1' } }),
        tool('pi', 'Pi', { reach: { kind: 'tool', on: false, state: 'off', path: null, locked: false, reason: null } }),
        mcp('cursor', 'Cursor', '~/.cursor/mcp.json', { reach: { kind: 'mcp', on: false, state: 'removed', path: '~/.cursor/mcp.json', locked: false, reason: null } }),
      ],
    }),
  );
  const replies = (id: string) => group(el, id).querySelector('[data-agent-replies]');
  expect(replies('claude-code')?.getAttribute('data-agent-replies')).toBe('wake');
  expect(replies('codex')?.getAttribute('data-agent-replies')).toBe('check');
  expect(replies('opencode')?.querySelector('.ib-agv')?.textContent).toBe("seen when it checks the Inbox; OpenCode 1 can't be woken");
  expect(replies('pi')).toBeNull();
  expect(replies('cursor')).toBeNull();
});

test.skipIf(!hasDom)('Your replies: Claude Code and Pi arrive as a new turn on every platform, Windows included; an MCP agent reads them when it checks', () => {
  expect(repliesOf(tool('claude-code', 'Claude Code'))).toEqual({ text: 'arrive as a new turn', wakes: true });
  expect(repliesOf(tool('pi', 'Pi'))?.wakes).toBe(true);
  expect(repliesOf(mcp('codex', 'Codex', '~/.codex/config.toml'))?.wakes).toBe(false);
});

test.skipIf(!hasDom)('each switch left off says what that means for the agent, one line under it, only while it is off', async () => {
  const off = { kind: 'tool', on: false, state: 'off', path: null, locked: false, reason: null } as const;
  const allOff = model({
    agents: [
      tool('claude-code', 'Claude Code', { reach: off, reminder: { on: false, locked: false, needs_tool: false }, note: note('claude-code', { path: '~/.claude/rules/plannotator-inbox.md', create: true }) }),
      mcp('codex', 'Codex', '~/.codex/config.toml', { reach: { ...off, kind: 'mcp', path: '~/.codex/config.toml' }, note: note('codex', { path: '~/.codex/AGENTS.md' }) }),
      tool('pi', 'Pi', { reminder: { on: false, locked: false, needs_tool: false } }),
    ],
  });
  const el = mount(allOff);
  expect(offLines(group(el, 'claude-code'))).toEqual({
    'Reaches the Inbox': offWords.reach('Claude Code'),
    'Reminder at session start': offWords.reminder('Claude Code'),
    'Note in its instructions': offWords.note('Claude Code'),
  });
  expect(offWords.reach('Claude Code')).toBe("Off: Claude Code can't send you messages or read your replies here.");
  expect(offLines(group(el, 'codex'))).toEqual({ 'Reaches the Inbox': offWords.reach('Codex'), 'Note in its instructions': offWords.note('Codex') });
  // Pi's tool is on: only its reminder says it is off. The off line is the quiet info line, never the warning tone.
  expect(offLines(group(el, 'pi'))).toEqual({ 'Reaches the Inbox': null, 'Your replies': null, 'Reminder at session start': offWords.reminder('Pi') });
  expect(group(el, 'pi').querySelector('[data-agent-off]')?.classList.contains('ib-agwarn')).toBe(false);

  // Turned back on, every line goes.
  const on = model();
  globalThis.fetch = (async () => new Response(JSON.stringify({ ...on, error: null }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;
  await act(async () => {
    (group(el, 'codex').querySelector('[role="switch"]') as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(offLines(group(el, 'claude-code'))['Reaches the Inbox']).toBeNull();
  expect(offLines(group(el, 'claude-code'))['Reminder at session start']).toBeNull();
  expect(offLines(group(el, 'codex'))).toEqual({ 'Reaches the Inbox': null, 'Your replies': null, 'Note in its instructions': null });
});

test.skipIf(!hasDom)('an off line shows only under an agent found on this computer: none under one not found, none while a run is still connecting', () => {
  const toolOff = { tool: { on: false, locked: false }, reminder: { on: false, locked: false, needs_tool: false } };
  const manual = { kind: 'manual', on: false, state: 'manual', path: null, locked: false, reason: null } as const;
  const agents: InboxAgentRow[] = [
    // Found, every switch off: each says so.
    { ...tool('pi', 'Pi', { reach: manual, note: note('pi', { path: '~/.pi/agent/AGENTS.md' }) }), ...toolOff },
    // The same switches off under agents this computer does not have: nothing.
    { ...tool('opencode', 'OpenCode', { reach: manual, note: note('opencode', { path: '~/.config/opencode/AGENTS.md' }) }), ...toolOff, detected: false },
    { ...tool('cline', 'Cline', { reach: { kind: 'tool', on: false, state: 'off', path: null, locked: false, reason: null }, reminder: null }), tool: { on: false, locked: false }, detected: false },
    // Found with its switches on: nothing.
    tool('claude-code', 'Claude Code'),
  ];
  let el = mount(model({ agents }));
  expect(offLines(group(el, 'pi'))).toEqual({
    'Reaches the Inbox': null,
    'The Inbox tool': offWords.reach('Pi'),
    'Reminder at session start': offWords.reminder('Pi'),
    'Note in its instructions': offWords.note('Pi'),
  });
  for (const id of ['opencode', 'cline']) {
    expect(group(el, id).querySelector('.ib-agstate')?.textContent).toBe('Not found on this computer');
    expect(group(el, id).querySelector('[role="switch"][aria-checked="false"]')).not.toBeNull();
    expect(group(el, id).querySelector('[data-agent-off]')).toBeNull();
  }
  expect(group(el, 'claude-code').querySelector('[data-agent-off]')).toBeNull();
  // The folded "Not found on this computer" group, opened, has none either.
  act(() => (el.querySelector('.ib-amore') as HTMLButtonElement).click());
  expect(el.querySelector('#ib-aundet')).not.toBeNull();
  expect(el.querySelectorAll('[data-agent-off]').length).toBe(3);
  expect(el.querySelector('#ib-aundet [data-agent-off]')).toBeNull();

  // While a run is still connecting the agents the switches may still turn on: no line yet, so none comes and goes.
  act(() => root?.unmount());
  host?.remove();
  el = mount(model({ agents, connecting: true }));
  expect(el.querySelector('[data-agent-off]')).toBeNull();
});

test.skipIf(!hasDom)('no off line where there is no switch to turn on: a reminder that needs the tool, a note to copy or with no file, Claude Code\'s mod off, another QWEN_HOME', () => {
  const reason = "Plannotator's Claude Code mod is off (PLANNOTATOR_CLAUDE_MOD or claudeCodeMod), so Claude Code has no Inbox tool";
  const base = model();
  const el = mount({
    ...base,
    agents: [
      tool('claude-code', 'Claude Code', {
        reach: { kind: 'tool', on: false, state: 'off', path: null, locked: false, reason },
        tool: { on: false, locked: false, mod_off: true },
        reminder: { on: false, locked: false, needs_tool: true },
      }),
      base.agents[3]!,
      base.agents[4]!,
      mcp('qwen', 'Qwen Code', '~/.qwen/settings.json', { reach: { kind: 'mcp', on: false, state: 'elsewhere', path: '/elsewhere/settings.json', locked: false, reason: null } }),
    ],
  });
  for (const id of ['claude-code', 'opencode', 'qwen']) expect(group(el, id).querySelector('[data-agent-off]')).toBeNull();
  // Cursor's reach was removed outside Plannotator (switch shown, off): that one says so; its hand-copied note does not.
  expect(offLines(group(el, 'cursor'))).toEqual({ 'Reaches the Inbox': offWords.reach('Cursor'), 'Note in its instructions': null });
});

test.skipIf(!hasDom)('the Inbox tool off says what it means; beside a connected MCP server it says the agent still reaches you that way', () => {
  const manual: InboxAgentRow = {
    ...tool('opencode', 'OpenCode'),
    reach: { kind: 'manual', on: false, state: 'manual', path: null, locked: false, reason: null },
    tool: { on: false, locked: false },
    reminder: { on: false, locked: false, needs_tool: true },
  };
  const piMcp: InboxAgentRow = { ...mcp('pi', 'Pi', '~/.pi/agent/mcp.json'), tool: { on: false, locked: false }, reminder: { on: false, locked: false, needs_tool: true } };
  const piBoth: InboxAgentRow = { ...piMcp, tool: { on: true, locked: false }, reminder: { on: true, locked: false, needs_tool: false } };
  let el = mount({ ...model(), agents: [manual, piMcp] });
  expect(offLines(group(el, 'opencode'))['The Inbox tool']).toBe(offWords.reach('OpenCode'));
  expect(offLines(group(el, 'opencode'))['Reminder at session start']).toBeNull();
  expect(offLines(group(el, 'pi'))['The Inbox tool']).toBe(offWords.toolBesideMcp('Pi'));
  act(() => root?.unmount());
  host?.remove();
  el = mount({ ...model(), agents: [piBoth] });
  expect(group(el, 'pi').querySelector('[data-agent-off]')).toBeNull();
});

/** The window's last usage read heard these answers (usageReads.ts); later asks are recorded in `asked`. */
async function heard(answers: { account?: unknown; usage?: unknown }, asked: string[]) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const body = String(input).endsWith('/opencode/usage') ? { usage: answers.usage ?? { state: 'missing' } } : { state: 'accounts', accounts: [{ number: 1, name: 'Main', account: answers.account ?? { state: 'missing' } }] };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  await readUsage();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
}

test.skipIf(!hasDom)("Codex's group shows the window's last read, never one of its own: the plan and the limits used, or the command that signs in", async () => {
  const asked: string[] = [];
  let el = mount(model());
  // Before any read: no row.
  expect(el.querySelector('[data-codex-account]')).toBeNull();
  await act(async () => heard({ account: { state: 'signed_in', kind: 'chatgpt', plan: 'ChatGPT Plus', limits: [{ used_percent: 21, window_mins: 300, resets_at: null }, { used_percent: 40, window_mins: 10080, resets_at: null }] } }, asked));
  expect(rows(group(el, 'codex')).at(-1)).toEqual({ k: 'Account', v: 'ChatGPT Plus', sw: null, sub: '5h 21% used · week 40% used' });
  // Only Codex's group has it.
  expect(el.querySelectorAll('[data-codex-account]')).toHaveLength(1);
  act(() => root!.unmount());
  host!.remove();

  await heard({ account: { state: 'signed_out' } }, asked);
  el = mount(model());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(rows(group(el, 'codex')).at(-1)).toEqual({ k: 'Account', v: 'Not signed in', sw: null, sub: 'Run codex login in Terminal to sign in.' });
  expect(group(el, 'codex').querySelector('[data-codex-account] code')?.textContent).toBe('codex login');
  expect(asked.filter((url) => url.includes('/accounts/codex') || url.includes('/opencode/usage'))).toEqual([]);
});

test.skipIf(!hasDom)("OpenCode's group shows the window's last read, never one of its own: OpenCode Go's windows used; no row without a Console login", async () => {
  const asked: string[] = [];
  const read_at = '2026-11-09T10:00:00.000Z';
  await heard({ usage: { state: 'signed_in', go: true, budgets: [], read_at, limits: [{ window: '5h', used_percent: 8, limited: false, resets_at: null }, { window: 'week', used_percent: 30, limited: false, resets_at: null }, { window: 'month', used_percent: 41, limited: false, resets_at: null }] } }, asked);
  const el = mount(model());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(rows(group(el, 'opencode')).at(-1)).toEqual({ k: 'Usage', v: 'OpenCode Go', sw: null, sub: '5h 8% used · week 30% used · month 41% used' });
  // Only OpenCode's group has it.
  expect(el.querySelectorAll('[data-opencode-usage]')).toHaveLength(1);
  await act(async () => heard({ usage: { state: 'signed_out' } }, asked));
  expect(el.querySelector('[data-opencode-usage]')).toBeNull();
  expect(asked.filter((url) => url.includes('/accounts/codex') || url.includes('/opencode/usage'))).toEqual([]);
});

test.skipIf(!hasDom)('Pi and Oh My Pi share one switch: both rows say so when both are shown, neither when Pi is alone; a pinned OMP says why it is off', () => {
  const words = 'Oh My Pi and Pi share this switch.';
  const pinned = "Plannotator's extension is pinned to 0.28.60 in Oh My Pi, a version with its Inbox tool off there by default. omp plugin install @plannotator/pi-extension moves it to the newest.";
  const both = mount(
    model({
      agents: [
        tool('pi', 'Pi'),
        tool('oh-my-pi', 'Oh My Pi', { reach: { kind: 'tool', on: false, state: 'off', path: null, locked: false, reason: pinned } }),
      ],
    }),
  );
  expect(rows(group(both, 'pi'))[0]!.sub).toContain(words);
  expect(rows(group(both, 'oh-my-pi'))[0]!.sub).toBe(`${pinned} ${words}`);
  act(() => root?.unmount());
  host?.remove();
  const alone = mount(model({ agents: [tool('pi', 'Pi')] }));
  expect(alone.textContent).not.toContain(words);
});

test.skipIf(!hasDom)('a local build of the extension in Oh My Pi is said on its row, on or off', () => {
  const words = 'A local build is installed in Oh My Pi, left as is.';
  const el = mount(model({ agents: [tool('oh-my-pi', 'Oh My Pi', { reach: { kind: 'tool', on: true, state: 'connected', path: null, locked: false, reason: words } })] }));
  expect(rows(group(el, 'oh-my-pi'))[0]!.sub).toBe(words);
});
