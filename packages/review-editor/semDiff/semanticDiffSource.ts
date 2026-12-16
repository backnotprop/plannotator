import { isContentlessBinaryPatch, isOversizedReviewStubPatch } from '@plannotator/core/diff-paths';
import type { SemanticDiffBinaryChange, SemanticDiffChange, SemanticDiffResponse, SemanticDiffUnreadFile } from '@plannotator/shared/semantic-diff-types';
import type { SemDiffClient, SemDiffOpinionRequest } from './semDiffClient';
import { semDiffRows } from './semDiffChanges';

export interface SemanticDiffSourceFile {
  path: string;
  oldPath?: string | null;
  /** The file's own patch: a binary one becomes a binary row. */
  patch?: string;
  /** added, deleted, renamed or modified, from the patch. */
  status?: string;
}

/** Binary files in the patch, as the list's binary rows (a file the review declined to read for its size is not one). */
export function binaryChangesOf(files: readonly SemanticDiffSourceFile[]): SemanticDiffBinaryChange[] {
  return files
    .filter((file) => file.patch != null && isContentlessBinaryPatch(file.patch) && !isOversizedReviewStubPatch(file.patch))
    .map((file) => ({
      changeType: 'binary' as const,
      filePath: file.path,
      oldFilePath: file.oldPath && file.oldPath !== file.path ? file.oldPath : null,
      fileStatus: file.status ?? null,
    }));
}

export type ReadFileContents = (
  file: SemanticDiffSourceFile,
  signal: AbortSignal,
) => Promise<{ oldContent: string | null; newContent: string | null } | null>;

type Source = (signal?: AbortSignal) => Promise<SemanticDiffResponse>;

const MAX_FILES = 400;
export const SEM_DIFF_MAX_CHARS = 2_000_000;
const CONCURRENCY = 8;

let source: Source | null = null;

export function setSemanticDiffSource(next: Source | null): void {
  source = next;
}

export async function loadReviewSemanticDiff(signal?: AbortSignal): Promise<SemanticDiffResponse> {
  if (!source) throw new Error('Semantic diff is not available');
  return source(signal);
}

export async function computeReviewSemanticDiff(
  files: readonly SemanticDiffSourceFile[],
  client: SemDiffClient,
  read: ReadFileContents,
  signal: AbortSignal,
  generated: ReadonlySet<string> = new Set(),
  opinion?: SemDiffOpinionRequest,
): Promise<SemanticDiffResponse> {
  const binaryChanges = binaryChangesOf(files);
  // A binary file with a code extension (`app.min.js`) is its binary row only: the engine never reads it.
  const binary = new Set(binaryChanges.map((change) => change.filePath));
  const supported = files.filter((file) => client.supports(file.path) && !binary.has(file.path)).slice(0, MAX_FILES);
  const unread: SemanticDiffUnreadFile[] = supported.filter((file) => generated.has(file.path)).map((file) => ({ path: file.path, reason: 'generated' }));
  const targets = supported.filter((file) => !generated.has(file.path));
  const perFile: SemanticDiffChange[][] = targets.map(() => []);
  const orphansPerFile: number[] = targets.map(() => 0);
  let next = 0;
  const work = async () => {
    while (next < targets.length && !signal.aborted) {
      const index = next++;
      const file = targets[index]!;
      const contents = await read(file, signal).catch(() => null);
      if (signal.aborted) return;
      if (!contents) {
        unread.push({ path: file.path, reason: 'unreadable' });
        continue;
      }
      if (contents.oldContent == null && contents.newContent == null) continue;
      // A new file is read against nothing, a deleted one the other way: each of its declarations is a row.
      const oldContent = contents.oldContent ?? '';
      const newContent = contents.newContent ?? '';
      // A new or deleted file too big for the engine, or too slow, simply has no rows: it is not a file that could not be read.
      const whole = contents.oldContent == null || contents.newContent == null;
      if (oldContent.length + newContent.length > SEM_DIFF_MAX_CHARS) {
        if (!whole) unread.push({ path: file.path, reason: 'too-large' });
        continue;
      }
      const plain = await client.attempt(file.path, oldContent, newContent, signal, undefined, true);
      if (plain.failed && !whole) unread.push({ path: file.path, reason: 'timed-out' });
      const powered = opinion && !plain.failed && contents.oldContent != null && contents.newContent != null
        ? await client.attempt(file.path, oldContent, newContent, signal, opinion)
        : null;
      const links = powered?.result?.secondOpinion?.state === 'ok' ? powered.result.secondOpinion.links : [];
      const result = links.length > 0 ? powered!.result : plain.result;
      // Every file the engine read is listed, not only those with something to draw.
      const operations = result?.semanticOperations ?? plain.operations;
      if (!operations) continue;
      const rows = semDiffRows(file.path, operations, oldContent, newContent, file.oldPath ?? null, links);
      perFile[index] = rows.changes;
      orphansPerFile[index] = rows.orphans;
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, work));
  const changes = perFile.flat();
  const count = (type: string) => changes.filter((change) => change.changeType === type).length;
  return {
    status: 'ok',
    summary: {
      fileCount: perFile.filter((list, index) => list.length > 0 || orphansPerFile[index]! > 0).length + binaryChanges.length,
      added: count('added'),
      modified: count('modified'),
      deleted: count('deleted'),
      moved: count('moved'),
      renamed: count('renamed'),
      reordered: count('reordered'),
      binary: binaryChanges.length,
      orphan: orphansPerFile.reduce((sum, n) => sum + n, 0),
      total: changes.length + binaryChanges.length,
    },
    changes,
    binaryChanges,
    ...(unread.length > 0 && { unreadFiles: unread }),
  };
}
