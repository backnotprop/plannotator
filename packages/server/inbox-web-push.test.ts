/**
 * Notifications on a phone whose Inbox is closed. What regresses: a push before the person allowed it, one item told
 * twice (a second look, a restart) or never (asked while this Inbox was closed, a network not back yet), a push for a
 * thread that is on a screen, or a gone phone posted to for ever.
 */
import { afterEach, expect, test } from "bun:test";
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxListRow } from "@plannotator/core/inbox-types";
import { createInboxWebPush } from "./inbox-web-push";
import type { WebPushSubscription } from "./web-push";

const roots: string[] = [];
const running: { stop(): void }[] = [];
afterEach(() => {
  for (const push of running.splice(0)) push.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const GRACE = 1_000;

/** A phone's browser: its subscription, and what it reads of a body posted to it. */
function phone(name: string) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  const subscription: WebPushSubscription = { endpoint: `https://web.push.apple.com/${name}`, keys: { p256dh: ecdh.getPublicKey("base64url"), auth: auth.toString("base64url") } };
  const open = (body: Buffer) => {
    const salt = body.subarray(0, 16);
    const theirs = body.subarray(21, 86);
    const secret = Buffer.from(hkdfSync("sha256", ecdh.computeSecret(theirs), auth, Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), theirs]), 32));
    const derive = (info: string, length: number) => Buffer.from(hkdfSync("sha256", secret, salt, `Content-Encoding: ${info}\0`, length));
    const decipher = createDecipheriv("aes-128-gcm", derive("aes128gcm", 16), derive("nonce", 12));
    decipher.setAuthTag(body.subarray(-16));
    const text = Buffer.concat([decipher.update(body.subarray(86, -16)), decipher.final()]);
    return JSON.parse(text.subarray(0, text.lastIndexOf(2)).toString()) as { title: string; body: string; tag: string; thread: string | null; badge: number };
  };
  return { subscription, open };
}

function world() {
  const root = mkdtempSync(join(tmpdir(), "plannotator-web-push-"));
  roots.push(root);
  const file = join(root, "inbox", "web-push.json");
  const phones = [phone("one"), phone("two")];
  const state = {
    at: 1_000_000,
    enabled: true,
    questions: [] as { id: string; thread: { id: string }; command_preview?: string }[],
    snoozed: new Set<string>(),
    /** A sleeping linked computer's last list: what happened there since is not in it. */
    stale: false,
    rows: new Map<string, Partial<InboxListRow>>(),
    answer: (_endpoint: string): number => 201,
  };
  const got: { to: string; title: string; body: string; thread: string | null; badge: number }[] = [];
  let posts = 0;
  const start = () => {
    const push = createInboxWebPush({
      file,
      enabled: () => state.enabled,
      queue: async () => state.questions.filter((q) => state.stale || !state.snoozed.has(q.thread.id)),
      snoozed: () => state.snoozed,
      rows: () => [...state.rows.values()] as InboxListRow[],
      held: () => new Set(),
      now: () => state.at,
      graceMs: GRACE,
      retryAfterMs: [1, 1],
      fetch: (async (url: string, init: RequestInit) => {
        posts++;
        const status = state.answer(url);
        const device = phones.find((p) => p.subscription.endpoint === url)!;
        if (status === 201) {
          const { title, body, thread, badge } = device.open(Buffer.from(init.body as Uint8Array));
          got.push({ to: url.split("/").at(-1)!, title, body, thread, badge });
        }
        return new Response(null, { status });
      }) as unknown as typeof fetch,
    });
    running.push(push);
    return push;
  };
  const row = (thread: string, unseen = 1) => state.rows.set(thread, { thread_id: thread, unseen, resolved_at: null, subject: "Retry jitter", section: "quiet", project: { name: "billing-svc" } as InboxListRow["project"] });
  const message = (id: string, thread: string, more = {}) => ({ kind: "message", first: true, message: { id, thread_id: thread, author: { kind: "agent", host: "claude-code", session: "s1", name: "Claude Code" }, resolved_at: null, ...more } });
  /** An agent's question, as the store and the event stream bring it. */
  const ask = (push: ReturnType<typeof start>, id: string, thread = id) => {
    row(thread);
    state.questions.push({ id: `${id}/q1`, thread: { id: thread } });
    push.observe(message(id, thread));
    push.observe({ kind: "question", question: { message_id: id } });
  };
  /** The grace is over and one look has run, its pushes answered. */
  const settle = async (push: ReturnType<typeof start>) => {
    state.at += GRACE;
    await push.look();
    await new Promise((done) => setTimeout(done, 25));
  };
  return { file, phones, state, got, posts: () => posts, start, row, message, ask, settle };
}

