/**
 * Multiple Inboxes: a thread caught mid-move (copied into the new Inbox, not yet removed from the old: a crash or a
 * failed eviction before the next start) is counted once by every merged reader, from the Inbox that holds it.
 *
 * The failures this guards: the phone badge counting the thread twice, and a waiting reply handed to its agent twice
 * (once from each store).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { pendingRepliesEverywhere } from "./inbox-launch-stores";
import { everyInboxRows } from "./inbox-window-route";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const SESSION = "ses_dedupe";
const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: SESSION, name: null };
const WORK = `box_01KWRK${"0".repeat(20)}`;

function midMove() {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-move-dedupe-"));
  roots.push(dataDir);
  const stores = openInboxStores(dataDir);
  const first = stores.first;
  const fern = first.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  const asked = first.sendMessage({ project_id: fern.id, author: agent, body: "Ship it?", subject: "Ship" }).message;
  first.sendReply(asked.id, { words: "Yes.", idempotency_key: "r1" });
  const other = first.sendMessage({ project_id: fern.id, author: agent, body: "other", subject: "Other" }).message;
  expect(() =>
    stores.moveThread(asked.id, WORK, {
      fault: (stage) => {
        if (stage === "copied") throw new Error("crash");
      },
    }),
  ).toThrow("crash");
  // Both stores have the thread now.
  expect(first.isThreadRoot(asked.id) && stores.opened(WORK)!.isThreadRoot(asked.id)).toBe(true);
  return { stores, thread: asked.id, other: other.id };
}

describe("a thread caught mid-move", () => {
  test("the badge's rows list it once", () => {
    const { stores, thread, other } = midMove();
    const ids = everyInboxRows(stores, "badge").map((row) => row.thread_id);
    expect(ids.filter((id) => id === thread)).toHaveLength(1);
    expect(ids).toContain(other);
  });

  test("its waiting reply is handed to the agent once", () => {
    const { stores, thread } = midMove();
    const pending = pendingRepliesEverywhere(stores, new Set([SESSION])).get(SESSION) ?? [];
    expect(pending.filter((item) => item.thread_id === thread)).toHaveLength(1);
  });
});
