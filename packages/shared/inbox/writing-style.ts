/**
 * How agents write to you (the owner, 2026-12-08: "it just becomes a custom prompt for like output style and then we
 * default to this for always on and people can just turn it off and we get rid of the bro mode"). One text the person
 * keeps in Settings → Prompts (config.json `inboxWritingStyle`), carried where Bro mode's line was: send_message's `body`
 * field, right after "The message, markdown." (`inboxBodyWithStyle` in connection.ts), and nowhere else.
 *
 * It is the person's own instruction to their own agents, written only by their Settings save. It travels inside a
 * tool description, so it is one paragraph: control and invisible characters go, every run of white space (line breaks
 * too) becomes one space, a heading's `#` or a directive's `:::` cannot start it, and it holds at most
 * INBOX_WRITING_STYLE_MAX characters.
 */

import { INBOX_BRO_LINE } from "./connection";

/** The default text: Bro mode's line, the owner's own words byte for byte (only the owner changes them). */
export const INBOX_WRITING_STYLE_DEFAULT = INBOX_BRO_LINE;

/** The most characters the text may hold (a few sentences); a longer one is refused on save and ignored on read. */
export const INBOX_WRITING_STYLE_MAX = 400;

// C0 and C1 controls, DEL, zero-width and joiner characters, bidi controls, the byte-order mark, and tag characters.
const HIDDEN = /[\u0000-\u0008\u000E-\u001F\u007F-\u009F​-‏‪-‮⁠-⁤⁦-⁯﻿]|[\u{E0000}-\u{E007F}]/gu;

/**
 * The text as agents get it: hidden characters gone, one paragraph (tabs and line breaks are spaces, runs of spaces
 * one), trimmed, and no leading `#` or `:` run (a heading or a `:::` directive). Never longer than it came.
 */
export function cleanInboxWritingStyle(text: string): string {
  let out = text.replace(HIDDEN, "").replace(/\s+/g, " ").trim();
  // A heading's `#`s or a directive's colons at the start (again after each strip: "# ::: x").
  for (let before = ""; before !== out; ) {
    before = out;
    out = out.replace(/^(?:#+|:{2,})\s*/, "");
  }
  // A `:::` anywhere in the one line reads as nothing to a markdown parser mid-line, but is never needed: two colons stay.
  return out.replace(/:{3,}/g, "::");
}

/**
 * The text in effect: the person's own (an empty string is off) when it is set and within the cap; otherwise Bro
 * mode's old switch decides once, `false` (turned off on purpose) off; otherwise the default, on for everyone.
 */
export function inboxWritingStyleOf(config: { inboxWritingStyle?: unknown; inboxBro?: unknown }): string {
  if (typeof config.inboxWritingStyle === "string") {
    const own = cleanInboxWritingStyle(config.inboxWritingStyle);
    if (own.length <= INBOX_WRITING_STYLE_MAX) return own;
  }
  return config.inboxBro === false ? "" : INBOX_WRITING_STYLE_DEFAULT;
}
