/**
 * Send later's clock and records (inbox-later.ts), with a fake clock and a stand-in for the Send that keeps the
 * store's one rule this leans on: a second write with the same idempotency key answers the message the first wrote.
 * What regresses: sent before its time, sent twice (restart mid-send, two Inboxes, a retry), an edit or cancel at the
 * due second that changes what already went, a command's words going without the person's OK.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxLater, type InboxLaterThreadState } from "./inbox-later";

let dir: string;
let clock: number;
let written: Map<string, { id: string; body: Record<string, unknown> }>;
let calls: number;
let thread: InboxLaterThreadState;
let hold: Promise<void> | null;

const T0 = Date.parse("2026-12-17T10:00:00Z");
const person = { kind: "person" as const };

const make = () =>
  createInboxLater({
    dir,
    now: () => clock,
    threadState: () => thread,
    threadOf: (id) => (id === "msg_a" ? "msg_root" : null),
    send: async (_path, body) => {
      calls++;
      if (hold) await hold;
      const key = String(body.idempotency_key);
      const was = written.get(key);
      if (was) return { status: 200, body: { reply: { id: was.id, thread_id: "msg_root" }, replayed: true } };
      const id = `msg_${written.size + 1}`;
      written.set(key, { id, body });
      return { status: 200, body: { reply: { id, thread_id: "msg_root" }, replayed: false } };
    },
  });

const reply = (words: string, at = T0 + 3_600_000) => ({ kind: "reply", message_id: "msg_a", send_at: new Date(at).toISOString(), request: { words, questions: [], serverSession: "old", clear_draft: "x" } });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "later-"));
  clock = T0;
  written = new Map();
  calls = 0;
  thread = "open";
  hold = null;
});
afterEach(() => {
  hold = null;
});

test("nothing goes before its time; at its time it goes once, with the Send's words and not that moment's fields", async () => {
  const later = make();
  const row = later.create(reply("Ship it"), person);
  clock = T0 + 3_599_000;
  await later.check();
  expect(calls).toBe(0);
  clock = T0 + 3_600_000;
  await later.check();
  await later.check();
  expect(written.size).toBe(1);
  const sent = [...written.values()][0]!.body;
  expect(sent.words).toBe("Ship it");
  expect(sent.clear_draft).toBeUndefined();
  expect(later.get(row.id).state).toBe("sent");
  expect(later.get(row.id).sent?.late).toBeUndefined();
});

test("the Inbox was closed past its time: it goes at the next start, once, and says it was late", async () => {
  make().create(reply("Morning"), person);
  clock = T0 + 5 * 3_600_000;
  const again = make();
  await again.check();
  const [row] = again.list();
  expect(written.size).toBe(1);
  expect(row!.state).toBe("sent");
  expect(row!.sent?.late).toBe(true);
});

test("a restart in the middle of a send, and two Inboxes at once: still one message", async () => {
  make().create(reply("Once"), person);
  clock = T0 + 3_600_000;
  let release!: () => void;
  hold = new Promise((resolve) => (release = resolve));
  const first = make();
  const firstCheck = first.check();
  // The first never hears its answer (it stopped); a second Inbox on the same folder starts and sends again.
  const second = make();
  expect(second.list()[0]!.state).toBe("sending");
  const secondCheck = second.check();
  release();
  await Promise.all([firstCheck, secondCheck]);
  expect(calls).toBe(2);
  expect(written.size).toBe(1);
  expect(make().list()[0]!.state).toBe("sent");
});

test("cancel and edit at the due second: before the send they win, after it they are refused", async () => {
  const later = make();
  const early = later.create(reply("First words"), person);
  clock = T0 + 3_600_000;
  await later.act(early.id, { op: "edit", words: "Second words" }, person);
  await later.check();
  expect([...written.values()][0]!.body.words).toBe("Second words");

  const racing = later.create(reply("Racing", clock + 60_000), person);
  clock += 60_000;
  let release!: () => void;
  hold = new Promise((resolve) => (release = resolve));
  const going = later.check();
  const cancel = await later.route(new Request("http://x/api/inbox/later/" + racing.id, { method: "POST" }), new URL("http://x/api/inbox/later/" + racing.id), async () => ({ op: "cancel" }), () => true);
  expect(cancel!.status).toBe(409);
  release();
  await going;
  expect(later.get(racing.id).state).toBe("sent");

  const kept = later.create(reply("Keep me", clock + 60_000), person);
  const { cancelled } = await later.act(kept.id, { op: "cancel" }, person);
  expect(cancelled!.words).toBe("Keep me");
  clock += 120_000;
  await make().check();
  expect([...written.values()].some((w) => w.body.words === "Keep me")).toBe(false);
});

test("a window still showing a cancelled one reads it as gone with its last state, not a 404, after a restart too", async () => {
  const later = make();
  const kept = later.create(reply("Cancel me"), person);
  await later.act(kept.id, { op: "cancel" }, person);
  for (const each of [later, make()]) {
    const url = new URL(`http://x/api/inbox/later/${kept.id}`);
    const res = await each.route(new Request(url, { method: "GET" }), url, async () => ({}), () => true);
    expect(res!.status).toBe(200);
    expect(await res!.json()).toMatchObject({ later: null, cancelled: { id: kept.id, state: "waiting", words: "Cancel me" } });
  }
  const none = new URL("http://x/api/inbox/later/ltr_neverwas");
  expect((await later.route(new Request(none, { method: "GET" }), none, async () => ({}), () => true))!.status).toBe(404);
});

test("a command's words wait for the person's OK, and only the person can give it", async () => {
  const later = make();
  const row = later.create(reply("From an agent"), { kind: "command", name: "Charlie Dunn" });
  clock = T0 + 7_200_000;
  await later.check();
  expect(calls).toBe(0);
  await expect(later.act(row.id, { op: "ok" }, { kind: "command", name: "Charlie Dunn" })).rejects.toThrow();
  // A command that rewords the person's own message puts it back behind their OK.
  const own = later.create(reply("Mine", clock + 60_000), person);
  await later.act(own.id, { op: "edit", words: "Changed by an agent" }, { kind: "command", name: "Charlie Dunn" });
  clock += 120_000;
  await later.check();
  expect(calls).toBe(0);
  await later.act(row.id, { op: "ok" }, person);
  expect(written.size).toBe(1);
});

test("the thread was archived meanwhile: kept, marked couldn't be sent, and Try again sends it there", async () => {
  const later = make();
  const row = later.create(reply("Still want this"), person);
  thread = "archived";
  clock = T0 + 3_600_000;
  await later.check();
  expect(later.get(row.id).state).toBe("failed");
  expect(later.get(row.id).failed?.code).toBe("thread_archived");
  expect(later.uploads()).toEqual([]);
  await later.act(row.id, { op: "retry" }, person);
  expect(later.get(row.id).state).toBe("sent");
  expect(written.size).toBe(1);
});

test("a time is a moment: an offset is kept as the same instant, a past time is refused", async () => {
  const later = make();
  const row = later.create({ ...reply("tz"), send_at: "2026-12-17T06:00:00-05:00" }, person);
  expect(row.send_at).toBe("2026-12-17T11:00:00.000Z");
  expect(() => later.create(reply("past", T0 - 1), person)).toThrow("already passed");
});
