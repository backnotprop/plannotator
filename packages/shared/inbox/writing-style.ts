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
 *
 * The cleaning and the resolver live in connection.ts's CONTRACT section, so the Claude Code hooks module's copy
 * (apps/hook/hooks/mod/inbox-contract.ts) reads config.json the same way for a stopped Inbox's tool list.
 */

import { INBOX_BRO_LINE } from "./connection";

export { cleanInboxWritingStyle, inboxWritingStyleOf, INBOX_WRITING_STYLE_MAX } from "./connection";

/** The default text: Bro mode's line, the owner's own words byte for byte (only the owner changes them). */
export const INBOX_WRITING_STYLE_DEFAULT = INBOX_BRO_LINE;
