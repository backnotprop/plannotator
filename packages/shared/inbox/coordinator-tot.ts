/**
 * The Tot crew a coordinator's face is drawn from (docs/agent-guides/inbox-coordinator.md, "Its Tot"). Each key names
 * a picture in `packages/inbox/assets/totman/` (`packages/inbox/coordinator/totman.ts`). The order is the crew's: the
 * picker shows them in it, and the automatic choice indexes into it, so a coordinator nobody picked for keeps the Tot
 * it has had since the crew came in. Append new members at the end only.
 */
export const COORDINATOR_TOTS = [
  "classic-totman",
  "release-captain",
  "mail-carrier",
  "pr-reviewer",
  "security-guard",
  "librarian",
  "build-engineer",
  "detective",
  "artist",
  "night-owl",
  "rocket-pilot",
  "photographer",
] as const;

export type CoordinatorTot = (typeof COORDINATOR_TOTS)[number];

export const isCoordinatorTot = (value: unknown): value is CoordinatorTot => typeof value === "string" && (COORDINATOR_TOTS as readonly string[]).includes(value);

/** The automatic choice: a hash of the chat's id, so it outlives renames, agent switches and the sidebar's order. */
export function automaticTot(chat: string): CoordinatorTot {
  let hash = 0;
  for (let i = 0; i < chat.length; i++) hash = (Math.imul(hash, 31) + chat.charCodeAt(i)) >>> 0;
  return COORDINATOR_TOTS[hash % COORDINATOR_TOTS.length]!;
}

/** The Tot the person picked for it; null without a pick, or for one this version does not know (a newer linked computer's). */
export const pickedTot = (coordinator: { tot?: string | null } | null | undefined): CoordinatorTot | null =>
  isCoordinatorTot(coordinator?.tot) ? coordinator.tot : null;
