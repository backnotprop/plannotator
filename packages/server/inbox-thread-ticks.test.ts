/**
 * The thread's message rail shown or hidden (config.json `inboxThreadTicks`; shown from the thread's ⋯ menu, hidden
 * from there or the rail's right-click menu): the settings read carries `thread_ticks: { on }`, off unless the key is
 * exactly true, read from the file on every request; POST /api/inbox/settings `{ thread_ticks: { on } }` writes it.
 * What regresses: a rail shown for nobody's choice (a missing key read as shown), or a person's saved choice lost; a
 * change not reaching config.json (so it was undone on the next load), or taking a value that is not a boolean; the
 * change not reaching every window.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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

async function world(config: Record<string, unknown> | null) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-thread-ticks-")));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, "config.json");
  if (config) writeFileSync(file, JSON.stringify(config));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  const server = await startInboxServer({ dataDir, phones: false });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const read = async () => (await (await fetch(`${base}/api/inbox/settings`)).json()) as { thread_ticks?: { on: boolean } };
  const save = (body: unknown) => fetch(`${base}/api/inbox/settings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const saved = () => (JSON.parse(readFileSync(file, "utf8")) as { inboxThreadTicks?: unknown }).inboxThreadTicks;
  return { base, read, save, saved, write: (next: Record<string, unknown>) => writeFileSync(file, JSON.stringify(next)) };
}

test("off unless config.json says exactly true (a person who never chose gets it off; a saved choice stays), and the read follows the file without a restart", async () => {
  for (const config of [null, { inboxMarkReadWarning: false }, { inboxThreadTicks: false }, { inboxThreadTicks: "true" }]) {
    const { read } = await world(config);
    expect((await read()).thread_ticks).toEqual({ on: false });
  }
  const { read, write } = await world({ inboxThreadTicks: true });
  expect((await read()).thread_ticks).toEqual({ on: true });
  write({ inboxThreadTicks: false });
  expect((await read()).thread_ticks).toEqual({ on: false });
});

test("hide and show write config.json's key, answer with it, and refuse anything but a boolean", async () => {
  const { read, save, saved } = await world({ inboxMarkReadWarning: false });
  const off = await save({ thread_ticks: { on: false } });
  expect(off.status).toBe(200);
  expect(((await off.json()) as { thread_ticks?: unknown }).thread_ticks).toEqual({ on: false });
  expect(saved()).toBe(false);
  expect((await read()).thread_ticks).toEqual({ on: false });
  const on = await save({ thread_ticks: { on: true } });
  expect(((await on.json()) as { thread_ticks?: unknown }).thread_ticks).toEqual({ on: true });
  expect(saved()).toBe(true);
  for (const bad of [{ on: "no" }, false, { on: false, extra: 1 }]) {
    expect((await save({ thread_ticks: bad })).status).toBe(422);
  }
  expect(saved()).toBe(true);
});

test("a change reaches every window's stream as `event: capabilities` naming thread_ticks; another switch's frame leaves it out", async () => {
  const { base, save } = await world(null);
  const controller = new AbortController();
  const response = await fetch(`${base}/api/inbox/events?window=thread-ticks-test`, { signal: controller.signal, headers: { "Sec-Fetch-Site": "same-origin" } });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const frames: Record<string, unknown>[] = [];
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
        if (event === "capabilities") frames.push(JSON.parse(/^data: (.*)$/m.exec(block)![1]!) as Record<string, unknown>);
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
  expect((await save({ thread_ticks: { on: true } })).status).toBe(200);
  await until(() => frames.length >= 1);
  expect(frames[0]!.thread_ticks).toEqual({ on: true });
  // A change (the Checklist is on unless turned off), so the windows are told.
  expect((await save({ steps: { on: false } })).status).toBe(200);
  await until(() => frames.length >= 2);
  expect("thread_ticks" in frames[1]!).toBe(false);
  controller.abort();
  await pump;
});
