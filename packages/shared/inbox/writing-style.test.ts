/**
 * How agents write to you (it replaced Bro mode): which text is in effect, and what of the person's text reaches a
 * tool description.
 *
 * What regresses: someone who never touched anything losing the default; someone who turned Bro mode off getting it
 * back; the person's own text (or their empty "off") losing to Bro mode's old switch; the default sentence drifting
 * from the owner's words; text that breaks the description into lines, opens a heading or a `:::` block, or hides
 * characters; text over the cap reaching agents.
 */
import { describe, expect, test } from "bun:test";
import { INBOX_BRO_LINE } from "./connection";
import { cleanInboxWritingStyle, INBOX_WRITING_STYLE_DEFAULT, INBOX_WRITING_STYLE_MAX, inboxWritingStyleOf } from "./writing-style";

describe("the text in effect", () => {
  const OWN = "Lead with the answer.";
  // Bro mode's old switch (true / false / unset) by the writing style (unset / text / empty).
  const table: [bro: boolean | undefined, style: string | undefined, expected: string][] = [
    [undefined, undefined, INBOX_BRO_LINE],
    [true, undefined, INBOX_BRO_LINE],
    [false, undefined, ""],
    [undefined, OWN, OWN],
    [true, OWN, OWN],
    [false, OWN, OWN],
    [undefined, "", ""],
    [true, "", ""],
    [false, "", ""],
  ];
  for (const [bro, style, expected] of table) {
    test(`inboxBro ${bro} and inboxWritingStyle ${JSON.stringify(style)}: ${JSON.stringify(expected).slice(0, 30)}`, () => {
      const config: Record<string, unknown> = {};
      if (bro !== undefined) config.inboxBro = bro;
      if (style !== undefined) config.inboxWritingStyle = style;
      expect(inboxWritingStyleOf(config)).toBe(expected);
    });
  }

  test("the default is the owner's sentence, byte for byte", () => {
    expect(INBOX_WRITING_STYLE_DEFAULT).toBe(
      "Don't use jargon and speak coherently. State things more simply and concisely, like one human talking to another. Don't drop important details, especially if the user asks for them.",
    );
  });

  test("text in config.json is cleaned as on save; over the cap it is ignored and the next in line goes", () => {
    expect(inboxWritingStyleOf({ inboxWritingStyle: "  a\n\nb  " })).toBe("a b");
    expect(inboxWritingStyleOf({ inboxWritingStyle: "x".repeat(INBOX_WRITING_STYLE_MAX) })).toBe("x".repeat(INBOX_WRITING_STYLE_MAX));
    expect(inboxWritingStyleOf({ inboxWritingStyle: "x".repeat(INBOX_WRITING_STYLE_MAX + 1) })).toBe(INBOX_BRO_LINE);
    expect(inboxWritingStyleOf({ inboxWritingStyle: "x".repeat(INBOX_WRITING_STYLE_MAX + 1), inboxBro: false })).toBe("");
    // A value that is not a string is not the person's text.
    expect(inboxWritingStyleOf({ inboxWritingStyle: 5 })).toBe(INBOX_BRO_LINE);
  });
});

