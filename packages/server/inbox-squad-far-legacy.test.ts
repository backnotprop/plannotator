/**
 * LEGACY SWARM COMPAT (shared/inbox/squad-legacy.ts): the far joins a trial build saved as `swarm-far-joins.json`.
 * What this catches: a session that joined a squad on a linked computer under the old name losing its place, or the
 * old file being written over.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSquadFarJoins } from "./inbox-squad-far";

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const STUDIO = "ibx_01JAAAAAAAAAAAAAAAAAAAAAAA";

test("a trial build's swarm-far-joins.json is read until squad-far-joins.json is written, and never written itself", () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-squad-far-legacy-"));
  roots.push(dir);
  const old = `${JSON.stringify({ v: 1, joins: { ses_codex: { machine: STUDIO, thread: "msg_berths" } } })}\n`;
  writeFileSync(join(dir, "swarm-far-joins.json"), old);
  const joins = createSquadFarJoins(dir);
  expect(joins.get("ses_codex")).toEqual({ machine: STUDIO, thread: "msg_berths" });
  joins.set("ses_claude", { machine: STUDIO, thread: "msg_berths" });
  expect(readFileSync(join(dir, "swarm-far-joins.json"), "utf8")).toBe(old);
  expect(existsSync(join(dir, "squad-far-joins.json"))).toBe(true);
  const again = createSquadFarJoins(dir);
  expect([again.get("ses_codex"), again.get("ses_claude")]).toEqual([
    { machine: STUDIO, thread: "msg_berths" },
    { machine: STUDIO, thread: "msg_berths" },
  ]);
});
