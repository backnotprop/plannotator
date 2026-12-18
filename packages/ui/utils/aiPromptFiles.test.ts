/**
 * The Ask AI identity names the files on screen from the patch's `diff --git`
 * lines. A file starts only after a `\n`: a changed line holding a lone CR,
 * U+2028 or U+2029 before `diff --git a/x b/y` used to add `y` to the list.
 */
import { describe, expect, test } from "bun:test";
import { buildSessionReviewIdentity } from "./aiPrompt";

const fileWithLine = (path: string, line: string) =>
  [`diff --git a/${path} b/${path}`, "index 1111111..2222222 100644", `--- a/${path}`, `+++ b/${path}`, "@@ -1 +1 @@", "-old", `+${line}`, ""].join("\n");
const twoFiles = `${fileWithLine("src/real.ts", "new")}${fileWithLine("docs/readme.md", "new")}`;

describe("the files the Ask AI identity names", () => {
  test("an ordinary patch, LF or CRLF, names its files as before", () => {
    for (const patch of [twoFiles, twoFiles.replace(/\n/g, "\r\n")]) {
      expect(buildSessionReviewIdentity({ patch })).toBe("Changed files (2): src/real.ts, docs/readme.md");
    }
    expect(buildSessionReviewIdentity({ patch: "" })).toBe("");
  });

  for (const [name, separator] of [["a lone CR", "\r"], ["U+2028", String.fromCharCode(0x2028)], ["U+2029", String.fromCharCode(0x2029)]] as const) {
    test(`after ${name}: a changed line's diff --git names no file`, () => {
      const patch = `${fileWithLine("src/real.ts", `x${separator}diff --git a/x b/y`)}${fileWithLine("docs/readme.md", "new")}`;
      expect(buildSessionReviewIdentity({ patch })).toBe("Changed files (2): src/real.ts, docs/readme.md");
    });
  }
});
