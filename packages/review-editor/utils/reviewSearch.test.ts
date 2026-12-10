import { describe, expect, it } from 'bun:test';

import {
  buildSearchIndex,
  findMatchesInIndex,
  findReviewSearchMatches,
  getReviewSearchSideLabel,
  groupReviewSearchMatches,
  type ReviewSearchableDiffFile,
} from './reviewSearch';

const diffFiles: ReviewSearchableDiffFile[] = [
  {
    path: 'src/alpha.ts',
    patch: [
      'diff --git a/src/alpha.ts b/src/alpha.ts',
      'index 1111111..2222222 100644',
      '--- a/src/alpha.ts',
      '+++ b/src/alpha.ts',
      '@@ -10,3 +10,4 @@ export function alpha() {',
      '-  const searchTerm = oldValue;',
      '+  const searchTerm = newValue;',
      '   return searchTerm;',
      '+  console.log(searchTerm);',
      ' }',
    ].join('\n'),
    additions: 2,
    deletions: 1,
  },
  {
    path: 'src/beta.ts',
    patch: [
      'diff --git a/src/beta.ts b/src/beta.ts',
      'index 3333333..4444444 100644',
      '--- a/src/beta.ts',
      '+++ b/src/beta.ts',
      '@@ -1,2 +1,2 @@',
      '-export const beta = () => "before";',
      '+export const beta = () => "searchTerm";',
    ].join('\n'),
    additions: 1,
    deletions: 1,
  },
];

describe('reviewSearch', () => {
  it('returns no matches for empty queries', () => {
    expect(findReviewSearchMatches(diffFiles, '')).toEqual([]);
    expect(findReviewSearchMatches(diffFiles, '   ')).toEqual([]);
  });

  it('finds matches across multiple files and diff sides', () => {
    const matches = findReviewSearchMatches(diffFiles, 'searchterm');

    expect(matches).toHaveLength(5);
    expect(matches.map(match => [match.filePath, match.side, match.lineNumber])).toEqual([
      ['src/alpha.ts', 'deletion', 10],
      ['src/alpha.ts', 'addition', 10],
      ['src/alpha.ts', 'context', 11],
      ['src/alpha.ts', 'addition', 12],
      ['src/beta.ts', 'addition', 1],
    ]);
  });

  it('matches case-insensitively and keeps snippet context', () => {
    const [match] = findReviewSearchMatches(diffFiles, 'SEARCHTERM');

    expect(match).toBeDefined();
    expect(match.text).toContain('searchTerm');
    expect(match.snippet).toContain('searchTerm');
  });

  it('preserves both new and old line numbers for context matches', () => {
    const contextMatch = findReviewSearchMatches(diffFiles, 'return').find(match => match.side === 'context');

    expect(contextMatch).toBeDefined();
    expect(contextMatch?.lineNumber).toBe(11);
    expect(contextMatch?.altLineNumber).toBe(11);
  });

  it('groups matches by file in original file order', () => {
    const matches = findReviewSearchMatches(diffFiles, 'searchterm');
    const groups = groupReviewSearchMatches(diffFiles, matches);

    expect(groups).toHaveLength(2);
    expect(groups.map(group => [group.filePath, group.fileIndex, group.matches.length])).toEqual([
      ['src/alpha.ts', 0, 4],
      ['src/beta.ts', 1, 1],
    ]);
  });

  it('searches only the visible paths and can reuse the index after clearing', () => {
    const index = buildSearchIndex(diffFiles);
    const filtered = findMatchesInIndex(index, 'searchTerm', new Set(['src/beta.ts']));
    expect(filtered).toHaveLength(1);
    expect(filtered[0].filePath).toBe('src/beta.ts');
    expect(findMatchesInIndex(index, 'searchTerm')).toHaveLength(5);
  });

  it('numbers a hit after a bare blank context row in a CRLF patch like the drawn diff', () => {
    const patch = [
      'diff --git a/src/pier.ts b/src/pier.ts',
      'index 1111111..2222222 100644',
      '--- a/src/pier.ts',
      '+++ b/src/pier.ts',
      '@@ -1,5 +1,5 @@',
      ' export const PIER = "north";',
      '',
      '-export const DEPTH = 7;',
      '+export const DEPTH = 8;',
      ' export const LIGHTS = 4;',
      ' export const CRANES = 2;',
      '',
    ].join('\r\n');
    const files = [{ path: 'src/pier.ts', patch, additions: 1, deletions: 1 }];
    expect(findReviewSearchMatches(files, 'DEPTH').map(match => [match.side, match.lineNumber])).toEqual([
      ['deletion', 3],
      ['addition', 3],
    ]);
    const cranes = findReviewSearchMatches(files, 'CRANES');
    expect(cranes.map(match => [match.side, match.lineNumber, match.altLineNumber])).toEqual([['context', 5, 5]]);
  });

  it('finds a changed line that starts like a file header and numbers what follows it', () => {
    // A removed `-- comment` (SQL) is `--- comment` in the patch and an added
    // one is `+++ comment`; both are hunk content, not file headers.
    const patch = [
      'diff --git a/schema.sql b/schema.sql',
      'index 1111111..2222222 100644',
      '--- a/schema.sql',
      '+++ b/schema.sql',
      '@@ -1,4 +1,4 @@',
      ' select 1;',
      '--- old comment',
      '-select 3;',
      '+select 3;',
      '+++ new comment',
      ' select 4;',
    ].join('\n');
    const files = [{ path: 'schema.sql', patch, additions: 2, deletions: 2 }];
    expect(findReviewSearchMatches(files, 'comment').map(match => [match.side, match.lineNumber])).toEqual([
      ['deletion', 2],
      ['addition', 3],
    ]);
    expect(findReviewSearchMatches(files, 'select 4').map(match => [match.side, match.lineNumber, match.altLineNumber])).toEqual([
      ['context', 4, 4],
    ]);
  });

  it('finds a real deletion that looks like a format-patch signature and ignores the trailer', () => {
    const patch = [
      'diff --git a/notes.txt b/notes.txt',
      '--- a/notes.txt',
      '+++ b/notes.txt',
      '@@ -1 +1 @@',
      '-- ',
      '+note',
      '-- ',
      '2.50.0',
      '',
    ].join('\n');
    const files = [{ path: 'notes.txt', patch, additions: 1, deletions: 1 }];

    expect(findReviewSearchMatches(files, '-').map(match => [match.side, match.lineNumber])).toEqual([
      ['deletion', 1],
    ]);
  });

  it('searches successive hunks with empty sides and uncounted no-newline markers', () => {
    const patch = [
      'diff --git a/notes.txt b/notes.txt',
      '--- a/notes.txt',
      '+++ b/notes.txt',
      '@@ -3 +2,0 @@',
      '-old note',
      '@@ -7 +6 @@',
      '-last old note',
      '\\ No newline at end of file',
      '+last new note',
      '\\ No newline at end of file',
    ].join('\n');
    const files = [{ path: 'notes.txt', patch, additions: 1, deletions: 2 }];

    expect(findReviewSearchMatches(files, 'note').map(match => [match.side, match.lineNumber])).toEqual([
      ['deletion', 3],
      ['deletion', 7],
      ['addition', 6],
    ]);
  });

  it('returns short labels for diff sides', () => {
    expect(getReviewSearchSideLabel('addition')).toBe('new');
    expect(getReviewSearchSideLabel('deletion')).toBe('old');
    expect(getReviewSearchSideLabel('context')).toBe('ctx');
  });
});
