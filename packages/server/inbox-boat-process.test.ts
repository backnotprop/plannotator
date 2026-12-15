import { afterEach, describe, expect, test } from "bun:test";
import { fakeBoat, FAKE_BOAT_KEY } from "../../tests/helpers/fake-boat";
import { boatFleet } from "./inbox-boat-fleet";
import { attachBoatProcess, startBoatProcess, type BoatExit, type BoatProcessRef } from "./inbox-boat-process";
import { boatStreams } from "./inbox-boat-streams";

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end();
});

const until = async (ok: () => boolean, ms = 8_000) => {
  for (const t = Date.now(); !ok(); await Bun.sleep(5)) if (Date.now() - t > ms) throw new Error("It did not happen in time.");
};

async function world(options?: Parameters<typeof fakeBoat>[0]) {
  const boat = await fakeBoat(options);
  const streams = boatStreams(FAKE_BOAT_KEY, { origin: boat.origin });
  const fleet = boatFleet(FAKE_BOAT_KEY, boat.fetch, { wait: () => Bun.sleep(5) });
  ends.push(boat.stop, streams.close, fleet.close);
  return { boat, fleet, calls: { key: FAKE_BOAT_KEY, fetch: boat.fetch, streams, wait: () => Bun.sleep(5) } };
}

const heard = () => {
  const h = { out: "", err: "", exit: null as BoatExit | null };
  return { h, on: { stdout: (t: string) => void (h.out += t), stderr: (t: string) => void (h.err += t), exit: (e: BoatExit) => void (h.exit = e) } };
};

// An agent in small: answers each line it reads, in order, until it is told to leave.
const ECHO = ["bash", "-c", 'echo "hello $WHO"; while IFS= read -r l; do [ "$l" = bye ] && { echo leaving >&2; exit 7; }; echo "got $l"; done'];

describe("a process on boat", () => {
  test("takes input and gives output as it comes, and its own exit code", async () => {
    const { fleet, calls } = await world();
    const { h, on } = heard();
    const p = await startBoatProcess(calls, await fleet.up(null, "agent"), { argv: ECHO, env: { WHO: "it's me" } }, on);
    await until(() => h.out === "hello it's me\n");
    void p.write("one\n");
    void p.write("two — ✓\n");
    await p.write("three\n");
    await until(() => h.out.endsWith("got one\ngot two — ✓\ngot three\n"));
    await p.write("bye\n");
    await until(() => h.exit !== null);
    expect(h).toMatchObject({ err: "leaving\n", exit: { code: 7, lost: false } });
    await expect(p.write("late\n")).rejects.toThrow("has ended");
  });

  test("a dropped connection, boat's own reconnect and a new Inbox each go on at the same byte", async () => {
    const { boat, fleet, calls } = await world();
    const a = heard();
    const p = await startBoatProcess(calls, await fleet.up(null, "agent"), { argv: ECHO }, a.on);
    await p.write("one\n");
    await until(() => a.h.out.includes("got one"));
    boat.drop();
    await p.write("two\n");
    await until(() => a.h.out.includes("got two"));
    boat.reconnect();
    await p.write("three\n");
    await until(() => a.h.out.includes("got three"));
    expect(a.h.out).toBe("hello \ngot one\ngot two\ngot three\n");
    const kept: BoatProcessRef = JSON.parse(JSON.stringify(p.ref));
    await p.write("four\n");
    p.detach();

    const b = heard();
    const again = attachBoatProcess(calls, kept, b.on);
    await again.write("five\n");
    await until(() => b.h.out.includes("got five"));
    expect(b.h.out).toBe("got four\ngot five\n");
  });

  test("a write whose answer was lost reaches it once", async () => {
    const { boat, fleet, calls } = await world();
    const { h, on } = heard();
    const p = await startBoatProcess(calls, await fleet.up(null, "agent"), { argv: ECHO }, on);
    boat.loseAnswers(2);
    await p.write("only once\n");
    await p.write("after\n");
    await until(() => h.out.includes("got after"));
    expect(h.out).toBe("hello \ngot only once\ngot after\n");
  });

  test("stop ends it; a machine that sleeps or is deleted under it is an end, not a wait", async () => {
    const { boat, fleet, calls } = await world();
    const machine = await fleet.up(null, "agent");
    const [a, b, c] = [heard(), heard(), heard()];
    const stopped = await startBoatProcess(calls, machine, { argv: ECHO }, a.on);
    await until(() => a.h.out !== "");
    await stopped.stop();
    await until(() => a.h.exit !== null);
    expect(a.h.exit!.lost).toBe(false);

    const slept = await startBoatProcess(calls, machine, { argv: ECHO }, b.on);
    boat.sleep(machine);
    await until(() => b.h.exit !== null);
    expect(b.h.exit!.lost).toBe(true);
    attachBoatProcess(calls, slept.ref, c.on);
    await until(() => c.h.exit !== null);
    expect(c.h.exit!.lost).toBe(true);
  });
});

