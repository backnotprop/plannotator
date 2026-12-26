import { describe, expect, test } from 'bun:test';
import { readThreadVisibility, threadVisibilityChoices, type ThreadVisibilityState } from '@plannotator/core/inbox-thread-visibility';
import { createThreadVisibility } from './inbox-thread-visibility';
const A = 'ibx_01K0000000000000000000000A', B = 'ibx_01K0000000000000000000000B';
function machine(id: string, far: ThreadVisibilityState[] = []) {
  let disk: ThreadVisibilityState = {};
  return createThreadVisibility({ load: () => disk, save: (value) => { disk = value; return true; }, self: () => id, far: () => far });
}
describe('linked Inbox thread visibility', () => {
  test('old and malformed preferences fail open', () => {
    expect(threadVisibilityChoices(readThreadVisibility({ quiet: { on: false, rev: -1 }, sent: { on: 'false', rev: 1 }, done: { on: false, rev: 3, by: A } }))).toEqual({ quiet: true, sent: true, snoozed: true, shipping: true, done: false });
  });
  test('two machines can independently hide different kinds and merge both ways', () => {
    const a = machine(A), b = machine(B);
    const first = a.set('quiet', false), second = b.set('sent', false);
    a.adopt(second); b.adopt(first);
    expect(threadVisibilityChoices(a.state())).toEqual(threadVisibilityChoices(b.state()));
    expect(threadVisibilityChoices(b.state()).quiet).toBe(false);
    expect(threadVisibilityChoices(b.state()).sent).toBe(false);
    const third = b.set('quiet', true);
    a.adopt(third);
    expect(threadVisibilityChoices(a.state()).quiet).toBe(true);
    expect(a.adopt(first)).toBe(false);
  });
  test('same kind concurrent flips settle identically, and a local write outranks a far copy', () => {
    const a = machine(A), b = machine(B);
    const left = a.set('done', true), right = b.set('done', false);
    a.adopt(right); b.adopt(left);
    expect(a.state()).toEqual(b.state());
    expect(a.state().done?.on).toBe(false);
    const c = machine(A, [right]);
    expect(c.set('done', true).done).toEqual({ on: true, rev: 2, by: A });
  });
});
