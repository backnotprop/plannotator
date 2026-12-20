/**
 * "Put new messages straight into the list" (the owner, 2026-12-09) and its one-time tip on a real Inbox, with
 * config.json deciding:
 *
 *  - unset: off in the settings read (everyone keeps "N new · Show" until they say otherwise), and another switch's
 *    `event: capabilities` leaves it out;
 *  - on, then off: config.json `inboxStraightIn` is written, the answer and the read follow, and every window hears
 *    each change, so no other window keeps holding news (or starts to);
 *  - a bad value is refused and writes nothing;
 *  - the tip (`reveal.held_tip`, `POST /api/inbox/reveal` `id: "held_tip"`): due while the setting is off, claimed once
 *    with the page's key (that key's retry yes, any other no), stamped in `inboxReveals.held_tip`, then never due; and
 *    never due, nor claimed, while the setting is on.
 *
 * What regresses: news going straight in for someone who never asked, a switch that is not kept or that another
 * window does not hear, the tip shown twice or to someone who already has the setting on.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];
const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
});

type Frame = { steps?: { on: boolean }; straight_in?: { on: boolean }; reveal?: { held_tip?: boolean } };

async function world(config: Record<string, unknown> | null) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-straight-in-")));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  if (config) writeFileSync(join(dataDir, "config.json"), JSON.stringify(config));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  const server = await startInboxServer({ dataDir, phones: false });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const read = async () => (await (await fetch(`${base}/api/inbox/settings`)).json()) as Frame;
  const post = (path: string, body: Record<string, unknown>) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const save = async (body: Record<string, unknown>) => {
    const response = await post("/api/inbox/settings", body);
    expect(response.status).toBe(200);
    return (await response.json()) as Frame;
  };
  const claim = async (key: string) => ((await (await post("/api/inbox/reveal", { id: "held_tip", key })).json()) as { show: boolean }).show;
  const saved = () => JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8")) as { inboxStraightIn?: boolean };
  // The tips' stamps are machine state: state.json, beside config.json (packages/shared/config.ts `MACHINE_STATE_KEYS`).
  const stamped = () => (existsSync(join(dataDir, "state.json")) ? (JSON.parse(readFileSync(join(dataDir, "state.json"), "utf8")) as { inboxReveals?: { held_tip?: { shownAt?: string; key?: string } } }).inboxReveals?.held_tip : undefined);
  return { base, read, post, save, claim, saved, stamped };
}

/** A window's event stream: the `event: capabilities` frames, as they arrive. */
async function windowCapabilities(base: string) {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/inbox/events?window=straight-in-test`, { signal: controller.signal, headers: { "Sec-Fetch-Site": "same-origin" } });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const frames: Frame[] = [];
  let hello = false;
  let buffer = "";
  const pump = (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const event = /^event: (.+)$/m.exec(block)?.[1];
        if (event === "hello") hello = true;
        if (event === "capabilities") frames.push(JSON.parse(/^data: (.*)$/m.exec(block)![1]!) as Frame);
      }
    }
  })();
  const until = async (ready: () => boolean) => {
    const end = Date.now() + 5_000;
    while (!ready()) {
      if (Date.now() > end) throw new Error("timed out waiting for the event stream");
      await Bun.sleep(5);
    }
  };
  await until(() => hello);
  return { frames, next: (count: number) => until(() => frames.length >= count), stop: async () => (controller.abort(), await pump) };
}

test("unset: off in the read, and another switch's event leaves it out", async () => {
  const w = await world(null);
  expect((await w.read()).straight_in).toEqual({ on: false });
  const stream = await windowCapabilities(w.base);
  await w.save({ steps: { on: false } });
  await stream.next(1);
  expect("straight_in" in stream.frames[0]!).toBe(false);
  await stream.stop();
});

test("turned on, then off: config.json, the answer, the read and every window follow", async () => {
  const w = await world(null);
  const stream = await windowCapabilities(w.base);
  expect((await w.save({ straight_in: { on: true } })).straight_in).toEqual({ on: true });
  expect(w.saved().inboxStraightIn).toBe(true);
  expect((await w.read()).straight_in).toEqual({ on: true });
  await stream.next(1);
  expect(stream.frames[0]!.straight_in).toEqual({ on: true });

  expect((await w.save({ straight_in: { on: false } })).straight_in).toEqual({ on: false });
  expect(w.saved().inboxStraightIn).toBe(false);
  await stream.next(2);
  expect(stream.frames[1]!.straight_in).toEqual({ on: false });
  await stream.stop();
});

test("a bad value is refused and writes nothing", async () => {
  const w = await world({ inboxStraightIn: true });
  for (const value of [{ on: "yes" }, true, { on: false, extra: 1 }]) {
    expect((await w.post("/api/inbox/settings", { straight_in: value })).status).toBe(422);
  }
  expect(w.saved().inboxStraightIn).toBe(true);
});

/** The launch dialog holds the line of one-time dialogs while it is due: off, as every e2e world has it. */
const LAUNCH_OFF = { inboxLaunch: { enabled: false } };

test("the tip: due while off, claimed once per person (the same page's retry yes), then never due", async () => {
  const w = await world(LAUNCH_OFF);
  expect((await w.read()).reveal?.held_tip).toBe(true);
  expect(await w.claim("held-tip-page-1")).toBe(true);
  expect(w.stamped()).toEqual({ shownAt: expect.stringMatching(/^\d{4}-/), key: "held-tip-page-1" });
  expect((await w.read()).reveal?.held_tip).toBe(false);
  expect(await w.claim("held-tip-page-2")).toBe(false);
  expect(await w.claim("held-tip-page-1")).toBe(true);
});

test("the tip: never due nor claimed while the setting is on, and nothing is stamped", async () => {
  const w = await world({ ...LAUNCH_OFF, inboxStraightIn: true });
  expect((await w.read()).reveal?.held_tip).toBe(false);
  expect(await w.claim("held-tip-page-1")).toBe(false);
  expect(w.stamped()).toBeUndefined();
});
