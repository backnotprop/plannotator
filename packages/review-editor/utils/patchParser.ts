import { withBlankContextPrefixes } from '@plannotator/core/diff-files';

/**
 * Extract line content from a unified diff patch by line number range and side.
 * A blank context row that lost its leading space counts as a row, as it does
 * in the drawn diff, so the quoted code matches the line numbers shown.
 */
export function extractLinesFromPatch(
  patch: string,
  lineStart: number,
  lineEnd: number,
  side: 'old' | 'new'
): string {
  const lines = withBlankContextPrefixes(patch).split('\n');
  const result: string[] = [];

  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;

  for (const line of lines) {
    if (line.startsWith('diff ')) {
      inHunk = false;
      continue;
    }

    // Parse hunk header: @@ -oldStart,oldCount +newStart,newCount @@
    const hunkMatch = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunkMatch) {
      oldLine = parseInt(hunkMatch[1], 10) - 1;
      newLine = parseInt(hunkMatch[2], 10) - 1;
      inHunk = true;
      continue;
    }

    // Skip the file header before the first hunk. Inside one, a removed line
    // such as "-- comment" is "--- comment" and is content, not a header.
    if (!inHunk) continue;

    const prefix = line[0];
    const content = line.substring(1);

    if (prefix === ' ') {
      // Context line — exists on both sides
      oldLine++;
      newLine++;
      const lineNum = side === 'old' ? oldLine : newLine;
      if (lineNum >= lineStart && lineNum <= lineEnd) {
        result.push(content);
      }
    } else if (prefix === '-') {
      // Deletion — old side only
      oldLine++;
      if (side === 'old' && oldLine >= lineStart && oldLine <= lineEnd) {
        result.push(content);
      }
    } else if (prefix === '+') {
      // Addition — new side only
      newLine++;
      if (side === 'new' && newLine >= lineStart && newLine <= lineEnd) {
        result.push(content);
      }
    }
  }

  return result.join('\n');
}

// Shared with the Plannotator Inbox store, which refuses a guided-review comment outside its patch.
export { isLineRangeInPatch } from '@plannotator/shared/diff-files';
