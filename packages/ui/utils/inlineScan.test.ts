/**
 * InlineMarkdown's closer searches (utils/inlineScan). What regresses if these fail: a search answers differently
 * from the anchored pattern or scan it replaced (a link, image, wiki link, autolink, comment, math or hard break
 * drawn differently), or a text with many openers and no closer takes time that grows with its square again.
 */
import { describe, expect, test } from "bun:test";
import { inlineScan } from "./inlineScan";

// The patterns and scans the searches replaced, kept here only as the reference.
const reference = {
  comment: (rest: string) => rest.match(/^<!--[\s\S]*?-->/),
  urlAutolink: (rest: string) => rest.match(/^<(https?:\/\/[^>]+)>/),
  emailAutolink: (rest: string) => rest.match(/^<([^@>\s]+@[^>\s]+)>/),
  wikiLink: (rest: string) => rest.match(/^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/),
  image: (rest: string) => rest.match(/^!\[([^\]]*)\]\(([^)]+)\)/),
  underscoreEmphasis: (rest: string) => rest.match(/^_([^_\s](?:[\s\S]*?[^_\s])?)_(?![\p{L}\p{M}\p{N}_])/u),
  asteriskEmphasis1: (rest: string) => rest.match(/^\*(?![\s*])([\s\S]*?\S)\*/),
  asteriskEmphasis2: (rest: string) => rest.match(/^\*\*(?!\s)([\s\S]*?\S)\*\*/),
  asteriskEmphasis3: (rest: string) => rest.match(/^\*\*\*(?!\s)([\s\S]*?\S)\*\*\*/),
  htmlTag: (rest: string) => rest.match(/^<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s(?:[^>"']|"[^"]*"|'[^']*')*)?)(\/?)>/),
  imgTag: (rest: string) => rest.match(/^<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/i),
  hardBreak: (rest: string) => {
    const match = rest.match(/ {2,}\n|\\\n/);
    return match ? { index: match.index!, length: match[0].length } : null;
  },
  mathClose: (rest: string) => {
    for (let i = 2; i < rest.length - 1; i++) {
      if (rest[i] === "\\" && rest[i + 1] === ")") {
        if (i > 0 && rest[i - 1] === "\\") continue;
        return i;
      }
    }
    return -1;
  },
  link: (rest: string) => {
    if (rest[0] !== "[") return null;
    let i = 1;
    let depth = 1;
    while (i < rest.length && depth > 0) {
      const ch = rest[i];
      if (ch === "\\" && i + 1 < rest.length) { i += 2; continue; }
      if (ch === "[") depth++;
      else if (ch === "]") depth--;
      if (depth === 0) break;
      i++;
    }
    if (depth !== 0 || rest[i + 1] !== "(") return null;
    let j = i + 2;
    let parenDepth = 1;
    while (j < rest.length && parenDepth > 0) {
      const ch = rest[j];
      if (ch === "\\" && j + 1 < rest.length) { j += 2; continue; }
      if (ch === "(") parenDepth++;
      else if (ch === ")") { parenDepth--; if (parenDepth === 0) break; }
      else if (ch === "\n") return null;
      j++;
    }
    if (parenDepth !== 0) return null;
    return { textEnd: i, urlEnd: j };
  },
};

const groups = (match: RegExpMatchArray | null) => (match ? [...match] : null);

/** Every search at every position of the text, in order (as the loop asks), against the reference on the rest. */
function expectSameEverywhere(text: string) {
  const scan = inlineScan(text);
  for (let at = 0; at < text.length; at++) {
    const rest = text.slice(at);
    const context = JSON.stringify({ text, at });
    expect(groups(scan.comment(at)), context).toEqual(groups(reference.comment(rest)));
    expect(groups(scan.urlAutolink(at)), context).toEqual(groups(reference.urlAutolink(rest)));
    expect(groups(scan.emailAutolink(at)), context).toEqual(groups(reference.emailAutolink(rest)));
    expect(groups(scan.wikiLink(at)), context).toEqual(groups(reference.wikiLink(rest)));
    expect(groups(scan.image(at)), context).toEqual(groups(reference.image(rest)));
    expect(groups(scan.underscoreEmphasis(at)), context).toEqual(groups(reference.underscoreEmphasis(rest)));
    expect(groups(scan.asteriskEmphasis(at, 1)), context).toEqual(groups(reference.asteriskEmphasis1(rest)));
    expect(groups(scan.asteriskEmphasis(at, 2)), context).toEqual(groups(reference.asteriskEmphasis2(rest)));
    expect(groups(scan.asteriskEmphasis(at, 3)), context).toEqual(groups(reference.asteriskEmphasis3(rest)));
    if (rest.startsWith("\\(")) {
      const close = scan.mathClose(at);
      expect(close < 0 ? -1 : close - at, context).toBe(reference.mathClose(rest));
    }
    const hardBreak = scan.hardBreak(at);
    expect(hardBreak && { index: hardBreak.index - at, length: hardBreak.length }, context).toEqual(reference.hardBreak(rest));
    const link = scan.link(at);
    expect(link && { textEnd: link.textEnd - at, urlEnd: link.urlEnd - at }, context).toEqual(reference.link(rest));
    expect(groups(scan.htmlTag(at)), context).toEqual(groups(reference.htmlTag(rest)));
    expect(groups(scan.imgTag(at)), context).toEqual(groups(reference.imgTag(rest)));
  }
}

describe("inlineScan", () => {
  test("answers as the earlier patterns did on ordinary inline Markdown", () => {
    const texts = [
      "plain words only",
      "See [the guide](docs/guide.md) and [Function](https://en.wikipedia.org/wiki/Function_(mathematics)) here.",
      "A [link with [nested] text](a.md) and [escaped \\] bracket](b.md) and [no url] and [empty]() and [](x).",
      "An image ![chart](./chart.png) and ![](empty-alt.png) and ![alt]() and ![open alt (x).",
      "Wiki [[Page]] and [[Page|shown words]] and [[a|b|c]] and [[open and [[|x]] and [[x|]] then ]].",
      "Mail <ada@example.com>, site <https://example.com/a?b=c>, <http://x>, <https://>, <a@b c> and <@x>.",
      "Math \\(x^2\\) and \\(a \\\\) b\\) and \\( open and \\(\\) done.",
      "<!-- note --> kept <!----> and <!---> odd --> and <!-- open",
      "Line one  \nline two\\\nline three   \n\nlast \\ \n end",
      "*bold* **strong** _em_ `code [x](y)` ~~gone~~ [**bold link**](u) and [a](b\nc) and [a](b\\\nc)",
      "<kbd>Ctrl</kbd> + <sub>2</sub> and a < b > c and <img src=x> and <a href=\"y\">z</a>",
      "_a_ b_ and _x_y_ and snake_case_name and ملف_البيانات_الرئيسي and données_utilisateur_id and _a b_ and _ x_ and __init__ and (_em_) and _a_",
      "[a]((b)) [a](b(c)d) [a](b(c) [a](b\\)c) [a\\](b) \\[a](b) [a](\\(b) [[a]](b)",
      "<a href=\"x>y\">z</a> <img src='a\"b' alt=\"c'd\"> <IMG\tsrc=x/> <br/> <br /> </ a> <a\n>x</a> <imgx> <img> <img src=\"open> end",
      "<kbd title='a > b'>K</kbd> <sub\r\n>2</sub> <h1 class=x>t</h1> <a2b>c</a2b> <1a> <a/ > <img src=\"data:image/png;base64,iVBOR\">",
      "Tab\tthen _a_\tb_ and _x_1 and_\r\n _y_ and see https://example.com/a_b_ and <https://x.test/1> and 3_4_5",
      "",
      "[",
      "\\",
      "a\\",
      "  \n",
      "*a* **b** ***c*** and *a * b* and a * b * c and **x ** y** and *.log and *.tmp and build/* dist/*",
      "****a**** and **a***b** and *\n* and *a\n* and ** and *** and * * * and *\u00a0a* and *a\u00a0* x*",
    ];
    for (const text of texts) expectSameEverywhere(text);
  });

  test("answers as the earlier patterns did on mixed short texts", () => {
    // A fixed pseudo-random sample over the characters these searches care about.
    const alphabet = [
      "[", "]", "(", ")", "\\", "\n", " ", " ", "!", "<", ">", "-", "|", "@", "a", "h", "ttp://", "s://", "<!--", "-->",
      "\\(", "\\)", "_", "_", "*", "*", "**", "-", "\t", "\r", "\u00a0", "\f", "7", "0", "https://", "/", "\"", "'", "=", "img", "IMG", "b",
    ];
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let round = 0; round < 800; round++) {
      let text = "";
      const length = 1 + Math.floor(next() * 24);
      for (let i = 0; i < length; i++) text += alphabet[Math.floor(next() * alphabet.length)];
      expectSameEverywhere(text);
    }
  }, 30_000);

  test("many openers with no closer finish quickly at every position", () => {
    const texts = [
      "<!--".repeat(50_000),
      "[".repeat(200_000),
      "[[".repeat(100_000),
      "![".repeat(100_000),
      "\\(".repeat(100_000),
      "<http://".repeat(25_000),
      "<a".repeat(100_000),
      "[a](".repeat(50_000),
      "&a".repeat(100_000),
      "-_a".repeat(66_000),
      "<a ".repeat(66_000) + ">",
      "<img \"".repeat(33_000) + ">",
      "*a ".repeat(66_000),
      "**a ".repeat(50_000),
      "***a ".repeat(40_000),
    ];
    const started = performance.now();
    for (const text of texts) {
      const scan = inlineScan(text);
      for (let at = 0; at < text.length; at++) {
        scan.comment(at);
        scan.htmlTag(at);
        scan.imgTag(at);
        scan.urlAutolink(at);
        scan.emailAutolink(at);
        scan.wikiLink(at);
        scan.image(at);
        scan.underscoreEmphasis(at);
        scan.asteriskEmphasis(at, 1);
        scan.asteriskEmphasis(at, 2);
        scan.asteriskEmphasis(at, 3);
        if (text.startsWith("\\(", at)) scan.mathClose(at);
        scan.link(at);
        scan.hardBreak(at);
      }
    }
    expect(performance.now() - started).toBeLessThan(10_000);
  }, 30_000);
});
