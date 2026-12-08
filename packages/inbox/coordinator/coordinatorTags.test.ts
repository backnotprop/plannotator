/**
 * `@` in a coordinator's chat (coordinatorTags.ts): the kinds of agent it can start are offered beside the live
 * sessions, once each, with ids that are never a session's, so a kind can never be sent as a recipient; each in its own
 * agent's group (no group heading twice), and the coordinator's own session left out of its chat's list.
 */
import { describe, expect, test } from 'bun:test';
import { COORDINATOR_START_AGENTS } from '../../shared/inbox/coordinator-fields';
import { TAG_READERS_GROUP, type TagOption } from '../tags';
import { coordinatorTagList, KIND_TAG_PREFIX, withAgentKinds } from './coordinatorTags';

const live: TagOption = { id: 'ses_codex_1', host: 'codex', label: 'Codex', agent: 'Codex', detail: 'ledger · idle', group: 'Codex', owner: false, wakes: true, taggable: true, project: 'ledger' };

const session = (id: string, group: string, extra: Partial<TagOption> = {}): TagOption => ({ ...live, id, label: group, agent: group, group, ...extra });

describe('withAgentKinds', () => {
  test('adds each kind once with a kind id, never waking or owning', () => {
    const rows = withAgentKinds([live], [{ agent: 'codex', name: 'Codex' }, { agent: 'claude-code', name: 'Claude Code' }, { agent: 'codex', name: 'Codex' }]);
    expect(rows[0]).toBe(live);
    expect(rows.slice(1).map((r) => [r.id, r.label, r.group])).toEqual([
      [`${KIND_TAG_PREFIX}codex`, 'Codex', 'Codex'],
      [`${KIND_TAG_PREFIX}claude-code`, 'Claude Code', 'Claude Code'],
    ]);
    expect(rows.slice(1).every((r) => !r.wakes && !r.owner && r.id.startsWith(KIND_TAG_PREFIX))).toBe(true);
  });

  test('each kind is the last row of its own agent group, so no group shows twice; one with no session gets its own before the readers', () => {
    const options = [session('ses_cc_1', 'Claude Code'), session('ses_cc_2', 'Claude Code'), session('ses_pi', 'Pi'), session('ses_codex', 'Codex'), session('ses_mcp', TAG_READERS_GROUP)];
    const kinds = [{ agent: 'claude-code', name: 'Claude Code' }, { agent: 'codex', name: 'Codex' }, { agent: 'pi', name: 'Pi' }, { agent: 'opencode', name: 'OpenCode' }];
    const rows = withAgentKinds(options, kinds);
    expect(rows.map((r) => r.id)).toEqual(['ses_cc_1', 'ses_cc_2', `${KIND_TAG_PREFIX}claude-code`, 'ses_pi', `${KIND_TAG_PREFIX}pi`, 'ses_codex', `${KIND_TAG_PREFIX}codex`, `${KIND_TAG_PREFIX}opencode`, 'ses_mcp']);
    // Each group's rows sit together: a group heading is drawn once.
    const runs = rows.map((r) => r.group).filter((g, i, all) => g !== all[i - 1]);
    expect(new Set(runs).size).toBe(runs.length);
  });

  test("in a coordinator's chat its own session (the thread's owner) is not offered", () => {
    const rows = coordinatorTagList([session('ses_coordinator', 'Claude Code', { owner: true }), session('ses_cc_2', 'Claude Code')], [{ agent: 'claude-code', name: 'Claude Code' }]);
    expect(rows.map((r) => r.id)).toEqual(['ses_cc_2', `${KIND_TAG_PREFIX}claude-code`]);
  });

  test("a coordinator's chat offers only the kinds its start accepts (the server's own list), Mistral Vibe included", () => {
    const kinds = [{ agent: 'mistral-vibe', name: 'Mistral Vibe' }, { agent: 'someday-agent', name: 'Someday' }];
    expect(coordinatorTagList([], kinds).map((r) => r.id)).toEqual([`${KIND_TAG_PREFIX}mistral-vibe`]);
    expect(coordinatorTagList([], COORDINATOR_START_AGENTS.map((agent) => ({ agent, name: agent }))).map((r) => r.id.slice(KIND_TAG_PREFIX.length))).toEqual([...COORDINATOR_START_AGENTS]);
  });

  test("Antigravity is offered exactly when New message offers it (its testing switch), as the server's start takes it", () => {
    const six = COORDINATOR_START_AGENTS.map((agent) => ({ agent, name: agent }));
    // Switch off: New message's kinds have no Antigravity, so neither has the chat's `@`.
    expect(coordinatorTagList([], six).map((r) => r.id.slice(KIND_TAG_PREFIX.length))).toEqual([...COORDINATOR_START_AGENTS]);
    // Switch on: New message offers it, so the chat's `@` does too.
    const on = [...six, { agent: 'antigravity', name: 'Antigravity' }];
    expect(coordinatorTagList([], on).map((r) => r.id.slice(KIND_TAG_PREFIX.length))).toEqual([...COORDINATOR_START_AGENTS, 'antigravity']);
  });

  test('no kinds (launch off, or not read yet): the live sessions as they are', () => {
    expect(withAgentKinds([live], [])).toEqual([live]);
  });
});