test("nothing is sent, or saved, before a phone subscribed; what waited already is not news to it", async () => {
  const w = world();
  const push = w.start();
  w.ask(push, "msg_1");
  await w.settle(push);
  expect(w.posts()).toBe(0);
  expect(existsSync(w.file)).toBe(false);
  await push.add(w.phones[0]!.subscription);
  await w.settle(push);
  expect(w.posts()).toBe(0);
  expect(statSync(w.file).mode & 0o777).toBe(0o600);
});

test("a question reaches each phone once: not again at a later look, nor after a restart", async () => {
  const w = world();
  const push = w.start();
  for (const p of w.phones) await push.add(p.subscription);
  await push.add(w.phones[0]!.subscription);
  w.ask(push, "msg_1");
  await push.look();
  expect(w.posts()).toBe(0);
  await w.settle(push);
  expect(w.got).toEqual(["one", "two"].map((to) => ({ to, title: "1 waiting on you", body: "Open the thread in Plannotator Inbox.", thread: "msg_1", badge: 1 })));
  await w.settle(push);
  push.stop();
  const again = w.start();
  await w.settle(again);
  expect(w.posts()).toBe(2);
  // Asked while this Inbox was closed: told at the next start.
  again.stop();
  w.row("msg_2");
  w.state.questions.push({ id: "msg_2/q1", thread: { id: "msg_2" } });
  await w.settle(w.start());
  expect(w.got.slice(2).map((n) => [n.to, n.title, n.thread])).toEqual([["one", "2 waiting on you", "msg_2"], ["two", "2 waiting on you", "msg_2"]]);
});

test("a new thread and a failed turn say so; one that asks a coordinator, or a plain reply, says nothing", async () => {
  const w = world();
  const push = w.start();
  await push.add(w.phones[0]!.subscription);
  w.row("msg_1");
  push.observe(w.message("msg_1", "msg_1"));
  await w.settle(push);
  expect(w.got.map((n) => [n.title, n.body])).toEqual([["billing-svc: Claude Code started a thread", "Retry jitter"]]);
  push.observe(w.message("msg_2", "msg_1"));
  w.row("msg_3");
  push.observe(w.message("msg_3", "msg_3"));
  push.observe({ kind: "question", question: { message_id: "msg_3" } });
  await w.settle(push);
  expect(w.got.length).toBe(1);
  push.observe(w.message("msg_4", "msg_1", { turn_error: true }));
  await w.settle(push);
  expect(w.got.at(-1)!.title).toBe("billing-svc: Claude Code couldn't answer");
});

test("a thread seen on any screen meanwhile does not ring", async () => {
  const w = world();
  const push = w.start();
  await push.add(w.phones[0]!.subscription);
  w.ask(push, "msg_1");
  w.row("msg_1", 0);
  await w.settle(push);
  await w.settle(push);
  expect(w.posts()).toBe(0);
});

test("turned off, nothing is sent, and turning it on again does not send what came meanwhile", async () => {
  const w = world();
  const push = w.start();
  await push.add(w.phones[0]!.subscription);
  w.state.enabled = false;
  w.ask(push, "msg_1");
  await w.settle(push);
  w.state.enabled = true;
  await w.settle(push);
  expect(w.posts()).toBe(0);
});

