/**
 * An emptied suggestion (`suggestedCode: ''` over `originalCode`, #4797) is a
 * removal of those lines, everywhere it leaves the review app.
 *
 * Failures to catch: the agent gets no instruction (an empty suggestion was
 * skipped as "no suggestion") or an empty code block it cannot act on; GitHub
 * gets no ```suggestion block, or one that is not empty (GitHub's form for
 * "delete these lines"); a comment with no suggestion (undefined) starts
 * carrying one; the removal drops out of the review body when it cannot post
 * inline.
 */
import { describe, expect, test } from 'bun:test';
import type { CodeAnnotation } from '@plannotator/ui/types';
import { hasSuggestion, suggestsRemoval } from '@plannotator/ui/utils/suggestionRemoval';
import { exportReviewFeedback } from './exportFeedback';
import { buildReviewSubmission } from '../components/ReviewSubmissionDialog';

const LINES = '    console.log("[retry] attempt", attempt);\n    console.log("[retry] sleeping", delay);';

function ann(over: Partial<CodeAnnotation> = {}): CodeAnnotation {
  return {
    id: 'a1', type: 'comment', scope: 'line', filePath: 'src/retry.ts',
    lineStart: 22, lineEnd: 23, side: 'new', createdAt: 1, ...over,
  };
}

const removal = ann({ suggestedCode: '', originalCode: LINES });
const commentOnly = ann({ text: 'Why log here?' });

describe('telling a removal from no suggestion', () => {
  test("'' over lines is a removal; undefined is no suggestion", () => {
    expect(suggestsRemoval(removal)).toBe(true);
    expect(hasSuggestion(removal)).toBe(true);
    expect(suggestsRemoval(commentOnly)).toBe(false);
    expect(hasSuggestion(commentOnly)).toBe(false);
    // '' with no lines to remove says nothing.
    expect(hasSuggestion(ann({ suggestedCode: '' }))).toBe(false);
  });
});

describe('what the agent receives', () => {
  test('a removal asks to remove the lines and quotes them, with no empty code block', () => {
    const out = exportReviewFeedback([removal]);
    expect(out).toContain('### Lines 22-23 (new)\n\n**Suggested change:** remove lines 22-23:\n```\n' + LINES + '\n```\n');
    expect(out).not.toContain('**Suggested code:**');
    expect(out).not.toContain('**Replaces:**');
  });

  test('one removed line says "line"', () => {
    const out = exportReviewFeedback([ann({ lineStart: 7, lineEnd: 7, suggestedCode: '', originalCode: 'debugger;' })]);
    expect(out).toContain('**Suggested change:** remove line 7:\n```\ndebugger;\n```\n');
  });

  test('the comment text comes before the removal', () => {
    const out = exportReviewFeedback([{ ...removal, text: 'Debug noise.' }]);
    expect(out.indexOf('Debug noise.')).toBeLessThan(out.indexOf('**Suggested change:** remove lines 22-23:'));
  });

  test('a removal on lines outside the diff still asks to remove them', () => {
    const out = exportReviewFeedback([{ ...removal, outsideDiff: true, anchorText: LINES }]);
    expect(out).toContain('**Suggested change:** remove lines 22-23:');
  });

  test('a comment with no suggestion gets no suggestion block', () => {
    const out = exportReviewFeedback([commentOnly]);
    expect(out).not.toContain('Suggested');
  });
});

describe('what GitHub receives', () => {
  const submit = (a: CodeAnnotation) => buildReviewSubmission(
    [a], [], 'https://github.com/harbor/fern-api/pull/12', new Set(['src/retry.ts']),
    { number: 12, title: 'Retry', repo: 'harbor/fern-api' }, undefined, 'github',
  ).targets[0]!;

  test('an inline removal is an empty ```suggestion block, GitHub\'s "delete these lines"', () => {
    const [comment] = submit(removal).fileComments;
    expect(comment!.body).toBe('```suggestion\n```');
    expect(comment).toMatchObject({ path: 'src/retry.ts', line: 23, start_line: 22, side: 'RIGHT' });
  });

  test('the comment text rides above the empty block', () => {
    const [comment] = submit({ ...removal, text: 'Debug noise.' }).fileComments;
    expect(comment!.body).toBe('Debug noise.\n\n```suggestion\n```');
  });

  test('a comment with no suggestion gets no ```suggestion block', () => {
    const [comment] = submit(commentOnly).fileComments;
    expect(comment!.body).toBe('Why log here?');
  });

  test('a removal that cannot post inline (outdated) stays in the review body with its lines', () => {
    const target = submit({ ...removal, outdated: true });
    expect(target.fileComments).toHaveLength(0);
    expect(target.fileScopedBody).toContain('Suggested change: remove these lines.');
    expect(target.fileScopedBody).toContain(LINES);
  });

  test('a removal outside the diff stays in the review body', () => {
    const target = submit({ ...removal, outsideDiff: true, anchorText: LINES });
    expect(target.fileScopedBody).toContain('Suggested change: remove these lines.');
  });
});
