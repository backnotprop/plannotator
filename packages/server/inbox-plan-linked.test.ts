/**
 * A plan card's Start or Send back pressed in this window on a linked computer's thread, through this Inbox's real
 * forward and outbox (inbox-machines.ts) to a stand-in far door on loopback that can go away and come back
 * (PLANNOTATOR_TEST_SANDBOX lets the transport take it). Only the last test starts an Inbox (a temp data dir, loopback),
 * for its own reply route's refusal of a `plan` no window sent.
 *
 * What regresses: the reply's `plan` dropped on the way, so that computer writes a plain reply (or refuses an empty one)
 * and never starts the plan; the press sent without the window's mark, so that computer refuses it as an agent's call
 * (a plan's answer is the person's only, inbox.ts `answeredFromWindow`); a Send back pressed while it is away held
 * without its plan, or sent twice when it is back. That computer's own route (shared/inbox/plan-reply.ts) is
 * store-plan.test.ts's.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startInboxServer } from "./inbox";
import { createInboxMachines } from "./inbox-machines";
import { InboxLinks } from "./inbox-links";
import { MACHINE_WINDOW_HEADER } from "./inbox-outbox";

const FAR = "ibx_01K00000000000000000000000";
const TOKEN = "tok_test";
const SESSION = "srv";
const PLAN = "msg_01K0000000000000000000PLAN";

let root: string;
let savedSandbox: string | undefined;
const cleanups: (() => void)[] = [];

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-plan-forward-")));
  savedSandbox = process.env.PLANNOTATOR_TEST_SANDBOX;
  process.env.PLANNOTATOR_TEST_SANDBOX = "1";
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  if (savedSandbox === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
  else process.env.PLANNOTATOR_TEST_SANDBOX = savedSandbox;
  rmSync(root, { recursive: true, force: true });
});

/** Studio's door, where the plan's thread lives: it answers a reply as its reply route does; `away()` drops its line. */
function studioDoor() {
  const state = { down: false, writes: [] as { route: string; body: Record<string, unknown>; window: boolean }[] };
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
      if (state.down) return new Response("away", { status: 503 });
      if (req.headers.get("authorization") !== `Bearer ${TOKEN}`) return Response.json({ code: "device_token_invalid" }, { status: 401 });
      if (route === "health") return Response.json({ ok: true, inbox_id: FAR, machine_links: 1, version: "0.29.9" });
      if (route === "threads") return Response.json({ cursor: 1, sections: [], projects: [], marks: [] });
      if (route === "events") {
        const body = new ReadableStream<Uint8Array>({
          start: (c) => {
            streams.add(c);
            c.enqueue(new TextEncoder().encode(`event: hello\ndata: {"cursor":1}\n\n`));
          },
        });
        return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
      }
      if (req.method === "POST") {
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
        state.writes.push({ route, body, window: req.headers.get(MACHINE_WINDOW_HEADER) === "1" });
        const plan = body.plan as { outcome: string } | undefined;
        return Response.json({ reply: { id: `msg_reply_${state.writes.length}`, plan_result: plan ? { message_id: PLAN, outcome: plan.outcome, version: 1 } : null } });
      }
      return Response.json({ code: "device_route_not_found" }, { status: 404 });
    },
  });
  cleanups.push(() => server.stop(true));
  return {
    url: `http://127.0.0.1:${server.port}`,
    state,
    away() {
      state.down = true;
      for (const c of streams) c.close();
      streams.clear();
    },
    back() {
      state.down = false;
    },
  };
}

