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
  // The chain of global patterns the scans replaced, kept here only as the reference (small texts only).
  const reference = (body: string) => {
    const text = body
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
      .replace(/^[ \t]{0,3}(?:>[ \t]?)+/gm, "")
      .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, "")
      .replace(/(`+)([^`]+?)\1/g, "$2")
      .replace(/(\*\*|__|~~)(?=\S)([\s\S]*?\S)\1/g, "$2")
      .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?![\w*])/g, "$1$2")
      .replace(/(^|[^\w_])_(?=\S)([^_\n]*?\S)_(?![\w_])/g, "$1$2")
      .replace(/\s+/g, " ")
      .trim();
    return text.length > 240 ? `${text.slice(0, 240).replace(/\s+\S*$/, "")}…` : text;
  };

  test("an ordinary message previews as the earlier patterns previewed it", () => {
    const bodies = [
      "",
      "Done.",
      "## Status\n\n> **Done:** the _retry_ layer, see [the PR](https://x.test/1)\n- one\n- two",
      "Layer 3 fails `settle_batch()` on EUR→JPY. Rebased from `main`.",
      "![chart](https://x.test/c.png) The chart shows ~~two~~ three runs; ``a `tick` inside`` stays.",
      "1. First **bold\nacross lines** item\n2) Second *em* and __strong__ words\n\t- nested [link [x]](u (v) w) end",
      "Unclosed [bracket and ![image( and **bold and `tick and ~~strike",
      "```ts\nconst a = 1;\n```\nAfter the fence, [a](b) [c] (d) ![e]() *f * g* _h_i_ __j __k__",
      "> quote\n>> deeper\n   # heading\n####### not a heading\n* star bullet\r\n+ plus bullet",
      "word ".repeat(80),
    ];
    for (const body of bodies) expect(previewOf(body)).toBe(reference(body));
    // Random short texts made of the markers' own characters, at every mix.
    const tokens = ["![", "[", "]", "(", ")", "](", "**", "__", "~~", "*", "_", "`", "``", "```", " ", "  ", "\n", "\t", "\r", "# ", "> ", "- ", "1. ", "a", "b", "7", "é"];
    let seed = 42;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 16) % n;
    };
    for (let round = 0; round < 3000; round++) {
      let body = "";
      for (let i = random(30); i >= 0; i--) body += tokens[random(tokens.length)];
      expect(previewOf(body)).toBe(reference(body));
    }
  });

  test("a long message previews as its first words, wherever its images, links, emphasis and blank lines end", () => {
    expect(previewOf("![chart](data:image/png;base64," + "iVBORw0KGgo".repeat(820) + ") Done.")).toBe("Done.");
    expect(previewOf(`[the report](https://x.test/${"a".repeat(9000)}) is ready.`)).toBe("the report is ready.");
    expect(previewOf("\n".repeat(9000) + "**Done** after the gap.")).toBe("Done after the gap.");
    expect(previewOf("**" + "word ".repeat(2000) + "end** then more.")).toBe(`${"word ".repeat(48).trim()}…`);
  });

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

  test("long messages of brackets, ticks and markers finish quickly", () => {
    const started = performance.now();
    expect(previewOf("![".repeat(60_000))).toBe("![".repeat(120) + "…");
    expect(previewOf("[x](".repeat(30_000)).length).toBeLessThanOrEqual(241);
    expect(previewOf("``x` ".repeat(20_000)).length).toBeLessThanOrEqual(241);
    expect(previewOf("__x ~~x ".repeat(16_000)).length).toBeLessThanOrEqual(241);
    expect(performance.now() - started).toBeLessThan(1000);
  }, 20_000);
});
