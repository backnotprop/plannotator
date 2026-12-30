/**
 * An Archive held for a linked computer, through this Inbox's forward in process (a loopback door stands in for that
 * computer): drawn archived while it waits, still so between its landing and the next list, and open again when that
 * computer refuses it or the person takes it back.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxMachines } from "./inbox-machines";
import { InboxLinks } from "./inbox-links";

const FAR = "ibx_01K00000000000000000000000";
const TOKEN = "tok_test";
const SESSION = "srv";
const THREAD = "msg_01K00000000000000000000001";
const AT = "2026-12-24T10:00:00.000Z";
const ROW = {
  thread_id: THREAD, project_id: "prj_a", project: { id: "prj_a", name: "billing" }, section: "waiting", unread: true, unseen: 1, read_at: null, author: { kind: "agent", host: "claude-code", session: "ses_1", name: null },
  last_author: "agent", last_at: AT, created_at: AT, message_count: 1, resolved_at: null, questions: { open: 1, picked: 0, stopped: false, holds_up: [], prompt: "Ship it?" }, answered_not_sent: false, sent: null, unsent: null,
};

const waitFor = async (check: () => boolean, what: string, ms = 5_000) => {
  for (const until = Date.now() + ms; !check(); await Bun.sleep(5)) if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
};

/** The outbox wrote that it landed: nothing writes to the folder once the test ends. */
const settled = async (again: () => Promise<Response | null>, ms = 20_000) => {
  for (const until = Date.now() + ms; (await again())!.status !== 200; await Bun.sleep(20)) if (Date.now() > until) throw new Error("the press did not land");
};

let root: string;
let savedSandbox: string | undefined;
const cleanups: (() => void)[] = [];
/** What the far door answers an Archive now, and what its list says. */
let answer = 503;
let archived = false;
let cursor = 1;
let lists = 0;
let sent: Record<string, unknown>[] = [];
let listed = true;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "plannotator-held-marks-"));
  savedSandbox = process.env.PLANNOTATOR_TEST_SANDBOX;
  process.env.PLANNOTATOR_TEST_SANDBOX = "1";
  answer = 503;
  archived = false;
  cursor = 1;
  lists = 0;
  sent = [];
  listed = true;
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  if (savedSandbox === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
  else process.env.PLANNOTATOR_TEST_SANDBOX = savedSandbox;
  rmSync(root, { recursive: true, force: true });
});

/** The far machine's door: online, one open thread, and an Archive answered as `answer` says. */
function farDoor() {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
      if (req.headers.get("authorization") !== `Bearer ${TOKEN}`) return Response.json({ code: "device_token_invalid" }, { status: 401 });
      if (route === "health") return Response.json({ ok: true, inbox_id: FAR, machine_links: 1, version: "0.28.66" });
      if (route === "threads") {
        lists += 1;
        if (!listed) return Response.json({ code: "starting" }, { status: 503 });
        return Response.json({ cursor, projects: [], sections: [{ id: "waiting", threads: [{ ...ROW, resolved_at: archived ? AT : null }] }] });
      }
      if (route === "events") {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(`event: hello\ndata: {"cursor":1}\n\n`));
          },
        });
        return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
      }
      if (route === `messages/${THREAD}/resolve` || route === "projects/prj_a/resolve") {
        const body = (await req.json()) as { resolved: boolean };
        sent.push(body);
        if (answer !== 200) return Response.json({ error: "No.", code: "no" }, { status: answer });
        archived = body.resolved;
        cursor += 1;
        return Response.json({ thread: {} });
      }
      return Response.json({ code: "device_route_not_found" }, { status: 404 });
    },
  });
  cleanups.push(() => server.stop(true));
  return `http://127.0.0.1:${server.port}`;
}

async function linkedInbox() {
  const dataDir = join(root, "data");
  InboxLinks.open(dataDir).put({ id: FAR, name: "Laptop", token: TOKEN, transport: { kind: "tailnet", url: farDoor() }, device_id: null, linked_at: "2026-11-01T00:00:00Z" });
  const noop = () => {};
  const machines = createInboxMachines({
    dataDir,
    serverSession: SESSION,
    computerName: () => "Studio",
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
    ownVersions: () => ({ current: "0.28.66", latest: null }),
    timings: { silenceMs: 60_000, backoffMinMs: 50, backoffMaxMs: 200, requestMs: 2000, sendMs: 2000 },
  });
  cleanups.push(() => machines.stop());
  machines.start();
  for (let i = 0; i < 100 && machines.machinesView().find((m) => m.id === FAR)?.state !== "online"; i++) await Bun.sleep(20);
  const archive = (key: string, route = `messages/${THREAD}/resolve`) => {
    const url = new URL(`http://127.0.0.1:1/api/inbox/m/${FAR}/${route}`);
    const req = new Request(url, { method: "POST", headers: { "Content-Type": "application/json", Origin: url.origin, Host: url.host, "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ serverSession: SESSION, idempotency_key: key, resolved: true }) });
    return machines.route(req, url, "local");
  };
  const open = () => machines.rows().find((row) => row.thread_id === THREAD)?.resolved_at === null;
  const told: string[] = [];
  machines.subscribe((frame) => told.push(frame.event));
  if (listed) await waitFor(open, "the far list");
  else await waitFor(() => lists > 0, "a list asked for");
  return { archive, open, told };
}

test("held on a computer that cannot take it, then refused: archived while it waits, open again after, and the windows are told", async () => {
  const { archive, open, told } = await linkedInbox();
  const pressed = archive("k1");
  await waitFor(() => !open(), "the row drawn archived");
  expect((await pressed)!.status).toBe(202);
  expect(open()).toBe(false);
  expect(told).toContain("pins");
  told.length = 0;
  answer = 422;
  await waitFor(open, "the refused row back", 20_000);
  expect(told).toContain("pins");
}, 40_000);

test("landed: archived from the press on, with no moment open before the next list", async () => {
  const { archive, open } = await linkedInbox();
  answer = 200;
  let back = 0;
  const pressed = archive("k2");
  await waitFor(() => !open(), "the row drawn archived");
  const timer = setInterval(() => (back += Number(open())), 1);
  expect((await pressed)!.status).toBe(200);
  await Bun.sleep(100);
  clearInterval(timer);
  expect([open(), back]).toEqual([false, 0]);
});

test("a computer that still reads online: the first try and each retry name the newest message known at the press", async () => {
  const { archive } = await linkedInbox();
  expect((await archive("k3"))!.status).toBe(202);
  answer = 200;
  await waitFor(() => archived, "the retry landing", 20_000);
  await settled(() => archive("k3"));
  expect(sent.length).toBeGreaterThan(1);
  expect(sent.map((body) => body.newest_at)).toEqual(sent.map(() => AT));
}, 40_000);

test("before that computer's first list is here: a project's press sends no time, never an empty map that keeps every thread", async () => {
  listed = false;
  answer = 200;
  const { archive } = await linkedInbox();
  await settled(() => archive("k4", "projects/prj_a/resolve"));
  expect(sent[0]).not.toHaveProperty("newest_at");
}, 40_000);
