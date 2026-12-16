import { describe, expect, test } from 'bun:test';
import {
  buildPRActionRequest,
  buildPlatformReviewBody,
  buildReviewSubmission,
  type SubmissionTarget,
} from './ReviewSubmissionDialog';
import type { CodeAnnotation } from '@plannotator/ui/types';

const inlineComment: SubmissionTarget['fileComments'][number] = {
  path: 'src/example.ts',
  line: 12,
  side: 'RIGHT',
  body: 'Handle the error here.',
};

describe('buildPlatformReviewBody', () => {
  test('contains only user-authored top-level feedback when present', () => {
    expect(buildPlatformReviewBody('comment', 'github', 'Overall feedback', {
      fileComments: [inlineComment],
      fileScopedBody: '**src/example.ts:** File-level feedback',
    })).toBe('Overall feedback\n\n**src/example.ts:** File-level feedback');
  });

  test('uses a neutral GitHub body for an inline-only comment review', () => {
    expect(buildPlatformReviewBody('comment', 'github', '   ', {
      fileComments: [inlineComment],
      fileScopedBody: '',
    })).toBe('See inline comments.');
  });

  test('does not manufacture a GitLab note for inline-only comments', () => {
    expect(buildPlatformReviewBody('comment', 'gitlab', undefined, {
      fileComments: [inlineComment],
      fileScopedBody: '',
    })).toBe('');
  });

  // #1611: GitHub requires a body on REQUEST_CHANGES exactly like COMMENT.
  test('uses the same neutral GitHub body for an inline-only request-changes review', () => {
    expect(buildPlatformReviewBody('request_changes', 'github', '', {
      fileComments: [inlineComment],
      fileScopedBody: '',
    })).toBe('See inline comments.');
  });

  test('does not manufacture an approval body', () => {
    expect(buildPlatformReviewBody('approve', 'github', undefined, {
      fileComments: [inlineComment],
      fileScopedBody: '',
    })).toBe('');
  });
});

describe('buildPRActionRequest', () => {
  const target: SubmissionTarget = {
    prUrl: 'https://gitlab.example/acme/widgets/-/merge_requests/7',
    prNumber: 7,
    prTitle: 'Reliable comments',
    prRepo: 'acme/widgets',
    fileComments: [inlineComment, { ...inlineComment, path: 'src/posted.ts', line: 30 }],
    fileLevelComments: [],
    fileScopedBody: '',
    fileCount: 2,
    annotationCount: 2,
    status: 'pending',
  };

  test('uses the complete original payload before any platform mutation', () => {
    expect(buildPRActionRequest('comment', 'Overall review', target)).toEqual({
      action: 'comment',
      body: 'Overall review',
      fileComments: target.fileComments,
      targetPrUrl: target.prUrl,
    });
  });

  test('uses only the server-authorized retry after a partial submission', () => {
    const partialTarget: SubmissionTarget = {
      ...target,
      status: 'partial',
      partial: {
        status: 'partial',
        postedFileCommentCount: 1,
        failedFileComments: [{
          comment: inlineComment,
          error: 'rejected',
        }],
        reviewBodyPosted: true,
        approval: 'succeeded',
        retry: {
          action: 'comment',
          fileComments: [inlineComment],
        },
      },
    };

    expect(buildPRActionRequest('approve', 'Do not repost this', partialTarget)).toEqual({
      action: 'comment',
      body: '',
      fileComments: [inlineComment],
      targetPrUrl: target.prUrl,
    });
  });

  // #1583: Bitbucket posts the general comment after the inline ones, so it
  // can be the piece that failed. The retry must resend THAT text (from the
  // server), never the dialog's current textarea.
  test('a retry that carries an unposted general comment resends exactly it', () => {
    const partialTarget: SubmissionTarget = {
      ...target,
      status: 'partial',
      partial: {
        status: 'partial',
        postedFileCommentCount: 2,
        failedFileComments: [],
        reviewBodyPosted: false,
        approval: 'succeeded',
        retry: { action: 'comment', fileComments: [], body: 'Server copy of the summary.' },
      },
    };

    expect(buildPRActionRequest('request_changes', 'Edited in the dialog since', partialTarget)).toEqual({
      action: 'comment',
      body: 'Server copy of the summary.',
      fileComments: [],
      targetPrUrl: target.prUrl,
    });
  });

  test('refuses a partial target without a server-authorized retry', () => {
    expect(() => buildPRActionRequest('comment', 'Do not post', {
      ...target,
      status: 'partial',
    })).toThrow('missing its server-authorized retry');
  });
});

