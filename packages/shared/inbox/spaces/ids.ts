/**
 * Local space ids in the hosted format (docs/agent-guides/inbox-spaces.md): `prefix_` + 32 hex from a random UUID,
 * as hosted Spaces' `newId` mints them. Random, so a local id never collides with a hosted one and sync keeps it.
 */
import { randomUUID } from "node:crypto";

export type SpaceIdPrefix = "pln" | "agt" | "usr";

export function newSpaceId(prefix: SpaceIdPrefix): string {
  return `${prefix}_${randomUUID().replace(/-/g, "")}`;
}

/** A space id this store minted: `pln_` + 32 hex. Also what keeps a path segment safe. */
export const SPACE_ID_PATTERN = /^pln_[0-9a-f]{32}$/;
