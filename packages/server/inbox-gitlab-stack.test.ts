import { describe, expect, it } from "bun:test";
import { diffHunkLines } from "@plannotator/core/diff-files";
import { textsFitPatch } from "./inbox-gitlab-stack";

describe("textsFitPatch", () => {
  it("matches a CRLF file against its CRLF patch, CR kept on every row", () => {
    const patch = "@@ -1,2 +1,2 @@\n a\r\n-b\r\n+c\r\n";
    expect(diffHunkLines(patch)?.[0].lines.map((line) => line.text)).toEqual(["a\r", "b\r", "c\r"]);
    expect(textsFitPatch(patch, "a\r\nb\r\n", "a\r\nc\r\n")).toBe(true);
  });
});
