/**
 * Every place that cut a patch into files with a multiline `^diff --git ` (or
 * read a `^Binary files ` line) now starts a file only after a `\n`. A
 * multiline `^` also matches after a lone CR, U+2028 or U+2029, so a changed
 * line holding one of those before `diff --git a/x b/y` used to name a file the
 * patch does not change, cut its own file short, or drop the rest of it.
 * Ordinary and CRLF patches must read exactly as before.
 */
import { describe, expect, test } from "bun:test";
import { findPatchFileEntry } from "./review-core";
import { dropHunklessGitDiffChunks } from "./jj-core";
import { dropBinaryPatchFiles } from "./vcs-core";
import { getCallFlowPatchFiles } from "./call-flow-languages";
import { bitbucketDiffHunk, countPatchFiles as countBitbucketPatchFiles } from "./pr-bitbucket";
import { countPatchFiles as countForgejoPatchFiles } from "./pr-forgejo";

const SEPARATORS = [["a lone CR", "\r"], ["U+2028", String.fromCharCode(0x2028)], ["U+2029", String.fromCharCode(0x2029)]] as const;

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

const hunkless = "diff --git a/empty.txt b/empty.txt\nindex e69de29..e69de29 100644\n";
const binary = "diff --git a/logo.png b/logo.png\nindex 5555555..6666666 100644\nBinary files a/logo.png and b/logo.png differ\n";

const twoFiles = `${fileWithLine("const c = 3;")}${secondFile}`;
const crlf = (patch: string) => patch.replace(/\n/g, "\r\n");
const hostile = (separator: string, header = "diff --git a/x b/y") => `${fileWithLine(`x${separator}${header}`)}${secondFile}`;

describe("ordinary patches read exactly as before", () => {
  for (const [name, toPatch] of [["two files", (p: string) => p], ["CRLF line ends", crlf]] as const) {
    test(`${name}: code review finds each file's chunk`, () => {
      const patch = toPatch(twoFiles);
      expect(findPatchFileEntry(patch, "src/real.ts")).toMatchObject({ path: "src/real.ts", status: "modified", hasHunks: true, isBinary: false });
      expect(findPatchFileEntry(patch, "docs/readme.md")).toMatchObject({ path: "docs/readme.md", status: "modified", hasHunks: true });
      expect(findPatchFileEntry(patch, "x")).toBeNull();
    });

    test(`${name}: jj drops only the hunkless file`, () => {
      expect(dropHunklessGitDiffChunks(toPatch(`${hunkless}${twoFiles}`))).toBe(toPatch(twoFiles));
      expect(dropHunklessGitDiffChunks(toPatch(twoFiles))).toBe(toPatch(twoFiles));
    });

    test(`${name}: a jj snapshot drops only the binary file`, () => {
      expect(dropBinaryPatchFiles(toPatch(`${fileWithLine("const c = 3;")}${binary}${secondFile}`))).toBe(toPatch(twoFiles));
      expect(dropBinaryPatchFiles("")).toBe("");
    });

    test(`${name}: call flow reads both files`, () => {
      expect(getCallFlowPatchFiles(toPatch(twoFiles))).toEqual(["src/real.ts", "docs/readme.md"]);
    });

    test(`${name}: Bitbucket and Forgejo count both files and find a line's hunk`, () => {
      expect(countBitbucketPatchFiles(toPatch(twoFiles))).toBe(2);
      expect(countForgejoPatchFiles(toPatch(twoFiles))).toBe(2);
      // Lines keep their CR, as before: the hunk ends at the commented line.
      expect(bitbucketDiffHunk(toPatch(twoFiles), "docs/readme.md", "RIGHT", 1)).toBe(toPatch("@@ -1 +1 @@\n-old\n+new\n").slice(0, -1));
    });
  }

  test("text before the first file stays in front", () => {
    expect(dropHunklessGitDiffChunks(`note\n${hunkless}${twoFiles}`)).toBe(`note\n${twoFiles}`);
    expect(dropBinaryPatchFiles(`note\n${binary}${twoFiles}`)).toBe(`note\n${twoFiles}`);
  });
});

describe("a header inside a changed line is content", () => {
  for (const [name, separator] of SEPARATORS) {
    test(`after ${name}: code review names no phantom file`, () => {
      const patch = hostile(separator);
      expect(findPatchFileEntry(patch, "y")).toBeNull();
      expect(findPatchFileEntry(patch, "src/real.ts")).toMatchObject({ path: "src/real.ts", hasHunks: true });
    });

    test(`after ${name}: jj keeps the rest of the file`, () => {
      expect(dropHunklessGitDiffChunks(hostile(separator))).toBe(hostile(separator));
    });

    test(`after ${name}: a jj snapshot keeps a file whose line reads Binary files`, () => {
      const patch = hostile(separator, "Binary files a/x and b/x differ");
      expect(dropBinaryPatchFiles(patch)).toBe(patch);
    });

    test(`after ${name}: call flow reads no phantom paths`, () => {
      expect(getCallFlowPatchFiles(hostile(separator))).toEqual(["src/real.ts", "docs/readme.md"]);
    });

    // An extra count hides files missing from a cut-short PR diff.
    test(`after ${name}: Bitbucket counts two files`, () => {
      expect(countBitbucketPatchFiles(hostile(separator))).toBe(2);
    });

    test(`after ${name}: Forgejo counts two files`, () => {
      expect(countForgejoPatchFiles(hostile(separator))).toBe(2);
    });

    test(`after ${name}: a Bitbucket comment on the line after it keeps its hunk`, () => {
      expect(bitbucketDiffHunk(hostile(separator), "src/real.ts", "RIGHT", 3)).toBe(
        `@@ -1,2 +1,3 @@\n const a = 1;\n+x${separator}diff --git a/x b/y\n const b = 2;`,
      );
    });
  }
});
