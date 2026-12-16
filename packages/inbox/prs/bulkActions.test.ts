/**
 * The shared bulk run (bulkActions.ts). What regresses: two runs in one window (the board's and Reviews' list, or a
 * toast's Undo) writing at once; a run sending its next PR before the one before it answers; a refusal losing its
 * words; the summary toast miscounting what went and what stayed.
 */
import { afterEach, expect, test } from 'bun:test';
import type { InboxPull } from '@plannotator/core/inbox-types';
import { forgetBulkRuns, runEach, runToast } from './bulkActions';

afterEach(() => forgetBulkRuns());

const pull = (number: number) => ({ key: `github.com/harbor/api#${number}`, number, platform: 'github' }) as InboxPull;

/** A send the test answers by hand, recording what went out in order. */
function sender(log: string[]) {
  const waiting: { resolve: () => void; reject: (cause: Error) => void }[] = [];
  const send = (tag: string) => (p: InboxPull) =>
    new Promise<void>((resolve, reject) => {
      log.push(`${tag}${p.number}`);
      waiting.push({ resolve, reject });
    });
  return { send, waiting };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('one PR at a time, and a second run waits for the first to finish; a refusal keeps its words', async () => {
  const log: string[] = [];
  const { send, waiting } = sender(log);
  const first = runEach('merge', [pull(1), pull(2)], send('m'));
  const second = runEach('close', [pull(3)], send('c'));
  expect(log).toEqual(['m1']);
  waiting[0]!.reject(new Error('GitHub won’t merge it now: the branch is behind its base.'));
  await tick();
  expect(log).toEqual(['m1', 'm2']);
  waiting[1]!.resolve();
  const outcomes = await first;
  await tick();
  expect(log).toEqual(['m1', 'm2', 'c3']);
  expect(outcomes.map((o) => (o.ok ? `${o.pull.number} ok` : `${o.pull.number} ${o.why}`))).toEqual(['1 GitHub won’t merge it now: the branch is behind its base.', '2 ok']);
  waiting[2]!.resolve();
  expect((await second).map((o) => o.ok)).toEqual([true]);
});

test("a request with no answer says the Inbox's words, never the browser's", async () => {
  const outcomes = await runEach('approve', [pull(1), pull(2)], async (p) => {
    if (p.number === 1) throw new TypeError('Failed to fetch');
    throw new TypeError('Load failed');
  });
  expect(outcomes.map((o) => (o.ok ? 'ok' : o.why))).toEqual(['Could not reach this Inbox.', 'Could not reach this Inbox.']);
});

test('the summary toast: what went by number, how many stay; nothing went says only what stays', () => {
  expect(runToast('merge', [pull(412), pull(228)], 2)).toEqual({ icon: 'check', lead: 'Merged 2 pull requests', detail: '#412, #228 · 2 not merged, still selected' });
  expect(runToast('approve', [pull(9)], 0)).toEqual({ icon: 'check', lead: 'Approved 1 pull request', detail: '#9' });
  expect(runToast('approve', [], 3)).toEqual({ icon: 'warn', lead: '3 not approved, still selected' });
});
