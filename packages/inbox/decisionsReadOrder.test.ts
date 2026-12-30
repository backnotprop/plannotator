// Two decisions reads after two quick switches, the newer answering first (review of #5603). The fake Inbox answers
// as each server does (thread= with counts=1: only those threads, and counts; else every decision).
import { expect, test } from 'bun:test';
import type { InboxDecision } from '@plannotator/core/inbox-types';
import { readKeptDecisions } from './decisions/keptRead';
import { newDecisionWatch } from './decisions/model';

function d(id: string, thread: string): InboxDecision {
  const [message, key] = id.split('/') as [string, string];
  return {
    id,
    question: { key, message_id: message, revision: 0, state: 'open', prompt: 'Ship?', choices: [{ label: 'Yes' }, { label: 'No' }] } as never,
    message: { id: message, created_at: '2026-10-24T10:00:00.000Z', author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null }, excerpt: null },
    pictures: { inline: [], attachments: [] },
    thread: { id: thread, subject: 'Refunds', thread_name: null, project: { id: 'prj_1', name: 'billing' }, section: 'waiting' },
    session: { key: 's:claude-code\u0000ses_a', host: 'claude-code', session: 'ses_a', name: null, wakes: true },
  } as InboxDecision;
}
const ALL = [d('msg_a/q-1', 'msg_t1'), d('msg_b/q-1', 'msg_t2'), d('msg_b/q-2', 'msg_t2'), d('msg_c/q-1', 'msg_t3')];
function answer(threads?: string[]) {
  if (!threads) return { decisions: ALL };
  const counts: Record<string, number> = {};
  for (const x of ALL) counts[x.thread.id] = (counts[x.thread.id] ?? 0) + 1;
  return { decisions: ALL.filter((x) => threads.includes(x.thread.id)), counts };
}

test('switch t1 -> t2: the read for t1 answers after the read for t2; t2 keeps its cards and stays read', async () => {
  const watch = newDecisionWatch();
  watch.on = true;
  watch.threads.add('msg_t1');
  const pending: (() => void)[] = [];
  const read = (_workers: string[], threads?: string[]) => new Promise<any>((resolve) => pending.push(() => resolve(answer(threads))));
  let state: InboxDecision[] | null = null;
  const set = (next: any) => { state = typeof next === 'function' ? next(state) : next; };
  const first = readKeptDecisions(read as never, watch, set as never);
  watch.threads.add('msg_t2'); // the switch: watch() adds the thread and reads again
  const second = readKeptDecisions(read as never, watch, set as never);
  pending[1]!(); await second; // the newer answer lands first
  const afterNewer = (state ?? []).filter((x: InboxDecision) => x.thread.id === 'msg_t2').length;
  pending[0]!(); await first; // then the older one
  expect(afterNewer).toBe(2);
  expect((state ?? []).filter((x: InboxDecision) => x.thread.id === 'msg_t2').length).toBe(2);
  expect(watch.readFor.has('msg_t2')).toBe(true);
});
