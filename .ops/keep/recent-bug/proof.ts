/**
 * Fixture before/after for the Recent-activity "opening floods Recent" bug.
 * Uses the real filter (packages/inbox/listFilterRecent.rowRecentlyActed) and the real
 * acted store (packages/shared/inbox/acted). Mirrors the owner's situation:
 *   - an OLD thread (last genuine person act weeks ago) that the person only OPENED today, and
 *   - a thread genuinely WORKED today (a reply).
 * BEFORE = open stamps acted.json (old server). AFTER = open does not stamp (the fix).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxActed, laterActed } from "../../../packages/shared/inbox/acted";
import { rowRecentlyActed } from "../../../packages/inbox/listFilterRecent";

const now = Date.parse("2026-12-21T18:31:52.000Z");
const OLD = "2026-11-14T10:00:00.000Z";   // last genuine person act: weeks ago (like the owner's Nov threads)
const TODAY = "2026-12-21T15:30:00.000Z"; // opened / replied today

// Server rule (inbox.ts withActed): row.acted_at = later(personActedAt, acted.at(thread)).
const rowActedAt = (personActedAt: string | null, actedAt: string | null) => laterActed(personActedAt, actedAt);
const inRecent = (acted_at: string | null) => (acted_at ? rowRecentlyActed({ thread_id: "msg_x", acted_at }, now) : false);

function run(label: string, stampOnOpen: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "recent-proof-"));
  try {
    const acted = createInboxActed(dir, { now: () => new Date(now) });
    // OLD thread: personActedAt is weeks old; today the person only OPENS it.
    if (stampOnOpen) acted.note("msg_01ARZ3NDEKTSV4RRFFQ69G5FAV", TODAY); // old server: open stamps acted.json
    const oldRow = rowActedAt(OLD, acted.at("msg_01ARZ3NDEKTSV4RRFFQ69G5FAV"));
    // WORKED thread: a reply today (personActedAt = today); never opened-stamped.
    const workedRow = rowActedAt(TODAY, acted.at("msg_01ARZ3NDEKTSV4RRFFQ69G5FAW"));
    console.log(`\n[${label}] (open stamps acted.json = ${stampOnOpen})`);
    console.log(`  OLD thread (opened today, last real act ${OLD}):  acted_at=${oldRow}  inRecent=${inRecent(oldRow)}`);
    console.log(`  WORKED thread (replied today ${TODAY}):           acted_at=${workedRow}  inRecent=${inRecent(workedRow)}`);
    return { old: inRecent(oldRow), worked: inRecent(workedRow) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const before = run("BEFORE fix", true);
const after = run("AFTER fix", false);
console.log("\nSUMMARY");
console.log(`  BEFORE: old-opened-only in Recent? ${before.old}  (worked in Recent? ${before.worked})`);
console.log(`  AFTER:  old-opened-only in Recent? ${after.old}  (worked in Recent? ${after.worked})`);
const pass = before.old === true && after.old === false && before.worked === true && after.worked === true;
console.log(`\nRESULT: ${pass ? "PASS" : "FAIL"} - fix removes opened-only old threads from Recent while keeping worked threads.`);
if (!pass) process.exit(1);
