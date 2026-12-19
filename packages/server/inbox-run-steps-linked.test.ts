/**
 * A linked machine's rolling lines (mark `run-steps`; inbox-machine-run-steps.ts), on two real Inboxes linked both
 * ways, every proof made both ways: Studio's window shows the steps of an agent Laptop runs, and Laptop's window those
 * of an agent Studio runs. Each machine's steps are fed to its own `runSteps` (what its launchers feed); everything
 * after that is real: the forward, the far door, its stream to the other Inbox, and the window's stream here.
 *
 * What regresses:
 *  - the snapshot not read on the machine that runs the agent (or not after its turn ended);
 *  - a step there not reaching a window here that shows the launch, or reaching it without its machine (the window
 *    would key it as this Inbox's own launch);
 *  - a launch no window shows sent over the link anyway (its door must not send it at all), or sent after the window
 *    stopped showing it or closed;
 *  - the set replaced by anyone but this Inbox (an agent here, a page's GET), which stops the person's live steps;
 *  - a step that came after the window's read and before that machine took the launch, which no frame would ever carry;
 *  - a machine that was away and came back not told again which launches the windows show, so its lines stop.
 *
 * Starts Inboxes: CI runs it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "./inbox";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

/** No real tailscale ever runs. */
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });

interface Machine {
  name: string;
  data: string;
  server: InboxServer;
  id: string;
  /** Its token on the other machine's door. */
  tokenThere: string;
}

const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
const getJson = async (m: Machine, path: string): Promise<Json> => (await (await fetch(`${at(m)}${path}`)).json()) as Json;
const windowGet = (m: Machine, path: string) => fetch(`${at(m)}${path}`, { headers: { "Sec-Fetch-Site": "same-origin" } });
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** A launch id: `lch_` and 26 Crockford letters. */
let launches = 0;
const launchId = () => `lch_01JRSTEPS${String(++launches).padStart(4, "0")}ABCDEFGHJKMNP`;

/** The `run-steps` frames a stream carries, as they come. */
function listen(url: string, headers: Record<string, string> = {}) {
  const frames: Json[] = [];
  const stop = new AbortController();
  void (async () => {
    try {
      const response = await fetch(url, { headers, signal: stop.signal });
      const decoder = new TextDecoder();
      let buffer = "";
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        let cut: number;
        while ((cut = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          if (/^event: (.+)$/m.exec(block)?.[1] !== "run-steps") continue;
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (data) frames.push(JSON.parse(data) as Json);
        }
      }
    } catch {
      // Stopped.
    }
  })();
  return { frames, stop: () => stop.abort() };
}

/** A window of `m` (its own id, so the Inbox counts it), hearing linked machines' frames too. */
const windowStream = (m: Machine, window: string) => listen(`${at(m)}/api/inbox/events?machines=1&window=${window}`);
/** What `there`'s door sends `here`'s Inbox on its stream, read with `here`'s own token: the link itself. */
const doorStream = (here: Machine, there: Machine) => listen(`${at(there)}/api/inbox/device/events?run-steps=1`, { Authorization: `Bearer ${here.tokenThere}` });
let stamp = Date.now();
const watch = (m: Machine, window: string, list: { machine: string; launch_id: string }[]) =>
  fetch(`${at(m)}/api/inbox/machines/steps-watch`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(m) }, body: JSON.stringify({ window, at: ++stamp, watch: list }) });
const labelsOf = (frames: Json[], launch: string, machine?: string) => frames.filter((f) => f.launch_id === launch && (machine === undefined || f.machine === machine)).flatMap((f) => (f.steps as Json[]).map((s) => s.label as string));
const stateOf = async (here: Machine, there: Machine) => ((await getJson(here, "/api/inbox/machines")).machines as Json[]).find((x) => x.id === there.id)?.state ?? null;

