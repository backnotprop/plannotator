/**
 * Multiple Inboxes: a hand-off in flight (kept in memory: a T3 hand, a poll's ask) follows its thread when the person
 * moves it to another Inbox (move.ts carries it at `copied`).
 *
 * The failures this guards: after a move the reply no longer reads as handed (its Inbox's memory has no hand), so the
 * session's next poll or wake offers it again or another session takes it; and mid-move the reply listed twice for the
 * session (both copies said it) or not at all.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { handedToAnywhere } from "./inbox-bridge-stores";
import { launchStoreOf } from "./inbox-launch-stores";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const WORK = "box_01M8PV5Z31XYPWTBAVWNMJYG5C";
const AGENT = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: null };

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-move-handoffs-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  stores.of(WORK);
  const ledger = stores.first.ensureProject({ name: "ledger", root: "/work/ledger" });
  const asked = stores.first.sendMessage({ project_id: ledger.id, author: AGENT, body: "Retry a 409?" }).message;
  const reply = stores.first.sendReply(asked.id, { words: "Yes, once.", idempotency_key: "r1" }).reply;
  const second = stores.first.sendReply(asked.id, { words: "And log it.", idempotency_key: "r2" }).reply;
  return { stores, asked, reply, second };
}

test("a reply handed to a session, and one a poll asked for, are still held by it after the thread moves", () => {
  const w = world();
  const launch = launchStoreOf(w.stores);
  expect(launch.handover.hand(w.reply, "ses_a", "t3")).toBe(true);
  launch.handover.asked([w.second], "ses_a");
  w.stores.moveThread(w.asked.thread_id, WORK);
  const work = w.stores.opened(WORK)!;
  // Read where the thread is now: still handed (the T3 hand) and still being handed (the poll's hold).
  expect(launch.handover.holder(work.message(w.reply.id)!)).toMatchObject({ by: "handed", session: "ses_a" });
  expect(launch.handover.holder(work.message(w.second.id)!)).toMatchObject({ by: "handing", session: "ses_a" });
  expect(handedToAnywhere(w.stores, "ses_a")).toEqual([w.reply.id]);
  expect(launch.handover.handedTo("ses_a")).toEqual([w.reply.id]);
});

test("mid-move (a crash after the copy) the hand is said once, by each reader", () => {
  const w = world();
  const launch = launchStoreOf(w.stores);
  expect(launch.handover.hand(w.reply, "ses_a", "t3")).toBe(true);
  expect(() =>
    w.stores.moveThread(w.asked.thread_id, WORK, {
      fault: (stage) => {
        if (stage === "copied") throw new Error("crash");
      },
    }),
  ).toThrow("crash");
  expect(w.stores.first.message(w.reply.id) && w.stores.opened(WORK)!.message(w.reply.id)).toBeTruthy();
  expect(handedToAnywhere(w.stores, "ses_a")).toEqual([w.reply.id]);
  expect(launch.handover.handedTo("ses_a")).toEqual([w.reply.id]);
  expect(launch.handover.holder(w.stores.forMessage(w.reply.id).message(w.reply.id)!)).toMatchObject({ by: "handed", session: "ses_a" });
});
