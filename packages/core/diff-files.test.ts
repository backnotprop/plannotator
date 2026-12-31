import { describe, expect, it } from "bun:test";

import { countPatchChanges, diffHunkLines, parseDiffToFiles, stripPatchColor, withBlankContextPrefixes } from "./diff-files";

// #1661: `color.diff = always` (git) or `ui.color = "always"` (jj) wraps every
// patch line in ANSI escapes, which used to parse to 0 files with no error.
describe("colorized patches", () => {
  const ESC = "\x1b";
  // Shape of real `git -c color.diff=always diff` output (git 2.50).
  const colorized = [
    `${ESC}[1mdiff --git a/a.txt b/a.txt${ESC}[m`,
    `${ESC}[1mindex 7898192..422c2b7 100644${ESC}[m`,
    `${ESC}[1m--- a/a.txt${ESC}[m`,
    `${ESC}[1m+++ b/a.txt${ESC}[m`,
    `${ESC}[36m@@ -1 +1,2 @@${ESC}[m`,
    " a",
    `${ESC}[32m+${ESC}[m${ESC}[32mb${ESC}[m`,
    "",
  ].join("\n");

  it("still yields the files and their line counts", () => {
    const files = parseDiffToFiles(colorized);
    expect(files.map((f) => [f.path, f.additions, f.deletions])).toEqual([["a.txt", 1, 0]]);
    expect(files[0].patch).not.toContain(ESC);
  });

  it("parses a colored patch even when a changed line contains a diff header after a Unicode line separator", () => {
    const patch = colorized.replace(`${ESC}[32mb${ESC}[m`, `${ESC}[32mb\u2028diff --git a/example.txt b/example.txt${ESC}[m`);
    const files = parseDiffToFiles(patch);
    expect(files.map((file) => [file.path, file.additions, file.deletions])).toEqual([["a.txt", 1, 0]]);
    expect(files[0].patch).toContain("+b\u2028diff --git a/example.txt b/example.txt");
  });

  it("leaves a plain patch whose content contains escape bytes untouched", () => {
    const plain = [
      "diff --git a/colors.sh b/colors.sh",
      "--- a/colors.sh",
      "+++ b/colors.sh",
      "@@ -0,0 +1 @@",
      `+echo "${ESC}[31mred${ESC}[0m"`,
      "",
    ].join("\n");
    expect(stripPatchColor(plain)).toBe(plain);
    expect(parseDiffToFiles(plain)[0].patch).toBe(plain);
  });
});

describe("countPatchChanges", () => {
  for (const eol of ["\n", "\r\n"]) {
    it(`counts a removed \`- \` line but not the format-patch signature (${eol === "\n" ? "LF" : "CRLF"})`, () => {
      const patch = [
        "diff --git a/notes.txt b/notes.txt",
        "--- a/notes.txt",
        "+++ b/notes.txt",
        "@@ -1,3 +1,3 @@",
        "",
        "-- ",
        "-before",
        "+after",
        "+done",
        "-- ",
        "2.47.3",
        "",
      ].join(eol);

      expect(countPatchChanges(patch)).toEqual({ additions: 2, deletions: 2 });
      expect(parseDiffToFiles(patch)[0]).toMatchObject({ additions: 2, deletions: 2 });
    });
  }

  it("counts a merge conflict's combined diff by its first column", () => {
    // Real `git diff` (git 2.50) of an unmerged file: `diff --cc`, a `@@@` hunk, two marker columns.
    const combined = [
      "diff --cc f.md",
      "index 83deb0c,1405721..0000000",
      "--- a/f.md",
      "+++ b/f.md",
      "@@@ -1,3 -1,3 +1,7 @@@",
      "  one",
      "++<<<<<<< HEAD",
      " +main",
      "++=======",
      "+ side",
      "++>>>>>>> side",
      "  two",
      "",
    ].join("\n");
    expect(countPatchChanges(combined)).toEqual({ additions: 4, deletions: 0 });
    expect(parseDiffToFiles(combined)).toMatchObject([
      { path: "f.md", patch: combined, additions: 4, deletions: 0 },
    ]);
  });
});

