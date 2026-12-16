/**
 * Scope filter for Composio Super Threads (inbox-super-composio-scope.ts `matchesScopeValues`).
 *
 * What this catches: a payload that names its scope in more than one form (a Linear team's id AND key, a Jira
 * project's id AND key) matched on the first form only, so a scope picked by key drops every event; and a scope in
 * a location the app's own parser reads (Linear's `data.team`) not seen, so the filter silently lets everything in.
 * An event that names no scope at all is kept (no silent loss).
 */
import { expect, test } from 'bun:test';
import type { InboxSuperComposioTrigger } from '@plannotator/core/inbox-types';
import type { ComposioRawTriggerLog } from './inbox-super-composio';
import { matchesScopeValues } from './inbox-super-composio-scope';

function log(toolkit: string, payload: Record<string, unknown>, connected_account_id: string | null = null): ComposioRawTriggerLog {
  return { id: 'log_1', trigger_slug: `${toolkit.toUpperCase()}_EVENT`, toolkit_slug: toolkit, connected_account_id, timestamp: '2026-12-10T10:00:00Z', payload };
}

function trigger(toolkit: string, scope_values: string[], config?: Record<string, unknown>): InboxSuperComposioTrigger {
  return { kind: 'composio', toolkit, triggers: [`${toolkit.toUpperCase()}_EVENT`], filters: { scope_values }, ...(config ? { config } : {}) };
}

test('Linear: a team picked by key matches a payload that carries the team id first', () => {
  const t = trigger('linear', ['ENG']);
  expect(matchesScopeValues(log('linear', { issue: { team: { id: '9f2c-team-uuid', key: 'ENG', name: 'Engineering' } } }), t)).toBe(true);
  expect(matchesScopeValues(log('linear', { team_id: '9f2c-team-uuid', issue: { team: { id: '9f2c-team-uuid', key: 'ENG' } } }), t)).toBe(true);
  expect(matchesScopeValues(log('linear', { issue: { team: { id: '7a1b-other', key: 'OPS' } } }), t)).toBe(false);
});

test('Linear: the team in a webhook-shaped `data.team` is read, so the filter keeps ENG and drops OPS', () => {
  const t = trigger('linear', ['ENG']);
  expect(matchesScopeValues(log('linear', { action: 'create', data: { identifier: 'ENG-12', team: { id: '9f2c', key: 'ENG' } } }), t)).toBe(true);
  expect(matchesScopeValues(log('linear', { action: 'create', data: { identifier: 'OPS-4', team: { id: '7a1b', key: 'OPS' } } }), t)).toBe(false);
});

test('Linear: a team picked by id still matches', () => {
  expect(matchesScopeValues(log('linear', { issue: { team: { id: '9f2c', key: 'ENG' } } }), trigger('linear', ['9f2c']))).toBe(true);
});

test('Jira: a project picked by key matches a payload with a top-level project id', () => {
  const t = trigger('jira', ['HAR']);
  expect(matchesScopeValues(log('jira', { project_id: '10001', issue: { fields: { project: { id: '10001', key: 'HAR', name: 'Harbor' } } } }), t)).toBe(true);
  expect(matchesScopeValues(log('jira', { project_id: '10002', issue: { fields: { project: { id: '10002', key: 'DOCK' } } } }), t)).toBe(false);
});

test('matching ignores case and a leading # on either side', () => {
  expect(matchesScopeValues(log('linear', { issue: { team: { key: 'eng' } } }), trigger('linear', ['ENG']))).toBe(true);
  expect(matchesScopeValues(log('slack', { channel: { id: 'C01', name: '#Support' } }), trigger('slack', ['support']))).toBe(true);
});

test('Zendesk numeric view ids still match and other views are dropped', () => {
  const t = trigger('zendesk', ['101']);
  expect(matchesScopeValues(log('zendesk', { ticket: { view_id: 101 } }), t)).toBe(true);
  expect(matchesScopeValues(log('zendesk', { ticket: { view_id: 202 } }), t)).toBe(false);
});

test('an event that names no scope at all is kept', () => {
  expect(matchesScopeValues(log('linear', { issue: { title: 'No team here' } }), trigger('linear', ['ENG']))).toBe(true);
  expect(matchesScopeValues(log('someapp', { message: 'hello' }), trigger('someapp', ['x']))).toBe(true);
});

test('a trigger already scoped at Composio, or with no scope values, keeps every event', () => {
  const other = log('linear', { issue: { team: { key: 'OPS' } } });
  expect(matchesScopeValues(other, trigger('linear', ['ENG'], { team_id: 'ENG' }))).toBe(true);
  expect(matchesScopeValues(other, trigger('linear', []))).toBe(true);
});

test('the connected account id counts as a candidate', () => {
  expect(matchesScopeValues(log('stripe', { account_id: 'acct_A' }, 'ca_main'), trigger('stripe', ['ca_main']))).toBe(true);
});
