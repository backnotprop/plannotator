/**
 * The review page's own comments on local work (localReviewComments.ts) and their hand-off to New review
 * (compose/reviewBox.ts). What regresses:
 *  - a comment whose lines changed drawn on whatever sits there now, or dropped (its words lost) instead of marked;
 *  - a comment whose code still reads the same marked outdated after an unrelated edit elsewhere;
 *  - the agent getting the comments in another shape than a review's feedback (a heading, then the review app's
 *    sections: global comments, one section per file, line numbers and the commented code), or an outdated one unsaid;
 *  - the address's work read as another kind (a branch as uncommitted, the last commit as uncommitted).
 */
import { describe, expect, test } from 'bun:test';
import type { CodeAnnotation } from '@plannotator/ui/types';
import { reviewFiles } from './reviewFiles';
import { anchoredComment, localCommentHere, localReviewFeedback, localReviewWorkOf, patchStamp, placeLocalComments } from './localReviewComments';
import { localReviewMessage, yourReviewWords } from '../compose/reviewBox';

const patchWith = (low: string, other: string) => `diff --git a/src/berths.ts b/src/berths.ts
index 1111111..2222222 100644
--- a/src/berths.ts
+++ b/src/berths.ts
@@ -1,4 +1,5 @@
 import { Ship } from './ships';
+${low}
 export function berthsFor(ship: Ship) {
   return berths.filter((b) => b.depth > ship.draft);
 }
diff --git a/src/tides.ts b/src/tides.ts
index 3333333..4444444 100644
--- a/src/tides.ts
+++ b/src/tides.ts
@@ -1,2 +1,2 @@
-export const tide = 1;
+${other}
 export const unit = 'm';
`;

const lineComment = (id: string, line: number, text: string): CodeAnnotation =>
  ({ id, type: 'comment', scope: 'line', filePath: 'src/berths.ts', lineStart: line, lineEnd: line, side: 'new', text, createdAt: 1 }) as CodeAnnotation;