describe("parseDiffToFiles", () => {
  it("keeps a combined diff separate from its neighbor and stops reading paths at @@@", () => {
    const ordinary = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n";
    const merge = [
      "diff --combined a file.txt",
      "--- a/a file.txt",
      "+++ b/a file.txt",
      "@@@ -1 -1 +1 @@@",
      "- left",
      " -right",
      "+++ b/content",
      "",
    ].join("\n");
    expect(parseDiffToFiles(ordinary + merge)).toMatchObject([
      { path: "x", patch: ordinary, additions: 1, deletions: 1 },
      { path: "a file.txt", patch: merge, additions: 1, deletions: 1 },
    ]);
  });

  it("uses the single unprefixed path of a colorized binary conflict", () => {
    const patch = '\x1b[1mdiff --cc "a/one\\ttwo"\x1b[m\r\nBinary files differ\r\n';
    expect(parseDiffToFiles(patch)).toMatchObject([{ path: "a/one\ttwo", status: "modified" }]);
  });

  it("counts lines beginning with patch-marker text inside a hunk", () => {
    const [file] = parseDiffToFiles([
      "diff --git a/notes.txt b/notes.txt",
      "--- a/notes.txt",
      "+++ b/notes.txt",
      "@@ -1,2 +1,2 @@",
      "---- old section",
      " plain context",
      "++++ new section",
      "",
    ].join("\n"));
    expect({ additions: file.additions, deletions: file.deletions }).toEqual({ additions: 1, deletions: 1 });
  });

  it("uses file header lines so paths containing separator text stay intact", () => {
    const files = parseDiffToFiles([
      'diff --git "a/api/foo b/bar.ts" "b/api/foo b/bar.ts"',
      '--- "a/api/foo b/bar.ts"',
      '+++ "b/api/foo b/bar.ts"',
      "@@ -1 +1 @@",
      "-old",
      "+new",
    ].join("\n"));

    expect(files).toHaveLength(1);
    expect(files[0].path).toBe("api/foo b/bar.ts");
    expect(files[0].oldPath).toBeUndefined();
    expect(files[0].additions).toBe(1);
    expect(files[0].deletions).toBe(1);
  });

  it("handles renamed quoted paths", () => {
    const files = parseDiffToFiles([
      'diff --git "a/api/old name.ts" "b/api/new name.ts"',
      '--- "a/api/old name.ts"',
      '+++ "b/api/new name.ts"',
      "@@ -1 +1 @@",
      "-old",
      "+new",
    ].join("\n"));

    expect(files).toHaveLength(1);
    expect(files[0].path).toBe("api/new name.ts");
    expect(files[0].oldPath).toBe("api/old name.ts");
  });

  it("parses unquoted headers from the right when file lines are absent", () => {
    const files = parseDiffToFiles([
      "diff --git a/api/foo b/old.bin b/api/new.bin",
      "new file mode 100644",
      "index 0000000..1234567",
      "GIT binary patch",
    ].join("\n"));

    expect(files).toHaveLength(1);
    expect(files[0].path).toBe("api/new.bin");
    expect(files[0].oldPath).toBe("api/foo b/old.bin");
  });

  it("drops a CRLF patch's line ending from every path it reads", () => {
    // A patch saved on Windows (`--patch-file` takes the bytes as they are)
    // ends every line with CRLF. The CR is a line ending, never part of a
    // filename: git quotes a name that really holds one.
    const files = parseDiffToFiles([
      "diff --git a/src/real.ts b/src/real.ts",
      "--- a/src/real.ts",
      "+++ b/src/real.ts",
      "@@ -1 +1 @@",
      "-old",
      "+new",
      'diff --git "a/old caf\\303\\251.ts" "b/new caf\\303\\251.ts"',
      "similarity index 90%",
      'rename from "old caf\\303\\251.ts"',
      'rename to "new caf\\303\\251.ts"',
      "@@ -1 +1 @@",
      "-old",
      "+new",
      "diff --git a/bin old.bin b/bin old.bin",
      "index 1234567..89abcde 100644",
      "Binary files a/bin old.bin and b/bin old.bin differ",
    ].join("\r\n"));

    expect(files.map((f) => [f.path, f.oldPath])).toEqual([
      ["src/real.ts", undefined],
      ["new café.ts", "old café.ts"],
      ["bin old.bin", undefined],
    ]);
  });

  it("does not treat hunk body lines as file headers", () => {
    const files = parseDiffToFiles([
      "diff --git a/api/file.txt b/api/file.txt",
      "--- a/api/file.txt",
      "+++ b/api/file.txt",
      "@@ -1,2 +1,2 @@",
      "---- a/not-a-header.txt",
      "++++ b/not-a-header.txt",
    ].join("\n"));

    expect(files).toHaveLength(1);
    expect(files[0].path).toBe("api/file.txt");
    expect(files[0].oldPath).toBeUndefined();
  });
});

