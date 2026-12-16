/**
 * A workspace review prefixes each repository's paths in its patch. Only a
 * file's header names paths: inside a hunk, `--- a/x` is the removed line
 * `-- a/x` and `+++ b/x` the added line `++ b/x`, and must stay as written.
 */
import { describe, expect, test } from "bun:test";
import { prefixWorkspacePatchPaths } from "./review-workspace-node";

const filePatch = (removed: string, added: string) =>
  [
    "diff --git a/src/real.ts b/src/real.ts",
    "index 1111111..2222222 100644",
    "--- a/src/real.ts",
    "+++ b/src/real.ts",
    "@@ -1,2 +1,2 @@",
    " const a = 1;",
    `-${removed}`,
    `+${added}`,
    "",
  ].join("\n");

const prefixed = (removed: string, added: string) =>
  [
    "diff --git a/repo-a/src/real.ts b/repo-a/src/real.ts",
    "index 1111111..2222222 100644",
    "--- a/repo-a/src/real.ts",
    "+++ b/repo-a/src/real.ts",
    "@@ -1,2 +1,2 @@",
    " const a = 1;",
    `-${removed}`,
    `+${added}`,
    "",
  ].join("\n");

const renamed = [
  "diff --git a/old.ts b/new.ts",
  "similarity index 90%",
  "rename from old.ts",
  "rename to new.ts",
  "--- a/old.ts",
  "+++ b/new.ts",
  "@@ -1 +1 @@",
  "-x",
  "+y",
  "",
].join("\n");

describe("a workspace prefix rewrites header paths only", () => {
  test("an ordinary patch's headers are prefixed as before", () => {
    expect(prefixWorkspacePatchPaths(filePatch("old", "new"), "repo-a")).toBe(prefixed("old", "new"));
    expect(prefixWorkspacePatchPaths(renamed, "repo-a")).toBe(
      renamed
        .replace("a/old.ts b/new.ts", "a/repo-a/old.ts b/repo-a/new.ts")
        .replace("from old.ts", "from repo-a/old.ts")
        .replace("to new.ts", "to repo-a/new.ts")
        .replace("--- a/old.ts", "--- a/repo-a/old.ts")
        .replace("+++ b/new.ts", "+++ b/repo-a/new.ts"),
    );
  });

  test("a CRLF patch's headers are prefixed as before", () => {
    const crlf = (patch: string) => patch.replace(/\n/g, "\r\n");
    // As before, a rewritten header line is written without its CR.
    const rewritten = new Set(["diff --git a/repo-a/src/real.ts b/repo-a/src/real.ts", "--- a/repo-a/src/real.ts", "+++ b/repo-a/src/real.ts"]);
    const expected = prefixed("old", "new").split("\n").map((line, index, all) => (rewritten.has(line) || index === all.length - 1 ? line : `${line}\r`)).join("\n");
    expect(prefixWorkspacePatchPaths(crlf(filePatch("old", "new")), "repo-a")).toBe(expected);
    expect(prefixWorkspacePatchPaths(crlf(filePatch("-- a/foo.sql", "++ b/foo.sql")), "repo-a")).toContain("\n--- a/foo.sql\r\n+++ b/foo.sql\r\n");
  });

  test("a file with no hunks is prefixed as before", () => {
    const pureRename = "diff --git a/old name.ts b/new.ts\nsimilarity index 100%\nrename from old name.ts\nrename to new.ts\n";
    expect(prefixWorkspacePatchPaths(pureRename, "repo-a")).toBe(
      'diff --git "a/repo-a/old name.ts" b/repo-a/new.ts\nsimilarity index 100%\nrename from "repo-a/old name.ts"\nrename to repo-a/new.ts\n',
    );
    const binary = "diff --git a/img/logo.png b/img/logo.png\nindex 5555555..6666666 100644\nBinary files a/img/logo.png and b/img/logo.png differ\n";
    // As before, the `Binary files` line keeps its paths: only the header line is prefixed.
    expect(prefixWorkspacePatchPaths(binary, "repo-a")).toBe(
      "diff --git a/repo-a/img/logo.png b/repo-a/img/logo.png\nindex 5555555..6666666 100644\nBinary files a/img/logo.png and b/img/logo.png differ\n",
    );
  });

  test("a removed `-- a/x` and an added `++ b/x` keep their text", () => {
    const patch = filePatch("-- a/foo.sql", "++ b/foo.sql");
    expect(patch).toContain("\n--- a/foo.sql\n+++ b/foo.sql\n");
    expect(prefixWorkspacePatchPaths(patch, "repo-a")).toBe(prefixed("-- a/foo.sql", "++ b/foo.sql"));
  });
});