describe('comments on local work', () => {
  test('a comment whose code is gone is marked, kept and not drawn; one whose code still reads the same stays', () => {
    const first = patchWith('const low = lowTideDepth(tides);', 'export const tide = 2;');
    const firstFiles = reviewFiles(first).files;
    const written = anchoredComment(lineComment('c1', 2, 'Half a metre of clearance is a guess.'), patchStamp(first), firstFiles);
    expect(written.anchorText).toContain('lowTideDepth');

    // Another edit, in another file: its lines still read the same.
    const elsewhere = patchWith('const low = lowTideDepth(tides);', 'export const tide = 3;');
    const kept = placeLocalComments([written], patchStamp(elsewhere), reviewFiles(elsewhere).files);
    expect(kept.comments[0]!.outdated).toBeFalsy();
    expect(localCommentHere(kept.comments[0]!, reviewFiles(elsewhere).files)).toBe(true);

    // Its own line rewritten: marked, still there, never drawn on the new line.
    const rewritten = patchWith('const low = 0.5;', 'export const tide = 3;');
    const marked = placeLocalComments(kept.comments, patchStamp(rewritten), reviewFiles(rewritten).files);
    expect(marked.changed).toBe(true);
    expect(marked.comments).toHaveLength(1);
    expect(marked.comments[0]).toMatchObject({ id: 'c1', text: 'Half a metre of clearance is a guess.', outdated: true });
    expect(localCommentHere(marked.comments[0]!, reviewFiles(rewritten).files)).toBe(false);
  });

  test('the agent gets the comments as review feedback: a heading, the global comments, then each file by line', () => {
    const patch = patchWith('const low = lowTideDepth(tides);', 'export const tide = 2;');
    const files = reviewFiles(patch).files;
    const global = { id: 'g1', type: 'comment', scope: 'general', filePath: '', lineStart: 0, lineEnd: 0, side: 'new', text: 'Ship it after the tide table.', createdAt: 2 } as CodeAnnotation;
    const onLine = anchoredComment(lineComment('c1', 2, 'Half a metre of clearance is a guess.'), patchStamp(patch), files);
    const gone = { ...lineComment('c2', 3, 'Rename this.'), outdated: true };
    const feedback = localReviewFeedback([onLine, global, gone]);
    expect(feedback.startsWith('# Feedback on these changes')).toBe(true);
    const globalAt = feedback.indexOf('## Global comments');
    const fileAt = feedback.indexOf('## src/berths.ts');
    expect(globalAt).toBeGreaterThan(0);
    expect(fileAt).toBeGreaterThan(globalAt);
    expect(feedback).toContain('Half a metre of clearance is a guess.');
    expect(feedback).toContain('### Line 2 (new)\nHalf a metre');
    expect(feedback).toContain('[Outdated — the code changed after this comment]');
    expect(localReviewFeedback([])).toBe('');

    // New review's first message: its own words first, the comments after them.
    const message = localReviewMessage({ changes: 'uncommitted', project: 'harbor', branch: 'main', base: null, words: '', feedback });
    // With comments it asks for them to be worked through, never for a guided review.
    expect(message.indexOf('Please work through my comments on the uncommitted changes in harbor')).toBe(0);
    expect(message).not.toContain('guided review');
    expect(message).not.toContain('/review-curate');
    expect(message.indexOf('# Feedback on these changes')).toBeGreaterThan(0);
    // Without comments it is today's guided review ask.
    expect(localReviewMessage({ changes: 'uncommitted', project: 'harbor', branch: 'main', base: null, words: '' }).indexOf('Please send me a guided review of the uncommitted changes in harbor')).toBe(0);
    expect(localReviewMessage({ changes: 'uncommitted', project: 'harbor', branch: 'main', base: null, words: '' })).not.toContain('Feedback');
    expect(yourReviewWords(2)).toBe('Your review: 2 comments');
    expect(yourReviewWords(1)).toBe('Your review: 1 comment');
  });

  test("the line under the heading says only what follows: no per-file sections or line numbers for global comments alone", () => {
    const global = { id: 'g1', type: 'comment', scope: 'general', filePath: '', lineStart: 0, lineEnd: 0, side: 'new', text: 'Ship it after the tide table.', createdAt: 2 } as CodeAnnotation;
    const intro = (comments: CodeAnnotation[]) => localReviewFeedback(comments).split('\n\n')[1]!;
    const onlyGlobal = intro([global]);
    expect(onlyGlobal).not.toContain('one section per file');
    expect(onlyGlobal).not.toContain('Line numbers');
    expect(onlyGlobal).toContain('"Global comments"');
    const onlyLines = intro([lineComment('c1', 2, 'Half a metre.')]);
    expect(onlyLines).toContain('one section per file');
    expect(onlyLines).toContain('Line numbers');
    expect(onlyLines).not.toContain('global');
    const both = intro([global, lineComment('c1', 2, 'Half a metre.')]);
    expect(both.indexOf('global comments')).toBeLessThan(both.indexOf('one section per file'));
    // New review asks for a guided review of the work: the comments never say the person already read it all.
    for (const line of [onlyGlobal, onlyLines, both]) expect(line).not.toContain('already read');
  });

  test('the work an address names', () => {
    expect(localReviewWorkOf({ project: 'prj_harbor', branch: null })).toEqual({ project: 'prj_harbor', changes: 'uncommitted', branch: null });
    expect(localReviewWorkOf({ project: 'prj_harbor', branch: null, changes: 'last' })).toEqual({ project: 'prj_harbor', changes: 'last', branch: null });
    expect(localReviewWorkOf({ project: 'prj_harbor', branch: 'charlie/berths' })).toEqual({ project: 'prj_harbor', changes: 'branch', branch: 'charlie/berths' });
  });
});
