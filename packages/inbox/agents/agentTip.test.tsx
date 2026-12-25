/**
 * An agent's icon opens its tooltip by itself, so nothing at the icon's place says whether something else opens there
 * too. What would regress: two tooltips at once, over an icon inside a control that has its own; a tooltip on an icon
 * that stands for a kind of agent; "Idle" said of an agent whose host reports no turns, or of one the list has not
 * read since it moved.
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
const { AgentTipScope } = (hasDom ? await import('./AgentTip') : {}) as typeof import('./AgentTip');
const { inboxAgentsWatched, setInboxAgentsRead } = await import('../agentsList');
const { machinesModel } = await import('../machines');

let root: Root | null = null;

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  act(() => setInboxAgentsRead({ agents: null } as never));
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
