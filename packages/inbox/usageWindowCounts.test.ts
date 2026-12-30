/**
 * The window's usage counters added at the smallest call sites (packages/inbox/usageApi.ts `countUsage`):
 * an artifact opened (thread/openFile.ts: another file than the one on screen; a view switch, a version or a
 * Back through history is not a new open) and a compose draft the person deleted (compose/DraftsPage.tsx
 * `draftThrownAway`, used by App's one delete: counted once, and the draft leaves the list).
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { draftThrownAway } from './compose/DraftsPage';
import { artifactOpening } from './thread/openFile';
import { resetUsageCountsForTests, usageCountsWaitingForTests } from './usageApi';

// No mock.module: a module first loaded under it keeps the mock after the restore, in every later file of one `bun test`.
beforeEach(resetUsageCountsForTests);
afterEach(resetUsageCountsForTests);

describe("the window's usage counters", () => {
  test('an artifact open is a file other than the one on screen, never a Back', () => {
    expect(artifactOpening(undefined, 'att_1')).toBe(true);
    expect(artifactOpening('att_1', 'att_2')).toBe(true);
    // The same file again: a view switch, a version, a focus.
    expect(artifactOpening('att_1', 'att_1')).toBe(false);
    expect(artifactOpening('att_1', 'att_2', { back: true })).toBe(false);
  });

  test('a deleted compose draft is counted once and leaves the list', () => {
    const change = draftThrownAway('d2');
    expect(usageCountsWaitingForTests()).toEqual({ 'inbox.drafts.discarded': 1 });
    const drafts = [{ id: 'd1' }, { id: 'd2' }, { id: 'd3' }] as never[];
    expect(change(drafts).map((d: { id: string }) => d.id)).toEqual(['d1', 'd3']);
    // Running the list change again (React may) counts nothing more.
    change(drafts);
    expect(usageCountsWaitingForTests()).toEqual({ 'inbox.drafts.discarded': 1 });
  });
});
