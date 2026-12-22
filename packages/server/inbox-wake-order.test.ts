/** The order rule the Codex, Qwen, T3 and Antigravity wakes share (inbox-wake-order.ts). */
import { expect, test } from "bun:test";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { nextWakeRetry, sendInOrder, WAKE_HOLD_MS, type WakeRetry } from "./inbox-wake-order";

function world() {
  const retries = new Map<string, WakeRetry>();
  const w = { now: 0, tried: [] as string[], fails: new Set<string>(), left: [] as string[], sent: {} as Record<string, number>, retries };
  const run = async () => {
    w.tried = [];
    await sendInOrder(w.left.map((id) => ({ id, thread_id: "t", created_at: new Date(w.sent[id] ?? w.now).toISOString() }) as InboxMessage), {
      retries,
      keyOf: (item) => item.id,
      now: () => w.now,
      stopped: () => false,
      send: async (item) => {
        w.tried.push(item.id);
        if (w.fails.has(item.id)) {
          retries.set(item.id, nextWakeRetry(retries.get(item.id), w.now, 30_000, 600_000));
          return false;
        }
        retries.delete(item.id);
        w.left = w.left.filter((id) => id !== item.id);
        return true;
      },
    });
    return w.tried;
  };
  return { w, run };
}

test("a new reply tries the held ones first, once; a look with nothing new or due tries none", async () => {
  const { w, run } = world();
  w.fails.add("1");
  w.left = ["1"];
  expect(await run()).toEqual(["1"]);
  w.now = 1_000;
  w.left = ["1", "2"];
  expect(await run()).toEqual(["1"]);
  expect(await run()).toEqual([]);
  // The early try did not push the next one further out.
  w.now = 31_000;
  w.fails.clear();
  expect(await run()).toEqual(["1", "2"]);
});

test("a reply that can never go stops holding the later ones after 15 minutes, and is still tried", async () => {
  const { w, run } = world();
  w.fails.add("1");
  w.left = ["1", "2"];
  w.sent = { 1: 0, 2: 0 };
  await run();
  w.now = WAKE_HOLD_MS - 1;
  expect(await run()).toEqual(["1"]);
  w.now = WAKE_HOLD_MS + 600_000;
  expect(await run()).toEqual(["1", "2"]);
  w.left = ["1", "3"];
  w.now += 1_000;
  expect(await run()).toEqual(["1", "3"]);
  expect(w.left).toEqual(["1"]);
});

test("a good reply waits 15 minutes at most from when it was sent, however many bad ones come before it, over a restart too", async () => {
  for (const bad of [1, 5]) {
    for (const restarts of [false, true]) {
      const { w, run } = world();
      const failing = [...Array(bad).keys()].map((i) => `bad${i}`);
      for (const id of failing) w.fails.add(id);
      w.left = [...failing, "good"];
      const sentAt = 60_000;
      w.sent = Object.fromEntries(w.left.map((id) => [id, id === "good" ? sentAt : 0]));
      w.now = sentAt;
      let restarted = !restarts;
      while (w.left.includes("good") && w.now < 4 * 3_600_000) {
        await run();
        if (!w.left.includes("good")) break;
        if (!restarted && w.now > sentAt + 600_000) {
          restarted = true;
          w.retries.clear();
          continue;
        }
        w.now = Math.max(w.now + 1, Math.min(...[...w.retries.values()].map((r) => r.at)));
      }
      expect(w.left).toEqual(failing);
      expect(w.now - sentAt).toBeLessThanOrEqual(WAKE_HOLD_MS + 1);
    }
  }
});
