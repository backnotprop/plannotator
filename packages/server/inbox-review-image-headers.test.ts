/**
 * A guide's file bytes are read from the blobs its patch's `index` line names,
 * or by name for a pure rename. Both are header lines: a changed line holding
 * a lone CR, U+2028 or U+2029 before `index <id>..<id>` or `similarity index
 * 100%` used to read as one (a multiline `^`), and so pick the bytes shown.
 * A patch rebuilt by a forge (no `index` line of its own) was open to it.
 */
import { describe, expect, test } from "bun:test";
import { indexIds, pureRename } from "./inbox-review-image";

const SEPARATORS = [["a lone CR", "\r"], ["U+2028", String.fromCharCode(0x2028)], ["U+2029", String.fromCharCode(0x2029)]] as const;

const filePatch = (headers: string[], line: string) =>
  ["diff --git a/old.svg b/new.svg", ...headers, "--- a/old.svg", "+++ b/new.svg", "@@ -1,2 +1,3 @@", " <svg>", `+${line}`, " </svg>", ""].join("\n");
const crlf = (patch: string) => patch.replace(/\n/g, "\r\n");

describe("ordinary patches read as before", () => {
  for (const [name, toPatch] of [["LF", (p: string) => p], ["CRLF", crlf]] as const) {
    test(`${name}: the index line's blobs`, () => {
      expect(indexIds(toPatch(filePatch(["index 1111111..2222222 100644"], "<g/>")))).toEqual({ old: "1111111", new: "2222222" });
      expect(indexIds(toPatch(filePatch(["new file mode 100644", "index 0000000..2222222"], "<g/>")))).toEqual({ old: null, new: "2222222" });
      expect(indexIds(toPatch(filePatch([], "<g/>")))).toBeNull();
    });

    test(`${name}: a pure rename`, () => {
      const rename = toPatch("diff --git a/old.svg b/new.svg\nsimilarity index 100%\nrename from old.svg\nrename to new.svg\n");
      expect(pureRename(rename, "old.svg", "new.svg")).toBe(true);
      expect(pureRename(toPatch(filePatch(["similarity index 90%", "rename from old.svg", "rename to new.svg"], "<g/>")), "old.svg", "new.svg")).toBe(false);
    });
  }
});

describe("a header inside a changed line is content", () => {
  for (const [name, separator] of SEPARATORS) {
    test(`after ${name}: index names no blobs`, () => {
      expect(indexIds(filePatch([], `<g/>${separator}index aaaaaaa..bbbbbbb 100644`))).toBeNull();
    });

    test(`after ${name}: a changed rename is not a pure rename`, () => {
      const patch = filePatch(["similarity index 90%", "rename from old.svg", "rename to new.svg"], `<g/>${separator}similarity index 100%`);
      expect(pureRename(patch, "old.svg", "new.svg")).toBe(false);
    });
  }
});
