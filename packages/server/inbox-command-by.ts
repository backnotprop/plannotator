import { INBOX_HOST_NAMES, type InboxAuthor } from "@plannotator/core/inbox-types";
import { agentCommandNotice } from "@plannotator/shared/inbox/coordinator-words";

/**
 * Who ran a command's write, as the command sends it (`by`, apps/hook/server/inbox-cli/caller.ts): an agent
 * (`{ host, session, name }`), or a shell that cannot be told (`{ terminal: true }`). A window press and an agent tool
 * call carry none. Whatever it says, a write by command is never the person's.
 */
export function commandByOf(body: Record<string, unknown>): Record<string, unknown> | null {
  const by = body.by;
  return by && typeof by === "object" && !Array.isArray(by) ? (by as Record<string, unknown>) : null;
}

/** A session id as a command names it: letters, digits and `._:-`, else none. */
const SESSION = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

/** Who a command's `by` is, as this Inbox takes it: always an agent, named by its host's kind only. */
export interface CommandSender {
  host: string | null;
  session: string | null;
  name: string;
}

/**
 * The sender of a command's `by`: an agent, whatever shape it has (an empty one too). Its shown name comes from a known
 * host only ("Claude Code"), never from words it sends; an unknown host is "An agent". Each Inbox reads it for itself,
 * a linked one too.
 */
export function commandSenderOf(by: Record<string, unknown>): CommandSender {
  const host = typeof by.host === "string" && Object.hasOwn(INBOX_HOST_NAMES, by.host) ? by.host : null;
  const session = typeof by.session === "string" && SESSION.test(by.session) ? by.session : null;
  return { host, session, name: host ? INBOX_HOST_NAMES[host]! : "An agent" };
}

/**
 * A Combine's or a Tidy's wake asked by command, not by the person: the notice every agent's words by command carry
 * first, and the wake's own sentences that say the person picked or asked, and what the person added, said of that
 * agent instead. Nothing else of the wake changes.
 */
export function commandAsk(text: string, by: Record<string, unknown>): string {
  const { name } = commandSenderOf(by);
  const who = name === "An agent" ? "Another agent working with the person" : `${name}, another agent working with the person,`;
  const said = text.replace(/^The person (picked|asked)/, `${who} $1`).replace(/^The person added/m, `${name} added`).replace(/ their words win\./, " its words win.");
  return `${agentCommandNotice(name)}\n\n${said}`;
}

/** The author a record keeps for a command's change (a card's edit, a tag it made): that agent, never the person; null for none. */
export function commandAuthorOf(body: Record<string, unknown>): InboxAuthor | null {
  const by = commandByOf(body);
  if (!by) return null;
  const { host, session, name } = commandSenderOf(by);
  return { kind: "agent", host, session, name };
}
