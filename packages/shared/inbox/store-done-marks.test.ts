/**
 * Mark done and Not done on a real store in a temp dir (done-marks.ts): kept in done-marks.json across a reopen,
 * named by any message of the thread, and Undo puts the mark back exactly (none included).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InboxAuthor } from '@plannotator/core/inbox-types';
import { InboxStore } from './store';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null };

describe('store.markDone', () => {
  test('a mark is kept across a reopen; Undo restores none', () => {
    const dir = mkdtempSync(join(tmpdir(), 'plannotator-inbox-done-marks-'));
    roots.push(dir);
    const store = InboxStore.open(dir);
    const project = store.ensureProject({ name: 'harbor', root: '/work/harbor' });
    const root = store.sendMessage({ project_id: project.id, author: AGENT, body: 'Shipped the fix.' }).message;
    const reply = store.sendMessage({ project_id: project.id, author: AGENT, body: 'And the docs.', reply_to: root.id }).message;

    expect(store.markDone(reply.id, { done: true, by: 'person' })).toBeNull();
    const marked = store.doneMarks().get(root.id);
    expect(marked).toMatchObject({ done: true, by: 'person' });
    expect(InboxStore.open(dir).doneMarks().get(root.id)).toEqual(marked!);

    expect(store.markDone(root.id, { restore: null })).toEqual(marked!);
    expect(store.doneMarks().has(root.id)).toBe(false);
    expect(InboxStore.open(dir).doneMarks().has(root.id)).toBe(false);
  });

  test('a message that is not there is refused', () => {
    const dir = mkdtempSync(join(tmpdir(), 'plannotator-inbox-done-marks-'));
    roots.push(dir);
    expect(() => InboxStore.open(dir).markDone('msg_nope', { done: true, by: 'person' })).toThrow();
  });
});
