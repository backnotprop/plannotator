import { describe, expect, test } from "bun:test";
import { parseDiffToFiles } from "./diff-files";
import { countPatchHunks, guideHunkCounts, guideHunksLabel, sliceDiffFile, slicePatchHunks } from "./guide-hunks";

const hunk = (at: number, removed: string, added: string) => `@@ -${at},3 +${at},3 @@\n ctx\n-${removed}\n+${added}\n ctx\n`;
const PATCH =
  "diff --git a/src/a.ts b/src/a.ts\nindex 1111111..2222222 100644\n--- a/src/a.ts\n+++ b/src/a.ts\n" +
  hunk(10, "one", "ONE") +
  hunk(40, "two", "TWO") +
  hunk(90, "three", "THREE");
const FILE = parseDiffToFiles(PATCH)[0]!;

describe("slicePatchHunks", () => {
  test("keeps the file header and only the hunks named, at their own line numbers", () => {
    const sliced = slicePatchHunks(PATCH, [1, 3]);
    expect(sliced).toContain("+++ b/src/a.ts");
    expect(sliced).toContain("@@ -10,3 +10,3 @@");
    expect(sliced).toContain("@@ -90,3 +90,3 @@");
    expect(sliced).not.toContain("TWO");
    // Still one valid file to the shared splitter, with the slice's counts.
    const [file] = parseDiffToFiles(sliced);
    expect(file?.path).toBe("src/a.ts");
    expect(file?.additions).toBe(2);
  });

  test("an empty list, or one naming every hunk, leaves the patch as it is", () => {
    expect(slicePatchHunks(PATCH, [])).toBe(PATCH);
    expect(slicePatchHunks(PATCH, [3, 1, 2])).toBe(PATCH);
  });
});

describe("sliceDiffFile", () => {
  test("a partial reference cuts the file and says which hunks it shows", () => {
    const sliced = sliceDiffFile(FILE, [2]);
    expect(sliced?.guideHunks).toEqual({ shown: [2], total: 3 });
    expect(sliced?.additions).toBe(1);
    expect(sliced?.deletions).toBe(1);
    expect(countPatchHunks(sliced!.patch)).toBe(1);
  });

  test("a whole-file reference, or one naming every hunk, is the file itself", () => {
    expect(sliceDiffFile(FILE, undefined)).toBe(FILE);
    expect(sliceDiffFile(FILE, [1, 2, 3])).toBe(FILE);
  });

  test("hunk numbers this patch does not have resolve to nothing", () => {
    expect(sliceDiffFile(FILE, [4, 7])).toBeNull();
  });
});

test("guideHunksLabel names single hunks, pairs and runs", () => {
  expect(guideHunksLabel({ shown: [2], total: 4 })).toBe("hunk 2 of 4");
  expect(guideHunksLabel({ shown: [1, 3], total: 4 })).toBe("hunks 1, 3 of 4");
  expect(guideHunksLabel({ shown: [1, 2], total: 4 })).toBe("hunks 1, 2 of 4");
  expect(guideHunksLabel({ shown: [2, 3, 4, 5, 7], total: 7 })).toBe("hunks 2–5, 7 of 7");
});

test("guideHunkCounts counts each file's hunks; a binary file has none", () => {
  const binary = "diff --git a/img.png b/img.png\nindex 1111111..2222222 100644\nBinary files a/img.png and b/img.png differ\n";
  expect(guideHunkCounts(PATCH + binary)).toEqual(new Map([["src/a.ts", 3], ["img.png", 0]]));
});
