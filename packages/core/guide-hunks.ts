/**
 * Hunk-level placement in a guided review (#1908): a section's diff reference
 * may name some of a file's hunks (`sections[].diffs[].hunks`, guide snapshot
 * version 6), so one file can be split across chapters when it carries
 * unrelated changes. A reference without `hunks` keeps meaning the whole file.
 *
 * Hunks are numbered from 1, in the order the file's `@@` headers appear in
 * its patch. Browser-safe and dependency-free, so the guide format, the
 * viewer and the Pi extension (which vendors it) read the same numbering.
 */

import { countPatchChanges, parseDiffToFiles, type DiffFile } from "./diff-files";

/** The most hunk numbers one diff reference may carry. */
export const GUIDE_HUNKS_PER_REF_MAX = 500;

/** A file's patch cut at its hunk headers: the header lines, then each hunk with its `@@` line. */
interface PatchHunks {
  header: string[];
  hunks: string[][];
}

function splitPatchHunks(patch: string): PatchHunks {
  const header: string[] = [];
  const hunks: string[][] = [];
  for (const line of patch.split("\n")) {
    // Inside a hunk every content row starts with " ", "+", "-" or "\", so a
    // row that starts with "@@" is always a header (a combined diff's "@@@" too).
    if (line.startsWith("@@")) hunks.push([line]);
    else if (hunks.length > 0) hunks[hunks.length - 1]!.push(line);
    else header.push(line);
  }
  return { header, hunks };
}

/** How many hunks a file's patch has (0 for a binary file, a pure rename or a mode change). */
export function countPatchHunks(patch: string): number {
  let count = 0;
  for (const line of patch.split("\n")) if (line.startsWith("@@")) count += 1;
  return count;
}

/** How many hunks each file of a whole patch has, by path: what `validateGuideOutput` checks `hunks` against. */
export function guideHunkCounts(rawPatch: string): Map<string, number> {
  return new Map(parseDiffToFiles(rawPatch).map((file) => [file.path, countPatchHunks(file.patch)] as const));
}

/**
 * Hunk numbers as a reference should carry them: whole numbers from 1 to
 * `total` (when known), each once, ascending. Anything else is dropped.
 */
export function normalizeGuideHunks(raw: readonly unknown[], total?: number): number[] {
  const kept = new Set<number>();
  for (const value of raw) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) continue;
    if (total !== undefined && value > total) continue;
    kept.add(value);
  }
  return [...kept].sort((a, b) => a - b);
}

/**
 * The file's patch with only the hunks named (1-based), its header kept, so a
 * renderer draws just those hunks at their real line numbers. An empty list
 * or one that names every hunk returns the patch unchanged.
 */
export function slicePatchHunks(patch: string, hunks: readonly number[]): string {
  const split = splitPatchHunks(patch);
  const wanted = new Set(normalizeGuideHunks(hunks, split.hunks.length));
  if (wanted.size === 0 || wanted.size === split.hunks.length) return patch;
  const lines = [...split.header];
  split.hunks.forEach((hunk, i) => {
    if (wanted.has(i + 1)) lines.push(...hunk);
  });
  // A patch ends with a newline: keep the last row the slice ends on blank.
  if (lines[lines.length - 1] !== "" && patch.endsWith("\n")) lines.push("");
  return lines.join("\n");
}

/** A file as one chapter shows it: only some of its hunks (`shown`, out of `total`). */
export interface GuideHunkSlice {
  shown: number[];
  total: number;
}

/** A `DiffFile` cut to some of its hunks, with its counts redone; `slice` says which. */
export type GuideSlicedFile = DiffFile & { guideHunks?: GuideHunkSlice };

/**
 * The file cut to the hunks named. Returns the file itself (no `guideHunks`)
 * when nothing is named or every hunk is, so a whole-file reference draws
 * exactly as before; null when none of the numbers exists in this patch.
 */
export function sliceDiffFile(file: DiffFile, hunks: readonly number[] | undefined): GuideSlicedFile | null {
  if (!hunks || hunks.length === 0) return file;
  const total = countPatchHunks(file.patch);
  const shown = normalizeGuideHunks(hunks, total);
  if (shown.length === 0) return null;
  if (shown.length === total) return file;
  const patch = slicePatchHunks(file.patch, shown);
  return { ...file, patch, ...countPatchChanges(patch), guideHunks: { shown, total } };
}

/** "hunk 2 of 4", "hunks 1, 3 of 4", "hunks 2–5 of 7": how a partial file reads in a chapter. */
export function guideHunksLabel(slice: GuideHunkSlice): string {
  const runs: string[] = [];
  let start = slice.shown[0]!;
  let prev = start;
  for (const n of [...slice.shown.slice(1), Number.NaN]) {
    if (n === prev + 1) {
      prev = n;
      continue;
    }
    runs.push(start === prev ? String(start) : prev === start + 1 ? `${start}, ${prev}` : `${start}–${prev}`);
    start = prev = n;
  }
  return `${slice.shown.length === 1 ? "hunk" : "hunks"} ${runs.join(", ")} of ${slice.total}`;
}
