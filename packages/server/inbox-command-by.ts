/**
 * Who ran a command's write, as the command sends it (`by`, apps/hook/server/inbox-cli/caller.ts): an agent
 * (`{ host, session, name }`), a shell that cannot be told (`{ terminal: true }`), or the person at a terminal (`{}`).
 * A window press and an agent tool call carry none.
 */
export function commandByOf(body: Record<string, unknown>): Record<string, unknown> | null {
  const by = body.by;
  return by && typeof by === "object" && !Array.isArray(by) ? (by as Record<string, unknown>) : null;
}

/** A `by` that names someone other than the person: what the person sees is then not "You". */
export const commandByNamesSomeone = (by: Record<string, unknown>): boolean => Object.keys(by).length > 0;
