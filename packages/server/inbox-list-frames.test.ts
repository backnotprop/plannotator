/**
 * The list on `event: deliveries` (inbox-list-frames.ts), taken by the window's own reader (packages/inbox/listRead.ts)
 * from a real Inbox in a temp data dir.
 *
 * What this catches: a window left with another list than a full read gives (a frame applied over the wrong list, a
 * missed one not noticed, a late read put over a newer frame), a read made for a frame that carried its change, and a
 * window or linked machine that does not ask told anything new.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxListFrame } from "@plannotator/core/inbox-list-delta";
import type { InboxListRow } from "@plannotator/core/inbox-types";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_WAKES_META_KEY } from "@plannotator/shared/inbox/connection";
import { listPath, listQuery } from "../inbox/earlyList";
import { createListReader, type ListReadAnswer } from "../inbox/listRead";
import { startInboxServer } from "./inbox";
import { INBOX_LIST_FRAME_TOO_BIG } from "./inbox-list-frames";
import { inboxTimerStats } from "./inbox-perf";

type Model = { sections: { id: string; threads: InboxListRow[] }[]; list_version?: string; agents?: unknown; cursor: number } & Record<string, any>;
interface Frame { list?: InboxListFrame; runs?: string[]; steps?: unknown }

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

async function until(check: () => boolean | Promise<boolean>, ms = 8_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(25);
  }
}

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-list-frames-")));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, "ledger");
  mkdirSync(project, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data") });
  cleanups.push(() => server.stop());
  const base = `http://127.0.0.1:${server.port}`;
  const client = new Client({ name: "inbox-list-frames-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  cleanups.push(() => client.close().catch(() => {}));
  const bridge = (path: string, body: object) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` }, body: JSON.stringify({ host: "claude-code", ...body }) });
  const send = async (session: string) =>
    (await client.callTool({ name: "send_message", arguments: { body: "Shipped. Anything else?", project_path: project, agent_session: session, agent_host: "claude-code" }, _meta: { [INBOX_WAKES_META_KEY]: true } })).structuredContent as { message_id: string; thread_id: string };
  const poll = (session: string, busy: boolean) => bridge(INBOX_BRIDGE_POLL_PATH, { session, project_path: project, waitMs: 0, busy });
  const turn = (session: string, busy: boolean) => bridge(INBOX_BRIDGE_EVENT_PATH, { session, type: "state", busy });
  const reply = (message: string) =>
    fetch(`${base}/api/inbox/messages/${message}/reply`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: message, words: "Bump the version too." }) });

  let reads = 0;
  let hold: Promise<void> | null = null;
  const get = async (path: string) => (await (await fetch(`${base}${path}`)).json()) as Model;
  const reader = createListReader<Model>(async (since) => {
    reads += 1;
    const answer = (await get(listPath(since, false))) as ListReadAnswer<Model>;
    await hold;
    return answer;
  });
  const listen = async (query: string) => {
    const abort = new AbortController();
    cleanups.push(() => abort.abort());
    const frames: Frame[] = [];
    const response = await fetch(`${base}/api/inbox/events?cursor=0&${query}`, { signal: abort.signal });
    void (async () => {
      let text = "";
      const decoder = new TextDecoder();
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        text += decoder.decode(chunk, { stream: true });
        for (let cut = text.indexOf("\n\n"); cut >= 0; cut = text.indexOf("\n\n")) {
          const data = /^event: deliveries\ndata: (.+)$/m.exec(text.slice(0, cut))?.[1];
          if (data) frames.push(JSON.parse(data) as Frame);
          text = text.slice(cut + 2);
        }
      }
    })().catch(() => {});
    return frames;
  };
  const rowOf = (model: Model, thread: string) => model.sections.flatMap((section) => section.threads).find((row) => row.thread_id === thread);
  const full = () => get("/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1");
  /** The rows, their order and the sections, against a read of the whole list. */
  const same = async (model: Model) => {
    const whole = await full();
    expect(model.sections).toEqual(whole.sections);
    expect(model.pins).toEqual(whole.pins);
    expect(model.snoozed).toEqual(whole.snoozed);
  };
  const fill = (threads: number) => {
    const at = server.store.ensureProject({ name: "archive", root: join(root, "archive") });
    for (let i = 0; i < threads; i++) server.store.sendMessage({ project_id: at.id, author: { kind: "agent", host: "claude-code", session: `ses-${i % 9}-old`, name: null }, body: `Note ${i}.` });
  };
  const tooBig = () => inboxTimerStats().find((timer) => timer.name === INBOX_LIST_FRAME_TOO_BIG)?.runs ?? 0;
  return { base, fill, tooBig, reader, reads: () => reads, holdReads: (until: Promise<void> | null) => (hold = until), listen, send, poll, turn, reply, rowOf, same };
}

const WINDOW = `window=win-0123456789abcdef&permission=granted&origin=http%3A%2F%2Flocalhost&machines=1`;
const LIST = `&list=${encodeURIComponent(listQuery(false))}`;

