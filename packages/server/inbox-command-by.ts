import { INBOX_HOST_NAMES } from "@plannotator/core/inbox-types";

/**
 * Who ran a command's write, as the command sends it (`by`, apps/hook/server/inbox-cli/caller.ts): an agent
 * (`{ host, session, name }`), a shell that cannot be told (`{ terminal: true }`), or the person at a terminal
 * (`{ person: true }`). A window press and an agent tool call carry none.
 */
export function commandByOf(body: Record<string, unknown>): Record<string, unknown> | null {
  const by = body.by;
  return by && typeof by === "object" && !Array.isArray(by) ? (by as Record<string, unknown>) : null;
}

/** A session id as a command names it: letters, digits and `._:-`, else none. */
const SESSION = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

/** Who a command's `by` is, as this Inbox takes it: the person only when it says so and names no agent; anything else is an agent. */
export type CommandSender = { kind: "person" } | { kind: "agent"; host: string | null; session: string | null; name: string };

/**
 * The sender of a command's `by`. The person only for `{ person: true }` and nothing that names an agent; every other
 * shape, an empty one too, is an agent. Its shown name comes from a known host only ("Claude Code"), never from words
 * it sends; an unknown host is "An agent". Each Inbox reads it for itself, a linked one too.
 */
export function commandSenderOf(by: Record<string, unknown>): CommandSender {
  const keys = Object.keys(by);
  if (by.person === true && keys.length === 1) return { kind: "person" };
  const host = typeof by.host === "string" && Object.hasOwn(INBOX_HOST_NAMES, by.host) ? by.host : null;
  const session = typeof by.session === "string" && SESSION.test(by.session) ? by.session : null;
  return { kind: "agent", host, session, name: host ? INBOX_HOST_NAMES[host]! : "An agent" };
}
