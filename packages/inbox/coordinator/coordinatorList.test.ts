import { expect, test } from 'bun:test';
import type { InboxListSection } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { coordinatorListIds, withoutCoordinators } from './coordinatorStore';

test("the main list keeps a coordinator's chat in its own place, and leaves only its workers to it, without losing the source rows", () => {
  const names = ['chat', 'worker', 'done', 'released', 'ordinary'];
  const sections = [{ id: 'new', label: 'New', threads: names.map((thread_id) => ({ thread_id })) }] as InboxListSection[];
  const live = [{ thread_id: 'chat', managed: [
    { thread_id: 'worker' }, { thread_id: 'done', done_at: 'yesterday' }, { thread_id: 'released', released_at: 'today' },
  ] }] as InboxCoordinator[];
  const ids = coordinatorListIds(live);
  expect(withoutCoordinators(sections, ids)[0]!.threads.map((row) => row.thread_id)).toEqual(['chat', 'released', 'ordinary']);
  expect(withoutCoordinators(sections, coordinatorListIds([]))).toBe(sections);
  expect(sections[0]!.threads).toHaveLength(names.length);
});
