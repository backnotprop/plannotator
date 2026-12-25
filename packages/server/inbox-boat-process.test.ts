import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeBoat, FAKE_BOAT_KEY } from "../../tests/helpers/fake-boat";
import { boatFleet } from "./inbox-boat-fleet";
import type { BoatFetch } from "./inbox-boat-machine";
import { attachBoatProcess, BOAT_CHANNEL_MARK, boatChannels, endBoatProcesses, startBoatProcess, type BoatExit, type BoatProcessRef } from "./inbox-boat-process";
import { boatStreams } from "./inbox-boat-streams";

// Real git and real processes, many of them, on a busy runner.
setDefaultTimeout(30_000);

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

  test("the end of its input comes after all that was written, however soon after", async () => {
    const { fleet, calls } = await world();
    const machine = await fleet.up(null, "agent");
    const COUNT = ["bash", "-c", 'n=0; while IFS= read -r l; do n=$((n+1)); done; echo "$n $l"'];
    await Promise.all(Array.from({ length: 12 }, async () => {
      const { h, on } = heard();
      const p = await startBoatProcess(calls, machine, { argv: COUNT }, on);
      await p.write("one\n");
      void p.write(`${"x".repeat(50_000)}\nlast\n`);
      await p.end();
      await until(() => h.exit !== null);
      expect(h.out).toBe("3 \n");
    }));
  }, 20_000);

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

  test("what is written before it has begun waits for it", async () => {
    const { fleet, calls } = await world({ beginsAfterS: 0.4 });
    const { h, on } = heard();
    const p = await startBoatProcess(calls, await fleet.up(null, "agent"), { argv: ECHO }, on);
    await p.write("at once\n");
    await until(() => h.out === "hello \ngot at once\n");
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
    boat.sleepLost(machine);
    await until(() => b.h.exit !== null);
    expect(b.h.exit!.lost).toBe(true);
    attachBoatProcess(calls, slept.ref, c.on);
    await until(() => c.h.exit !== null);
    expect(c.h.exit!.lost).toBe(true);
  });

  test("one that is paused for a while has not ended", async () => {
    const { fleet, calls } = await world();
    const { h, on } = heard();
    const p = await startBoatProcess(calls, await fleet.up(null, "agent"), { argv: ["bash", "-c", 'echo $$; while IFS= read -r l; do [ "$l" = bye ] && exit 7; echo "got $l"; done'] }, on);
    await until(() => h.out !== "");
    const pid = Number(h.out);
    process.kill(pid, "SIGSTOP"); // inbox-guard: own child (the agent in small)
    await Bun.sleep(500);
    expect(h.exit).toBeNull();
    process.kill(pid, "SIGCONT"); // inbox-guard: own child (the agent in small)
    await p.write("one\n");
    await until(() => h.out.endsWith("got one\n"));
    await p.write("bye\n");
    await until(() => h.exit !== null);
    expect(h.exit).toMatchObject({ code: 7, lost: false });
  });
});

