/**
 * New message's "Starts in" with boat (startIn.ts): boat is a row only while that computer's block lists it (its boat
 * account linked), only for the agents it runs, as that computer's setting too; an agent that can't start on that
 * computer starts on boat with nothing picked, and the background row says it isn't there.
 *
 * What regresses: boat offered with no account linked, or to an agent it can't run; a Send of an agent that isn't on
 * that computer defaulting to the background (refused there); boat's setting not read as the default.
 */
import { expect, test } from 'bun:test';
import type { InboxComposeStartIn } from '@plannotator/core/inbox-types';
import { startInDefault, startInOffered, startInRows, startInUsable } from './startIn';

const places: InboxComposeStartIn['places'] = [
  { id: 'orca', agents: ['claude-code'], here: false },
  { id: 'rex', agents: ['claude-code', 'pi'], here: true },
  { id: 't3', agents: ['claude-code', 'codex'], here: false },
];
const block = (more: Partial<InboxComposeStartIn> = {}): InboxComposeStartIn => ({ default: 'inbox', places, lists: true, ...more });
const ids = (rows: ReturnType<typeof startInRows>) => rows.map((row) => `${row.id}${row.off ? ' off' : ''}${row.note ? ` (${row.note})` : ''}`);

test('no boat linked on that computer: no boat row, and boat is never usable', () => {
  expect(ids(startInRows(block(), 'codex', null))).toEqual(['inbox (default)']);
  expect(startInOffered(block(), 'codex')).toBe(false);
  expect(startInUsable(block(), 'codex', 'boat')).toBe(false);
});

test('linked: a boat row for the agents it runs, after the runtimes; none for another agent', () => {
  const linked = block({ boat: { agents: ['claude-code', 'codex'] } });
  expect(ids(startInRows(linked, 'codex', null))).toEqual(['inbox (default)', 'boat']);
  expect(ids(startInRows(linked, 'claude-code', null))).toEqual(['inbox (default)', 'rex', 'boat']);
  expect(ids(startInRows(linked, 'pi', null))).toEqual(['inbox (default)', 'rex']);
  expect(startInUsable(linked, 'codex', 'boat')).toBe(true);
  expect(startInUsable(linked, 'pi', 'boat')).toBe(false);
  expect(startInDefault(linked, 'codex')).toBe('inbox');
});

test("boat as that computer's setting: the default for the agents it runs, the background for the others", () => {
  const linked = block({ default: 'boat', boat: { agents: ['claude-code', 'codex'] } });
  expect(startInDefault(linked, 'codex')).toBe('boat');
  expect(startInDefault(linked, 'pi')).toBe('inbox');
  expect(ids(startInRows(linked, 'codex', null))).toEqual(['inbox', 'boat (default)']);
  // Its account unlinked since: the background, as for any place that isn't there.
  expect(startInDefault(block({ default: 'boat' }), 'codex')).toBe('inbox');
});

test("an agent not on that computer starts on boat only: the background row is off, in that computer's name", () => {
  const linked = block({ boat: { agents: ['claude-code', 'codex'], only: ['codex'] } });
  expect(startInDefault(linked, 'codex')).toBe('boat');
  expect(ids(startInRows(linked, 'codex', 'Studio'))).toEqual(['inbox off (Not on Studio)', 'boat']);
  expect(startInUsable(linked, 'codex', 'inbox')).toBe(false);
  expect(startInUsable(linked, 'codex', 't3')).toBe(false);
  // Claude Code is there: unchanged.
  expect(startInDefault(linked, 'claude-code')).toBe('inbox');
  expect(startInUsable(linked, 'claude-code', 'inbox')).toBe(true);
});
