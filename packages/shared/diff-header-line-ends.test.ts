/**
 * A file in a patch starts at a Git header line, and lines are `\n` lines.
 * A multiline `^` also matches after a lone `\r`, U+2028 or U+2029, so a
 * changed line holding one of those before the text `diff --git a/p b/q` used
 * to split off a phantom file `q` and cut the real file's patch short (code
 * review's file list), and to count or offer `p`/`q` as changed files
 * (feedback archive, code navigation).
 *
 * The ordinary-input cases compare against main's multiline patterns, kept
 * here as the reference: ordinary and CRLF patches must parse exactly as
 * before.
 */
import { describe, expect, test } from "bun:test";
import { parseDiffToFiles } from "@plannotator/core/diff-files";
import { extractChangedFiles } from "./code-nav";
import { countChangedFiles } from "./feedback-archive";
import { prefixWorkspacePatchPaths } from "./review-workspace-node";

const fileWithLine = (line: string) =>
  [
    "diff --git a/src/real.ts b/src/real.ts",
    "index 1111111..2222222 100644",
    "--- a/src/real.ts",
    "+++ b/src/real.ts",
    "@@ -1,2 +1,3 @@",
    " const a = 1;",
    `+${line}`,
    " const b = 2;",
    "",
  ].join("\n");

const secondFile = [
  "diff --git a/docs/readme.md b/docs/readme.md",
  "index 3333333..4444444 100644",
  "--- a/docs/readme.md",
  "+++ b/docs/readme.md",
  "@@ -1 +1 @@",
  "-old",
  "+new",
  "",
].join("\n");

// main's patterns, the reference for ordinary input.
function referenceChunks(rawPatch: string): string[] {
  const matches = [...rawPatch.matchAll(/^diff --git /gm)];
  return matches.map((match, index) => rawPatch.slice(match.index ?? 0, matches[index + 1]?.index ?? rawPatch.length));
}
function referenceChangedFiles(patch: string): string[] {
  const set = new Set<string>();
  const re = /^diff --git a\/(.+?) b\/(.+)$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(patch)) !== null) {
    set.add(m[1]);
    set.add(m[2]);
  }
  return [...set];
}
function referenceCount(patch: string): number {
  const files = new Set<string>();
  const re = /^diff --git a\/(.+?) b\/(.+)$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(patch)) !== null) files.add(m[2]);
  return files.size;
}

describe("a diff --git inside a changed line is content, not a file", () => {
  for (const [name, separator] of [["a lone CR", "\r"], ["U+2028", String.fromCharCode(0x2028)], ["U+2029", String.fromCharCode(0x2029)]] as const) {
    const patch = fileWithLine(`const s = "x${separator}diff --git a/p b/q";`);
    test(`after ${name}: code review lists one file with all its lines`, () => {
      const files = parseDiffToFiles(patch);
      expect(files.map((f) => f.path)).toEqual(["src/real.ts"]);
      expect(files[0].patch).toBe(patch);
      expect(files[0].additions).toBe(1);
      expect(files[0].deletions).toBe(0);
    });
    test(`after ${name}: code navigation's changed files`, () => {
      expect(extractChangedFiles(patch)).toEqual(["src/real.ts"]);
    });
    test(`after ${name}: the feedback archive's file count`, () => {
      expect(countChangedFiles(patch)).toBe(1);
    });
  }
});

describe("a workspace prefix keeps a diff --git inside a changed line as content", () => {
  for (const [name, separator] of [["a lone CR", "\r"], ["U+2028", String.fromCharCode(0x2028)], ["U+2029", String.fromCharCode(0x2029)]] as const) {
    const line = `const s = "x${separator}diff --git a/p b/q";`;
    test(`after ${name}: the changed line is unchanged and the file header is prefixed`, () => {
      const result = prefixWorkspacePatchPaths(fileWithLine(line), "repo-a");
      expect(result).toContain("diff --git a/repo-a/src/real.ts b/repo-a/src/real.ts");
      expect(result).toContain("--- a/repo-a/src/real.ts");
      expect(result).toContain("+++ b/repo-a/src/real.ts");
      expect(result.split("\n")).toContain(`+${line}`);
    });
  }
});

test("review and navigation see the same workspace paths for combined diffs", () => {
  const patch = [
    "diff --cc f.md",
    "--- a/f.md",
    "+++ b/f.md",
    "@@@ -1 -1 +1 @@@",
    "- left",
    " -right",
    "+++ b/content",
    "diff --combined a/binary file",
    "Binary files differ",
    "",
  ].join("\n");
  const prefixed = prefixWorkspacePatchPaths(patch, "repo-a");
  const paths = ["repo-a/f.md", "repo-a/a/binary file"];
  expect(extractChangedFiles(prefixed)).toEqual(paths);
  expect(parseDiffToFiles(prefixed).map((file) => file.path)).toEqual(paths);
  expect(prefixed).toContain("\n+++ b/content\n");
});

describe("ordinary patches parse exactly as before", () => {
  const twoFiles = `${fileWithLine("const c = 3;")}${secondFile}`;
  const crlf = twoFiles.replace(/\n/g, "\r\n");

  for (const [name, patch] of [["two files", twoFiles], ["CRLF line ends", crlf], ["no trailing newline", twoFiles.trimEnd()]] as const) {
    test(name, () => {
      const files = parseDiffToFiles(patch);
      expect(files.map((f) => f.patch)).toEqual(referenceChunks(patch));
      expect(files).toHaveLength(2);
      expect(extractChangedFiles(patch)).toEqual(referenceChangedFiles(patch));
      expect(countChangedFiles(patch)).toBe(referenceCount(patch));
    });
  }

  test("a CRLF header's path ends before its CR, as before", () => {
    expect(extractChangedFiles(crlf)).toEqual(["src/real.ts", "docs/readme.md"]);
    expect(countChangedFiles(crlf)).toBe(2);
  });
});