describe("the extra channel on its stderr", () => {
  // The agent writes half a line of its own stderr, a helper it started writes two channel lines (one longer than a
  // stream's piece is likely to be) to the process's FIFO, then the agent finishes its line.
  const AGENT = [
    "bash",
    "-c",
    [
      'printf "half " >&2',
      'until [ -f "$HOME"/.plannotator/proc/*/pid ]; do sleep 0.05; done; f=$(echo "$HOME"/.plannotator/proc/*/chan)',
      `sh -c 'printf "\\036PLNB one\\n" > "$1"; printf "\\036PLNB %s\\n" "$2" > "$1"' _ "$f" "$(head -c 3000 /dev/zero | tr '\\0' x)"`,
      'echo "whole" >&2',
    ].join("; "),
  ];

  test("its lines come whole and apart from the agent's stderr, which reads as it wrote it", async () => {
    const { fleet, calls } = await world();
    const { h, on } = heard();
    const lines: string[] = [];
    const machine = await fleet.up(null, "agent");
    await startBoatProcess(calls, machine, { argv: AGENT }, { ...on, channel: (line) => void lines.push(line) });
    await until(() => h.exit !== null);
    expect(h.out).toBe("");
    expect(h.err).toBe("half whole\n");
    expect(lines).toEqual(["one", "x".repeat(3000)]);
  });

  test("a mark or a line cut between two pieces of the stream waits for the rest", async () => {
    const { boat, fleet, calls } = await world();
    const machine = await fleet.up(null, "agent");
    const lines: string[] = [];
    let err = "";
    // boat's own pieces are whatever it read: a raw process that writes byte by byte cuts everywhere.
    const argv = ["bash", "-c", 'until [ -f "$HOME"/.plannotator/proc/*/pid ]; do sleep 0.05; done; f=$(echo "$HOME"/.plannotator/proc/*/chan); for c in a "\\036" P L N B " " c u t "\\n" b; do printf "$c" > "$f"; sleep 0.02; done'];
    const done = { exit: false };
    await startBoatProcess(calls, machine, { argv }, { stdout: () => {}, stderr: (t) => void (err += t), channel: (line) => void lines.push(line), exit: () => void (done.exit = true) });
    await until(() => done.exit);
    expect(lines).toEqual(["cut"]);
    expect(err).toBe("ab");
    expect(boat.openStreams()).toBe(0);
  });

  test("a machine's lines go to the one listening for it, by boat account and machine", () => {
    const fetchA: BoatFetch = async () => new Response();
    const fetchB: BoatFetch = async () => new Response();
    const heardA: string[] = [];
    const off = boatChannels.listen(fetchA, "bx_1", (line) => void heardA.push(line));
    boatChannels.heard(fetchA, "bx_1", "mine");
    boatChannels.heard(fetchB, "bx_1", "another account's");
    boatChannels.heard(fetchA, "bx_2", "another machine's");
    off();
    boatChannels.heard(fetchA, "bx_1", "after it stopped listening");
    expect(heardA).toEqual(["mine"]);
    expect(BOAT_CHANNEL_MARK.startsWith("\u001e")).toBe(true);
  });
});

