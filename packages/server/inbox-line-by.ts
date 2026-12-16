import type { InboxLineBy } from "@plannotator/core/inbox-types";

const FIELDS = ["host", "session", "name"] as const;

/**
 * Who made a project change, as the store keeps it on the line it writes: the agent's own words for its host, session
 * and name, and the computer the server knows the request came from. `computer` is this computer's name for a command
 * run here, the link's for one forwarded by a linked computer; never the caller's claim. `paired`: the agent door's own
 * mark for a paired cloud agent (inbox-agent-routes.ts sets the whole `by`), which runs on none of the person's computers.
 * No claim is no one: the person's own window sends none, and a command the person typed in a terminal sends `{}`.
 */
export function inboxLineByOf(claim: unknown, computer: string | null): InboxLineBy | undefined {
  if (!claim || typeof claim !== "object" || Array.isArray(claim)) return undefined;
  const by: InboxLineBy = {};
  for (const field of FIELDS) {
    const given = (claim as Record<string, unknown>)[field];
    if (typeof given === "string" && given.length > 0 && given.length <= 200) by[field] = given;
  }
  // A shell no agent marks, run with no terminal on its input: someone, not named (inbox-cli/caller.ts).
  if ((claim as Record<string, unknown>).terminal === true) by.terminal = true;
  if (Object.keys(by).length === 0) return undefined;
  if ((claim as Record<string, unknown>).paired === true) return { ...by, paired: true };
  return computer ? { ...by, computer } : by;
}
