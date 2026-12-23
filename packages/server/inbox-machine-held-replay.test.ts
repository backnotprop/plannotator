/**
 * A window's write to another linked machine sent again under its key, through this Inbox's forward, in process: a
 * loopback door stands in for the far machine (PLANNOTATOR_TEST_SANDBOX lets the transport take it). The window's
 * picture and film comment rows rely on what this answers (packages/inbox/heldRowComment.ts): a key already
 * delivered answers the far door's stored 200 again; a key already refused answers its stored refusal again, marked
 * `X-Plannotator-Outbox: refused`; this Inbox's own refusal before the outbox (a page out of date) carries no such
 * mark and leaves the write as it was. Neither replay reaches the far door again.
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

let root: string;
let savedSandbox: string | undefined;
const cleanups: (() => void)[] = [];
/** The comment writes the far door was asked, by idempotency key. */
let writes: string[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "plannotator-held-replay-"));
  savedSandbox = process.env.PLANNOTATOR_TEST_SANDBOX;
  process.env.PLANNOTATOR_TEST_SANDBOX = "1";
  writes = [];
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  if (savedSandbox === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
  else process.env.PLANNOTATOR_TEST_SANDBOX = savedSandbox;
  rmSync(root, { recursive: true, force: true });
});

/** The far machine's door: online (health, list, stream); a comment is taken, or refused when its words say so. */
function farDoor() {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
      if (req.headers.get("authorization") !== `Bearer ${TOKEN}`) return Response.json({ code: "device_token_invalid" }, { status: 401 });
      if (route === "health") return Response.json({ ok: true, inbox_id: FAR, machine_links: 1, version: "0.28.66" });
      if (route === "threads") return Response.json({ cursor: 0, sections: [], projects: [] });
      if (route === "events") {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(`event: hello\ndata: {"cursor":0}\n\n`));
          },
        });
        return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
      }
      if (route === "annotations" && req.method === "POST") {
        const body = (await req.json()) as { idempotency_key: string; annotation: { id: string; text: string } };
        writes.push(body.idempotency_key);
        if (body.annotation.text === "refuse") return Response.json({ error: "That file is gone on Laptop.", code: "attachment_gone" }, { status: 422 });
        return Response.json({ annotation: { id: body.annotation.id, annotation: body.annotation } });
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
  /** The window's comment on a file of that machine, under `key`. */
  const comment = async (key: string, text: string, serverSession = SESSION) => {
    const url = new URL(`http://127.0.0.1:1/api/inbox/m/${FAR}/annotations`);
    const body = { serverSession, idempotency_key: key, attachment_id: "att_01K7DDDDDDDDDDDDDDDDDDDDDD", version: "current", annotation: { id: `ann-${key}`, type: "COMMENT", text } };
    const req = new Request(url, { method: "POST", headers: { "Content-Type": "application/json", Origin: url.origin, Host: url.host, "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify(body) });
    const answer = (await machines.route(req, url, "local"))!;
    return { status: answer.status, outbox: answer.headers.get("X-Plannotator-Outbox"), replayed: answer.headers.get("Idempotent-Replayed"), body: (await answer.json()) as Record<string, unknown> };
  };
  return { comment };
}

test("a key already delivered: sent again, it answers the far door's stored 200 and reaches the far door no more", async () => {
  const { comment } = await linkedInbox();
  const first = await comment("k1", "The legend is cut off.");
  expect([first.status, first.outbox]).toEqual([200, "delivered"]);
  const again = await comment("k1", "The legend is cut off.");
  expect([again.status, again.outbox, again.replayed]).toEqual([200, "delivered", "true"]);
  expect((again.body.annotation as { id: string }).id).toBe("ann-k1");
  expect(writes).toEqual(["k1"]);
});

test("a key already refused: sent again, it answers the stored refusal marked as the outbox's, and reaches the far door no more", async () => {
  const { comment } = await linkedInbox();
  const first = await comment("k2", "refuse");
  expect([first.status, first.outbox]).toEqual([422, "refused"]);
  const again = await comment("k2", "refuse");
  expect([again.status, again.outbox, again.replayed]).toEqual([422, "refused", "true"]);
  expect(again.body.code).toBe("attachment_gone");
  expect(writes).toEqual(["k2"]);
});

test("this Inbox's own refusal before the outbox (the page out of date) is not marked as the outbox's, and the key's write stands", async () => {
  const { comment } = await linkedInbox();
  expect((await comment("k3", "The axis labels overlap.")).status).toBe(200);
  const stale = await comment("k3", "The axis labels overlap.", "an-earlier-run");
  expect([stale.status, stale.outbox]).toEqual([409, null]);
  const again = await comment("k3", "The axis labels overlap.");
  expect([again.status, again.outbox, again.replayed]).toEqual([200, "delivered", "true"]);
  expect(writes).toEqual(["k3"]);
});
