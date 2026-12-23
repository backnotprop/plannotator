import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxFirstSeen, INBOX_FIRST_SEEN_KEPT } from "./inbox-first-seen";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const HOUR = 60 * 60_000;
const START = Date.parse("2026-12-20T09:00:00Z");
const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-first-seen-"));
  roots.push(dir);
  return { dir, file: join(dir, "agents-first-seen.json"), kept: createInboxFirstSeen(dir) };
};

test("with more agents listed than are kept, a second list read writes nothing and every first time stands", async () => {
  const { file, kept } = setup();
  const listed = Array.from({ length: INBOX_FIRST_SEEN_KEPT + 200 }, (_, i) => `ses-${i}`);
  listed.forEach((session, i) => kept.note(session, START + i, START + HOUR));
  await Promise.resolve();
  expect(existsSync(file)).toBe(true);
  rmSync(file);
  const again = listed.map((session) => kept.note(session, START + HOUR, START + HOUR + 1_000).first);
  await Promise.resolve();
  expect(existsSync(file)).toBe(false);
  expect(again).toEqual(listed.map((_, i) => START + i));
});

test("past the number kept, the sessions not seen for hours go first", async () => {
  const { dir, kept } = setup();
  for (let i = 0; i < INBOX_FIRST_SEEN_KEPT; i++) kept.note(`old-${i}`, START, START + i);
  for (let i = 0; i < 10; i++) kept.note(`new-${i}`, START, START + 3 * HOUR);
  await Promise.resolve();
  const read = createInboxFirstSeen(dir);
  expect(read.get("old-9")).toBeUndefined();
  expect(read.get("old-10")).toBeDefined();
  expect(read.get("new-9")).toBeDefined();
});
