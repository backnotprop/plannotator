import { afterEach, expect, test } from "bun:test";
import { FAKE_BOAT_KEY, fakeBoat } from "../../tests/helpers/fake-boat";
import { boatFleet } from "./inbox-boat-fleet";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

// 2026-12-17: three agents restarted at their machine's wake, before boat had filled its home again, kept the old one;
// their Inbox calls went where the Inbox no longer read, and hung.
test("a woken machine is handed on only once boat has filled its home again", async () => {
  const boat = await fakeBoat({ hydrateMs: 400 });
  const fleet = boatFleet(FAKE_BOAT_KEY, boat.fetch, { wait: () => Bun.sleep(5) });
  stops.push(() => fleet.close(), () => boat.stop());
  const id = await fleet.up(null, "harbor");
  boat.sleepLost(id);
  expect(await fleet.up(id, "harbor")).toBe(id);
  expect(boat.calls.some((c) => c.path === `/sandboxes/${id}/resume`)).toBe(true);
  expect(boat.machines.get(id)!.hydrated).toBe(true);
});

test("one another woke whose home is still being filled is waited for too, but never for good", async () => {
  const boat = await fakeBoat();
  let clock = Date.now();
  const fleet = boatFleet(FAKE_BOAT_KEY, boat.fetch, { now: () => clock, wait: async (ms) => void ((clock += ms), await Bun.sleep(1)) });
  stops.push(() => fleet.close(), () => boat.stop());
  const id = await fleet.up(null, "harbor");
  const machine = boat.machines.get(id)!;
  machine.hydrated = false;
  const from = clock;
  expect(await fleet.up(id, "harbor")).toBe(id);
  // Never filled: it goes on after three minutes all the same, as it did before.
  expect(clock - from).toBeGreaterThanOrEqual(3 * 60_000);
  expect(clock - from).toBeLessThan(4 * 60_000);
  machine.hydrated = true;
  const again = clock;
  expect(await fleet.up(id, "harbor")).toBe(id);
  expect(clock).toBe(again);
});

// boat takes no new time for a machine that is still starting, so the one a wake gave up on came up for two hours, for nobody.
test("a machine that comes up after its wake gave up is left to sleep soon", async () => {
  const boat = await fakeBoat();
  let clock = Date.now();
  const fleet = boatFleet(FAKE_BOAT_KEY, boat.fetch, { now: () => clock, wait: async (ms) => void ((clock += ms), await Bun.sleep(1)) });
  stops.push(() => fleet.close(), () => boat.stop());
  const id = await fleet.up(null, "harbor");
  const machine = boat.machines.get(id)!;
  expect(machine.ttlSeconds).toBe(7200);
  machine.state = "provisioning";
  await expect(fleet.up(id, "harbor")).rejects.toThrow("too long to start");
  await Bun.sleep(100);
  expect(machine.ttlSeconds).toBe(7200);
  machine.state = "ready";
  for (const end = Date.now() + 5_000; machine.ttlSeconds !== 600 && Date.now() < end; ) await Bun.sleep(5);
  expect(machine.ttlSeconds).toBe(600);
});
