import type { InboxLineBy } from "@plannotator/core/inbox-types";

const FIELDS = ["host", "session", "name", "computer"] as const;

/**
 * A command's `by` (the agent that ran it, `plannotator inbox projects rename`), as the store keeps it on the line it
 * writes: short strings only. Anything else is no one, never an error: the person's own window sends none.
 */
export function inboxLineByOf(value: unknown): InboxLineBy | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const by: InboxLineBy = {};
  for (const field of FIELDS) {
    const given = (value as Record<string, unknown>)[field];
    if (typeof given === "string" && given.length > 0 && given.length <= 200) by[field] = given;
  }
  return Object.keys(by).length > 0 ? by : undefined;
}
