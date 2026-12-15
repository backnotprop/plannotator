/**
 * Which linked machines' launches this Inbox's windows show, and what each machine is told (inbox-machine-run-steps.ts).
 * The two-Inbox proof is inbox-run-steps-linked.test.ts; this holds the orderings it cannot reach cheaply.
 *
 * What regresses: one tab closing stops the lines in another tab showing the same launch, or a closed tab's launch goes
 * on being watched; an older report, tell or close that arrives late undoing a newer one; a machine that came back, or
 * did not answer, not told again; a machine asked while it cannot be (offline, or older); a removed device's set kept.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxDevices } from "./inbox-devices";
import { createMachineRunSteps, createStepWatches, stepWatchLaunches, STEP_WATCH_MAX } from "./inbox-machine-run-steps";
import { createInboxWindows } from "./inbox-windows";

const A = "lch_01JRSTEPS0001ABCDEFGHJKMNP";
const B = "lch_01JRSTEPS0002ABCDEFGHJKMNP";
const MINI = "ibx_mini";
const ONE = "tab-one-0001";
const TWO = "tab-two-0002";
const flush = () => new Promise((done) => setTimeout(done, 0));
/** Each thing a window says is later than its last. */
let stamp = 0;
const next = () => ++stamp;
const of = (...launches: string[]) => launches.map((launch_id) => ({ machine: MINI, launch_id }));

/** Two open windows and one linked machine, which keeps what it is told as the owning Inbox does. */
function world() {
  const told: { launches: string[]; at: number; answer: (ok: boolean) => void }[] = [];
  const closers = new Map<string, () => void>();
  const windows = createInboxWindows({ graceMs: 20 });
  let ready = true;
  const steps = createMachineRunSteps({
    ready: () => ready,
    open: (id) => windows.isOpen(id),
    tell: (_, launches, at) => new Promise((answer) => void told.push({ launches: [...launches], at, answer })),
  });
  windows.subscribe(() => steps.windowsChanged());
  const open = (id: string) => closers.set(id, windows.connect(id, { permission: "granted", origin: null, via: "local" }));
  open(ONE);
  open(TWO);
  const show = (id: string, launches: string[], at = next()) => {
    windows.said(id, at);
    steps.window(id, of(...launches), at);
  };
  return { steps, windows, told, sets: () => told.map((t) => t.launches), show, open, lose: (id: string) => closers.get(id)!(), line: (on: boolean) => ((ready = on), on && steps.online(MINI)) };
}

describe("a linked machine's launches the windows show", () => {
  test("the union of the open windows: a tab that closes, or whose browser went, takes only its own", async () => {
    const w = world();
    w.show(ONE, [A]);
    w.show(TWO, [A, B]);
    w.windows.leave(TWO, next());
    expect(w.sets()).toEqual([[A], [A, B], [A]]);
    expect([w.steps.watching(MINI, A), w.steps.watching(MINI, B)]).toEqual([true, false]);
    // A third tab opens, and the first one's stream is lost with no word.
    w.open("tab-three-003");
    w.show("tab-three-003", [B]);
    w.lose(ONE);
    await Bun.sleep(60);
    expect(w.sets().at(-1)).toEqual([B]);
    w.windows.stop();
  });

  test("told nothing while it is away; once back with the mark, the whole set, none included", () => {
    const w = world();
    w.line(false);
    w.show(ONE, [A]);
    expect(w.sets()).toEqual([]);
    w.line(true);
    w.show(ONE, []);
    w.line(false);
    w.line(true);
    expect(w.sets()).toEqual([[A], [], []]);
    w.windows.stop();
  });

  test("a tell not answered is made again with the next change or the next line, never in a loop", async () => {
    const w = world();
    w.show(ONE, [A]);
    w.told[0]!.answer(false);
    await flush();
    expect(w.sets()).toEqual([[A]]);
    w.line(true);
    w.told[1]!.answer(true);
    await flush();
    w.show(TWO, [A]);
    expect(w.sets()).toEqual([[A], [A]]);
    w.windows.stop();
  });

  test("the line drops with a tell on its way: the new line is told at once, and each tell is later than the last", async () => {
    const w = world();
    w.show(ONE, [A]);
    w.line(false);
    w.show(TWO, [B]);
    w.line(true);
    expect(w.sets()).toEqual([[A], [A, B]]);
    expect(w.told[1]!.at).toBeGreaterThan(w.told[0]!.at);
    // The old one fails only now: the set the new line took stands.
    w.told[1]!.answer(true);
    w.told[0]!.answer(false);
    await flush();
    w.show(TWO, [B]);
    expect(w.told).toHaveLength(2);
    w.windows.stop();
  });

  test("a tab's reports out of order: the newest stays; a close from before it spoke again closes nothing, one after it lets nothing back", () => {
    const w = world();
    const [first, second, gone] = [next(), next(), next()];
    w.show(ONE, [A], second);
    w.show(ONE, [B], first);
    expect(w.sets()).toEqual([[A]]);
    w.windows.leave(ONE, first);
    expect(w.steps.watching(MINI, A)).toBe(true);
    const late = gone;
    w.windows.leave(ONE, next());
    w.show(ONE, [B], late);
    expect(w.sets()).toEqual([[A], []]);
    w.windows.stop();
  });

  test("a tab's report that arrives before its stream still counts as its last word: an older close closes nothing", () => {
    const w = world();
    const old = next();
    w.show("tab-three-003", [A]);
    expect(w.sets()).toEqual([]);
    w.open("tab-three-003");
    w.windows.leave("tab-three-003", old);
    expect(w.steps.watching(MINI, A)).toBe(true);
    expect(w.sets()).toEqual([[A]]);
    w.windows.stop();
  });

  test("the owning machine keeps each linked machine's newest set, only launch ids, at most the cap, and says it to a stream that opens later", () => {
    const watches = createStepWatches();
    watches.set("dev_mini", stepWatchLaunches(`${A},not-a-launch,${A}`), 2);
    watches.set("dev_mini", [B], 1);
    expect([watches.wants("dev_mini", A), watches.wants("dev_mini", B), watches.wants("dev_other", A)]).toEqual([true, false, false]);
    const heard: (readonly string[])[] = [];
    const stop = watches.onSet("dev_mini", (launches) => heard.push(launches));
    watches.set("dev_mini", [], 3);
    watches.set("dev_mini", [A], 2);
    stop();
    watches.set("dev_mini", [B], 4);
    expect(heard).toEqual([[A], []]);
    const many = Array.from({ length: STEP_WATCH_MAX + 5 }, (_, i) => `lch_01JRSTEPS${String(i).padStart(4, "0")}ABCDEFGHJKMNP`);
    expect(stepWatchLaunches(many.join(","))).toHaveLength(STEP_WATCH_MAX);
  });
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
        watches.set(from.device_id, stepWatchLaunches(new URL(req.url).searchParams.get("launches")), 1);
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