/** This Inbox (Laptop) with Studio linked. */
function laptop(url: string) {
  const dataDir = join(root, "data");
  InboxLinks.open(dataDir).put({ id: FAR, name: "Studio", token: TOKEN, transport: { kind: "tailnet", url }, device_id: null, linked_at: "2026-11-01T00:00:00Z" });
  const noop = () => {};
  const machines = createInboxMachines({
    dataDir,
    serverSession: SESSION,
    computerName: () => "Laptop",
    door: {
      openMachineOffer: () => ({ secret: "s", code: "000000", expires_at: "" }),
      offerDevice: () => null,
      closeMachineOffer: () => null,
      openIntroductionOffer: () => ({ secret: "s", expires_at: "" }),
      introduction: () => null,
      settleIntroduction: noop,
      dropIntroductions: noop,
      revokeDevice: noop,
      tailnetAddress: () => null,
      tailnetError: () => null,
      publishTailnet: () => ({ ok: false, message: "no" }),
      closeTailnetIfUnused: noop,
    },
    readBody: async (req) => ((await req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    holds: () => false,
    ownVersions: () => ({ current: "0.29.9", latest: null }),
    timings: { silenceMs: 60_000, backoffMinMs: 50, backoffMaxMs: 200, requestMs: 1000, sendMs: 1000 },
  });
  cleanups.push(() => machines.stop());
  machines.start();
  /** A press in this window (its Origin and this run's serverSession). */
  const press = async (path: string, body: Record<string, unknown>) => {
    const url = new URL(`http://127.0.0.1:1${path}`);
    const headers = { Host: "127.0.0.1:1", Origin: "http://127.0.0.1:1", "Content-Type": "application/json" };
    const answer = (await machines.route(new Request(url, { method: "POST", headers, body: JSON.stringify({ serverSession: SESSION, ...body }) }), url, "local"))!;
    return { status: answer.status, body: (await answer.json().catch(() => null)) as Record<string, any> };
  };
  const studio = () => machines.machinesView().find((m) => m.id === FAR);
  return { press, studio };
}

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(20);
  if (!check()) throw new Error(`never: ${what}`);
}

const REPLY = `/api/inbox/m/${FAR}/messages/${PLAN}/reply`;

test("Start pressed here goes to Studio's reply route at the press, with its plan and the window's mark; its answer is Studio's", async () => {
  const door = studioDoor();
  const { press, studio } = laptop(door.url);
  await until(() => studio()?.state === "online", "Studio online");
  const started = await press(REPLY, { idempotency_key: "start-1", words: "", questions: [], plan: { outcome: "start" }, seen_through_seq: 1 });
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  expect(started.body.reply.plan_result).toMatchObject({ message_id: PLAN, outcome: "start" });
  expect(door.state.writes.map((w) => [w.route, w.body.plan, w.body.idempotency_key, w.body.serverSession, w.window])).toEqual([
    [`messages/${PLAN}/reply`, { outcome: "start" }, "start-1", undefined, true],
  ]);
});

test("Send back pressed while Studio is away is held with its plan and its comments, and goes once when Studio is back", async () => {
  const door = studioDoor();
  door.away();
  const { press, studio } = laptop(door.url);
  await Bun.sleep(100);
  expect(studio()?.state).not.toBe("online");
  const held = await press(REPLY, { idempotency_key: "back-1", words: "", questions: [], feedback: "Why 05:30?", annotation_ids: ["ann-1"], plan: { outcome: "send_back" }, seen_through_seq: 1 });
  expect(held.status).toBe(202);
  expect(door.state.writes).toHaveLength(0);
  door.back();
  await until(() => door.state.writes.length > 0, "the held Send back delivered");
  await Bun.sleep(150);
  expect(door.state.writes.map((w) => [w.route, w.body.plan, w.body.feedback, w.body.annotation_ids, w.window])).toEqual([
    [`messages/${PLAN}/reply`, { outcome: "send_back" }, "Why 05:30?", ["ann-1"], true],
  ]);
});

test("this Inbox's own reply route refuses a bare local `plan` (an agent's call, no window) with the plan's words", async () => {
  const server = await startInboxServer({ dataDir: join(root, "own"), binaryPath: null });
  cleanups.push(() => server.stop());
  const answer = await fetch(`http://127.0.0.1:${server.port}/api/inbox/messages/${PLAN}/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: "agent-1", words: "", questions: [], plan: { outcome: "start", message_id: PLAN } }),
  });
  expect(answer.status).toBe(403);
  expect(await answer.json()).toEqual({ error: "A plan is started or sent back in the Inbox window.", code: "window_only" });
});
