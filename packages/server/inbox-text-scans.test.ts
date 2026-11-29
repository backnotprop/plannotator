/**
 * The Inbox server reads other people's and agents' text (pull request bodies, the last message of a thread). What
 * regresses if these fail: a reading of that text whose time grows much faster than its length, which holds up every
 * request while it runs, or a change in what an ordinary text gives.
 */
import { describe, expect, test } from "bun:test";
import { pictureUrls } from "./inbox-pull-media";
import { previewOf } from "./inbox-pulls";

const asset = (n: number) => `https://github.com/user-attachments/assets/${n}`;

describe("pictureUrls", () => {
  test("finds the uploads that Markdown and HTML images name, as the earlier global patterns found them", () => {
    // The patterns the scan replaced, kept here only as the reference for ordinary text.
    const reference = (text: string) =>
      [...text.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)/g), ...text.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi)]
        .map((m) => m[1]!.replace(/&amp;/g, "&"));
    const texts = [
      "",
      `![shot](${asset(1)}) and ![](<${asset(2)}>)`,
      `![a [nested] alt](${asset(3)}) ![b](${asset(4)})`,
      `<img width="300" src="${asset(5)}"> <IMG alt=x SRC='${asset(6)}?a=1&amp;b=2' />`,
      `![not ours](https://example.com/x.png) ![open alt ${asset(7)}\n<img alt="no source"> ![multi\nline](${asset(8)})`,
      `<img src="${asset(9)}" <img src="${asset(10)}"> <img\n  src="${asset(11)}"\n>`,
      `![x](  ${asset(12)} "title") ![y]( ) ![z]() <img src=""> <imgx src="${asset(13)}">`,
    ];
    for (const text of texts) {
      expect(pictureUrls(text)).toEqual(reference(text).filter((url) => url.startsWith("https://github.com/")));
    }
    expect(pictureUrls(texts[1]! + texts[3]!)).toEqual([asset(1), asset(2), asset(5), `${asset(6)}?a=1&b=2`]);
  });

  test("many image openers with no closer finish quickly", () => {
    const started = performance.now();
    expect(pictureUrls(`![x](${asset(1)}) ` + "![".repeat(60_000))).toEqual([asset(1)]);
    expect(pictureUrls(`![x](${asset(1)}) ` + "<img ".repeat(32_000))).toEqual([asset(1)]);
    expect(performance.now() - started).toBeLessThan(1000);
  }, 20_000);
});

describe("previewOf", () => {
  test("a long message's preview is its first words, its code fences taken out wherever they end", () => {
    const fence = "```ts\n" + "const x = 1;\n".repeat(2000) + "```\n";
    expect(previewOf(fence + "**Done:** the [retry](https://x.test) layer.")).toBe("Done: the retry layer.");
    const long = "word ".repeat(5000);
    expect(previewOf(long)).toBe(previewOf(long.slice(0, 1000)));
  });

  test("many bold openers with no closer finish quickly", () => {
    const started = performance.now();
    const preview = previewOf("**x ".repeat(32_000));
    expect(performance.now() - started).toBeLessThan(1000);
    expect(preview.length).toBeLessThanOrEqual(241);
    expect(preview).toContain("x");
  }, 20_000);
});