describe("nothing runs that the Inbox doesn't know of", () => {
  const running = (boat: Awaited<ReturnType<typeof fakeBoat>>, id: string) => [...boat.machines.get(id)!.procs.values()].filter((p) => p.exit === null).length;
  const journal = () => {
    const dir = mkdtempSync(join(tmpdir(), "boat-journal-"));
    ends.push(() => rmSync(dir, { recursive: true, force: true }));
    return join(dir, "boat.json");
  };
  const quick = { wait: () => Bun.sleep(2) };

  test("an Inbox killed before it heard of its new machine: the next one deletes it, and no other", async () => {
    const boat = await fakeBoat();
    ends.push(boat.stop);
    const file = journal();
    // The create reaches boat; its answer never comes back to this Inbox.
    const dying: BoatFetch = async (url, init) => {
      const res = await boat.fetch(url, init);
      return init.method === "POST" ? new Promise(() => {}) : res;
    };
    const kept = boatFleet(FAKE_BOAT_KEY, boat.fetch, { ...quick, journal: file });
    const mine = await kept.up(null, "kept");
    kept.close();
    const killed = boatFleet(FAKE_BOAT_KEY, dying, { ...quick, journal: file });
    void killed.up(null, "agent");
    await until(() => boat.machines.size === 2);
    killed.close();
    ends.push(boatFleet(FAKE_BOAT_KEY, boat.fetch, { ...quick, journal: file }).close);
    await until(() => boat.machines.size === 1);
    expect([...boat.machines.keys()]).toEqual([mine]);
  });

  test("deleted while boat can't be reached: gone once it can, also after a restart", async () => {
    const boat = await fakeBoat();
    ends.push(boat.stop);
    const file = journal();
    let down = false;
    const f: BoatFetch = (url, init) => (down ? Promise.reject(new Error("offline")) : boat.fetch(url, init));
    const fleet = boatFleet(FAKE_BOAT_KEY, f, { ...quick, journal: file });
    const [a, b] = [await fleet.up(null, "a"), await fleet.up(null, "b")];
    down = true;
    await fleet.remove(a);
    expect(boat.machines.size).toBe(2);
    down = false;
    await until(() => !boat.machines.has(a));
    down = true;
    await fleet.remove(b);
    fleet.close();
    down = false;
    ends.push(boatFleet(FAKE_BOAT_KEY, f, { ...quick, journal: file }).close);
    await until(() => boat.machines.size === 0);
  });

  test("boat still makes it when the create is sent again: waited for, not given up on", async () => {
    const boat = await fakeBoat();
    let first = true;
    const f: BoatFetch = async (url, init) => {
      if (init.method !== "POST" || !url.endsWith("/sandboxes")) return boat.fetch(url, init);
      if (first) return (first = false), void (await boat.fetch(url, init)), Promise.reject(new Error("connection lost"));
      if (boat.calls.filter((c) => c.path === "/sandboxes").length === 1) {
        boat.calls.push({ method: "POST", path: "/sandboxes", body: null });
        return Response.json({ code: "idempotency_in_progress", message: "in progress" }, { status: 409 });
      }
      return boat.fetch(url, init);
    };
    const fleet = boatFleet(FAKE_BOAT_KEY, f, quick);
    ends.push(boat.stop, fleet.close);
    expect(boat.machines.has(await fleet.up(null, "agent"))).toBe(true);
    expect(boat.machines.size).toBe(1);
  });

  test("a start that reaches the machine only after it was called off never begins", async () => {
    const { boat, fleet, calls } = await world();
    const machine = await fleet.up(null, "agent");
    let late!: () => Promise<Response>;
    const f: BoatFetch = (url, init) => {
      if (!JSON.parse(String(init.body)).detached) return boat.fetch(url, init);
      late = () => boat.fetch(url, init);
      return Promise.reject(new Error("connection lost"));
    };
    await expect(startBoatProcess({ ...calls, fetch: f }, machine, { argv: ["sleep", "30"] }, heard().on)).rejects.toThrow("connection lost");
    await late();
    await until(() => running(boat, machine) === 0);
  });

  test("before another agent starts there, what is left goes, with what it started and though it won't listen", async () => {
    const { boat, fleet, calls } = await world();
    const machine = await fleet.up(null, "agent");
    const { h, on } = heard();
    const p = await startBoatProcess(calls, machine, { argv: ["bash", "-c", "trap '' TERM; sleep 300 & echo $!; wait; wait; sleep 300"] }, on);
    await until(() => h.out !== "");
    p.detach();
    await endBoatProcesses(calls, machine);
    await until(() => running(boat, machine) === 0);
    expect(() => process.kill(Number(h.out), 0)).toThrow();
  }, 20_000);

  test("before another agent starts there, what a last write still puts down does not stop the clearing", async () => {
    const { boat, fleet, calls } = await world();
    const machine = await fleet.up(null, "agent");
    const p = await startBoatProcess(calls, machine, { argv: ["bash", "-c", "exit 127"] }, heard().on);
    await Bun.sleep(300);
    const dir = join(boat.machines.get(machine)!.home, ".plannotator/proc", p.ref.name);
    expect(existsSync(dir)).toBe(true);
    // Writes that land all through the clearing, as one sent just before the agent ended does.
    const late = Bun.spawn(["bash", "-c", `cd '${dir}' && end=$((SECONDS+2)); n=0; while [ $SECONDS -lt $end ]; do n=$((n+1)); mkdir -p '${dir}' && : > "${dir}/t.$n"; done`], { stderr: "ignore" });
    await Bun.sleep(100);
    await endBoatProcesses(calls, machine);
    await late.exited;
  }, 20_000);

  test("while the line is down a write waits, then goes in once, and what was written behind it after it", async () => {
    const { boat, fleet, calls } = await world();
    const { h, on } = heard();
    const held: (() => Promise<Response>)[] = [];
    let down = false;
    const f: BoatFetch = (url, init) => {
      if (!down || init.method !== "POST") return boat.fetch(url, init);
      held.push(() => boat.fetch(url, init));
      return Promise.reject(new Error("connection lost"));
    };
    const p = await startBoatProcess({ ...calls, fetch: f }, await fleet.up(null, "agent"), { argv: ECHO }, on);
    down = true;
    const first = p.write("first\n");
    // Far more tries than there are waits.
    await until(() => held.length > 12);
    const next = p.write("next\n");
    down = false;
    await Promise.all([first, next]);
    // The sends whose answers were lost land after all.
    for (const send of held) await send();
    await p.write("last\n");
    await until(() => h.out.includes("got last"));
    expect(h.out).toBe("hello \ngot first\ngot next\ngot last\n");
  });

  test("a write or a stop refused by a machine that sleeps, with nobody to wake it: the process is over at once, though its output has not ended", async () => {
    for (const act of ["write", "stop"] as const) {
      const { boat, fleet, calls } = await world();
      const { h, on } = heard();
      const machine = await fleet.up(null, "agent");
      const p = await startBoatProcess(calls, machine, { argv: ECHO }, on);
      await until(() => h.out !== "");
      boat.sleep(machine);
      if (act === "write") await expect(p.write("lost\n")).rejects.toThrow("has ended");
      else await p.stop();
      expect(h.exit).toEqual({ code: null, signal: null, lost: true });
      expect(boat.openStreams()).toBeLessThanOrEqual(1);
    }
  });

  test("a stop at any moment of the start ends it", async () => {
    const { boat, fleet, calls } = await world();
    const machine = await fleet.up(null, "agent");
    const proc = join(boat.machines.get(machine)!.home, ".plannotator/proc");
    for (let round = 0; round < 12; round++) {
      await Promise.all(Array.from({ length: 6 }, async () => {
        const { h, on } = heard();
        const p = await startBoatProcess(calls, machine, { argv: ["sleep", "60"] }, on);
        await until(() => existsSync(join(proc, p.ref.name, "chan")));
        await Bun.sleep(Math.random() * 30);
        await p.stop();
        await until(() => h.exit !== null, 3_000);
      }));
    }
    expect(running(boat, machine)).toBe(0);
  }, 60_000);

  // /proc shows the file the reader holds; a Mac has only its name.
  const linux = test.skipIf(process.platform !== "linux");
  const echoAt = async (path?: string, beginsAfterS?: number) => {
    const { boat, fleet, calls } = await world({ path, beginsAfterS });
    const machine = await fleet.up(null, "agent");
    const { h, on } = heard();
    const p = await startBoatProcess(calls, machine, { argv: ECHO }, on);
    await p.write("one\n");
    await until(() => h.out.includes("got one"));
    return { boat, machine, h, p, dir: join(boat.machines.get(machine)!.home, ".plannotator/proc", p.ref.name) };
  };

  for (const [what, spoil] of [
    ["is gone", (dir: string) => rmSync(join(dir, "in"))],
    ["is another file now", (dir: string) => (rmSync(join(dir, "in")), writeFileSync(join(dir, "in"), ""))],
    ["and `reader` are gone", (dir: string) => (rmSync(join(dir, "in")), rmSync(join(dir, "reader")))],
  ] as const)
    linux(`its input file ${what}: the same agent hears each write once, and its end`, async () => {
      const { h, p, dir } = await echoAt();
      spoil(dir);
      await p.write("two\n");
      await p.write("three\n");
      await until(() => h.out.includes("got three"));
      await p.end();
      await until(() => h.exit !== null);
      expect(h.out).toBe("hello \ngot one\ngot two\ngot three\n");
      expect(h.exit).toEqual({ code: 0, signal: null, lost: false });
    });

  linux("its input file goes in the middle of a write: the agent hears that write, once", async () => {
    const bin = mkdtempSync(join(tmpdir(), "boat-cat-"));
    ends.push(() => rmSync(bin, { recursive: true, force: true }));
    // The write reads its text with a bare `cat` in the process's folder: the file goes just before.
    writeFileSync(join(bin, "cat"), `#!/bin/sh\n[ $# = 0 ] && [ -e spoil ] && rm -f in spoil\nexec ${Bun.which("cat")} "$@"\n`);
    chmodSync(join(bin, "cat"), 0o755);
    const { h, p, dir } = await echoAt(`${bin}:${process.env.PATH}`);
    writeFileSync(join(dir, "spoil"), "");
    await p.write("two\n");
    expect(existsSync(join(dir, "spoil"))).toBe(false);
    await p.write("three\n");
    await until(() => h.out.includes("got three"));
    expect(h.out).toBe("hello \ngot one\ngot two\ngot three\n");
  });

  for (const [startS, tailS] of [[1.5, 0.3], [0, 2]] as const)
    linux(`a start ${startS} s late and its reader ${tailS} s after it: the first write waits, and goes in once`, async () => {
      const bin = mkdtempSync(join(tmpdir(), "boat-tail-"));
      ends.push(() => rmSync(bin, { recursive: true, force: true }));
      writeFileSync(join(bin, "tail"), `#!/bin/sh\nsleep ${tailS}\nexec ${Bun.which("tail")} "$@"\n`);
      chmodSync(join(bin, "tail"), 0o755);
      const { h } = await echoAt(`${bin}:${process.env.PATH}`, startS);
      expect(h.out).toBe("hello \ngot one\n");
      expect(h.exit).toBeNull();
    });

  linux("nobody reads its input any more and it goes on: a write is refused, and it is ended and lost", async () => {
    const { boat, fleet, calls } = await world();
    const machine = await fleet.up(null, "agent");
    const { h, on } = heard();
    const p = await startBoatProcess(calls, machine, { argv: ["bash", "-c", "cat; echo deaf; sleep 60"] }, on);
    await p.write("one\n");
    await until(() => h.out === "one\n");
    process.kill(Number(readFileSync(join(boat.machines.get(machine)!.home, ".plannotator/proc", p.ref.name, "reader"), "utf8")), "SIGKILL"); // inbox-guard: own child
    await until(() => h.out === "one\ndeaf\n");
    await expect(p.write("two\n")).rejects.toThrow("has ended");
    expect(h.exit).toEqual({ code: null, signal: null, lost: true });
    await until(() => running(boat, machine) === 0);
  });

  test.skipIf(process.platform === "linux")("an agent whose input file is gone is ended and lost, at once; a write it took before that is not refused", async () => {
    const { boat, fleet, calls } = await world();
    const machine = await fleet.up(null, "agent");
    const proc = join(boat.machines.get(machine)!.home, ".plannotator/proc");
    const { h, on } = heard();
    let gone = false;
    // The answer to the first write is lost, and its input with it, before it is sent again.
    const f: BoatFetch = async (url, init) => {
      const res = await boat.fetch(url, init);
      if (gone || init.method !== "POST" || !JSON.parse(String(init.body)).stdin) return res;
      gone = true;
      await until(() => h.out.includes("got one"));
      rmSync(join(proc, p.ref.name, "in"));
      throw new Error("connection lost");
    };
    const p = await startBoatProcess({ ...calls, fetch: f }, machine, { argv: ECHO }, on);
    await until(() => h.out !== "");
    await p.write("one\n");
    expect(h.exit).toBeNull();
    const from = Date.now();
    await expect(p.write("two\n")).rejects.toThrow("has ended");
    expect(Date.now() - from).toBeLessThan(5_000);
    expect(h.exit).toEqual({ code: null, signal: null, lost: true });
    expect(h.out).toBe("hello \ngot one\n");
    await until(() => running(boat, machine) === 0);
  });

  test("a stop is asked for until boat has it", async () => {
    const { boat, fleet, calls } = await world();
    const { h, on } = heard();
    let no = 3;
    const f: BoatFetch = (url, init) => (init.method === "DELETE" && no-- > 0 ? Promise.reject(new Error("connection lost")) : boat.fetch(url, init));
    const p = await startBoatProcess({ ...calls, fetch: f }, await fleet.up(null, "agent"), { argv: ECHO }, on);
    await until(() => h.out !== "");
    await p.stop();
    await until(() => h.exit !== null);
  });
});

