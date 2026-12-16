/**
 * The window names a session started by hand in Oh My Pi "Oh My Pi" (#3443): it polls as host `pi`, and the Inbox
 * says `runtime: "oh-my-pi"` on its compose session and its agent. What this catches: the Agents sidebar's row, its
 * hover line or the To picker's agent name reading "Pi" for it, or its icon drawing Pi's mark; a plain Pi session, or one from an older Inbox (no
 * `runtime`), named anything but Pi.
 */
import { expect, test } from 'bun:test';
import type { InboxAgent } from '@plannotator/core/inbox-types';
import { agentFacts, agentRowName } from './model';
import { hostLabel } from '../compose/model';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { inboxAgentsNow, setInboxAgents } from '../agentsList';
import { useMarkHost } from './ohMyPiMark';
import { RowAgentTiles, RowAgents } from '../components/RowAgents';
import { ListRows } from '../components/rowParts';
import { OH_MY_PI_MARK_DATA_URI } from '@plannotator/ui/components/icons/ohMyPiMark';

/** Pi's own mark's fill (inbox-thread/hostMarkBrands.test.tsx). */
const PI_FILL = '#F09082';

const agent = (over: Partial<InboxAgent> = {}): InboxAgent => ({ id: 'omp-1', session: 'omp-1', host: 'pi', project: { id: 'prj_harbor', name: 'harbor' }, state: 'idle', waiting: 0, live: true, started_at: null, last_seen_at: null, ...over });

test('the Agents sidebar: an Oh My Pi session is named Oh My Pi on its row and its hover line; Pi and an older Inbox stay Pi', () => {
  const omp = agent({ runtime: 'oh-my-pi' });
  expect(agentRowName(omp, 'thread')).toBe('Oh My Pi');
  expect(agentFacts({ agent: omp, machine: null, name: 'harbor', thread: null }, null).sub).toBe('Oh My Pi · harbor');
  expect(agentRowName(agent(), 'thread')).toBe('Pi');
  expect(agentFacts({ agent: agent(), machine: null, name: 'harbor', thread: null }, null).sub).toBe('Pi · harbor');
});

test("an icon of an Oh My Pi session (host `pi`) draws Oh My Pi's mark, from the agents list; a Pi session and an agent's kind keep their host", () => {
  const was = inboxAgentsNow();
  try {
    setInboxAgents([{ agents: [agent({ id: 'omp-1', session: 'omp-1', runtime: 'oh-my-pi', continues: ['omp-0'] }), agent({ id: 'pi-1', session: 'pi-1' })] }]);
    const markOf = (host: string, id: string | null) => renderToStaticMarkup(createElement(() => createElement('i', null, useMarkHost(host, id))));
    expect(markOf('pi', 'omp-1')).toBe('<i>oh-my-pi</i>');
    expect(markOf('pi', 'omp-0')).toBe('<i>oh-my-pi</i>');
    expect(markOf('pi', 'pi-1')).toBe('<i>pi</i>');
    expect(markOf('pi', null)).toBe('<i>pi</i>');
    expect(markOf('codex', 'omp-1')).toBe('<i>codex</i>');
  } finally {
    setInboxAgents(was);
  }
});

// A list row's tiles get only the row's agent or participants, never the agents list, once the session ended: the
// name "Oh My Pi" its replies are stored under (the author, a participant, or the row's `last_agent`) picks the mark.
test("a list row of an ended Oh My Pi session that replied draws Oh My Pi's mark; a plain Pi row keeps Pi's", () => {
  const was = inboxAgentsNow();
  try {
    setInboxAgents([]);
    const html = (props: Parameters<typeof RowAgents>[0]) =>
      renderToStaticMarkup(createElement('div', null, createElement(RowAgents, { ...props, tip: false }), createElement(RowAgentTiles, { ...props, tip: false })));
    const addressee = { kind: 'agent', host: 'pi', session: 'omp-gone', name: null };
    const omp = [
      // A thread the person started: the addressee has no name; its reply's (`last_agent`) does.
      html({ participants: undefined, agent: addressee, lastAgent: { host: 'pi', name: 'Oh My Pi' } }),
      // A thread the agent started: its author's name.
      html({ participants: undefined, agent: { ...addressee, name: 'Oh My Pi' } }),
      // Two agents: the participant's name.
      html({ participants: [{ host: 'claude-code', session: 'cc-1' }, { host: 'pi', session: 'omp-gone', name: 'Oh My Pi' }], agent: addressee }),
    ];
    for (const row of omp) {
      expect(row.split(`src="${OH_MY_PI_MARK_DATA_URI}"`).length).toBe(3);
      expect(row).not.toContain(PI_FILL);
    }
    const pi = html({ participants: undefined, agent: { ...addressee, session: 'pi-1' } });
    expect(pi).toContain(PI_FILL);
    expect(pi).not.toContain(OH_MY_PI_MARK_DATA_URI);
  } finally {
    setInboxAgents(was);
  }
});

// In a list the icons read the Oh My Pi sessions once for every row (`ListOhMyPiScope`), not one listener per row: a
// live session whose row carries no name (a thread the person started, before its first reply) still draws its mark.
test("a list row of a live Oh My Pi session draws Oh My Pi's mark from the list's own read of the agents list", () => {
  const was = inboxAgentsNow();
  try {
    setInboxAgents([{ agents: [agent({ id: 'omp-1', session: 'omp-1', runtime: 'oh-my-pi' }), agent({ id: 'pi-1', session: 'pi-1' })] }]);
    const listed = (session: string) =>
      renderToStaticMarkup(createElement(ListRows, { children: createElement(RowAgentTiles, { participants: undefined, agent: { kind: 'agent', host: 'pi', session, name: null }, tip: false }) }));
    const omp = listed('omp-1');
    expect(omp).toContain(`src="${OH_MY_PI_MARK_DATA_URI}"`);
    expect(omp).not.toContain(PI_FILL);
    const pi = listed('pi-1');
    expect(pi).toContain(PI_FILL);
    expect(pi).not.toContain(OH_MY_PI_MARK_DATA_URI);
  } finally {
    setInboxAgents(was);
  }
});

test('the To picker: the agent name comes from the host and its runtime', () => {
  expect(hostLabel('pi', 'oh-my-pi')).toBe('Oh My Pi');
  expect(hostLabel('pi')).toBe('Pi');
  expect(hostLabel('claude-code', 'oh-my-pi')).toBe('Claude Code');
});
