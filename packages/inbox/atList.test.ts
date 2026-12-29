/** What each test guards: the agent a person means is on top from the first letters, prose is left alone, and an agent nothing wakes never stands before one that wakes. */
import { describe, expect, test } from 'bun:test';
import type { InboxComposeLaunch } from '@plannotator/core/inbox-types';
import { atList, type AtRow } from './atList';
import { newAgents, startsToSend } from './thread/newAgents';

const row = (id: string, over: Partial<AtRow> = {}): AtRow => ({
  id, host: 'claude-code', label: id, agent: 'Claude Code', detail: '', group: '', owner: false, wakes: true, taggable: true, project: 'ledger', used: 1, ...over,
});
const block = {
  agents: [{ agent: 'codex', name: 'Codex' }, { agent: 'claude-code', name: 'Claude Code', choices: { last: { model: 'opus' } } }],
  projects: [{ id: 'p1', name: 'ledger', root: '/l', exists: true }, { id: 'p2', name: 'spaces', root: '/s', exists: true }],
} as unknown as InboxComposeLaunch;
const starts = (picked: string[] = []) => newAgents(block, { id: 'p1', root: '/l' }, 'claude-code', picked);
const rows = [
  row('Campfire notes', { used: 90 }),
  row('Firefox sign-in', { used: 10 }),
  row('Wild fire drill', { used: 50 }),
  row('Deploy the site', { project: 'spaces', used: 5 }),
  row('Deploy ledger', { used: 80 }),
  row('Fix export', { host: 'codex', agent: 'Codex', used: 3 }),
  row('Antigravity', { host: 'antigravity', agent: 'Antigravity', thread: 'Pricing page words', used: 2 }),
  row('Here', { here: true, used: 1 }),
  ...Array.from({ length: 4 }, (_, i) => row(`mcp${i}`, { label: 'Claude Code', wakes: false })),
  row('mcp-gemini', { label: 'Gemini CLI', agent: 'Gemini CLI', wakes: false }),
];
const find = (query: string, picked: string[] = []) => atList([...rows, ...starts(picked)], query, new Set(picked)).map((o) => o.label);

describe('the @ list', () => {
  test('a name that starts so, then a word of one, then letters inside one; words in any order', () => {
    expect(find('fire')).toEqual(['Firefox sign-in', 'Wild fire drill', 'Campfire notes', 'New Claude Code', 'New Codex']);
    expect(find('spaces deploy')[0]).toBe('Deploy the site');
    expect(find('deploy spaces')[0]).toBe('Deploy the site');
    expect(find('codex')).toEqual(['Fix export', 'New Codex']);
    expect(find('pricing')).toEqual(['Antigravity', 'New Claude Code', 'New Codex']);
  });
  test('nothing typed: this thread first, then the last used, then every kind on the foot, the one last started first', () => {
    const all = find('');
    expect(all.slice(0, 2)).toEqual(['Here', 'Campfire notes']);
    expect(all.slice(-2)).toEqual(['New Claude Code', 'New Codex']);
    const last = newAgents({ ...block, last_agent: 'codex' }, { id: 'p1', root: '/l' }, 'claude-code', []);
    expect(atList([...rows, ...last], '', new Set()).filter((o) => o.inline).map((o) => o.label)).toEqual(['New Codex', 'New Claude Code']);
    expect(all).not.toContain('Gemini CLI');
  });
  test('an agent nothing wakes shows only when no other matches', () => {
    expect(find('gemini')).toEqual(['Gemini CLI']);
    expect(find('claude').filter((label) => label === 'Claude Code')).toEqual([]);
  });
  test('words that find nothing close the list', () => {
    expect(find('fire is out')).toEqual([]);
    expect(find('here at noon')).toEqual([]);
  });
  test('"new" leads with the starts, in this folder or the one named, and offers a second of a kind', () => {
    expect(find('new')).toEqual(['New Claude Code', 'New Codex']);
    expect(find('ne')).toEqual(['New Claude Code', 'New Codex']);
    expect(find('new cod')).toEqual(['New Codex', 'New Claude Code']);
    expect(find('new codex spaces')).toEqual(['New Codex (spaces)']);
    expect(find('new claude', ['new:claude-code:1'])).toEqual(['New Claude Code 2']);
  });
});

test('a picked start is sent with its folder and that computer’s last model; a restored draft still knows it', () => {
  const picked = ['new:codex:1:p2', 'new:claude-code:1'];
  expect(startsToSend(picked, starts(picked))).toEqual([
    { id: 'new:codex:1:p2', label: 'New Codex (spaces)', launch: { agent: 'codex', project_id: 'p2' } },
    { id: 'new:claude-code:1', label: 'New Claude Code', launch: { agent: 'claude-code', project_id: 'p1', model: 'opus' } },
  ]);
});