describe("a linked machine's rolling lines, two real Inboxes linked both ways (mark `run-steps`)", () => {
  const dirs: string[] = [];
  const sandboxWas = process.env.PLANNOTATOR_TEST_SANDBOX;
  let studio: Machine;
  let laptop: Machine;
  const boot = (m: Pick<Machine, "data">) => startInboxServer({ dataDir: m.data, binaryPath: null, phones: false, windowGraceMs: 200, tailscale });
  const both = () =>
    [
      [studio, laptop],
      [laptop, studio],
    ] as const;

  beforeAll(async () => {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
    const machines: Machine[] = [];
    for (const name of ["Studio", "Laptop"]) {
      const root = realpathSync(mkdtempSync(join(tmpdir(), `plannotator-run-steps-linked-${name.toLowerCase()}-`)));
      dirs.push(root);
      const m = { name, data: join(root, "data"), id: "", tokenThere: "" } as Machine;
      m.server = await boot(m);
      m.id = (await getJson(m, "/api/inbox/health")).inbox_id as string;
      machines.push(m);
    }
    [studio, laptop] = machines as [Machine, Machine];
    const offered = (await (await fetch(`${at(laptop)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
    const linked = await fetch(`${at(studio)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(laptop), back: at(studio) }) });
    expect(linked.status).toBe(201);
    for (const [here, there] of both()) {
      await waitFor(`${here.name} has read ${there.name}'s list with the mark`, async () => {
        const view = ((await getJson(here, "/api/inbox/machines")).machines as Json[]).find((x) => x.id === there.id);
        return view?.state === "online" && (view.marks as string[]).includes("run-steps") && (view.marks as string[]).includes("run-turns");
      });
      here.tokenThere = ((JSON.parse(readFileSync(join(here.data, "inbox", "machines.json"), "utf8")) as Json).links as Json[]).find((l) => l.id === there.id)!.token as string;
    }
  }, 120_000);

  afterAll(() => {
    studio?.server.stop();
    laptop?.server.stop();
    if (sandboxWas === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
    else process.env.PLANNOTATOR_TEST_SANDBOX = sandboxWas;
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  test("the snapshot, live and after the turn: read there, sent here only for the launch a window shows, and only while it does", async () => {
    for (const [here, there] of both()) {
      const shown = launchId();
      const other = launchId();
      const steps = there.server.runSteps;
      steps.turnStart(shown);
      steps.begin(shown, { label: "Read a.ts" });
      steps.turnStart(other);
      steps.begin(other, { label: "Ran nothing anyone shows" });
      await sleep(400);

      // The snapshot: the window's read through the forward, answered by the machine that runs the agent.
      const first = (await (await windowGet(here, `/api/inbox/m/${there.id}/launch/${shown}/steps`)).json()) as Json;
      expect(first.steps.launch_id).toBe(shown);
      expect((first.steps.steps as Json[]).map((s) => s.label)).toEqual(["Read a.ts"]);

      const window = `win${here.name}0001`;
      const seen = windowStream(here, window);
      const link = doorStream(here, there);
      try {
        expect((await watch(here, window, [{ machine: there.id, launch_id: shown }])).status).toBe(200);
        // Live: a step there reaches this window, said to be that machine's.
        let n = 0;
        await waitFor(`${there.name}'s step in ${here.name}'s window`, async () => {
          steps.begin(shown, { label: `Edited a.ts ${++n}` });
          await sleep(350);
          return labelsOf(seen.frames, shown, there.id).some((label) => label.startsWith("Edited a.ts"));
        });
        expect(seen.frames.filter((f) => f.launch_id === shown).every((f) => f.machine === there.id)).toBe(true);

        // A launch no window shows: never sent over the link, so never here.
        steps.begin(other, { label: "Still nobody's" });
        steps.begin(shown, { label: "Ran bun test" });
        await waitFor("the later step of the shown launch", async () => labelsOf(seen.frames, shown, there.id).includes("Ran bun test"));
        await sleep(400);
        expect(labelsOf(link.frames, other)).toEqual([]);
        expect(labelsOf(seen.frames, other)).toEqual([]);

        // The set is this Inbox's to say: an agent here, or a page's plain GET, cannot replace it through the forward.
        const cleared = await fetch(`${at(here)}/api/inbox/m/${there.id}/launch/steps-watch?launches=`);
        expect(cleared.status).toBe(404);
        steps.begin(shown, { label: "Still sent here" });
        await waitFor("a step after the refused write", async () => labelsOf(seen.frames, shown, there.id).includes("Still sent here"));
        // Nor is it a route of the machine's own window: only a linked machine's token reaches it, on its door.
        expect((await windowGet(there, `/api/inbox/launch/steps-watch?launches=${other}`)).status).toBe(404);

        // After the turn: its end reaches the window, and the snapshot keeps it.
        steps.turnEnd(shown);
        await waitFor("the turn's end here", async () => seen.frames.some((f) => f.launch_id === shown && typeof f.ended_at === "number"));
        const after = (await (await windowGet(here, `/api/inbox/m/${there.id}/launch/${shown}/steps`)).json()) as Json;
        expect(typeof after.steps.ended_at).toBe("number");
        expect((after.steps.steps as Json[]).map((s) => s.label)).toContain("Ran bun test");

        // The window stops showing it: nothing more of it crosses the link.
        steps.turnStart(shown);
        expect((await watch(here, window, [])).status).toBe(200);
        await sleep(500);
        const linkHad = link.frames.length;
        const windowHad = seen.frames.length;
        steps.begin(shown, { label: "A step no window shows" });
        await sleep(700);
        expect(link.frames.length).toBe(linkHad);
        expect(seen.frames.slice(windowHad).filter((f) => f.machine === there.id)).toEqual([]);

        // Shown again, then the tab closes (its `gone`): the link stops carrying it as well.
        expect((await watch(here, window, [{ machine: there.id, launch_id: shown }])).status).toBe(200);
        await waitFor(`${there.name}'s step after showing it again`, async () => {
          steps.begin(shown, { label: `Shown again ${++n}` });
          await sleep(350);
          return labelsOf(link.frames, shown).some((label) => label.startsWith("Shown again"));
        });
        const gone = await fetch(`${at(here)}/api/inbox/window`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(here) }, body: JSON.stringify({ window, gone: true, at: ++stamp }) });
        expect(gone.status).toBe(200);
        await sleep(500);
        const linkAtGone = link.frames.length;
        steps.begin(shown, { label: "After the tab closed" });
        await sleep(700);
        expect(link.frames.length).toBe(linkAtGone);
      } finally {
        seen.stop();
        link.stop();
        steps.forget(shown);
        steps.forget(other);
      }
    }
  }, 120_000);

  test("a finished turn is kept where the agent runs, and read from the other machine: its line, then its steps with their detail", async () => {
    for (const [here, there] of both()) {
      const id = launchId();
      mkdirSync(join(there.data, "inbox", "launch", id), { recursive: true });
      const steps = there.server.runSteps;
      steps.turnStart(id);
      for (let i = 1; i <= 60; i++) steps.begin(id, { label: `Read f${i}.ts` });
      steps.begin(id, { key: "c", label: "Ran bun test", command: "bun test", output: "ok\n".repeat(10) });
      steps.finish(id, "c", { output: "all passed" });
      steps.turnEnd(id);
      const turnAt = steps.read(id)!.turn_at;
      steps.turnStart(id);

      const list = (await (await windowGet(here, `/api/inbox/m/${there.id}/launch/${id}/turns`)).json()) as Json;
      expect(list.turns).toEqual([expect.objectContaining({ turn_at: turnAt, count: 61 })]);
      const kept = (await (await windowGet(here, `/api/inbox/m/${there.id}/launch/${id}/steps?turn=${turnAt}&detail=1`)).json()) as Json;
      expect((kept.steps.steps as Json[])[0]!.label).toBe("Read f1.ts");
      expect((kept.steps.steps as Json[]).at(-1)!.output).toBe("all passed");
      const lean = (await (await windowGet(here, `/api/inbox/m/${there.id}/launch/${id}/steps?turn=${turnAt}`)).json()) as Json;
      expect((lean.steps.steps as Json[]).at(-1)!.output).toBeUndefined();
    }
  });

  test("a step that came and went between the window's read and the watch, and a turn over by then: both arrive", async () => {
    for (const [here, there] of both()) {
      const [working, over] = [launchId(), launchId()];
      const window = `win${here.name}0003`;
      const steps = there.server.runSteps;
      for (const launch of [working, over]) {
        steps.turnStart(launch);
        steps.begin(launch, { key: "k1", label: "Read a.ts" });
      }
      const seen = windowStream(here, window);
      try {
        for (const launch of [working, over]) expect(((await (await windowGet(here, `/api/inbox/m/${there.id}/launch/${launch}/steps`)).json()) as Json).steps.count).toBe(1);
        // Begun and ended, and its frame gone out, before this Inbox asked for the launch.
        for (const launch of [working, over]) {
          steps.finish(launch, "k1");
          steps.begin(launch, { key: "k2", label: "Edited a.ts" });
          steps.finish(launch, "k2");
        }
        steps.turnEnd(over);
        await sleep(600);
        expect(seen.frames).toEqual([]);
        expect((await watch(here, window, [working, over].map((launch_id) => ({ machine: there.id, launch_id })))).status).toBe(200);
        await waitFor("the step from before the watch", async () => [working, over].every((launch) => labelsOf(seen.frames, launch, there.id).includes("Edited a.ts")));
        expect(seen.frames.some((f) => f.launch_id === over && typeof f.ended_at === "number")).toBe(true);
      } finally {
        seen.stop();
        await watch(here, window, []);
        steps.forget(working);
        steps.forget(over);
      }
    }
  }, 60_000);

  test("one stream to a machine takes another's place (the canvas or Grid switched): a step from between them arrives", async () => {
    for (const [here, there] of both()) {
      const shown = launchId();
      const window = `win${here.name}0004`;
      const steps = there.server.runSteps;
      steps.turnStart(shown);
      const seen = windowStream(here, window);
      const first = doorStream(here, there);
      let second: ReturnType<typeof doorStream> | null = null;
      try {
        expect((await watch(here, window, [{ machine: there.id, launch_id: shown }])).status).toBe(200);
        await waitFor("the first stream sends the launch", async () => first.frames.some((f) => f.launch_id === shown));
        first.stop();
        steps.begin(shown, { key: "k1", label: "Between the streams" });
        steps.finish(shown, "k1");
        await sleep(600);
        // Nothing is told again: the machine knows what is watched as the new stream opens.
        second = doorStream(here, there);
        await waitFor("the step from between", async () => labelsOf(second!.frames, shown).includes("Between the streams"));
      } finally {
        first.stop();
        second?.stop();
        seen.stop();
        await watch(here, window, []);
        steps.forget(shown);
      }
    }
  }, 60_000);

  test("away and back: the snapshot answers at once while it is away, and once back it is told again and its lines come", async () => {
    for (const [here, there] of both()) {
      const shown = launchId();
      const window = `win${here.name}0002`;
      const seen = windowStream(here, window);
      try {
        expect((await watch(here, window, [{ machine: there.id, launch_id: shown }])).status).toBe(200);
        there.server.stop();
        await waitFor(`${there.name} away on ${here.name}`, async () => (await stateOf(here, there)) === "offline", 30_000);
        const started = Date.now();
        const away = await windowGet(here, `/api/inbox/m/${there.id}/launch/${shown}/steps`);
        expect(away.status).toBe(503);
        expect(((await away.json()) as Json).code).toBe("machine_offline");
        expect(Date.now() - started).toBeLessThan(5_000);

        there.server = await boot(there);
        await waitFor(`${there.name} back on ${here.name}`, async () => (await stateOf(here, there)) === "online", 45_000);
        // The window says nothing new: this Inbox tells the machine that came back what its windows show.
        const steps = there.server.runSteps;
        steps.turnStart(shown);
        let n = 0;
        await waitFor(`${there.name}'s step after it came back`, async () => {
          steps.begin(shown, { label: `Back ${++n}` });
          await sleep(350);
          return labelsOf(seen.frames, shown, there.id).some((label) => label.startsWith("Back"));
        }, 20_000);
      } finally {
        seen.stop();
        await watch(here, window, []);
      }
    }
  }, 240_000);

  test("a delayed gone cannot clear a resumed window's newer watch when it is the only window", async () => {
    const received: string[] = [];
    for (const [here, there] of both()) {
      const shown = launchId();
      const window = `win${here.name}Resumed`;
      const seen = windowStream(here, window);
      const steps = there.server.runSteps;
      try {
        steps.turnStart(shown);
        steps.begin(shown, { label: "Before" });
        const old = ++stamp;
        expect((await watch(here, window, [{ machine: there.id, launch_id: shown }])).status).toBe(200);
        await waitFor("resumed and watching", async () => labelsOf(seen.frames, shown, there.id).includes("Before"));
        const gone = await fetch(`${at(here)}/api/inbox/window`, {
          method: "POST", headers: { "Content-Type": "application/json", Origin: at(here) },
          body: JSON.stringify({ window, gone: true, at: old }),
        });
        expect(gone.status).toBe(200);
        steps.begin(shown, { label: "After" });
        steps.turnEnd(shown);
        await sleep(700);
        if (labelsOf(seen.frames, shown, there.id).includes("After")) received.push(here.name);
      } finally {
        seen.stop();
        await watch(here, window, []);
        steps.forget(shown);
      }
    }
    expect(received).toEqual(["Studio", "Laptop"]);
  }, 30_000);

  test("losing one window without a beacon retires only its watch after the window grace", async () => {
    const leaked: string[] = [];
    for (const [here, there] of both()) {
      const [a, b] = [launchId(), launchId()];
      const first = windowStream(here, "firstWindow");
      const second = windowStream(here, "secondWindow");
      const steps = there.server.runSteps;
      try {
        for (const launch of [a, b]) {
          steps.turnStart(launch);
          steps.begin(launch, { label: "Before" });
        }
        await watch(here, "firstWindow", [{ machine: there.id, launch_id: a }]);
        await watch(here, "secondWindow", [{ machine: there.id, launch_id: b }]);
        await waitFor("both streams receiving both launches", async () => [first, second].every(s =>
          [a, b].every(id => labelsOf(s.frames, id, there.id).includes("Before"))));
        first.stop();
        await waitFor("only the second window and peer stream remain", async () =>
          (await getJson(here, "/api/inbox/health")).event_streams === 2);
        await sleep(500);
        for (const launch of [a, b]) {
          steps.begin(launch, { label: "After" });
          steps.turnEnd(launch);
        }
        await waitFor("still watching the second", async () => labelsOf(second.frames, b, there.id).includes("After"));
        if (labelsOf(second.frames, a, there.id).includes("After")) leaked.push(here.name);
      } finally {
        first.stop();
        second.stop();
        await watch(here, "firstWindow", []);
        await watch(here, "secondWindow", []);
        steps.forget(a);
        steps.forget(b);
      }
    }
    expect(leaked).toEqual([]);
  }, 30_000);
});
