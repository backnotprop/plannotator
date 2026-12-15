/**
 * Which linked machines' launches this Inbox's windows show, and what each machine is told (inbox-machine-run-steps.ts).
 * The two-Inbox proof is inbox-run-steps-linked.test.ts; this holds the bookkeeping it cannot reach cheaply.
 *
 * What regresses: one tab closing stops the lines in another tab showing the same launch; a machine told nothing when
 * the last window closed (it would keep sending); a machine that came back with no window showing its launches not
 * told so (it may hold a set from this Inbox's earlier run); a failed tell never made again; a machine asked while it
 * cannot be (offline, or older); a tell from before a drop standing for the new line; a tab's late report undoing a
 * newer one or its closing; a removed device's set kept.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxDevices } from "./inbox-devices";
import { createMachineRunSteps, createStepWatches, stepWatchLaunches, STEP_WATCH_MAX } from "./inbox-machine-run-steps";

const A = "lch_01JRSTEPS0001ABCDEFGHJKMNP";
const B = "lch_01JRSTEPS0002ABCDEFGHJKMNP";
const MINI = "ibx_mini";
const flush = () => new Promise((done) => setTimeout(done, 0));

function world() {
  const told: { machine: string; launches: string[] }[] = [];
  const ready = new Set<string>([MINI]);
  let refuse = false;
  const steps = createMachineRunSteps({
    ready: (machine) => ready.has(machine),
    tell: async (machine, launches) => {
      told.push({ machine, launches: [...launches] });
      return !refuse;
    },
  });
  return { steps, told, ready, refuse: (on: boolean) => (refuse = on) };
}

/** A window's stamp: each thing it says is later than its last. */
let stamp = 0;
const next = () => ++stamp;

describe("a linked machine's launches the windows show", () => {
  test("the union of every window: one tab closing leaves the launch another tab shows; the last one going tells none", async () => {
    const { steps, told } = world();
    steps.window("tab-one-0001", [{ machine: MINI, launch_id: A }], next());
    await flush();
    steps.window("tab-two-0002", [
      { machine: MINI, launch_id: A },
      { machine: MINI, launch_id: B },
    ], next());
    await flush();
    steps.leave("tab-two-0002");
    await flush();
    expect(told.map((t) => t.launches)).toEqual([[A], [A, B], [A]]);
    expect([steps.watching(MINI, A), steps.watching(MINI, B)]).toEqual([true, false]);
    steps.clear();
    await flush();
    expect(told.at(-1)!.launches).toEqual([]);
    expect(steps.watching(MINI, A)).toBe(false);
  });

  test("a machine that cannot be told is asked nothing; once it is online with the mark it is told, none included", async () => {
    const { steps, told, ready } = world();
    ready.delete(MINI);
    steps.window("tab-one-0001", [{ machine: MINI, launch_id: A }], next());
    await flush();
    expect(told).toEqual([]);
    ready.add(MINI);
    steps.online(MINI);
    await flush();
    expect(told).toEqual([{ machine: MINI, launches: [A] }]);
    // Back again with no window showing anything: told so, since it may still hold an earlier set.
    steps.window("tab-one-0001", [], next());
    await flush();
    steps.away(MINI);
    steps.online(MINI);
    await flush();
    expect(told.map((t) => t.launches)).toEqual([[A], [], []]);
  });

  test("a tell that failed is made again when the line comes back", async () => {
    const { steps, told, refuse } = world();
    refuse(true);
    steps.window("tab-one-0001", [{ machine: MINI, launch_id: A }], next());
    await flush();
    refuse(false);
    steps.online(MINI);
    await flush();
    expect(told.map((t) => t.launches)).toEqual([[A], [A]]);
    // Taken: the same set is not told again.
    steps.window("tab-one-0001", [{ machine: MINI, launch_id: A }], next());
    await flush();
    expect(told).toHaveLength(2);
  });

  test("the owning machine keeps each linked machine's set apart, and takes only launch ids, at most the cap", () => {
    const watches = createStepWatches();
    watches.set("dev_mini", stepWatchLaunches(`${A},not-a-launch,${A}`));
    expect([watches.wants("dev_mini", A), watches.wants("dev_mini", B), watches.wants("dev_other", A)]).toEqual([true, false, false]);
    watches.set("dev_mini", []);
    expect(watches.wants("dev_mini", A)).toBe(false);
    const many = Array.from({ length: STEP_WATCH_MAX + 5 }, (_, i) => `lch_01JRSTEPS${String(i).padStart(4, "0")}ABCDEFGHJKMNP`);
    expect(stepWatchLaunches(many.join(","))).toHaveLength(STEP_WATCH_MAX);
  });
});

test("reconnect while an old watch is pending still sends the current windows to the new connection", async () => {
  let finish!: (ok: boolean) => void;
  const pending = new Promise<boolean>((resolve) => { finish = resolve; });
  const sent: string[][] = [];
  let online = true;
  const steps = createMachineRunSteps({
    ready: () => online,
    tell: async (_, launches) => {
      sent.push([...launches]);
      return sent.length === 1 ? pending : true;
    },
  });
  steps.window("tab-one-0001", [{ machine: MINI, launch_id: A }], next());
  online = false;
  steps.away(MINI);
  steps.window("tab-two-0002", [{ machine: MINI, launch_id: B }], next());
  online = true;
  steps.online(MINI);
  finish(false);
  await flush();
  expect(sent).toEqual([[A], [A, B]]);
});