describe("what an earlier start left never blocks the next, and never costs another process its life", () => {
  const alive = (pid: number) => {
    try {
      return process.kill(pid, 0); // inbox-guard: own child
    } catch {
      return false;
    }
  };
  /** Not the Inbox's, with a group of its own, as anything may be that got a number again. */
  const stranger = () => {
    const other = Bun.spawn(["sleep", "60"], { detached: true, stdio: ["ignore", "ignore", "ignore"] });
    ends.push(() => other.kill("SIGKILL"));
    return other;
  };
  const machineWith = async (options?: Parameters<typeof world>[0]) => {
    const w = await world(options);
    const machine = await w.fleet.up(null, "agent");
    const proc = join(w.boat.machines.get(machine)!.home, ".plannotator/proc");
    const running = () => [...w.boat.machines.get(machine)!.procs.values()].filter((p) => p.exit === null).length;
    const folder = (name: string, files: Record<string, string>) => {
      mkdirSync(join(proc, name), { recursive: true });
      for (const [file, text] of Object.entries(files)) writeFileSync(join(proc, name, file), text);
      return join(proc, name);
    };
    return { ...w, machine, proc, running, folder };
  };

  test("a folder that lost its pid, and one that lost its chan too, with a reader's number that is someone else's now", async () => {
    const { calls, machine, proc, folder } = await machineWith();
    const other = stranger();
    const files = { in: "one\n", reader: `${other.pid}\n`, "w.1": "", "w.2": "", "w.3": "" };
    const first = folder("00000000000000a1", files);
    Bun.spawnSync(["mkfifo", join(first, "chan")]);
    folder("00000000000000a2", files);
    await endBoatProcesses(calls, machine);
    expect(readdirSync(proc)).toEqual([]);
    expect(other.exitCode ?? other.signalCode).toBeNull();
  });

  test("a start called off before it came: the next one goes on, and it still never begins", async () => {
    const { boat, calls, machine, running } = await machineWith();
    let late!: () => Promise<Response>;
    const f: BoatFetch = (url, init) => {
      if (!JSON.parse(String(init.body)).detached) return boat.fetch(url, init);
      late = () => boat.fetch(url, init);
      return Promise.reject(new Error("connection lost"));
    };
    await expect(startBoatProcess({ ...calls, fetch: f }, machine, { argv: ["sleep", "30"] }, heard().on)).rejects.toThrow("connection lost");
    await endBoatProcesses(calls, machine);
    await endBoatProcesses(calls, machine);
    await late();
    await until(() => running() === 0, 3_000);
  });

  test("a start whose working folder isn't there", async () => {
    const { calls, machine, proc } = await machineWith();
    const { h, on } = heard();
    await startBoatProcess(calls, machine, { argv: ECHO, cwd: "/no/such/folder" }, on);
    await until(() => h.exit !== null);
    expect(readdirSync(proc)).toHaveLength(1);
    await endBoatProcesses(calls, machine);
    expect(readdirSync(proc)).toEqual([]);
  });

  test("a recorded number that belongs to another process now: from the released version, before a restart, and in the same one", async () => {
    const { calls, machine, proc, folder } = await machineWith();
    const { h, on } = heard();
    const p = await startBoatProcess(calls, machine, { argv: ["true"] }, on);
    await until(() => h.exit !== null);
    const born = join(proc, p.ref.name, "born");
    const [boot, ...starts] = (existsSync(born) ? readFileSync(born, "utf8") : "").split("\n");
    const others = [stranger(), stranger(), stranger()];
    const pid = (i: number) => `${others[i]!.pid} ${others[i]!.pid}\n`;
    folder("00000000000000b1", { in: "", pid: pid(0) });
    folder("00000000000000b2", { in: "", pid: pid(1), born: `another start of the machine\n${starts.join("\n")}` });
    folder("00000000000000b4", { in: "", pid: `${others[2]!.pid} x\n`, born: `${boot}\n${starts.join("\n")}` });
    folder("00000000000000b3", { in: "", pid: pid(2), born: `${boot}\n1\n1\n` });
    await endBoatProcesses(calls, machine);
    expect(others.map((o) => o.exitCode ?? o.signalCode)).toEqual([null, null, null]);
  });

  test("a start still beginning, with no pid yet, ends", async () => {
    const bin = mkdtempSync(join(tmpdir(), "boat-bin-"));
    ends.push(() => rmSync(bin, { recursive: true, force: true }));
    writeFileSync(join(bin, "mkfifo"), "#!/bin/sh\nexec sleep 20\n");
    chmodSync(join(bin, "mkfifo"), 0o755);
    const { calls, machine, proc, running } = await machineWith({ path: `${bin}:${process.env.PATH}` });
    const { h, on } = heard();
    await startBoatProcess(calls, machine, { argv: ECHO }, on);
    await until(() => existsSync(proc) && readdirSync(proc).some((name) => existsSync(join(proc, name, "in"))));
    await Bun.sleep(200);
    await endBoatProcesses(calls, machine);
    expect(readdirSync(proc)).toEqual([]);
    await until(() => running() === 0);
    expect(h.out).toBe("");
  });

  test("an agent at work ends whichever of its files are gone, also when its runner is, and a folder before it holds nothing up", async () => {
    // Only Linux says who has its chan open, so only there is one found that outlives its runner.
    const linux = process.platform === "linux";
    // `then`: a machine's sleep that changed when its processes seem to have started, and a `pid` cut short.
    const then: Record<string, (text: string) => string> = { born: (text) => text.replace(/\n.*\n.*\n$/, "\n1\n1\n"), pid: (text) => text.slice(0, -3) };
    for (const gone of [["pid"], ["born"], ["pid", "born", "chan", "reader", "go", "in"], ["born then"], ["pid then"]]) {
      for (const orphan of [false, true]) {
        if (orphan && !linux) continue;
        const { calls, machine, proc, running, folder } = await machineWith();
        const { h, on } = heard();
        const p = await startBoatProcess(calls, machine, { argv: ["bash", "-c", `${linux ? "trap '' TERM; " : ""}echo $$; for _ in $(seq 300); do sleep 1; done`] }, on);
        const dir = join(proc, p.ref.name);
        await until(() => h.out !== "" && existsSync(join(dir, "pid")));
        const runner = Number(readFileSync(join(dir, "pid"), "utf8").trim().split(" ")[1]);
        for (const [file, cut] of gone.map((g) => g.split(" ") as [string, string?])) {
          if (cut) writeFileSync(join(dir, file), then[file]!(readFileSync(join(dir, file), "utf8")));
          else rmSync(join(dir, file), { recursive: true });
        }
        if (orphan) process.kill(runner, "SIGKILL"); // inbox-guard: own child (the fake machine's runner)
        folder("0000000000000000", { in: "" });
        await endBoatProcesses(calls, machine);
        expect(alive(Number(h.out))).toBe(false);
        await until(() => running() === 0);
      }
    }
  }, 60_000);

  test("one that can't be ended keeps the next from starting, but not the others from being ended", async () => {
    const { boat, calls, machine, proc } = await machineWith();
    const agents = await Promise.all([0, 1].map(async () => {
      const { h, on } = heard();
      const p = await startBoatProcess(calls, machine, { argv: ["bash", "-c", "echo $$; for _ in $(seq 300); do sleep 1; done"] }, on);
      await until(() => h.out !== "" && existsSync(join(proc, p.ref.name, "pid")));
      return { name: p.ref.name, pid: Number(h.out), runner: Number(readFileSync(join(proc, p.ref.name, "pid"), "utf8").split(" ")[1]) };
    }));
    const [stays, goes] = agents.sort((a, b) => (a.name < b.name ? -1 : 1)) as [(typeof agents)[0], (typeof agents)[0]];
    const env = join(boat.machines.get(machine)!.home, "env.sh");
    writeFileSync(env, `kill() { case "$*" in "-0 "*) ;; *" ${stays.runner}"|*" -${stays.pid}") return 1;; esac; builtin kill "$@"; }\n`);
    const f: BoatFetch = (url, init) => boat.fetch(url, { ...init, body: JSON.stringify({ ...JSON.parse(String(init.body)), env: { BASH_ENV: env } }) });
    const said: string[] = [];
    await expect(endBoatProcesses({ ...calls, fetch: f }, machine, (line) => said.push(line))).rejects.toThrow("could not be ended");
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(`(pid ${stays.runner}`);
    expect(said[0]).not.toContain("sleep 1");
    expect([alive(stays.pid), alive(goes.pid)]).toEqual([true, false]);
    expect(readdirSync(proc)).toEqual([stays.name]);
    await endBoatProcesses(calls, machine);
    expect(alive(stays.pid)).toBe(false);
  }, 40_000);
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

  test("work that goes on gets its two hours again, whatever its machine was set to meanwhile", async () => {
    const { boat, fleet } = await world();
    const id = await fleet.up(null, "agent");
    const ttl = () => boat.machines.get(id)!.ttlSeconds;
    fleet.working(id);
    await until(() => ttl() === 7200);
    // A time boat lost, or one set elsewhere: the next turn of the same work sets it again.
    boat.machines.get(id)!.ttlSeconds = 600;
    fleet.working(id);
    await until(() => ttl() === 7200);
  });

  test("a time in which boat takes no start at all does not leave the rest to go one by one", async () => {
    const boat = await fakeBoat();
    const began = Date.now();
    let [flying, most] = [0, 0];
    const f: BoatFetch = async (url, init) => {
      if (init.method !== "POST" || !url.endsWith("/sandboxes")) return boat.fetch(url, init);
      if (Date.now() - began < 100) return Response.json({ code: "rate_limited" }, { status: 429, headers: { "Retry-After": "0.12" } });
      most = Math.max(most, ++flying);
      await Bun.sleep(20);
      flying--;
      return boat.fetch(url, init);
    };
    const fleet = boatFleet(FAKE_BOAT_KEY, f, { wait: (ms) => Bun.sleep(Math.min(ms, 120)) });
    ends.push(boat.stop, fleet.close);
    await Promise.all(Array.from({ length: 100 }, () => fleet.up(null, "agent")));
    expect(boat.machines.size).toBe(100);
    expect(most).toBeGreaterThan(16);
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

test("at work, its machine asleep and every wake failing: woken again and again, then over as lost, never heard as working for good", async () => {
  const { boat, fleet, calls } = await world();
  const { h, on } = heard();
  const machine = await fleet.up(null, "agent");
  let wakes = 0;
  const wake = async () => {
    wakes++;
    throw new Error("boat: no answer");
  };
  await startBoatProcess({ ...calls, wake }, machine, { argv: ECHO }, { ...on, idle: () => false });
  await until(() => h.out === "hello \n");
  boat.sleep(machine, 0);
  await until(() => boat.machines.get(machine)!.state === "archived");
  boat.drop();
  await until(() => h.exit !== null);
  expect(h.exit!.lost).toBe(true);
  expect(wakes).toBeGreaterThan(1);
});

test("asleep and idle, its output is not listened to for nothing; what is asked of it is heard again, nothing missed or twice", async () => {
  const { boat, fleet, calls } = await world();
  const { h, on } = heard();
  const machine = await fleet.up(null, "agent");
  let works = true;
  const p = await startBoatProcess({ ...calls, wake: async () => void (await fleet.up(machine, "agent")) }, machine, { argv: ECHO }, { ...on, idle: () => !works });
  await p.write("one\n");
  await until(() => h.out.endsWith("got one\n"));
  // At work it is opened again, and so it is while its machine is up.
  for (const at of [true, false]) {
    works = at;
    boat.reconnect();
    await Bun.sleep(150);
    expect(boat.openStreams()).toBe(1);
  }
  boat.sleep(machine, 0);
  await until(() => boat.machines.get(machine)!.state === "archived");
  boat.reconnect();
  await until(() => boat.openStreams() === 0);
  const before = boat.calls.length;
  await Bun.sleep(300);
  expect(boat.openStreams()).toBe(0);
  expect(boat.calls.length - before).toBeLessThanOrEqual(1);
  expect(h.exit).toBeNull();
  // Asked while it still sleeps, the stream is not opened on a sleeping machine.
  const opened = calls.streams.open;
  const on_: string[] = [];
  calls.streams.open = (path, to) => (on_.push(boat.machines.get(machine)!.state), opened(path, to));
  await p.write("two\n");
  await until(() => h.out.endsWith("got two\n"));
  expect(h.out).toBe("hello \ngot one\ngot two\n");
  expect(on_).toEqual(["ready"]);
  await p.write("bye\n");
  await until(() => h.exit !== null);
  expect(h.exit).toMatchObject({ code: 7 });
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