describe("parseDiffToFiles — change-type status", () => {
  const parse = (...lines: string[]) => parseDiffToFiles(lines.join("\n"));

  it("classifies modified files", () => {
    const [file] = parse(
      "diff --git a/src/app.ts b/src/app.ts",
      "index 1111111..2222222 100644",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -1 +1 @@",
      "-old",
      "+new",
    );
    expect(file.status).toBe("modified");
  });

  it("classifies added files", () => {
    const [file] = parse(
      "diff --git a/src/new.ts b/src/new.ts",
      "new file mode 100644",
      "index 0000000..2222222",
      "--- /dev/null",
      "+++ b/src/new.ts",
      "@@ -0,0 +1 @@",
      "+hello",
    );
    expect(file.status).toBe("added");
  });

  it("classifies deleted files", () => {
    const [file] = parse(
      "diff --git a/src/gone.ts b/src/gone.ts",
      "deleted file mode 100644",
      "index 1111111..0000000",
      "--- a/src/gone.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-bye",
    );
    expect(file.status).toBe("deleted");
  });

  it("classifies renames with edits and keeps the old path", () => {
    const [file] = parse(
      "diff --git a/src/before.ts b/src/after.ts",
      "similarity index 90%",
      "rename from src/before.ts",
      "rename to src/after.ts",
      "--- a/src/before.ts",
      "+++ b/src/after.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b",
    );
    expect(file.status).toBe("renamed");
    expect(file.path).toBe("src/after.ts");
    expect(file.oldPath).toBe("src/before.ts");
  });

  it("classifies header-only pure renames (no hunks at all)", () => {
    const [file] = parse(
      "diff --git a/src/old.ts b/src/new.ts",
      "similarity index 100%",
      "rename from src/old.ts",
      "rename to src/new.ts",
      "",
    );
    expect(file.status).toBe("renamed");
    expect(file.oldPath).toBe("src/old.ts");
  });

  it("falls back to renamed when paths differ without rename metadata", () => {
    const [file] = parse(
      "diff --git a/src/old.ts b/src/new.ts",
      "--- a/src/old.ts",
      "+++ b/src/new.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b",
    );
    expect(file.status).toBe("renamed");
  });

  // #3936: git leaves this header unquoted, and a binary patch has no ---/+++ lines to fall back to.
  it("keeps a binary path containing ' b/' as one modified file", () => {
    const [file] = parse(
      "diff --git a/assets b/icon.png b/assets b/icon.png",
      "index a4b2576..e98258d 100644",
      "Binary files a/assets b/icon.png and b/assets b/icon.png differ",
      "",
    );
    expect(file.path).toBe("assets b/icon.png");
    expect(file.oldPath).toBeUndefined();
    expect(file.status).toBe("modified");
  });

  it("is not fooled by diff content containing metadata-looking lines", () => {
    const [file] = parse(
      "diff --git a/docs/git.md b/docs/git.md",
      "index 1111111..2222222 100644",
      "--- a/docs/git.md",
      "+++ b/docs/git.md",
      "@@ -1,2 +1,3 @@",
      " how git renames work:",
      "+rename from and rename to lines appear in headers",
      " new file mode is another header",
    );
    expect(file.status).toBe("modified");
  });
});