/** Tells that answer only when the test says so, on a line it can drop. */
function slowWorld() {
  const sent: { launches: string[]; answer: (ok: boolean) => void }[] = [];
  let online = true;
  const steps = createMachineRunSteps({
    ready: () => online,
    tell: (_, launches) => new Promise<boolean>((answer) => void sent.push({ launches: [...launches], answer })),
  });
  return { steps, sent, line: (on: boolean) => ((online = on), on ? steps.online(MINI) : steps.away(MINI)) };
}

test("an answer from the line before the drop does not count on the new one: the same set is told again, an empty one too", async () => {
  const { steps, sent, line } = slowWorld();
  steps.window("tab-one-0001", [{ machine: MINI, launch_id: A }], next());
  line(false);
  line(true);
  // It times out, as a tell on a dropped line does, after the new line is up.
  sent[0]!.answer(false);
  await flush();
  expect(sent.map((s) => s.launches)).toEqual([[A], [A]]);
  // The window closes while that one is on its way, and the line drops again: the new line hears that none is shown.
  steps.leave("tab-one-0001", next());
  line(false);
  line(true);
  sent[1]!.answer(true);
  await flush();
  expect(sent.map((s) => s.launches)).toEqual([[A], [A], []]);
});

test("a tell that fails with the line up still tells what changed meanwhile, and a set that did not change is not told in a loop", async () => {
  const { steps, sent } = slowWorld();
  steps.window("tab-one-0001", [{ machine: MINI, launch_id: A }], next());
  steps.window("tab-two-0002", [{ machine: MINI, launch_id: B }], next());
  sent[0]!.answer(false);
  await flush();
  expect(sent.map((s) => s.launches)).toEqual([[A], [A, B]]);
  sent[1]!.answer(false);
  await flush();
  expect(sent).toHaveLength(2);
});

test("a machine unlinked while a tell is on its way is told nothing more; linked again, it is told what the windows show then", async () => {
  const { steps, sent, line } = slowWorld();
  steps.window("tab-one-0001", [{ machine: MINI, launch_id: A }], next());
  line(false);
  steps.forget(MINI);
  sent[0]!.answer(true);
  await flush();
  expect(sent).toHaveLength(1);
  line(true);
  steps.window("tab-one-0001", [{ machine: MINI, launch_id: B }], next());
  for (let i = 1; i < 4; i++) {
    sent[i]?.answer(true);
    await flush();
  }
  expect(sent.at(-1)!.launches).toEqual([B]);
});

test("a tab's reports that arrive out of order: the newest stays; one that arrives after the tab closed brings nothing back", async () => {
  const { steps, told } = world();
  const [first, second, gone, late] = [next(), next(), next(), next()];
  steps.window("tab-two-0002", [{ machine: MINI, launch_id: B }], first);
  steps.window("tab-one-0001", [{ machine: MINI, launch_id: B }], second);
  steps.window("tab-one-0001", [{ machine: MINI, launch_id: A }], first);
  await flush();
  expect(steps.watching(MINI, A)).toBe(false);
  // Closed with a report still on its way; the other tab stays open, so nothing else would ever clear it.
  steps.leave("tab-one-0001", late);
  steps.window("tab-one-0001", [{ machine: MINI, launch_id: A }], gone);
  await flush();
  expect(told.at(-1)!.launches).toEqual([B]);
  // The same tab back from the browser's history says it again, and a `gone` from before that no longer ends it.
  steps.window("tab-one-0001", [{ machine: MINI, launch_id: A }], next());
  steps.leave("tab-one-0001", late);
  await flush();
  expect(told.at(-1)!.launches).toEqual([A, B]);
});

test("a machine unlinked, or linked anew, while its windows show a launch: what it watched goes with its device", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-steps-door-"));
  try {
    const watches = createStepWatches();
    const registry = { v: 1 as const, pid: process.pid, port: 1, url: "", version: "dev", token: "t".repeat(64), serverSession: "0".repeat(32), startedAt: "" };
    const devices = createInboxDevices({
      dataDir,
      serverSession: registry.serverSession,
      port: () => 1,
      registry: () => registry,
      readBody: async (req) => (await req.json()) as Record<string, unknown>,
      dispatch: async (req, from) => {
        watches.set(from.device_id, stepWatchLaunches(new URL(req.url).searchParams.get("launches")));
        return Response.json({ ok: true });
      },
      removed: (id) => watches.forget(id),
    });
    const url = new URL("http://127.0.0.1/api/inbox/device/pair");
    const pair = await devices.door(new Request(url, { method: "POST", body: JSON.stringify({ name: "Studio", platform: "machine", secret: devices.machineDoor.openMachineOffer().secret }) }), url);
    const { token, device } = (await pair.json()) as { token: string; device: { id: string } };
    const ask = new URL(`http://127.0.0.1/api/inbox/device/launch/steps-watch?launches=${A}`);
    expect((await devices.door(new Request(ask, { headers: { Authorization: `Bearer ${token}` } }), ask)).status).toBe(200);
    expect(watches.wants(device.id, A)).toBe(true);
    devices.machineDoor.revokeDevice(device.id);
    expect(watches.wants(device.id, A)).toBe(false);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