describe('Call Flow platform comments', () => {
  test('posts one inline comment whose body retains every selected call site', () => {
    const annotation: CodeAnnotation = {
      id: 'flow-1',
      type: 'comment',
      scope: 'line',
      filePath: 'src/order.ts',
      lineStart: 10,
      lineEnd: 10,
      side: 'new',
      text: 'Keep these calls in one transaction.',
      createdAt: 1,
      callFlowTargets: [{
        treePath: 'checkout:0/save:0',
        entry: 'checkout()',
        label: 'saveOrder()',
        filePath: 'src/order.ts',
        lineStart: 10,
        lineEnd: 10,
        side: 'new',
      }, {
        treePath: 'checkout:0/publish:1',
        entry: 'checkout()',
        label: 'publishReceipt()',
        filePath: 'src/events.ts',
        lineStart: 22,
        lineEnd: 22,
        side: 'new',
      }],
    };

    const submission = buildReviewSubmission(
      [annotation],
      [],
      'https://github.com/acme/widgets/pull/42',
      new Set(['src/order.ts', 'src/events.ts']),
      { number: 42, title: 'Flow', repo: 'acme/widgets' },
    );

    expect(submission.targets).toHaveLength(1);
    expect(submission.targets[0].fileComments).toHaveLength(1);
    expect(submission.targets[0].fileComments[0].body).toContain('src/order.ts:L10');
    expect(submission.targets[0].fileComments[0].body).toContain('src/events.ts:L22');
  });

  test('an old-side line outside the diff says its side and has no link: the link opens the head, where that number is another line', () => {
    const opened = (side: 'old' | 'new'): CodeAnnotation => ({ id: side, type: 'comment', scope: 'line', filePath: 'src/order.ts', lineStart: 20, lineEnd: 20, side, text: 'Why?', outsideDiff: true, anchorText: 'const x = 1;', createdAt: 1 });
    const body = (side: 'old' | 'new') =>
      buildReviewSubmission([opened(side)], [], 'https://github.com/acme/widgets/pull/42', new Set(['src/order.ts']), { number: 42, title: 'T', repo: 'acme/widgets' }, undefined, 'github', () => 'https://head.example/#L20').targets[0].fileScopedBody;
    expect(body('old')).toContain('L20, old side');
    expect(body('old')).not.toContain('https://head.example');
    expect(body('new')).toContain('https://head.example/#L20');
  });

  test('posts out-of-hunk Call Flow feedback in the review body, not as a fake inline comment', () => {
    const annotation: CodeAnnotation = {
      id: 'flow-outside',
      type: 'comment',
      scope: 'file',
      filePath: 'src/order.ts',
      lineStart: 1,
      lineEnd: 1,
      side: 'new',
      text: 'This existing call is part of the problem.',
      createdAt: 1,
      callFlowTargets: [{
        treePath: 'checkout:0/existing:0',
        entry: 'checkout()',
        label: 'existingCall()',
        filePath: 'src/order.ts',
        lineStart: 200,
        lineEnd: 200,
        side: 'new',
      }],
    };

    const submission = buildReviewSubmission(
      [annotation],
      [],
      'https://github.com/acme/widgets/pull/42',
      new Set(['src/order.ts']),
      { number: 42, title: 'Flow', repo: 'acme/widgets' },
    );

    expect(submission.targets[0].fileComments).toHaveLength(0);
    expect(submission.targets[0].fileScopedBody).toContain('This existing call is part of the problem.');
    expect(submission.targets[0].fileScopedBody).toContain('src/order.ts:L200');
  });

  test('posts a source-less Call Flow step in the review body', () => {
    const annotation: CodeAnnotation = {
      id: 'flow-structural',
      type: 'comment',
      scope: 'general',
      filePath: '',
      lineStart: 0,
      lineEnd: 0,
      side: 'new',
      text: 'This branch is the important part.',
      createdAt: 1,
      callFlowTargets: [{
        treePath: 'checkout:0/branch:0',
        entry: 'checkout()',
        label: 'if (authorized)',
        side: 'new',
      }],
    };

    const submission = buildReviewSubmission(
      [annotation],
      [],
      'https://github.com/acme/widgets/pull/42',
      new Set(),
      { number: 42, title: 'Flow', repo: 'acme/widgets' },
    );

    expect(submission.targets[0].fileComments).toHaveLength(0);
    expect(submission.targets[0].fileScopedBody).toContain('This branch is the important part.');
    expect(submission.targets[0].fileScopedBody).toContain('inferred step');
  });
});

