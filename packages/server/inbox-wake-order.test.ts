/** The order rule the Codex, Qwen, T3 and Antigravity wakes share (inbox-wake-order.ts). */
import { expect, test } from "bun:test";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { nextWakeRetry, sendInOrder, WAKE_HOLD_MS, type WakeRetry } from "./inbox-wake-order";

function world() {
  const retries = new Map<string, WakeRetry>();
  const w = { now: 0, tried: [] as string[], fails: new Set<string>(), left: [] as string[], retries };
  const run = async () => {
    w.tried = [];
    await sendInOrder(w.left.map((id) => ({ id, thread_id: "t" }) as InboxMessage), {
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
