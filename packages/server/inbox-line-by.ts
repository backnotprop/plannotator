import { INBOX_HOST_NAMES, type InboxLineBy } from "@plannotator/core/inbox-types";
import { readsAsYou } from "./inbox-sessions";

const FIELDS = ["host", "session", "name"] as const;

/**
 * Who made a project change, as the store keeps it on the line it writes: the agent's own words for its host, session
 * and name, and the computer the server knows the request came from. `computer` is this computer's name for a command
 * run here, the link's for one forwarded by a linked computer; never the caller's claim. `paired`: the agent door's own
 * mark for a paired cloud agent (inbox-agent-routes.ts sets the whole `by`), which runs on none of the person's computers.
 * No claim is no one: the person's own window sends none, and a command the person typed in a terminal sends
 * `{ person: true }`. Any other claim is an agent's, named by a known host or as "An agent", never as the person.
 */
export function inboxLineByOf(claim: unknown, computer: string | null): InboxLineBy | undefined {
  if (!claim || typeof claim !== "object" || Array.isArray(claim)) return undefined;
  const by: InboxLineBy = {};
  for (const field of FIELDS) {
    const given = (claim as Record<string, unknown>)[field];
    if (typeof given === "string" && given.length > 0 && given.length <= 200) by[field] = given;
  }
  // What a line shows as its name: a known host only, and a name that never reads as the person.
  if (by.host && !Object.hasOwn(INBOX_HOST_NAMES, by.host)) {
    delete by.host;
    by.name ??= "An agent";
  }
  if (by.name && readsAsYou(by.name)) by.name = by.host ? INBOX_HOST_NAMES[by.host]! : "An agent";
  // A shell no agent marks, run with no terminal on its input: someone, not named (inbox-cli/caller.ts).
  if ((claim as Record<string, unknown>).terminal === true) by.terminal = true;
  // The person only when the claim says so and nothing else (inbox-command-by.ts); an empty one is an agent's.
  if (Object.keys(by).length === 0) {
    if ((claim as Record<string, unknown>).person === true && Object.keys(claim).length === 1) return undefined;
    by.name = "An agent";
  }
  if ((claim as Record<string, unknown>).paired === true) return { ...by, paired: true };
  return computer ? { ...by, computer } : by;
}