describe("diffHunkLines", () => {
  it("keeps side line numbers when Git omits the prefix on blank context", () => {
    // Real shape of a patch produced with diff.suppressBlankEmpty=true.
    const patch = ["@@ -1,3 +1,3 @@", " same", "", "-old", "+new", ""].join("\n");
    expect(diffHunkLines(patch)?.[0].lines).toEqual([
      { kind: "context", oldLine: 1, newLine: 1, text: "same" },
      { kind: "context", oldLine: 2, newLine: 2, text: "" },
      { kind: "del", oldLine: 3, text: "old" },
      { kind: "add", newLine: 3, text: "new" },
    ]);
    // The split sentinel after a newline cannot complete an unfinished hunk.
    expect(diffHunkLines("@@ -1,2 +1,2 @@\n same\n")).toBeNull();
  });

  it("reads a CRLF hunk whose blank context row has no prefix, keeping each row's CR", () => {
    const patch = ["@@ -1,3 +1,3 @@", " same", "", "-old", "+new", ""].join("\r\n");
    expect(diffHunkLines(patch)?.[0].lines).toEqual([
      { kind: "context", oldLine: 1, newLine: 1, text: "same\r" },
      { kind: "context", oldLine: 2, newLine: 2, text: "\r" },
      { kind: "del", oldLine: 3, text: "old\r" },
      { kind: "add", newLine: 3, text: "new\r" },
    ]);
    // A lone CR as the last row is not a row in the patch either.
    expect(diffHunkLines("@@ -1,2 +1,2 @@\r\n same\r\n\r")).toBeNull();
  });

  // Real `git diff` (git 2.50): a SQL comment line removed and a line added
  // that look like file headers, and a last line that gains its newline.
  const sql = [
    "diff --git a/q.sql b/q.sql",
    "index 9e0d66f..66b56d4 100644",
    "--- a/q.sql",
    "+++ b/q.sql",
    "@@ -1,4 +1,4 @@",
    " select 1;",
    "--- old comment",
    "+++ new line",
    " select 2;",
    "-select 3;",
    "\\ No newline at end of file",
    "+select 3;",
    "",
  ].join("\n");
  const sides = (patch: string) =>
    diffHunkLines(patch)?.map(({ oldStart, oldEnd, newStart, newEnd }) => [oldStart, oldEnd, newStart, newEnd]);

  it("numbers each line on its sides, reading header-like content as content", () => {
    expect(diffHunkLines(sql)).toEqual([
      {
        oldStart: 1,
        oldEnd: 5,
        newStart: 1,
        newEnd: 5,
        lines: [
          { kind: "context", oldLine: 1, newLine: 1, text: "select 1;" },
          { kind: "del", oldLine: 2, text: "-- old comment" },
          { kind: "add", newLine: 2, text: "++ new line" },
          { kind: "context", oldLine: 3, newLine: 3, text: "select 2;" },
          { kind: "del", oldLine: 4, text: "select 3;" },
          { kind: "add", newLine: 4, text: "select 3;" },
        ],
      },
    ]);
  });

  it("places an empty side after the line its header names", () => {
    // Hunks of a new file and of a deleted one, as git writes them.
    expect(sides(["--- /dev/null", "+++ b/n.ts", "@@ -0,0 +1,2 @@", "+a", "+b", ""].join("\n"))).toEqual([[1, 1, 1, 3]]);
    expect(sides(["--- a/d.ts", "+++ /dev/null", "@@ -1,2 +0,0 @@", "-a", "-b", ""].join("\n"))).toEqual([[1, 3, 1, 1]]);
    expect(sides(["@@ -3,0 +4,2 @@", "+x", "+y", ""].join("\n"))).toEqual([[4, 4, 4, 6]]);
  });

  it("gives no hunks for a patch without any, such as a pure rename", () => {
    expect(diffHunkLines("diff --git a/a b/b\nsimilarity index 100%\nrename from a\nrename to b\n")).toEqual([]);
  });

  it("refuses a hunk cut short of its header", () => {
    expect(diffHunkLines(sql.split("\n").slice(0, 9).join("\n"))).toBeNull();
  });

  it("refuses a hunk with lines its header has no room for", () => {
    expect(diffHunkLines(["@@ -1 +1 @@", "-a", "+b", "+c", ""].join("\n"))).toBeNull();
  });

  it("refuses an @@ row it cannot read, rather than reading no hunks", () => {
    expect(diffHunkLines(sql.replace("@@ -1,4 +1,4 @@", "@@ -1,4 +1,4@@"))).toBeNull();
    expect(diffHunkLines(sql.replace("@@ -1,4 +1,4 @@", "@@ -a,4 +1,4 @@"))).toBeNull();
  });

  it("refuses a combined diff", () => {
    // `git diff` of a merge conflict writes `@@@` hunks with two prefix columns.
    const combined = ["diff --cc x", "--- a/x", "+++ b/x", "@@@ -1,1 -1,1 +1,2 @@@", "- old", " +new", "++more", ""].join("\n");
    expect(diffHunkLines(combined)).toBeNull();
  });

  it("refuses content rows before the first hunk", () => {
    expect(diffHunkLines(["--- a/x", "+++ b/x", "+stray", "@@ -1 +1 @@", "-a", "+b", ""].join("\n"))).toBeNull();
  });

  it("refuses hunks out of order", () => {
    expect(diffHunkLines(["@@ -5 +5 @@", "-e", "+E", "@@ -1 +1 @@", "-a", "+A", ""].join("\n"))).toBeNull();
  });
});

