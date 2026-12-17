/**
 * `listShared` (inbox-coordinators.ts): the watch and the linked readings read the records every few seconds; they get
 * the same copies until a change, and every change (a save, a telling) gives them fresh ones at once.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxCoordinators } from "./inbox-coordinators";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("the shared copies stay until a change, and show it at once", () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-coordinators-shared-"));
  dirs.push(dir);
  const coordinators = createInboxCoordinators(dir);
  const made = coordinators.make({ thread_id: "msg_chat", name: "Release" });
  coordinators.add(made.id, { thread_id: "msg_a", how: "adopted", from_message_id: null });

  const first = coordinators.listShared();
  expect(coordinators.listShared()).toBe(first);
  expect(first).toEqual(coordinators.list());

  coordinators.add(made.id, { thread_id: "msg_b", how: "adopted", from_message_id: null });
  const after = coordinators.listShared();
  expect(after).not.toBe(first);
  expect(after[0]!.managed.map((m) => m.thread_id)).toEqual(["msg_a", "msg_b"]);
  expect(after).toEqual(coordinators.list());

  coordinators.setName(made.id, "Docs");
  expect(coordinators.listShared()[0]!.name).toBe("Docs");
});
