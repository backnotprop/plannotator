/**
 * A launch's finished turns on disk (inbox-run-turns.ts). What regresses: the chat's work log gone after the Inbox
 * restarts, or stops mid-turn; a turn the agent never finished lost; a deleted launch's folder made again by a late turn; the folder
 * growing without end.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRunSteps } from "./inbox-run-steps";
import { createRunTurns, RUN_TURNS_KEPT } from "./inbox-run-turns";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function world() {
  const root = mkdtempSync(join(tmpdir(), "plannotator-run-turns-"));
  roots.push(root);
  const launchDir = (id: string) => join(root, "launch", id);
  let clock = 1_000_000;
  const now = () => (clock += 1000);
  const open = () => {
    const turns = createRunTurns({ launchDir });
    return { turns, steps: createRunSteps({ now, frameMs: 0, kept: turns }) };
  };
  return { launchDir, open };
}

test("a finished turn outlives the Inbox, first steps and detail too; one left unfinished is kept when the next begins", () => {
  const { launchDir, open } = world();
  const id = "lch_01JRTURNS0001ABCDEFGHJKMNP";
  mkdirSync(launchDir(id), { recursive: true });
  const before = open();
  before.steps.turnStart(id);
  for (let i = 1; i <= 60; i++) before.steps.begin(id, { label: `Read f${i}.ts` });
  before.steps.begin(id, { key: "c", label: "Ran bun test", command: "bun test", output: "1\n".repeat(3000) });
  before.steps.finish(id, "c");
  before.steps.turnEnd(id);
  before.steps.turnStart(id);
  before.steps.begin(id, { label: "Edited a.ts" });
  // Stopped mid-turn: its end never comes, the next turn begins.
  before.steps.turnStart(id);

  const after = open().turns;
  const list = after.list(id);
  expect(list.map((t) => t.count)).toEqual([61, 1]);
  const first = after.read(id, list[0]!.turn_at, true)!;
  expect(first.steps[0]!.label).toBe("Read f1.ts");
  expect(first.steps.at(-1)!.output!.endsWith("1\n")).toBe(true);
  expect(after.read(id, list[0]!.turn_at, false)!.steps.at(-1)!.output).toBeUndefined();
  expect(after.newest(id, false)!.steps.map((s) => s.label)).toEqual(["Edited a.ts"]);
});

test("the Inbox stopping mid-turn keeps that turn's steps", () => {
  const { launchDir, open } = world();
  const id = "lch_01JRTURNS0003ABCDEFGHJKMNP";
  mkdirSync(launchDir(id), { recursive: true });
  const before = open();
  before.steps.turnStart(id);
  before.steps.begin(id, { label: "Read a.ts" });
  before.steps.begin(id, { label: "Edited a.ts" });
  before.steps.saveLive();
  expect(open().turns.newest(id, false)!.steps.map((s) => s.label)).toEqual(["Read a.ts", "Edited a.ts"]);
});

test("a deleted launch keeps nothing, and a launch keeps only its newest turns", () => {
  const { launchDir, open } = world();
  const gone = "lch_01JRTURNS0002ABCDEFGHJKMNP";
  const { steps } = open();
  steps.turnStart(gone);
  steps.begin(gone, { label: "Read a.ts" });
  steps.turnEnd(gone);
  expect(existsSync(launchDir(gone))).toBe(false);

  const id = "lch_01JRTURNS0003ABCDEFGHJKMNP";
  mkdirSync(launchDir(id), { recursive: true });
  for (let i = 0; i < RUN_TURNS_KEPT + 3; i++) {
    steps.turnStart(id);
    steps.begin(id, { label: `Turn ${i}` });
    steps.turnEnd(id);
  }
  expect(readdirSync(join(launchDir(id), "turns"))).toHaveLength(RUN_TURNS_KEPT);
  expect(open().turns.list(id)[0]!.count).toBe(1);
  expect(open().turns.read(id, open().turns.list(id)[0]!.turn_at, false)!.steps[0]!.label).toBe("Turn 3");
});