/** A thread whose reply waits on a busy session, a window that read the list, then its stream. */
async function waiting(threads = 0) {
  const w = await world();
  w.fill(threads);
  const sent = await w.send("ses-a");
  await w.send("ses-b");
  await w.poll("ses-a", true);
  await w.reply(sent.message_id);
  await w.reader.read();
  const frames = await w.listen(WINDOW + LIST);
  // The sessions' first look, and what the window reads as it connects.
  await until(() => frames.length > 0);
  await Bun.sleep(1_200);
  const start = await w.reader.read();
  const other = createListReader<Model>(async (since) => (await (await fetch(`${w.base}${listPath(since, false)}`)).json()) as ListReadAnswer<Model>);
  await other.read();
  return { ...w, sent, frames, start, other, before: w.reads(), next: async (move: () => unknown) => {
    const heard = frames.length;
    await move();
    await until(() => frames.length > heard);
    return frames.at(-1)!.list!;
  } };
}

test("a turn that ends and one that starts bring the row on the frame, equal to a full read, with no read; an order that stands is not sent", async () => {
  const w = await waiting();
  expect(w.rowOf(w.start, w.sent.thread_id)!.delivery).toMatchObject({ reason: "working" });
  const ended = await w.next(() => w.turn("ses-a", false));
  const idle = w.reader.take(ended) as Model;
  expect(w.rowOf(idle, w.sent.thread_id)!.delivery).toMatchObject({ reason: "idle" });
  await w.same(idle);
  const started = await w.next(() => w.turn("ses-a", true));
  expect(started.delta?.order_same).toContain("sections");
  expect(started.delta?.sections).toBeUndefined();
  const working = w.reader.take(started) as Model;
  expect(w.rowOf(working, w.sent.thread_id)!.delivery).toMatchObject({ reason: "working" });
  await w.same(working);
  expect(w.reads()).toBe(w.before);
}, 30_000);

test("a frame from before the list held still fits it: a read between two frames costs the second one nothing", async () => {
  const w = await waiting();
  await w.next(() => w.turn("ses-a", false));
  const between = await w.reader.read();
  expect(w.rowOf(between, w.sent.thread_id)!.delivery).toMatchObject({ reason: "idle" });
  const frame = await w.next(() => w.turn("ses-a", true));
  await w.same(w.reader.take(frame) as Model);
  expect(w.reads()).toBe(w.before + 1);
}, 30_000);

test("a list read after a turn moved and before the windows are told is not built again: the frame names it; a window without it reads once", async () => {
  const w = await waiting();
  // Just after a look of the server's timer, so the read is answered before the next one.
  await w.next(() => w.poll("ses-c", true));
  let read: Model | null = null;
  const frame = await w.next(async () => {
    await w.turn("ses-a", false);
    read = await w.reader.read();
  });
  expect(w.rowOf(read!, w.sent.thread_id)!.delivery).toMatchObject({ reason: "idle" });
  expect(frame.delta).toBeUndefined();
  expect(w.reader.take(frame)).toBe("held");
  await w.same(read!);
  const next = await w.next(() => w.turn("ses-a", true));
  await w.same(w.reader.take(next) as Model);
  expect(w.other.take(frame)).toBeNull();
}, 30_000);

test("with a list as long as a real one, a message between two turns costs no read but its own", async () => {
  // The order of this many threads alone is past what a frame may carry.
  const w = await waiting(1_100);
  for (const busy of [false, true, false]) {
    await w.send("ses-b");
    await w.reader.read();
    const frame = await w.next(() => w.turn("ses-a", busy));
    expect(frame.delta).toBeDefined();
    await w.same(w.reader.take(frame) as Model);
  }
  expect(w.reads()).toBe(w.before + 3);
  expect(w.tooBig()).toBe(0);
}, 60_000);

test("a missed frame is noticed by the next one: one read, and the frames after it fit again", async () => {
  const w = await waiting();
  await w.next(() => w.turn("ses-a", false));
  const after = await w.next(() => w.turn("ses-a", true));
  expect(w.reader.take(after)).toBeNull();
  await w.same(await w.reader.read());
  expect(w.reads()).toBe(w.before + 1);
  const next = await w.next(() => w.turn("ses-a", false));
  await w.same(w.reader.take(next) as Model);
  expect(w.reads()).toBe(w.before + 1);
}, 30_000);

test("a read answered before a frame and landing after it gives the frame's list; one answered after it is not undone by it", async () => {
  const w = await waiting();
  let release = () => {};
  w.holdReads(new Promise((done) => (release = done)));
  const late = w.reader.read();
  await until(() => w.reads() === w.before + 1);
  await Bun.sleep(300);
  const frame = await w.next(() => w.turn("ses-a", false));
  const taken = w.reader.take(frame) as Model;
  release();
  expect(w.rowOf(await late, w.sent.thread_id)!.delivery).toMatchObject({ reason: "idle" });
  expect(await late).toBe(taken);
  w.holdReads(null);
  const newer = await w.next(() => w.turn("ses-a", true));
  const read = await w.reader.read();
  expect(w.reader.take(newer)).toBe("held");
  await w.same(read);
}, 30_000);

test("a window that names no list, and a linked machine's stream, hear what they heard before", async () => {
  const w = await world();
  await w.send("ses-a");
  const older = await w.listen(WINDOW);
  const machine = await w.listen("deliveries=1");
  await w.poll("ses-a", true);
  await until(() => older.length > 0 && machine.length > 0);
  for (const frame of [...older, ...machine]) expect(Object.keys(frame).filter((key) => !["labels", "sessions", "agents"].includes(key))).toEqual([]);
}, 20_000);
