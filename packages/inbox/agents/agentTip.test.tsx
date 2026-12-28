/**
 * An agent's icon opens its tooltip by itself, so nothing at the icon's place says whether something else opens there
 * too. What would regress: two tooltips at once, over an icon inside a control that has its own; a tooltip on an icon
 * that stands for a kind of agent; "Idle" said of an agent whose host reports no turns, or of one the list has not
 * read since it moved; or what an agent did last, said once it no longer works.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import type { Root } from 'react-dom/client';
import type { InboxAgent } from '@plannotator/core/inbox-types';
import { hover, openTooltips, settle, tooltipOf, unhover } from '../testing/tooltip';

const hasDom = typeof document !== 'undefined';
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { HostMark } = (hasDom ? await import('../icons') : {}) as typeof import('../icons');
const { Tip } = (hasDom ? await import('../components/Tip') : {}) as typeof import('../components/Tip');
const { ListRows } = (hasDom ? await import('../components/rowParts') : {}) as typeof import('../components/rowParts');
const { AgentTipScope, RowAgentsTip } = (hasDom ? await import('./AgentTip') : {}) as typeof import('./AgentTip');
const { inboxAgentsWatched, setInboxAgentsRead } = await import('../agentsList');
const { machinesModel } = await import('../machines');
const { runSteps } = await import('../data/runSteps');

let root: Root | null = null;

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  act(() => setInboxAgentsRead({ agents: null } as never));
  act(() => runSteps.clear());
  document.body.innerHTML = '';
});

const agent = (id: string, more: Partial<InboxAgent> = {}): InboxAgent => ({ id, session: id, host: 'claude-code', label: 'Fix login redirect', project: { id: 'p', name: 'billing-svc' }, state: 'idle', waiting: 0, live: true, started_at: null, last_seen_at: null, ...more });
const listed = (...agents: InboxAgent[]) => act(() => setInboxAgentsRead({ agents: [{ agents, total: agents.length, ended_today: 0 }] } as never));

function draw(children: ReactNode): HTMLElement {
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<AgentTipScope machines={machinesModel(null)}>{children}</AgentTipScope>));
  return host;
}

const hit = (el: Element) => el.querySelector('.ib-mk-hit');

test.skipIf(!hasDom)('one thing opens over an agent\'s icon: its own tooltip where nothing else does, the control\'s where one is; a kind of agent has none', async () => {
  listed(agent('ses_a', { model: 'claude-opus-5-5', effort: 'high', runs_in: { in: 'terminal', app: 'ghostty' } }));
  const el = draw(
    <>
      <span id="alone"><HostMark host="claude-code" agent="ses_a" /></span>
      <Tip content="Open the thread"><button type="button" id="held"><HostMark host="claude-code" agent="ses_a" /></button></Tip>
      <div role="option" id="option" aria-selected="false"><HostMark host="claude-code" agent="ses_a" /></div>
      <Tip content="Fix login redirect"><button type="button" id="to" data-recipient-chip=""><HostMark host="claude-code" agent="ses_a" /></button></Tip>
      <span id="kind"><HostMark host="claude-code" /></span>
    </>,
  );
  const alone = el.querySelector('#alone')!;
  expect(await tooltipOf(hit(alone)!)).toBe('Fix login redirectClaude Code · Opus 5.5 · highbilling-svcIn a terminal (Ghostty)Idle');
  expect(openTooltips()).toHaveLength(1);
  unhover(hit(alone)!);
  await settle();

  // As the pointer enters both: the control, then the icon in it.
  const held = el.querySelector('#held')!;
  hover(held);
  hover(hit(held)!);
  await settle();
  expect(openTooltips()).toEqual(['Open the thread']);
  unhover(hit(held)!);
  unhover(held);
  await settle();

  // The reply's "to" chip: its own tooltip says less than the agent's, and gives way to it.
  const to = el.querySelector('#to')!;
  hover(to);
  hover(hit(to)!);
  await settle(0);
  // The pointer goes on moving over the icon.
  hover(hit(to)!);
  await settle();
  expect(openTooltips()).toEqual(['Fix login redirectClaude Code · Opus 5.5 · highbilling-svcIn a terminal (Ghostty)Idle']);
  unhover(hit(to)!);
  unhover(to);
  await settle();

  expect(await tooltipOf(hit(el.querySelector('#option')!)!)).toBeNull();
  expect(hit(el.querySelector('#kind')!)).toBeNull();
});

test.skipIf(!hasDom)('what an agent is doing is said only when known: not for a host that reports no turns, and not from a list the agents moved past, until it is read', async () => {
  const codex = agent('ses_c', { host: 'codex', label: 'Docs pass', turns_unknown: true });
  listed(agent('ses_a'), codex);
  // As a list draws its icons: one drawn elsewhere hears the agents itself, and the window reads them as they move.
  const el = draw(<ListRows><span id="a"><HostMark host="claude-code" agent="ses_a" /></span><span id="c"><HostMark host="codex" agent="ses_c" /></span></ListRows>);
  const over = async (id: string) => {
    const said = await tooltipOf(hit(el.querySelector(id)!)!);
    return said;
  };
  expect(await over('#c')).toBe('Docs passCodexbilling-svc');
  unhover(hit(el.querySelector('#c')!)!);
  await settle();
  let reads = 0;
  act(() => void inboxAgentsWatched(true, () => reads++));
  expect(await over('#a')).toBe('Fix login redirectClaude Codebilling-svc');
  expect(reads).toBe(1);
  listed(agent('ses_a', { state: 'working' }), codex);
  await settle(50);
  expect(openTooltips()).toEqual(['Fix login redirectClaude Codebilling-svcWorking']);
});

test.skipIf(!hasDom)('what a working agent does is said from the steps the window holds, whoever started it, and goes the moment it no longer works', async () => {
  const mine = agent('ses_a', { state: 'working', launch: { id: 'lch_a', thread_id: 'msg_a' } });
  const outside = agent('ses_b', { state: 'working', label: 'Docs pass' });
  listed(mine, outside);
  const step = (label: string) => [{ n: 1, label, at: 2 }];
  act(() => {
    runSteps.take({ launch_id: 'lch_a', turn_at: 1, count: 1, heard_at: 3, steps: step('Ran cargo fmt') });
    runSteps.take({ launch_id: 'msg_b', session: 'ses_b', turn_at: 1, count: 1, heard_at: 3, steps: step('Searched the web') });
  });
  const el = draw(<><span id="a"><HostMark host="claude-code" agent="ses_a" /></span><span id="b"><HostMark host="claude-code" agent="ses_b" /></span></>);
  const b = hit(el.querySelector('#b')!)!;
  expect(await tooltipOf(b)).toEndWith('Working · Searching the web');
  // Its thread is not on screen, or its turn is over: a last step held is no news.
  act(() => runSteps.take({ launch_id: 'msg_b', session: 'ses_b', turn_at: 1, count: 1, heard_at: 4, ended_at: 4, steps: [] }));
  expect(openTooltips()[0]).toEndWith('billing-svcWorking');
  unhover(b);
  await settle();

  expect(await tooltipOf(hit(el.querySelector('#a')!)!)).toEndWith('Working · Running a command');
  listed({ ...mine, state: 'idle' }, outside);
  await settle(50);
  expect(openTooltips()[0]).toEndWith('Idle');
});

test.skipIf(!hasDom)("a row's panel leads with the agent that wrote last, whatever order they joined in, then the others and the project; which of two is not guessed", async () => {
  listed(agent('ses_a'), agent('ses_b', { label: 'Docs pass' }), agent('ses_c', { host: 'codex', label: 'Codex run' }));
  const three = ['ses_a', 'ses_b', 'ses_c'].map((id) => ({ id, host: id === 'ses_c' ? 'codex' : 'claude-code' }));
  const said = (last: { host: string; session?: string }) => {
    const el = draw(<RowAgentsTip agents={three} last={last} project="harbor" />);
    const card = el.querySelector('[data-agent-tip-card]')!;
    const words = [card.hasAttribute('data-wrote'), ...[...card.querySelectorAll('.ib-agtip-t, .ib-agtip-v')].map((n) => n.textContent)];
    act(() => root!.unmount());
    return words;
  };
  expect(said({ host: 'claude-code', session: 'ses_b' })).toEqual([true, 'Docs pass', 'Fix login redirect', 'Codex run', 'harbor']);
  // No name of its own: its tool, never the project a second time.
  listed(agent('ses_a', { label: undefined, title: null }), agent('ses_b', { label: 'Docs pass' }), agent('ses_c', { host: 'codex', label: 'Codex run' }));
  expect(said({ host: 'claude-code', session: 'ses_a' })).toEqual([true, 'Claude Code', 'Docs pass', 'Codex run', 'harbor']);
  listed(agent('ses_a'), agent('ses_b', { label: 'Docs pass' }), agent('ses_c', { host: 'codex', label: 'Codex run' }));
  // An older Inbox says only the host: the one Codex is known, one of two Claude Codes is not.
  expect(said({ host: 'codex' })).toEqual([true, 'Codex run', 'Fix login redirect', 'Docs pass', 'harbor']);
  expect(said({ host: 'claude-code' })).toEqual([false, 'Fix login redirect', 'Docs pass', 'Codex run', 'harbor']);
});
