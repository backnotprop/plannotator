/**
 * The review page's kept comments, as the page changes them (localReviewKeep.ts), against a stand-in for the Inbox's
 * route that keeps one list with a revision, as inbox-local-review.ts does. What regresses:
 *  - a second window writing back comments the first already sent, or an edit made there written over;
 *  - two quick changes from one page landing out of order (the older list winning);
 *  - a change that was not kept taken off the screen (its words lost), or never tried again;
 *  - a page whose first read failed writing a list that holds only its new comment over the kept ones.
 */
import { describe, expect, test } from 'bun:test';
import type { CodeAnnotation } from '@plannotator/ui/types';
import { InboxApiError } from '../apiError';
import type { LocalReviewKept } from './localReviewComments';
import { createLocalReviewKeeper, dropComments, notKeptWords, putComment, type LocalReviewIo } from './localReviewKeep';

const work = { project: 'prj_harbor', changes: 'uncommitted' as const, branch: null };
const comment = (id: string, text: string) => ({ id, type: 'comment', scope: 'line', filePath: 'src/berths.ts', lineStart: 2, lineEnd: 2, side: 'new', text, createdAt: 1 }) as CodeAnnotation;
const texts = (list: readonly CodeAnnotation[]) => list.map((c) => c.text);

/** The Inbox's list for the work, refusing a write made on another revision; `fail` makes the next calls fail. */
function inbox(start: CodeAnnotation[] = []) {
  const state = { kept: { comments: start, rev: start.length ? 1 : 0 } as LocalReviewKept, failRead: 0, failWrite: 0, writes: 0 };
  const io: LocalReviewIo = {
    read: async () => {
      if (state.failRead > 0 && state.failRead--) throw new TypeError('Failed to fetch');
      return { comments: [...state.kept.comments], rev: state.kept.rev };
    },
    keep: async (_work, comments, rev) => {
      await Promise.resolve();
      if (state.failWrite > 0 && state.failWrite--) throw new InboxApiError(500, 'write_failed', 'The comment was not saved.');
      if (rev !== state.kept.rev) throw new InboxApiError(409, 'local_review_stale', 'Changed in another window.');
      state.writes += 1;
      state.kept = { comments: [...comments], rev: comments.length ? state.kept.rev + 1 + 100 : 0 };
      return { rev: state.kept.rev };
    },
  };
  return { state, io };
}

describe('the review page keeps its comments', () => {
  test('two windows: what one sent never comes back from the other, and an edit made there is not written over', async () => {
    const { state, io } = inbox([comment('c1', 'One.'), comment('c2', 'Two.')]);
    const a = createLocalReviewKeeper(work, io);
    const b = createLocalReviewKeeper(work, io);
    await a.read();
    await b.read();
    // A sends both (they leave the list); B, still showing them, writes a new comment.
    await a.change(dropComments(['c1', 'c2']));
    expect(texts(await b.change(putComment(comment('c3', 'Three.'))))).toEqual(['Three.']);
    expect(texts(state.kept.comments)).toEqual(['Three.']);
    // A writes another without having read B's: made on the Inbox's list, B's comment stays.
    await a.change(putComment(comment('c4', 'Four.')));
    expect(texts(state.kept.comments)).toEqual(['Three.', 'Four.']);
    // B comes back to its window: it reads the list again.
    expect(texts(await b.refresh())).toEqual(['Three.', 'Four.']);
  });

  test('two quick changes land in order', async () => {
    const { state, io } = inbox();
    const page = createLocalReviewKeeper(work, io);
    await page.read();
    const first = page.change(putComment(comment('c1', 'One.')));
    const second = page.change(putComment(comment('c1', 'One, edited.')));
    expect(texts(page.view())).toEqual(['One, edited.']);
    await Promise.all([first, second]);
    expect(texts(state.kept.comments)).toEqual(['One, edited.']);
  });

  test('a change not kept stays on screen, is said, and goes with the next one', async () => {
    const { state, io } = inbox();
    const page = createLocalReviewKeeper(work, io);
    await page.read();
    state.failWrite = 1;
    const failed = await page.change(putComment(comment('c1', 'One.'))).catch((cause: unknown) => cause);
    expect(notKeptWords(failed, false)).toBe('The comment was not saved.');
    expect(notKeptWords(new TypeError('Failed to fetch'), true)).toBe('The comment was not removed.');
    expect(texts(page.view())).toEqual(['One.']);
    expect(page.pending()).toBe(true);
    expect(state.kept.comments).toEqual([]);
    await page.change(putComment(comment('c2', 'Two.')));
    expect(texts(state.kept.comments)).toEqual(['One.', 'Two.']);
    expect(page.pending()).toBe(false);
    // The stale page notice's Reload: nothing pending, nothing to do.
    expect(await page.flush()).toBe(true);
  });

  test('a first read that failed: the new comment is written on the kept list, never over it', async () => {
    const { state, io } = inbox([comment('c1', 'Kept before.')]);
    const page = createLocalReviewKeeper(work, io);
    state.failRead = 1;
    await expect(page.read()).rejects.toThrow();
    expect(page.view()).toEqual([]);
    expect(texts(await page.change(putComment(comment('c2', 'New.'))))).toEqual(['Kept before.', 'New.']);
    expect(texts(state.kept.comments)).toEqual(['Kept before.', 'New.']);
    // Still unreadable at the next write: nothing is written, and the comment waits on screen.
    const again = createLocalReviewKeeper(work, io);
    state.failRead = 2;
    await again.read().catch(() => {});
    await expect(again.change(putComment(comment('c3', 'Waits.')))).rejects.toThrow();
    expect(texts(state.kept.comments)).toEqual(['Kept before.', 'New.']);
    expect(texts(again.view())).toEqual(['Waits.']);
  });
});