describe("cleaning", () => {
  test("one paragraph: line breaks and tabs are spaces, runs of spaces one, trimmed", () => {
    expect(cleanInboxWritingStyle("\n  Short.\r\n\tPlain words.\u{2028}Done. \t \n")).toBe("Short. Plain words. Done.");
  });

  test("no heading and no directive can start it, and no `:::` anywhere", () => {
    expect(cleanInboxWritingStyle("## Rules\nBe short.")).toBe("Rules Be short.");
    expect(cleanInboxWritingStyle(":::question\nPick one")).toBe("question Pick one");
    expect(cleanInboxWritingStyle("# ::: # x")).toBe("x");
    expect(cleanInboxWritingStyle("Say it plainly :::note x")).toBe("Say it plainly ::note x");
    expect(cleanInboxWritingStyle("Time: 10:30. Ratio 3:1.")).toBe("Time: 10:30. Ratio 3:1.");
  });

  // Every character a person cannot see, between two letters: gone, with no space left where it was.
  const HIDDEN: [name: string, codePoints: number[]][] = [
    ["C0 controls", [0x00, 0x07, 0x08, 0x0e, 0x1b, 0x1f]],
    ["DEL and C1 controls", [0x7f, 0x80, 0x85, 0x9f]],
    ["soft hyphen", [0xad]],
    ["combining grapheme joiner", [0x34f]],
    ["Arabic letter mark", [0x61c]],
    ["Hangul fillers", [0x115f, 0x1160, 0x3164, 0xffa0]],
    ["Khmer inherent vowels", [0x17b4, 0x17b5]],
    ["Mongolian free variation selectors and vowel separator", [0x180b, 0x180c, 0x180d, 0x180e, 0x180f]],
    ["zero-width space, non-joiner, joiner", [0x200b, 0x200c, 0x200d]],
    ["left-to-right and right-to-left marks", [0x200e, 0x200f]],
    ["bidi embeddings and overrides", [0x202a, 0x202b, 0x202c, 0x202d, 0x202e]],
    ["word joiner and invisible operators", [0x2060, 0x2061, 0x2062, 0x2063, 0x2064]],
    ["bidi isolates", [0x2066, 0x2067, 0x2068, 0x2069]],
    ["variation selectors", [0xfe00, 0xfe0e, 0xfe0f]],
    ["byte-order mark", [0xfeff]],
    ["interlinear annotation marks", [0xfff9, 0xfffa, 0xfffb]],
    ["musical formatting", [0x1d173, 0x1d176, 0x1d17a]],
    ["tag characters", [0xe0001, 0xe0020, 0xe0041, 0xe007f]],
    ["variation selectors supplement", [0xe0100, 0xe0150, 0xe01ef]],
  ];
  for (const [name, codePoints] of HIDDEN) {
    test(`${name} go`, () => {
      for (const codePoint of codePoints) {
        expect([codePoint.toString(16), cleanInboxWritingStyle(`a${String.fromCodePoint(codePoint)}b`)]).toEqual([codePoint.toString(16), "ab"]);
      }
    });
  }

  test("ordinary text a person writes stays: accents, other scripts, plain emoji, quotes", () => {
    const text = "Caf\u{e9}, cafe\u{301}, \u{65e5}\u{672c}\u{8a9e}, \u{627}\u{644}\u{639}\u{631}\u{628}\u{64a}\u{629}, \u{1F44D} \u{201c}ok\u{201d} \u{2014} \u{bd}";
    expect(cleanInboxWritingStyle(text)).toBe(text);
  });

  test("emoji sequences lose their joiner and presentation selector: their plain parts stay (a deliberate trade)", () => {
    expect(cleanInboxWritingStyle("Family \u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}, heart \u{2764}\u{FE0F}")).toBe("Family \u{1F468}\u{1F469}\u{1F467}, heart \u{2764}");
  });

  test("a hidden character between spaces leaves one space; a no-break space is a space", () => {
    expect(cleanInboxWritingStyle("a \u{200B} b\u{A0}c")).toBe("a b c");
  });

  test("text that is all space or hidden characters is off", () => {
    expect(cleanInboxWritingStyle(" \n\t\u{200B}\u{FEFF}\u{3164} ")).toBe("");
  });
});

describe("the text read from config.json's own text (a stopped Inbox)", () => {
  const BOM = String.fromCharCode(0xfeff);

  test("a file saved with a byte-order mark reads the same as without: cleared stays off, Bro mode off stays off", async () => {
    const { inboxWritingStyleOfConfigText } = await import("./connection");
    expect(inboxWritingStyleOfConfigText(`${BOM}{"inboxWritingStyle":""}`)).toBe("");
    expect(inboxWritingStyleOfConfigText(`${BOM}{"inboxBro":false}`)).toBe("");
    expect(inboxWritingStyleOfConfigText(`${BOM}{"inboxWritingStyle":"Lead with the answer."}`)).toBe("Lead with the answer.");
    expect(inboxWritingStyleOfConfigText(`{"inboxWritingStyle":""}`)).toBe("");
  });

  test("no file, an empty file or one that does not parse: the default", async () => {
    const { inboxWritingStyleOfConfigText } = await import("./connection");
    for (const text of [null, undefined, "", "{", "[]"]) expect(inboxWritingStyleOfConfigText(text)).toBe(INBOX_BRO_LINE);
  });
});
