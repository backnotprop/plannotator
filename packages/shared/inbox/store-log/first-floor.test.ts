/**
 * Multiple Inboxes: a second Inbox's log raises the first Inbox's seq floor BEFORE it writes a line.
 *
 * The failure this guards: a crash after a line is written in a second Inbox and before the first Inbox's floor is
 * raised leaves that seq free for an older build (which opens only the first Inbox) to hand out again; the two lines
 * then share one number.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxLine } from "@plannotator/core/inbox-types";
import { flooringFirstInbox } from "./first-floor";
import type { InboxLog } from "./log";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("the first Inbox's floor already holds a line's seq when the second Inbox's log writes it", () => {
  const firstDir = mkdtempSync(join(tmpdir(), "plannotator-first-floor-"));
  roots.push(firstDir);
  const floorAt = () => JSON.parse(readFileSync(join(firstDir, "seq.json"), "utf8")).seq as number;
  const seen: number[] = [];
  // The inner log reads the floor as it writes, then dies, as a crash right after the write would.
  const dying = (): InboxLog =>
    ({
      append: () => {
        seen.push(floorAt());
        throw new Error("crashed while writing");
      },
      createProject: () => {
        seen.push(floorAt());
        throw new Error("crashed while writing");
      },
    }) as unknown as InboxLog;
  const log = flooringFirstInbox(dying, firstDir)("/unused");
  const line = { v: 1, seq: 41, at: "2026-11-30T09:00:00.000Z", kind: "message", id: "msg_x", record: {} } as unknown as InboxLine;
  expect(() => log.append(line, null)).toThrow("crashed while writing");
  expect(() => log.createProject({} as never, { ...line, seq: 42 })).toThrow("crashed while writing");
  expect(seen).toEqual([41, 42]);
  expect(floorAt()).toBe(42);
});
