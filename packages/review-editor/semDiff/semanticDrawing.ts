import { processFile, type FileDiffMetadata } from '@pierre/diffs';
import type { SemanticDiffOperation } from '@plannotator/sem-jiff';
import type { SemDiffResult } from './semDiffClient';

/**
 * How a file's semantic result is drawn: the engine's patch over both whole texts, with its
 * operations and folds on the diff Pierre draws. One builder for every view that draws a file
 * semantically (All changes and the file's own tab), so a file looks the same in each.
 *
 * `cacheKey` must be minted by the caller from the file's content (Pierre's render and highlight
 * caches compare nothing but it). `origin` marks an operation for Power Up; absent leaves it as is.
 * Null when the engine's patch cannot be drawn over the texts (the plain diff stays).
 */
export function semanticFileDiff(
  result: SemDiffResult,
  file: { path: string; oldPath?: string },
  oldText: string,
  newText: string,
  cacheKey: string,
  origin?: (op: SemDiffResult['semanticOperations'][number], index: number) => SemDiffResult['semanticOperations'][number],
): FileDiffMetadata | null {
  let semantic: FileDiffMetadata | null | undefined;
  try {
    semantic = processFile(result.patch, {
      oldFile: { name: file.oldPath || file.path, contents: oldText },
      newFile: { name: file.path, contents: newText },
    });
  } catch {
    return null;
  }
  if (!semantic || semantic.isPartial) return null;
  const operations = origin ? result.semanticOperations.map(origin) : result.semanticOperations;
  Object.assign(semantic, { semanticOperations: operations, semanticFolds: result.semanticFolds });
  semantic.cacheKey = cacheKey;
  return semantic;
}

/** The engine's operations a semantic diff carries (for the minimap's notes). */
export function semanticOperationsOf(fileDiff: FileDiffMetadata): readonly SemanticDiffOperation[] {
  return (fileDiff as { semanticOperations?: readonly SemanticDiffOperation[] }).semanticOperations ?? [];
}

/** Old-side lines something sits on: [from, to], both ends included. */
export type HeldRange = readonly [number, number];

/**
 * Old-side lines that keep a moved block open: line comments on the old side, notes drawn under
 * old lines (`deletions` annotations) and a selection that starts or ends on the old side.
 */
export function heldOldLines(
  drawnNotes: readonly { side: string; lineNumber: number }[] | undefined,
  comments: readonly { side?: string; scope?: string; lineStart: number; lineEnd: number }[],
  selection: { start: number; end: number; side?: string; endSide?: string } | null | undefined,
): HeldRange[] {
  const held: HeldRange[] = (drawnNotes ?? []).filter((a) => a.side === 'deletions').map((a) => [a.lineNumber, a.lineNumber]);
  for (const a of comments) if (a.side === 'old' && (a.scope ?? 'line') === 'line') held.push([a.lineStart, a.lineEnd]);
  if (selection) {
    const { start, end, side, endSide } = selection;
    if (side === 'deletions') held.push([start, (endSide ?? side) === 'deletions' ? end : start]);
    else if (endSide === 'deletions') held.push([end, end]);
  }
  return held;
}

/**
 * The semantic diff with every fold that holds one of `held` drawn open, so a comment, a note or
 * the selection is never hidden inside a folded move. The same object when nothing is held; else
 * a copy with its own cache key (`<key>:open<starts>`).
 */
export function openHeldFolds(fileDiff: FileDiffMetadata, held: readonly HeldRange[], fallbackKey: string): FileDiffMetadata {
  const folds = (fileDiff as { semanticFolds?: readonly { old: { start: number; end: number } }[] }).semanticFolds;
  if (!folds?.length) return fileDiff;
  const kept = folds.filter((fold) => !held.some(([from, to]) => Math.min(from, to) <= fold.old.end && Math.max(from, to) >= fold.old.start));
  if (kept.length === folds.length) return fileDiff;
  return { ...fileDiff, semanticFolds: kept.length > 0 ? kept : undefined, cacheKey: `${fileDiff.cacheKey ?? fallbackKey}:open${folds.map((fold) => (kept.includes(fold) ? '' : fold.old.start)).join('.')}` } as FileDiffMetadata;
}
