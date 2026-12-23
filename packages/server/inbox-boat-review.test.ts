// Review of #5144 (boat agents, part 1): each test here fails on the reviewed commit and shows one finding in
// boat-reports/review-5144.md. Fake boat only (tests/helpers/fake-boat.ts): no network, no real ~/.plannotator.
import { afterEach, expect, test } from "bun:test";
import { fakeBoat, FAKE_BOAT_KEY } from "../../tests/helpers/fake-boat";
import { boatFleet } from "./inbox-boat-fleet";
import type { BoatFetch } from "./inbox-boat-machine";
import { startBoatProcess } from "./inbox-boat-process";
import { boatStreams } from "./inbox-boat-streams";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end();
});

const until = async (ok: () => boolean, ms = 5_000) => {
  for (const t = Date.now(); !ok(); await Bun.sleep(5)) if (Date.now() - t > ms) throw new Error("It did not happen in time.");
};
const within = <T>(p: Promise<T>, ms = 2_000) => Promise.race([p, Bun.sleep(ms).then(() => "still waiting" as const)]);

test("F1: two up() calls for one sleeping machine both come back", async () => {
  const boat = await fakeBoat();
  const fleet = boatFleet(FAKE_BOAT_KEY, boat.fetch, { wait: () => Bun.sleep(5) });
  ends.push(boat.stop, fleet.close);
  const id = await fleet.up(null, "agent");
  boat.sleep(id);
  // Two replies to one asleep agent (or a reply and a restart's pick-up) wake it at the same time.
  const both = await within(Promise.all([fleet.up(id, "agent"), fleet.up(id, "agent")]));
  expect(both).toEqual([id, id]);
});

test("F2: a machine deleted while it starts does not hold, and then delete, another agent's machine", async () => {
  const boat = await fakeBoat();
  // A minute passes with each wait, so the five-minute limit comes at once.
  let clock = 0;
  let deleteA = true;
  const f: BoatFetch = async (url, init) => {
    const res = await boat.fetch(url, init);
    if (deleteA && init.method === "POST" && url.endsWith("/sandboxes") && JSON.parse(String(init.body)).name === "a") {
      deleteA = false;
      const { sandbox } = await res.clone().json();
      // Its thread is deleted while its machine starts.
      await boat.fetch(`https://boat.dev/api/v1/sandboxes/${sandbox.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${FAKE_BOAT_KEY}`, "X-Ascii-Confirm-Delete": sandbox.id } });
    }
    return res;
  };
  const fleet = boatFleet(FAKE_BOAT_KEY, f, { now: () => clock, wait: async () => void (clock += 60_000, await Bun.sleep(1)) });
  ends.push(boat.stop, fleet.close);
  const a = fleet.up(null, "a").catch((e: Error) => e.message);
  const b = fleet.up(null, "b").catch((e: Error) => `b failed: ${e.message}`);
  await a;
  const bResult = await b;
  expect(bResult).toMatch(/^bx_/);
  expect(boat.machines.size).toBe(1);
});

test("F3: a machine whose start answers were all lost is not left on the account", async () => {
  const boat = await fakeBoat();
  const fleet = boatFleet(FAKE_BOAT_KEY, boat.fetch, { wait: () => Bun.sleep(1) });
  ends.push(boat.stop, fleet.close);
  boat.loseAnswers(4);
  const made = await fleet.up(null, "agent").then(
    () => "made",
    () => "failed",
  );
  expect(made).toBe("failed");
  // The caller has no id to delete, yet boat made it (one, thanks to the Idempotency-Key) and it is paid for.
  expect(boat.machines.size).toBe(0);
});

test("F4: a start whose answer was lost leaves no agent running unseen on the machine", async () => {
  const boat = await fakeBoat();
  const streams = boatStreams(FAKE_BOAT_KEY, { origin: boat.origin });
  const fleet = boatFleet(FAKE_BOAT_KEY, boat.fetch, { wait: () => Bun.sleep(5) });
  ends.push(boat.stop, streams.close, fleet.close);
  const machine = await fleet.up(null, "agent");
  boat.loseAnswers(1);
  const started = await startBoatProcess({ key: FAKE_BOAT_KEY, fetch: boat.fetch, streams, wait: () => Bun.sleep(5) }, machine, { argv: ["sleep", "30"] }, { stdout: () => {}, exit: () => {} }).then(
    () => "started",
    () => "failed",
  );
  expect(started).toBe("failed");
  // The caller was told it failed and will start it again: two agents on one checkout. The fake hears of an end a moment
  // after it; an agent left running would go on for 30 s.
  await until(() => [...boat.machines.get(machine)!.procs.values()].every((p) => p.exit !== null));
});

test("F5: a write its caller was told failed is not delivered later with the next one", async () => {
  const boat = await fakeBoat();
  const streams = boatStreams(FAKE_BOAT_KEY, { origin: boat.origin });
  const fleet = boatFleet(FAKE_BOAT_KEY, boat.fetch, { wait: () => Bun.sleep(5) });
  ends.push(boat.stop, streams.close, fleet.close);
  // The first write is slow and then refused for good: the same again would be too.
  let refuseNext = false;
  const f: BoatFetch = async (url, init) => {
    if (refuseNext && init.method === "POST" && String(init.body).includes("w.$2")) {
      refuseNext = false;
      await Bun.sleep(100);
      return Response.json({ code: "invalid_request", message: "invalid" }, { status: 400 });
    }
    return boat.fetch(url, init);
  };
  const machine = await fleet.up(null, "agent");
  let out = "";
  const echo = ["bash", "-c", "while IFS= read -r l; do echo \"got $l\"; done"];
  const p = await startBoatProcess({ key: FAKE_BOAT_KEY, fetch: f, streams, wait: () => Bun.sleep(5) }, machine, { argv: echo }, { stdout: (t) => void (out += t), exit: () => {} });
  refuseNext = true;
  const a = p.write("A\n").then(() => "ok", () => "refused");
  const b = p.write("B\n").then(() => "ok", () => "refused");
  expect([await a, await b]).toEqual(["refused", "refused"]);
  // The person sends B again, as Try again does.
  await p.write("B\n");
  await p.write("C\n");
  await until(() => out.includes("got C"));
  expect(out).toBe("got B\ngot C\n");
});

test("F6: a turn that ends and a reply that starts the next one at once leave the machine on the working time", async () => {
  const boat = await fakeBoat();
  // The idle PATCH is a little slower on the wire than the working one that follows it.
  const f: BoatFetch = async (url, init) => {
    if (init.method === "PATCH" && JSON.parse(String(init.body)).ttlSeconds === 600) await Bun.sleep(50);
    return boat.fetch(url, init);
  };
  const fleet = boatFleet(FAKE_BOAT_KEY, f, { wait: () => Bun.sleep(5) });
  ends.push(boat.stop, fleet.close);
  const id = await fleet.up(null, "agent");
  fleet.working(id);
  await until(() => boat.calls.some((c) => c.method === "PATCH"));
  fleet.idle(id);
  fleet.working(id);
  await Bun.sleep(150);
  // It is working, yet boat will put it to sleep in ten minutes and end its turn.
  expect(boat.machines.get(id)!.ttlSeconds).toBe(7200);
});
