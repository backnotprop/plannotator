import { describe, expect, test } from "bun:test";
import {
  isContentlessBinaryPatch,
  parseDiffFilePathLines,
  parseDiffGitHeader,
  parsePatchPathToken,
  unquoteGitPath,
} from "./diff-paths";

describe("isContentlessBinaryPatch", () => {
  test("flags a git binary chunk with no hunks", () => {
    expect(isContentlessBinaryPatch([
      "diff --git a/logo.png b/logo.png",
      "index 1111111111aa..2222222222bb 100644",
      "Binary files a/logo.png and b/logo.png differ",
      "",
    ].join("\n"))).toBe(true);
  });

  test("flags a review stub for a file the server declined to read", () => {
    expect(isContentlessBinaryPatch([
      "diff --git a/src/Panel.tsx b/src/Panel.tsx",
      "similarity index 94%",
      "rename from src/Card.tsx",
      "rename to src/Panel.tsx",
      "index bab081fdb737..99fffbd3cac3 100644",
      "Binary files a/src/Card.tsx and b/src/Panel.tsx differ",
      "",
    ].join("\n"))).toBe(true);
  });

  test("flags a literal GIT binary patch payload", () => {
    expect(isContentlessBinaryPatch([
      "diff --git a/logo.png b/logo.png",
      "GIT binary patch",
      "literal 12",
      "",
    ].join("\n"))).toBe(true);
  });

  test("flags a literal binary patch saved with CRLF line endings", () => {
    expect(isContentlessBinaryPatch([
      "diff --git a/logo.png b/logo.png",
      "GIT binary patch",
      "literal 12",
      "",
    ].join("\r\n"))).toBe(true);
  });

  test("does not flag a text patch", () => {
    expect(isContentlessBinaryPatch([
      "diff --git a/calc.ts b/calc.ts",
      "--- a/calc.ts",
      "+++ b/calc.ts",
      "@@ -1,2 +1,2 @@",
      "-const b = 1;",
      "+const b = 2;",
      "",
    ].join("\n"))).toBe(false);
  });

  test("does not flag a text patch whose content mentions the binary marker", () => {
    // Content lines always carry a +/-/space prefix, and the scan stops at the
    // first hunk header, so quoted marker text cannot be mistaken for a header.
    expect(isContentlessBinaryPatch([
      "diff --git a/notes.md b/notes.md",
      "--- a/notes.md",
      "+++ b/notes.md",
      "@@ -1,2 +1,2 @@",
      "-old note",
      "+Binary files a/x and b/x differ",
      " GIT binary patch",
      "",
    ].join("\n"))).toBe(false);
  });

  test("does not flag a metadata-only chunk with no binary marker", () => {
    // A pure mode change has no body either, but git says nothing about
    // content there, so it keeps its existing rendering.
    expect(isContentlessBinaryPatch([
      "diff --git a/run.sh b/run.sh",
      "old mode 100644",
      "new mode 100755",
      "",
    ].join("\n"))).toBe(false);
  });
});

describe("diff path parsing", () => {
  test("unquoteGitPath decodes octal (UTF-8 byte) escapes", () => {
    // git C-quotes non-ASCII names as raw UTF-8 bytes in octal — the exact
    // form ls-files/status/diff emit for "café.txt" with core.quotePath on.
    expect(unquoteGitPath('"caf\\303\\251.txt"')).toBe("café.txt");
    expect(unquoteGitPath('"\\346\\227\\245\\346\\234\\254.md"')).toBe("日本.md");
    expect(unquoteGitPath('"tab\\there"')).toBe("tab\there");
    expect(unquoteGitPath('"quote\\"in name"')).toBe('quote"in name');
    // Our own quoteGitPath (JSON.stringify) leaves unicode LITERAL inside
    // quotes — synthesized workspace headers round-trip through here too.
    expect(unquoteGitPath('"café file.txt"')).toBe("café file.txt");
    expect(unquoteGitPath('"emoji 🎉.txt"')).toBe("emoji 🎉.txt");
    // …and emits \uXXXX for control chars without a short JSON escape.
    expect(unquoteGitPath('"a\\u000bb.txt"')).toBe("a\u000bb.txt");
    // Malformed \u (too few hex digits) keeps the backslash literally.
    expect(unquoteGitPath('"a\\u0b.txt"')).toBe("a\\u0b.txt");
    // Unquoted input passes through untouched.
    expect(unquoteGitPath("plain space.txt")).toBe("plain space.txt");
  });

  test("strips tab metadata from unquoted file path lines", () => {
    expect(parseDiffFilePathLines([
      "--- a/my file\t",
      "+++ b/my file\t",
      "@@ -1 +1 @@",
    ])).toEqual({
      oldPath: "my file",
      newPath: "my file",
    });
  });

  test("preserves U+FEFF characters in git-quoted filenames", () => {
    expect(parseDiffFilePathLines([
      '--- "a/\\357\\273\\277notes.md"',
      '+++ "b/draft-\\357\\273\\277notes.md"',
      "@@ -1 +1 @@",
    ])).toEqual({
      oldPath: "\uFEFFnotes.md",
      newPath: "draft-\uFEFFnotes.md",
    });
  });

  test("preserves escaped tabs inside quoted file paths", () => {
    expect(parseDiffFilePathLines([
      '--- "a/my\\tfile"',
      '+++ "b/my\\tfile"',
      "@@ -1 +1 @@",
    ])).toEqual({
      oldPath: "my\tfile",
      newPath: "my\tfile",
    });
  });

  test("reads git's tab-terminated, C-quoted file markers for a non-ASCII name with a space", () => {
    expect(parseDiffFilePathLines([
      '--- "a/caf\\303\\251 notes.md"\t',
      '+++ "b/caf\\303\\251 notes.md"\t',
      "@@ -1 +1 @@",
    ])).toEqual({ oldPath: "café notes.md", newPath: "café notes.md" });
  });

  test("preserves dev null paths with tab metadata", () => {
    expect(parsePatchPathToken("/dev/null\t", "a")).toBe("/dev/null");
  });
});