// The diff renderer skips a hunk row that has no ` `/`+`/`-`/`\` prefix, so a
// bare blank context row cost the hunk a row on both sides and moved every
// later line number by one. The renderer gets the patch with the space put back.
describe("withBlankContextPrefixes", () => {
  const head = ["diff --git a/pier.ts b/pier.ts", "index 1111111..2222222 100644", "--- a/pier.ts", "+++ b/pier.ts"];

  it("puts the space back on a bare CR blank row in the middle of a CRLF hunk, keeping its CR", () => {
    const rows = (blank: string) => [...head, "@@ -1,5 +1,5 @@", " north", blank, "-depth 7", "+depth 8", " lights", " cranes", ""].join("\r\n");
    expect(withBlankContextPrefixes(rows(""))).toBe(rows(" "));
  });

  it("puts the space back on a bare empty blank row in the middle of an LF hunk", () => {
    const rows = (blank: string) => [...head, "@@ -1,4 +1,4 @@", " north", blank, "-depth 7", "+depth 8", " lights", ""].join("\n");
    expect(withBlankContextPrefixes(rows(""))).toBe(rows(" "));
  });

  it("puts the space back on a bare blank row that is the hunk's last row", () => {
    const crlf = (blank: string) => [...head, "@@ -1,3 +1,3 @@", " north", "-depth 7", "+depth 8", blank, ""].join("\r\n");
    expect(withBlankContextPrefixes(crlf(""))).toBe(crlf(" "));
    const lf = (blank: string) => [...head, "@@ -1,3 +1,3 @@", " north", "-depth 7", "+depth 8", blank, "", "diff --git a/b b/b"].join("\n");
    expect(withBlankContextPrefixes(lf(""))).toBe(lf(" "));
  });

  it("leaves the final split row alone, even when the hunk still counts rows", () => {
    const short = [...head, "@@ -1,3 +1,3 @@", " north", " lights", ""].join("\n");
    expect(withBlankContextPrefixes(short)).toBe(short);
    const loneCr = "@@ -1,2 +1,2 @@\r\n north\r\n\r";
    expect(withBlankContextPrefixes(loneCr)).toBe(loneCr);
  });

  it("leaves blank rows outside a hunk alone: before it, after it is complete, and between files", () => {
    const patch = ["From 1234 Mon Sep 17 00:00:00 2001", "", ...head, "@@ -1 +1 @@", "-a", "+b", "", "", "diff --git a/c b/c", "@@ -1 +1 @@", "-c", "+d", ""].join("\n");
    expect(withBlankContextPrefixes(patch)).toBe(patch);
  });

  it("leaves a changed line whose content is a lone CR as it is", () => {
    const patch = [...head, "@@ -1,2 +1,2 @@", " north", "-\r", "+\r\r", "\\ No newline at end of file", ""].join("\n");
    expect(withBlankContextPrefixes(patch)).toBe(patch);
  });

  it("returns a CRLF or LF patch whose blank rows already have their space as the same string", () => {
    const crlf = [...head, "@@ -1,5 +1,5 @@", " north", " ", "-depth 7", "+depth 8", " lights", " cranes", "\\ No newline at end of file", ""].join("\r\n");
    expect(withBlankContextPrefixes(crlf)).toBe(crlf);
    const lf = crlf.replaceAll("\r\n", "\n");
    expect(withBlankContextPrefixes(lf)).toBe(lf);
  });

  it("stops at a hunk whose rows do not fit its header and touches nothing after the misfit", () => {
    const patch = [...head, "@@ -1,3 +1,3 @@", " north", "stray text", "", " lights", ""].join("\n");
    expect(withBlankContextPrefixes(patch)).toBe(patch);
  });

  it("reads a fixed patch the same as diffHunkLines reads the bare one", () => {
    const bare = [...head, "@@ -1,5 +1,5 @@", " north", "", "-depth 7", "+depth 8", " lights", " cranes", ""].join("\r\n");
    expect(diffHunkLines(withBlankContextPrefixes(bare))).toEqual(diffHunkLines(bare));
  });
});