describe('file-scoped comments on GitHub (#1599)', () => {
  const PR_URL = 'https://github.com/acme/widgets/pull/42';
  const meta = { number: 42, title: 'Files', repo: 'acme/widgets' };
  const base = { type: 'comment' as const, side: 'new' as const, createdAt: 1, prUrl: PR_URL };
  const annotations: CodeAnnotation[] = [
    { ...base, id: 'f1', scope: 'file', filePath: 'src/a.ts', lineStart: 1, lineEnd: 1, text: 'Split this file.' },
    { ...base, id: 'f2', scope: 'file', filePath: 'src/a.ts', lineStart: 1, lineEnd: 1, text: 'Wrong directory.' },
    { ...base, id: 'g', scope: 'general', filePath: '', lineStart: 0, lineEnd: 0, text: 'Overall fine.' },
    { ...base, id: 'old', scope: 'line', filePath: 'src/b.ts', lineStart: 3, lineEnd: 3, text: 'Stale remark', outdated: true },
  ];
  const paths = new Set(['src/a.ts', 'src/b.ts']);

  test.each(['github', 'gitlab'] as const)('%s posts each file comment as a file-level thread and leaves it out of the body', (platform) => {
    const [target] = buildReviewSubmission(annotations, [], PR_URL, paths, meta, undefined, platform).targets;
    expect(target.fileLevelComments).toEqual([
      { path: 'src/a.ts', body: 'Split this file.' },
      { path: 'src/a.ts', body: 'Wrong directory.' },
    ]);
    expect(target.fileScopedBody).not.toContain('Split this file.');
    expect(target.fileScopedBody).not.toContain('Wrong directory.');
    // General and outdated line comments still ride the body, as before.
    expect(target.fileScopedBody).toContain('Overall fine.');
    expect(target.fileScopedBody).toContain('Stale remark');
    expect(target.fileComments).toHaveLength(0);
  });

  test('Bitbucket and an unknown platform keep folding file comments into the body', () => {
    for (const platform of ['bitbucket', undefined] as const) {
      const [target] = buildReviewSubmission(annotations, [], PR_URL, paths, meta, undefined, platform).targets;
      expect(target.fileLevelComments).toEqual([]);
      expect(target.fileScopedBody).toContain('**src/a.ts:** Split this file.');
      expect(target.fileScopedBody).toContain('**src/a.ts:** Wrong directory.');
    }
  });

  test('a GitHub COMMENT with only file-level comments still carries a body', () => {
    expect(buildPlatformReviewBody('comment', 'github', '', {
      fileComments: [],
      fileLevelComments: [{ path: 'src/a.ts', body: 'Split this file.' }],
      fileScopedBody: '',
    })).toBe('See inline comments.');
  });

  test('the request carries file-level comments; a narrowed retry never resends them', () => {
    const target: SubmissionTarget = {
      prUrl: PR_URL, prNumber: 42, prTitle: 'Files', prRepo: 'acme/widgets',
      fileComments: [inlineComment],
      fileLevelComments: [{ path: 'src/a.ts', body: 'Split this file.' }],
      fileScopedBody: '', fileCount: 1, annotationCount: 2, status: 'pending',
    };
    expect(buildPRActionRequest('comment', 'Body', target).fileLevelComments).toEqual(target.fileLevelComments);
    const retried = buildPRActionRequest('comment', 'Body', {
      ...target,
      status: 'partial',
      partial: {
        status: 'partial', postedFileCommentCount: 0,
        failedFileComments: [{ comment: inlineComment, error: 'rejected' }],
        reviewBodyPosted: true, approval: 'not-requested',
        retry: { action: 'comment', fileComments: [inlineComment] },
      },
    });
    expect(retried.fileLevelComments).toBeUndefined();
  });
});

