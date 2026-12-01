/**
 * LEGACY SWARM COMPAT (read only). Squad was called Swarm until 2026-12-01 (the owner: "The same feature with a new
 * name"). It never shipped, but a trial build may have saved data under the old names on the owner's computers. The
 * Inbox writes only the new names; it also reads these old ones, so a trial swarm keeps working as a squad. Nothing
 * here writes, rewrites or deletes an old file. Remove once no trial data can be left (docs/agent-guides/inbox-squad.md,
 * "Renamed from Swarm"). Pure: no I/O, safe in a browser.
 */

/** A project's old squad file (the store reads it beside `squad.jsonl`, never writes or rewrites it). */
export const LEGACY_SWARM_FILE = "swarm.jsonl";
/** The old far-joins file, read when `squad-far-joins.json` does not exist yet. */
export const LEGACY_SWARM_FAR_JOINS_FILE = "swarm-far-joins.json";
/** The old name of: the store kind, the built-in skill, `experimental.<name>`, the PLANNOTATOR_EXPERIMENTAL token. */
export const LEGACY_SWARM_NAME = "swarm";

/**
 * A parsed store line (the JSON object, before it is checked) as the new names say it: kind `swarm` is `squad`, and a
 * message's `swarm_plan` is `squad_plan`. Changes the object only, never the file it was read from.
 */
export function legacySwarmLineAsSquad(line: Record<string, unknown>): void {
  if (line.kind === LEGACY_SWARM_NAME) line.kind = "squad";
  const record = line.record as Record<string, unknown> | null | undefined;
  if (line.kind === "message" && record && typeof record === "object" && "swarm_plan" in record) {
    if (record.swarm_plan === true && record.squad_plan === undefined) record.squad_plan = true;
    delete record.swarm_plan;
  }
}

/** `inboxReveals.squad_tip`, or the old `swarm_tip` when the new one was never stamped. */
export function legacySwarmTip<T>(reveals: { squad_tip?: T; swarm_tip?: T } | null | undefined): T | undefined {
  return reveals?.squad_tip ?? reveals?.swarm_tip;
}
