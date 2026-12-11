/**
 * A patch's files and headers start on `\n` lines. A multiline `^` also
 * matches after a lone CR, U+2028 or U+2029, which a changed line can hold, so
 * the text after one of those used to read as a file header or an `index`
 * line. Ordinary and CRLF patches must read exactly as main's multiline
 * patterns read them (kept here as the reference).
 */
import { describe, expect, test } from "bun:test";
import { hasPatchLine, patchFileStarts, patchHeaderLines, splitPatchFiles } from "./diff-paths";
import { parseDiffToFiles, patchBlobIds } from "./diff-files";
import { mapStackLines } from "./stack-layers";

const SEPARATORS = [["a lone CR", "\r"], ["U+2028", String.fromCharCode(0x2028)], ["U+2029", String.fromCharCode(0x2029)]] as const;

const fileWithLine = (line: string, index = "index 1111111..2222222 100644") =>
  [
    "diff --git a/src/real.ts b/src/real.ts",
    ...(index ? [index] : []),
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

const twoFiles = `${fileWithLine("const c = 3;")}${secondFile}`;
const crlf = twoFiles.replace(/\n/g, "\r\n");
const ORDINARY = [
  ["two files", twoFiles],
  ["CRLF line ends", crlf],
  ["no trailing newline", twoFiles.trimEnd()],
  ["text before the first file", `From abc\nSubject: x\n\n${twoFiles}`],
  ["no file header", "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n"],
  ["empty", ""],
] as const;

// main's multiline patterns, the reference for ordinary input.
const referenceStarts = (patch: string) => [...patch.matchAll(/^diff --git /gm)].map((match) => match.index ?? 0);
const referenceIndex = (patch: string) => /^index ([0-9a-f]{7,64})\.\.([0-9a-f]{7,64})/m.exec(patch);

describe("ordinary patches read exactly as main's multiline patterns read them", () => {
  for (const [name, patch] of ORDINARY) {
    test(name, () => {
      expect(patchFileStarts(patch)).toEqual(referenceStarts(patch));
      const { prefix, files } = splitPatchFiles(patch);
      expect(prefix + files.join("")).toBe(patch);
      expect(files.every((file) => file.startsWith("diff --git "))).toBe(true);
      for (const line of ["@@ ", "index ", "--- ", "+++ ", "Binary files ", "diff --git "]) {
        expect(hasPatchLine(patch, line)).toBe(new RegExp(`^${line.replace(/[+]/g, "\\+")}`, "m").test(patch));
      }
      const ids = referenceIndex(patch);
      expect(patchBlobIds(patch)).toEqual(ids ? { oldId: ids[1]!, newId: ids[2]! } : null);
      expect(parseDiffToFiles(patch).map((file) => file.patch)).toEqual(files);
    });
  }

  test("a file's header lines stop at its first hunk", () => {
    expect(patchHeaderLines(secondFile)).toEqual(secondFile.split("\n").slice(0, 4));
    expect(patchHeaderLines(secondFile.replace(/\n/g, "\r\n"))).toEqual(secondFile.replace(/\n/g, "\r\n").split("\n").slice(0, 4));
    expect(patchHeaderLines("diff --git a/x b/x\nold mode 100644\nnew mode 100755\n")).toEqual(["diff --git a/x b/x", "old mode 100644", "new mode 100755", ""]);
    expect(patchHeaderLines("@@ -1 +1 @@\n-a\n+b\n")).toEqual([]);
    expect(patchHeaderLines("")).toEqual([""]);
  });

  test("a later hunk (a body line starting @@) does not move the header's end", () => {
    const twoHunks = `${secondFile}@@ -9 +9 @@\n-x\n+y\n`;
    const byLines = (patch: string) => {
      const lines = patch.split("\n");
      const hunk = lines.findIndex((line) => line.startsWith("@@"));
      return hunk === -1 ? lines : lines.slice(0, hunk);
    };
    for (const patch of [twoHunks, twoHunks.replace(/\n/g, "\r\n")]) {
      expect(patchHeaderLines(patch)).toEqual(byLines(patch));
    }
    expect(patchHeaderLines(twoHunks)).toEqual(secondFile.split("\n").slice(0, 4));
  });
});

describe("a header inside a changed line is content", () => {
  for (const [name, separator] of SEPARATORS) {
    test(`after ${name}: diff --git starts no file`, () => {
      const patch = fileWithLine(`x${separator}diff --git a/x b/y`);
      expect(patchFileStarts(patch)).toEqual([0]);
      expect(splitPatchFiles(patch)).toEqual({ prefix: "", files: [patch] });
      expect(hasPatchLine(patch, "diff --git a/x")).toBe(false);
    });

    test(`after ${name}: index names no blobs`, () => {
      // GitHub's and GitLab's rebuilt patches have no index line of their own.
      const patch = fileWithLine(`x${separator}index aaaaaaa..bbbbbbb 100644`, "");
      expect(patchBlobIds(patch)).toBeNull();
      expect(patchHeaderLines(patch).some((line) => line.includes("index"))).toBe(false);
    });
  }
});

describe("stacked layers: which layer wrote a line", () => {
  const layer = (patch: string) => mapStackLines([{ id: "L1", patch }], { reviewPatch: patch });

  test("an ordinary two-file layer is followed", () => {
    for (const patch of [twoFiles, crlf]) {
      expect(layer(patch)).toEqual({ status: "ok", ids: ["L1"], runs: { "src/real.ts": [[2, 2, [0]]], "docs/readme.md": [[1, 1, [0]]] } });
    }
  });

  for (const [name, separator] of SEPARATORS) {
    test(`after ${name}: a changed line's diff --git does not make the layer unreadable`, () => {
      const map = layer(`${fileWithLine(`x${separator}diff --git a/x b/y`)}${secondFile}`);
      expect(map.status).toBe("ok");
      expect(Object.keys(map.runs).sort()).toEqual(["docs/readme.md", "src/real.ts"]);
    });

    test(`after ${name}: a changed line's index line does not name the layer's blobs`, () => {
      // No real index line: the layer cannot be followed by blob, as before.
      const map = layer(fileWithLine(`x${separator}index aaaaaaa..bbbbbbb 100644`, ""));
      expect(map.status).not.toBe("ok");
      expect(layer(fileWithLine("plain", "")).status).toBe(map.status);
    });
  }
});