describe('comments made in a Markdown preview', () => {
  const previewComment: CodeAnnotation = {
    id: 'md-1',
    type: 'comment',
    scope: 'file',
    filePath: 'docs/guide.md',
    lineStart: 1,
    lineEnd: 1,
    side: 'new',
    text: 'Link the installer page.',
    createdAt: 1,
    markdownPreview: { originalText: 'new installer', view: 'diff', diffContext: 'added' },
  };

  // The quote is rendered text, which maps to no line: never inline, never a
  // file-level thread, always the review body with the quote.
  for (const platform of ['github', 'gitlab', 'bitbucket'] as const) {
    test(`go into the review body with their quote (${platform})`, () => {
      const submission = buildReviewSubmission(
        [previewComment],
        [],
        'https://example.com/pr/1',
        new Set(['docs/guide.md']),
        { number: 1, title: 'Docs', repo: 'acme/docs' },
        undefined,
        platform,
      );
      const target = submission.targets[0];
      expect(target.fileComments).toEqual([]);
      expect(target.fileLevelComments).toEqual([]);
      expect(target.fileScopedBody).toContain('docs/guide.md');
      expect(target.fileScopedBody).toContain('> new installer');
      expect(target.fileScopedBody).toContain('Link the installer page.');
    });
  }
});

// #2588: an outside tool's context notes are words for the reviewer, never
// comments posted under the reviewer's name. What regresses: Post Comments
// sends them inline, as file threads, in the body, or counts them.
describe('context notes are never posted', () => {
  const PR_URL = 'https://github.com/acme/widgets/pull/42';
  const meta = { number: 42, title: 'Retries', repo: 'acme/widgets' };
  const base = { type: 'comment' as const, side: 'new' as const, createdAt: 1, prUrl: PR_URL };
  const note = { source: 'why', role: 'context' as const };
  const annotations: CodeAnnotation[] = [
    { ...base, ...note, id: 'n1', scope: 'line', filePath: 'src/a.ts', lineStart: 3, lineEnd: 4, text: 'Retries moved here.' },
    { ...base, ...note, id: 'n2', scope: 'file', filePath: 'src/b.ts', lineStart: 0, lineEnd: 0, text: 'Split from a.ts.' },
    { ...base, ...note, id: 'n3', scope: 'line', filePath: 'src/a.ts', lineStart: 9, lineEnd: 9, text: 'Old wording.', outdated: true },
    { ...base, id: 'mine', scope: 'line', filePath: 'src/a.ts', lineStart: 3, lineEnd: 3, text: 'Cap the retries.' },
  ];
  const paths = new Set(['src/a.ts', 'src/b.ts']);

  test.each(['github', 'gitlab', 'bitbucket'] as const)('%s gets only the reviewer\'s comment', (platform) => {
    const plan = buildReviewSubmission(annotations, [], PR_URL, paths, meta, undefined, platform);
    expect(plan.targets).toHaveLength(1);
    const [target] = plan.targets;
    const posted = JSON.stringify([target.fileComments, target.fileLevelComments, target.fileScopedBody]);
    expect(posted).toContain('Cap the retries.');
    for (const words of ['Retries moved here.', 'Split from a.ts.', 'Old wording.']) expect(posted).not.toContain(words);
    expect(target.annotationCount).toBe(1);
    expect(target.fileCount).toBe(1);
  });

  test('a review of context notes alone posts nothing', () => {
    const plan = buildReviewSubmission(annotations.filter((a) => a.role === 'context'), [], PR_URL, paths, meta, undefined, 'github');
    expect(plan).toEqual({ targets: [], orphans: [] });
  });

  test('a full-stack context note is not offered as an orphan to copy', () => {
    const plan = buildReviewSubmission([{ ...annotations[0], diffScope: 'full-stack' }], [], PR_URL, paths, meta, undefined, 'github');
    expect(plan.orphans).toEqual([]);
  });
});