describe("parseDiffGitHeader", () => {
  const CR = String.fromCharCode(13);
  const cafe = `caf${String.fromCharCode(0xe9)}`;
  const nihon = String.fromCharCode(0x65e5, 0x672c);
  // Git C-quotes a path as a whole when it needs quoting (here: non-ASCII
  // bytes, written as octal UTF-8 bytes), never a part of it.
  const quotedCafe = String.raw`caf\303\251`;

  test.each([
    // Neither side quoted.
    ["diff --git a/src/app.ts b/src/app.ts", { oldPath: "src/app.ts", newPath: "src/app.ts" }],
    ["diff --git a/docs/my file.md b/docs/my file.md", { oldPath: "docs/my file.md", newPath: "docs/my file.md" }],
    // A rename whose names differ, one with a space.
    ["diff --git a/docs/roadmap.md b/docs/road map.md", { oldPath: "docs/roadmap.md", newPath: "docs/road map.md" }],
    ["diff --git a/old name.ts b/new.ts", { oldPath: "old name.ts", newPath: "new.ts" }],
    // A name that holds " b/": both sides name it, so the header splits at its middle.
    ["diff --git a/x b/y.ts b/x b/y.ts", { oldPath: "x b/y.ts", newPath: "x b/y.ts" }],
    // Both quoted.
    [`diff --git "a/${quotedCafe}.ts" "b/${quotedCafe} menu.ts"`, { oldPath: `${cafe}.ts`, newPath: `${cafe} menu.ts` }],
    // Octal escapes that form multi-byte UTF-8.
    [String.raw`diff --git "a/\346\227\245\346\234\254.md" "b/\346\227\245\346\234\254.md"`, { oldPath: `${nihon}.md`, newPath: `${nihon}.md` }],
    // Only the first quoted, the second without a space.
    [`diff --git "a/${quotedCafe}.ts" b/cafe.ts`, { oldPath: `${cafe}.ts`, newPath: "cafe.ts" }],
    // Trailing CR, on the forms that read it already.
    [`diff --git a/src/app.ts b/src/app.ts${CR}`, { oldPath: "src/app.ts", newPath: "src/app.ts" }],
    [`diff --git "a/${quotedCafe}.ts" "b/cafe.ts"${CR}`, { oldPath: `${cafe}.ts`, newPath: "cafe.ts" }],
    // --no-prefix and mnemonic prefixes (i/ w/ c/ o/) give no path: the parser reads only a/ and b/.
    ["diff --git src/app.ts src/app.ts", {}],
    ["diff --git i/src/app.ts w/src/app.ts", {}],
    ["diff --git c/src/app.ts o/src/app.ts", {}],
    [`diff --git "i/${quotedCafe}.ts" "w/${quotedCafe}.ts"`, {}],
    [`diff --git i/cafe.ts "w/${quotedCafe}.ts"`, {}],
    // An unterminated quoted string gives no path.
    [`diff --git "a/${quotedCafe}.ts b/cafe.ts`, {}],
    [`diff --git a/cafe.ts "b/${quotedCafe}.ts`, {}],
    // A non-Git producer (GitLab's reconstructed header) leaves a `"` unquoted;
    // a quoted-looking span that is not a `b/` path does not split the line.
    ['diff --git a/x b/say "hi"', { oldPath: "x", newPath: 'say "hi"' }],
    ["not a header", {}],
  ])("keeps what it read before: %s", (header, expected) => {
    expect(parseDiffGitHeader(header)).toEqual(expected);
  });

  test.each([
    // Only the second quoted.
    [`diff --git a/cafe.ts "b/${quotedCafe}.ts"`, { oldPath: "cafe.ts", newPath: `${cafe}.ts` }],
    [`diff --git a/cafe menu.ts "b/${quotedCafe}.ts"`, { oldPath: "cafe menu.ts", newPath: `${cafe}.ts` }],
    [`diff --git a/x b/y.ts "b/${quotedCafe}.ts"`, { oldPath: "x b/y.ts", newPath: `${cafe}.ts` }],
    // Only the first quoted: the unquoted second path runs to the end of the line.
    [`diff --git "a/${quotedCafe}.ts" b/cafe menu.ts`, { oldPath: `${cafe}.ts`, newPath: "cafe menu.ts" }],
    [`diff --git "a/${quotedCafe}.ts" b/x b/y.ts`, { oldPath: `${cafe}.ts`, newPath: "x b/y.ts" }],
    // Trailing CR on a rename and on one quoted side.
    [`diff --git a/old.ts b/new.ts${CR}`, { oldPath: "old.ts", newPath: "new.ts" }],
    [`diff --git a/cafe.ts "b/${quotedCafe}.ts"${CR}`, { oldPath: "cafe.ts", newPath: `${cafe}.ts` }],
    [`diff --git "a/${quotedCafe}.ts" b/cafe menu.ts${CR}`, { oldPath: `${cafe}.ts`, newPath: "cafe menu.ts" }],
  ])("reads both paths when one side is quoted or the line ends CRLF: %s", (header, expected) => {
    expect(parseDiffGitHeader(header)).toEqual(expected);
  });
});
