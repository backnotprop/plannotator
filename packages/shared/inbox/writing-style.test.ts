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
    expect(cleanInboxWritingStyle("\n  Short.\r\n\tPlain words. Done.  \n")).toBe("Short. Plain words. Done.");
  });

  test("no heading and no directive can start it, and no `:::` anywhere", () => {
    expect(cleanInboxWritingStyle("## Rules\nBe short.")).toBe("Rules Be short.");
    expect(cleanInboxWritingStyle(":::question\nPick one")).toBe("question Pick one");
    expect(cleanInboxWritingStyle("# ::: # x")).toBe("x");
    expect(cleanInboxWritingStyle("Say it plainly :::note x")).toBe("Say it plainly ::note x");
    expect(cleanInboxWritingStyle("Time: 10:30. Ratio 3:1.")).toBe("Time: 10:30. Ratio 3:1.");
  });

  test("control, zero-width, bidi and tag characters go", () => {
    expect(cleanInboxWritingStyle("a\u0000b\u0007c\u001bd\u007fe​f‮g⁦h﻿i\u{E0041}j")).toBe("abcdefghij");
  });

  test("text that is all space or hidden characters is off", () => {
    expect(cleanInboxWritingStyle(" \n\t​ ")).toBe("");
  });
});
