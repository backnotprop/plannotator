/**
 * New message's "Starts in: Claude cloud" (claudeCloud.ts). What regresses: a start sent with no pairing or through one
 * no session ever used while a proven one is there; Claude cloud offered as startable where it can't start (no project
 * folder, not ready, a phone with nothing set up) or without saying why, or naming the wrong computer; a coordinator or
 * the Priority assistant started there.
 */
import { expect, test } from 'bun:test';
import { cloudFor, cloudPairing, startInBlockFor } from './claudeCloud';
import type { InboxComposeClaudeCloud, InboxComposeStartIn } from '@plannotator/core/inbox-types';
import { startInDefault, startInOnComputer, startInRows, startInRowsHere, startInUsable } from './startIn';

const A = { session: 'cloud.aaaaaaaaaaaa', name: 'Claude cloud', connected: false };
const B = { session: 'cloud.bbbbbbbbbbbb', name: 'Work', connected: true };
const block = (cloud?: Partial<InboxComposeClaudeCloud>): InboxComposeStartIn => ({
  default: 'inbox',
  places: [],
  ...(cloud ? { claude_cloud: { agents: ['claude-code'], ready: true, pairings: [], ...cloud } } : {}),
});
const at = (over: object = {}) => ({ listable: true, phone: false, made: null, ...over });
const row = (b: InboxComposeStartIn | undefined, agent = 'claude-code') => startInRows(b!, agent, null).find((r) => r.id === 'claude-cloud');

test('listed only where the computer offers it, for the agents it takes, and never the default', () => {
  expect(row(block())).toBeUndefined();
  expect(row(block({}), 'codex')).toBeUndefined();
  expect(row(block({}))).toMatchObject({ name: 'Claude cloud', off: false, note: null });
  expect(startInDefault(block({ pairings: [B] }), 'claude-code')).toBe('inbox');
  expect(row(startInOnComputer(block({ pairings: [B] })))).toBeUndefined();
  expect(startInRowsHere(block({ pairings: [B] }), 'claude-code').map((r) => r.id)).toEqual(['inbox']);
});

test('nothing paired: the row can be pressed (it opens the setup), but is no place to start yet; the pairing just made is', () => {
  const none = startInBlockFor(block({}), at());
  expect(row(none)?.off).toBe(false);
  expect(startInUsable(none, 'claude-code', 'claude-cloud')).toBe(false);
  expect(startInUsable(startInBlockFor(block({}), at({ made: A })), 'claude-code', 'claude-cloud')).toBe(true);
});

test("where it can't start, the row says why", () => {
  const why = (cloud: Partial<InboxComposeClaudeCloud>, over = {}) => row(startInBlockFor(block(cloud), at(over)));
  expect(why({ ready: false, blocked: 'Sign in to Claude Code on Studio.' })).toMatchObject({ off: true, note: 'Sign in to Claude Code on Studio' });
  const far = startInRows(block({ ready: false, blocked: 'Claude Code isn’t on this computer’s PATH' }), 'claude-code', 'Studio');
  expect(far.find((r) => r.id === 'claude-cloud')?.note).toBe('Claude Code isn’t on Studio’s PATH');
  expect(why({ pairings: [B] }, { listable: false })).toMatchObject({ off: true, note: 'Needs a project folder' });
  expect(why({}, { phone: true })).toMatchObject({ off: true, note: 'Set it up on a computer first' });
  expect(why({ pairings: [B] }, { phone: true })).toMatchObject({ off: false, note: null });
});

test('the pairing a start goes through: the pick while it is there, else a proven one', () => {
  const cloud = cloudFor(block({ pairings: [A, B] }), 'claude-code');
  expect(cloudPairing(cloud, null)).toBe(B);
  expect(cloudPairing(cloud, A.session)).toBe(A);
  expect(cloudPairing(cloud, 'cloud.cccccccccccc')).toBe(B);
});
