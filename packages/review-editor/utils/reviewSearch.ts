import { withBlankContextPrefixes } from '@plannotator/core/diff-files';

export type ReviewSearchSide = 'addition' | 'deletion' | 'context';

const SNIPPET_CONTEXT = 28;

export interface ReviewSearchableDiffFile {
  path: string;
  oldPath?: string;
  patch: string;
  additions: number;
  deletions: number;
}

export interface ReviewSearchMatch {
  id: string;
  filePath: string;
  side: ReviewSearchSide;
  lineNumber: number;
  altLineNumber?: number;
  text: string;
  matchStart: number;
  matchEnd: number;
  snippet: string;
}

export interface ReviewSearchFileGroup {
  filePath: string;
  fileIndex: number;
  matches: ReviewSearchMatch[];
}

export interface SearchableLine {
  filePath: string;
  side: ReviewSearchSide;
  lineNumber: number;
  altLineNumber?: number;
  text: string;
  normalizedText: string;
}

function buildSearchableLinesForPatch(file: ReviewSearchableDiffFile): SearchableLine[] {
  // A blank context row that lost its leading space is a row, as in the drawn diff.
  const lines = withBlankContextPrefixes(file.patch).split('\n');
  const searchableLines: SearchableLine[] = [];

  let oldLine = 0;
  let newLine = 0;
  let oldLeft = 0;
  let newLeft = 0;

  for (const line of lines) {
    const hunkMatch = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (hunkMatch) {
      oldLine = parseInt(hunkMatch[1], 10) - 1;
      oldLeft = Number(hunkMatch[2] ?? '1');
      newLine = parseInt(hunkMatch[3], 10) - 1;
      newLeft = Number(hunkMatch[4] ?? '1');
      continue;
    }

    if (line.startsWith('diff ')) {
      oldLeft = newLeft = 0;
      continue;
    }
    // A format-patch signature can look like a deletion after the last hunk.
    if (oldLeft === 0 && newLeft === 0) continue;

    const prefix = line[0];
    const text = line.slice(1);
    if (prefix === ' ' && oldLeft > 0 && newLeft > 0) {
      oldLine += 1;
      newLine += 1;
      oldLeft -= 1;
      newLeft -= 1;
      searchableLines.push({
        filePath: file.path,
        side: 'context',
        lineNumber: newLine,
        altLineNumber: oldLine,
        text,
        normalizedText: text.toLowerCase(),
      });
      continue;
    }

    if (prefix === '-' && oldLeft > 0) {
      oldLine += 1;
      oldLeft -= 1;
      searchableLines.push({
        filePath: file.path,
        side: 'deletion',
        lineNumber: oldLine,
        text,
        normalizedText: text.toLowerCase(),
      });
      continue;
    }

    if (prefix === '+' && newLeft > 0) {
      newLine += 1;
      newLeft -= 1;
      searchableLines.push({
        filePath: file.path,
        side: 'addition',
        lineNumber: newLine,
        text,
        normalizedText: text.toLowerCase(),
      });
    }
  }

  return searchableLines;
}

export function buildSearchIndex(files: ReviewSearchableDiffFile[]): SearchableLine[] {
  return files.flatMap(file => buildSearchableLinesForPatch(file));
}

function buildSnippet(text: string, start: number, end: number): string {
  const snippetStart = Math.max(0, start - SNIPPET_CONTEXT);
  const snippetEnd = Math.min(text.length, end + SNIPPET_CONTEXT);
  const prefix = snippetStart > 0 ? '...' : '';
  const suffix = snippetEnd < text.length ? '...' : '';
  return `${prefix}${text.slice(snippetStart, snippetEnd)}${suffix}`;
}

export function findMatchesInIndex(index: SearchableLine[], query: string, visiblePaths?: ReadonlySet<string>): ReviewSearchMatch[] {
  const trimmedQuery = query.trim();
  if (!trimmedQuery) return [];

  const normalizedQuery = trimmedQuery.toLowerCase();
  const matches: ReviewSearchMatch[] = [];

  index.forEach((line) => {
    if (visiblePaths && !visiblePaths.has(line.filePath)) return;
    let fromIndex = 0;
    let matchCountForLine = 0;

    while (fromIndex <= line.normalizedText.length) {
      const matchStart = line.normalizedText.indexOf(normalizedQuery, fromIndex);
      if (matchStart === -1) break;

      const matchEnd = matchStart + normalizedQuery.length;
      matches.push({
        id: `${line.filePath}:${line.side}:${line.lineNumber}:${matchStart}:${matchCountForLine}`,
        filePath: line.filePath,
        side: line.side,
        lineNumber: line.lineNumber,
        altLineNumber: line.altLineNumber,
        text: line.text,
        matchStart,
        matchEnd,
        snippet: buildSnippet(line.text, matchStart, matchEnd),
      });

      matchCountForLine += 1;
      fromIndex = matchStart + Math.max(1, normalizedQuery.length);
    }
  });

  return matches;
}

export function findReviewSearchMatches(files: ReviewSearchableDiffFile[], query: string): ReviewSearchMatch[] {
  return findMatchesInIndex(buildSearchIndex(files), query);
}

export function groupReviewSearchMatches(
  files: ReviewSearchableDiffFile[],
  matches: ReviewSearchMatch[],
): ReviewSearchFileGroup[] {
  const fileIndexByPath = new Map(files.map((file, index) => [file.path, index]));
  const groups = new Map<string, ReviewSearchFileGroup>();

  matches.forEach((match) => {
    const existing = groups.get(match.filePath);
    if (existing) {
      existing.matches.push(match);
      return;
    }

    groups.set(match.filePath, {
      filePath: match.filePath,
      fileIndex: fileIndexByPath.get(match.filePath) ?? -1,
      matches: [match],
    });
  });

  return files
    .map((file, fileIndex) => groups.get(file.path) ?? null)
    .filter((group): group is ReviewSearchFileGroup => group !== null)
    .map(group => ({
      ...group,
      fileIndex: group.fileIndex >= 0 ? group.fileIndex : (fileIndexByPath.get(group.filePath) ?? -1),
    }));
}

export function getReviewSearchSideLabel(side: ReviewSearchSide): string {
  if (side === 'addition') return 'new';
  if (side === 'deletion') return 'old';
  return 'ctx';
}
