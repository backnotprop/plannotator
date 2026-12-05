import { describe, expect, it } from 'bun:test';
import { exportReviewFeedback, GLOBAL_COMMENTS_HEADING, GUIDE_PROSE_COMMENTS_HEADING } from './exportFeedback';
import type { CodeAnnotation } from '@plannotator/ui/types';

/**
 * The review-level note produced by the Send control's "Send with additional
 * feedback" action is a scope:'general' CodeAnnotation. These guard the export
 * shape it depends on — the whole feature rides the existing ## Global comments
 * section, with no new export code.
 */

const note = (text: string): CodeAnnotation => ({
  id: 'review-note-1',
  type: 'comment',
  scope: 'general',
  filePath: '',
  lineStart: 0,
  lineEnd: 0,
  side: 'new',
  text,
  createdAt: 1,
});

const lineComment = (): CodeAnnotation => ({
  id: 'c1',
  type: 'comment',
  filePath: 'src/index.ts',
  lineStart: 10,
  lineEnd: 10,
  side: 'new',
  text: 'this branch is unreachable',
  createdAt: 2,
});

describe('exportReviewFeedback - review-level note', () => {
  // Guards giving the note a filePath or scope:'line', which would export it as
  // a comment on a file that is not in the diff (and create a group for "").
  it('renders under ## Global comments and creates no file group', () => {
    const output = exportReviewFeedback([note('rebase before merging')]);
    const generalIndex = output.indexOf('## Global comments');
    expect(generalIndex).toBeGreaterThan(-1);
    expect(output.indexOf('rebase before merging')).toBeGreaterThan(generalIndex);
    // No group header for the empty sentinel path.
    expect(output).not.toContain('## \n');
    expect(output).not.toMatch(/^## $/m);
  });

  // Guards the general/placed partition being bypassed, which would drop one
  // side or the other when a note is sent together with annotations.
  it('co-exists with placed annotations: both the file group and General survive', () => {
    const output = exportReviewFeedback([lineComment(), note('and split the migration')]);
    expect(output).toContain('## src/index.ts');
    expect(output).toContain('this branch is unreachable');
    expect(output).toContain('## Global comments');
    expect(output).toContain('and split the migration');
  });

  it('a note alone is real feedback, not the empty-review message', () => {
    const output = exportReviewFeedback([note('ship it after the docs land')]);
    expect(output).not.toContain('No feedback provided.');
  });
});

describe('exportReviewFeedback - comments on the guide', () => {
  const onGuide = (id: string, text: string, originalText: string, chapter?: string): CodeAnnotation => ({
    ...note(text),
    id,
    guideProse: { originalText, ...(chapter ? { chapter } : {}) },
  });

  it('lists them after the global comments, overview first, each chapter once, each under its quote', () => {
    const output = exportReviewFeedback([
      onGuide('g1', 'Why is this likely?', 'the failure is rare', 'Risk 1: Retries'),
      note('rebase before merging'),
      onGuide('g2', 'Name the service.', 'an internal service'),
      onGuide('g3', 'Which alert?', 'operators notice\nwithin minutes', 'Risk 1: Retries'),
    ]);
    const at = (s: string) => output.indexOf(s);
    expect(at(`## ${GLOBAL_COMMENTS_HEADING}`)).toBeLessThan(at(`## ${GUIDE_PROSE_COMMENTS_HEADING}`));
    expect(at('rebase before merging')).toBeLessThan(at(`## ${GUIDE_PROSE_COMMENTS_HEADING}`));
    expect(at(`## ${GUIDE_PROSE_COMMENTS_HEADING}`)).toBeLessThan(at('### Overview'));
    expect(at('### Overview')).toBeLessThan(at('> an internal service\n\nName the service.'));
    expect(at('Name the service.')).toBeLessThan(at('### Risk 1: Retries'));
    expect(output.split('### Risk 1: Retries').length).toBe(2);
    expect(output).toContain('> the failure is rare\n\nWhy is this likely?');
    expect(output).toContain('> operators notice\n> within minutes\n\nWhich alert?');
  });

  it('without plain global comments writes no empty Global comments heading', () => {
    const output = exportReviewFeedback([onGuide('g1', 'Why?', 'the words')]);
    expect(output).not.toContain(`## ${GLOBAL_COMMENTS_HEADING}`);
    expect(output).toContain(`## ${GUIDE_PROSE_COMMENTS_HEADING}`);
  });
});