describe("the machines", () => {
  test("a sleeping one wakes with its disk, a deleted one is made anew, and a lost answer never makes two", async () => {
    const { boat, fleet } = await world();
    boat.loseAnswers(1);
    const id = await fleet.up(null, "agent");
    expect(boat.machines.size).toBe(1);
    await Bun.write(`${boat.machines.get(id)!.home}/kept`, "yes");
    boat.sleep(id);
    expect(await fleet.up(id, "agent")).toBe(id);
    expect(await Bun.file(`${boat.machines.get(id)!.home}/kept`).text()).toBe("yes");
    await fleet.remove(id);
    expect(boat.machines.size).toBe(0);
    expect(await fleet.up(id, "agent")).not.toBe(id);
  });

  test("a working one is kept up, an idle one is left to boat to put to sleep", async () => {
    const { boat, fleet } = await world();
    const id = await fleet.up(null, "agent");
    const ttl = () => boat.machines.get(id)!.ttlSeconds;
    fleet.working(id);
    await until(() => ttl() === 7200);
    fleet.idle(id);
    await until(() => ttl() === 600);
  });

  test("starts past boat's limit wait as long as it asks, and all come up", async () => {
    // Time goes to the next wait that is due, so minutes pass at once.
    let clock = 0;
    const due: number[] = [];
    const wait = async (ms: number) => {
      const at = clock + ms;
      due.push(at);
      while (clock < at) {
        await Bun.sleep(1);
        if (at === Math.min(...due)) clock = at;
      }
      due.splice(due.indexOf(at), 1);
    };
    const boat = await fakeBoat({ startsAMinute: 10, clock: () => clock });
    const fleet = boatFleet(FAKE_BOAT_KEY, boat.fetch, { now: () => clock, wait });
    ends.push(boat.stop);
    const ids = await Promise.all(Array.from({ length: 35 }, (_, i) => fleet.up(null, `agent ${i}`)));
    expect(new Set(ids).size).toBe(35);
    // Refused starts are few: one wait holds them all, not one each.
    expect(boat.calls.filter((c) => c.method === "POST").length).toBeLessThan(35 + 4 * 8);
  });
});

test("1,000 at once: each is heard, over few connections, and the Inbox's own requests don't wait", async () => {
  const { boat, calls, fleet } = await world({ answer: () => "working\n" });
  const machine = await fleet.up(null, "agent");
  const all = Array.from({ length: 1_000 }, heard);
  const started = await Promise.all(all.map((a) => startBoatProcess(calls, machine, { argv: ["agent"] }, a.on)));
  await until(() => all.every((a) => a.h.out === "working\n"));
  expect(boat.openStreams()).toBe(1_000);
  expect(boat.connections()).toBeLessThanOrEqual(10);

  const other = Bun.serve({ port: 0, fetch: () => new Response("ok") });
  ends.push(() => other.stop(true));
  expect(await Promise.race([fetch(other.url).then((r) => r.text()), Bun.sleep(2_000).then(() => "held")])).toBe("ok");

  const before = boat.calls.length;
  await Bun.sleep(300);
  expect(boat.calls.length).toBe(before);
  for (const p of started) p.detach();
  await until(() => boat.openStreams() === 0);
});
