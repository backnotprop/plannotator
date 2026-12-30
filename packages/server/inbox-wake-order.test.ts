/** The order rule the Codex, Qwen, T3 and Antigravity wakes share (inbox-wake-order.ts). */
import { afterAll, expect, test } from "bun:test";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWakeWaits, nextWakeRetry, sendInOrder, WAKE_HOLD_MS, type WakeRetry } from "./inbox-wake-order";

const dir = mkdtempSync(join(tmpdir(), "wake-order-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let worlds = 0;

function world() {
  const file = join(dir, `waits-${++worlds}.json`);
  const retries = new Map<string, WakeRetry>();
  const w = { now: 0, tried: [] as string[], fails: new Set<string>(), left: [] as string[], away: false, waits: createWakeWaits(file), retries };
  /** The Inbox starts again: only what is on disk stays. */
  const restart = () => {
    retries.clear();
    w.waits = createWakeWaits(file);
  };
  const run = async () => {
    w.tried = [];
    await sendInOrder(w.left.map((id) => ({ id, thread_id: "t" }) as InboxMessage), {
      retries,
      waits: w.waits,
      owed: () => true,
      keyOf: (item) => item.id,
      now: () => w.now,
      stopped: () => false,
      send: async (item) => {
        w.tried.push(item.id);
        if (w.away || w.fails.has(item.id)) {
          retries.set(item.id, nextWakeRetry(retries.get(item.id), w.now, 30_000, 600_000, !w.away));
          return false;
        }
        retries.delete(item.id);
        w.left = w.left.filter((id) => id !== item.id);
        return true;
      },
    });
    return w.tried;
  };
  return { w, run, restart };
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

test("a good reply waits 15 minutes at most behind failing ones, however many there are and however often the Inbox restarts", async () => {
  for (const bad of [1, 5]) {
    for (const everyMs of [Infinity, 240_000]) {
      const { w, run, restart } = world();
      const failing = [...Array(bad).keys()].map((i) => `bad${i}`);
      for (const id of failing) w.fails.add(id);
      w.left = [...failing, "good"];
      let restartAt = everyMs;
      while (w.left.includes("good") && w.now < 4 * 3_600_000) {
        await run();
        if (!w.left.includes("good")) break;
        w.now = Math.max(w.now + 1, Math.min(...[...w.retries.values()].map((r) => r.at)));
        if (w.now >= restartAt) {
          restartAt = w.now + everyMs;
          restart();
        }
      }
      expect(w.left).toEqual(failing);
      expect(w.now).toBeLessThanOrEqual(WAKE_HOLD_MS + 1);
    }
  }
});

test("an hour away counts for nothing: one failed send after it keeps the order", async () => {
  const { w, run } = world();
  w.left = ["1 deploy", "2 no, stop"];
  w.away = true;
  for (; w.now < 3_600_000; w.now += 600_000) await run();
  w.away = false;
  w.fails.add("1 deploy");
  expect(await run()).toEqual(["1 deploy"]);
  w.fails.clear();
  w.now += 600_000;
  expect(await run()).toEqual(["1 deploy", "2 no, stop"]);
});

test("the clock set back a day adds nothing to the 15 minutes, with or without a restart", async () => {
  for (const restarts of [false, true]) {
    const { w, run, restart } = world();
    w.now = 48 * 3_600_000;
    w.fails.add("bad");
    w.left = ["bad", "good"];
    await run();
    const back = (w.now -= 24 * 3_600_000);
    if (restarts) restart();
    for (; w.left.includes("good") && w.now < back + 2 * WAKE_HOLD_MS; w.now += 60_000) await run();
    expect(w.left).toEqual(["bad"]);
    expect(w.now - back).toBeLessThanOrEqual(WAKE_HOLD_MS + 60_000);
  }
});
