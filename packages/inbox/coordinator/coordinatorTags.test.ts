/**
 * `@` in a coordinator's chat (coordinatorTags.ts): the kinds of agent it can start are offered beside the live
 * sessions, once each, with ids that are never a session's, so a kind can never be sent as a recipient.
 */
import { describe, expect, test } from 'bun:test';
import type { TagOption } from '../tags';
import { KIND_TAG_PREFIX, withAgentKinds } from './coordinatorTags';

const live: TagOption = { id: 'ses_codex_1', host: 'codex', label: 'Codex', agent: 'Codex', detail: 'ledger · idle', group: 'Codex', owner: false, wakes: true, taggable: true, project: 'ledger' };

describe('withAgentKinds', () => {
  test('adds each kind once after the live sessions, in its agent group, with a kind id', () => {
    const rows = withAgentKinds([live], [{ agent: 'codex', name: 'Codex' }, { agent: 'claude-code', name: 'Claude Code' }, { agent: 'codex', name: 'Codex' }]);
    expect(rows[0]).toBe(live);
    expect(rows.slice(1).map((r) => [r.id, r.label, r.group])).toEqual([
      [`${KIND_TAG_PREFIX}codex`, 'Codex', 'Codex'],
      [`${KIND_TAG_PREFIX}claude-code`, 'Claude Code', 'Claude Code'],
    ]);
    expect(rows.slice(1).every((r) => !r.wakes && !r.owner && r.id.startsWith(KIND_TAG_PREFIX))).toBe(true);
  });

  test('no kinds (launch off, or not read yet): the live sessions as they are', () => {
    expect(withAgentKinds([live], [])).toEqual([live]);
  });
});