test("a snoozed thread's question is told when the thread comes back", async () => {
  const w = world();
  const push = w.start();
  await push.add(w.phones[0]!.subscription);
  w.ask(push, "msg_1");
  await w.settle(push);
  w.state.snoozed.add("msg_1");
  await w.settle(push);
  expect(w.got.length).toBe(1);
  w.state.snoozed.clear();
  await w.settle(push);
  await w.settle(push);
  expect(w.got.length).toBe(2);
});

test("snoozed on a linked computer that then sleeps: its last list still holds the question, and nothing rings until the snooze ends", async () => {
  const w = world();
  const push = w.start();
  await push.add(w.phones[0]!.subscription);
  w.ask(push, "msg_1");
  await w.settle(push);
  w.state.stale = true;
  w.state.snoozed.add("msg_1");
  for (let look = 0; look < 4; look++) await w.settle(push);
  expect(w.got.length).toBe(1);
  // Another question's push does not count it either.
  w.ask(push, "msg_2");
  await w.settle(push);
  expect(w.got.slice(1).map((n) => [n.title, n.thread])).toEqual([["1 waiting on you", "msg_2"]]);
  w.state.snoozed.clear();
  for (let look = 0; look < 3; look++) await w.settle(push);
  expect(w.got.length).toBe(3);
});

test("a list that loses a question told before and brings it back never rings twice: weeks later, after a restart, with a new phone", async () => {
  const w = world();
  const DAY = 24 * 60 * 60 * 1000;
  let push = w.start();
  await push.add(w.phones[0]!.subscription);
  w.ask(push, "msg_1");
  await w.settle(push);
  expect(w.posts()).toBe(1);
  const listed = w.state.questions;
  const away = async () => {
    w.state.questions = [];
    await w.settle(push);
  };
  const back = async () => {
    w.state.questions = listed;
    await w.settle(push);
    await w.settle(push);
    expect(w.posts()).toBe(1);
  };
  await away();
  await back();
  // Told 40 days ago, waiting all along, then its computer unlinked or asleep for a while.
  for (let day = 0; day < 40; day++) {
    w.state.at += DAY;
    await push.look();
  }
  push.stop();
  push = w.start();
  await away();
  await back();
  // The only phone goes and subscribes anew while that computer is away.
  w.state.questions = [];
  w.state.answer = () => 410;
  w.row("msg_2");
  push.observe(w.message("msg_2", "msg_2"));
  await w.settle(push);
  expect([push.phones(), w.posts()]).toEqual([0, 2]);
  w.state.answer = () => 201;
  await push.add(w.phones[1]!.subscription);
  w.state.questions = listed;
  await w.settle(push);
  await w.settle(push);
  expect(w.posts()).toBe(2);
});

test("a phone whose subscription is gone is forgotten, after a restart too; the other still hears", async () => {
  const w = world();
  const push = w.start();
  for (const p of w.phones) await push.add(p.subscription);
  w.state.answer = (url) => (url.endsWith("/one") ? 410 : 201);
  w.ask(push, "msg_1");
  await w.settle(push);
  expect(push.phones()).toBe(1);
  push.stop();
  const again = w.start();
  expect(again.phones()).toBe(1);
  w.ask(again, "msg_2");
  await w.settle(again);
  expect(w.got.map((n) => n.to)).toEqual(["two", "two"]);
  expect(w.posts()).toBe(3);
});

test("a network not back yet is tried again; no answer in time is not, since it may have arrived", async () => {
  const w = world();
  const push = w.start();
  await push.add(w.phones[0]!.subscription);
  let tries = 0;
  w.state.answer = () => {
    if (++tries === 1) throw new TypeError("unreachable");
    return 201;
  };
  w.ask(push, "msg_1");
  await w.settle(push);
  expect(w.got.length).toBe(1);
  w.state.answer = () => {
    throw new DOMException("late", "TimeoutError");
  };
  const before = w.posts();
  w.ask(push, "msg_2");
  await w.settle(push);
  expect(w.posts()).toBe(before + 1);
});
