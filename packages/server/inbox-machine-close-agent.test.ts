/**
 * Asking a linked computer to close an agent there (`closeAgent`, inbox-machines.ts), over the real link to a stand-in
 * far door on loopback. What regresses: an older Plannotator there read as "closed" or as a broken one (it has no such
 * route, so the person is told to update it), its refusal losing its code, or an odd answer taken for a close.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxMachines } from "./inbox-machines";
import { InboxLinks } from "./inbox-links";

const FAR = "ibx_01K00000000000000000000000";
let root: string;
const savedSandbox = process.env.PLANNOTATOR_TEST_SANDBOX;
const cleanups: (() => void)[] = [];
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-machine-close-")));
  process.env.PLANNOTATOR_TEST_SANDBOX = "1";
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  if (savedSandbox === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
  else process.env.PLANNOTATOR_TEST_SANDBOX = savedSandbox;
  rmSync(root, { recursive: true, force: true });
});

/** This Inbox linked to a computer whose door answers `agent-close` with `answer` (null: an older one, no such route). */
async function linked(answer: { status: number; body: unknown } | null, look: unknown = null) {
  const door = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch(req) {
      const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
      if (route === "health") return Response.json({ ok: true, inbox_id: FAR, machine_links: 1, version: "0.28.70" });
      if (route === "threads") return Response.json({ cursor: 1, sections: [], projects: [], marks: [] });
      if (route === "events") return new Response(new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new TextEncoder().encode(`event: hello\ndata: {"cursor":1}\n\n`)) }), { headers: { "Content-Type": "text/event-stream" } });
      if (route === "agent-look" && look) return Response.json(look);
      if (route === "agent-close" && answer) return Response.json(answer.body, { status: answer.status });
      return Response.json({ error: "Unknown route.", code: "device_route_not_found" }, { status: 404 });
    },
  });
  cleanups.push(() => door.stop(true));
  const dataDir = join(root, "data");
  InboxLinks.open(dataDir).put({ id: FAR, name: "Mini", token: "tok_test", transport: { kind: "tailnet", url: `http://127.0.0.1:${door.port}` }, device_id: null, linked_at: "2026-11-01T00:00:00Z" });
  const noop = () => {};
  const machines = createInboxMachines({
    dataDir,
    serverSession: "srv",
    computerName: () => "Studio",
    door: { openMachineOffer: () => ({ secret: "s", code: "000000", expires_at: "" }), offerDevice: () => null, closeMachineOffer: () => null, openIntroductionOffer: () => ({ secret: "s", expires_at: "" }), introduction: () => null, settleIntroduction: noop, dropIntroductions: noop, revokeDevice: noop, tailnetAddress: () => null, tailnetError: () => null, publishTailnet: () => ({ ok: false, message: "no" }), closeTailnetIfUnused: noop },
    readBody: async (req) => ((await req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    holds: () => false,
    ownVersions: () => ({ current: "0.28.70", latest: null }),
    timings: { silenceMs: 60_000, backoffMinMs: 50, backoffMaxMs: 200, requestMs: 2000, sendMs: 2000 },
  });
  cleanups.push(() => machines.stop());
  machines.start();
  for (let i = 0; i < 100 && machines.machinesView().find((m) => m.id === FAR)?.state !== "online"; i++) await Bun.sleep(20);
  return { door, machines, close: () => machines.closeAgent(FAR, "ses-1").then((closed) => closed as unknown, (error: { code?: string; message: string }) => [error.code, error.message.startsWith("On Mini: ")]) };
}

test("an older Plannotator there has no such route: it needs an update", async () => {
  expect(await (await linked(null)).close()).toEqual(["machine_needs_update", false]);
});

test("its refusal keeps its code, named as that computer's; its close is its own word, anything odd in it dropped", async () => {
  expect(await (await linked({ status: 400, body: { error: "Its agent is in the middle of a turn.", code: "agent_working" } })).close()).toEqual(["agent_working", true]);
  expect(await (await linked({ status: 200, body: { closed: true, left: "shell", runs_in: { in: "rex", app: "a\nb" }, extra: 1 } })).close()).toEqual({ closed: true, left: "shell", runs_in: { in: "rex" } });
  expect(await (await linked({ status: 200, body: { ok: true } })).close()).toEqual(["close_failed", true]);
});

test("its word on one agent: past its list's cap, where it runs and what it owes there; an older one says so", async () => {
  const thread = "msg_01K00000000000000000000000";
  const agent = { id: "a1", session: "ses-1", host: "codex", state: "idle", live: true, runs_in: { in: "rex" } };
  const { machines } = await linked(null, { agent, owes: { id: thread, name: "Docs", waits: true } });
  expect(await machines.lookAtAgent(FAR, ["ses-1"])).toMatchObject({ agent: { session: "ses-1", runs_in: { in: "rex" } }, owes: { id: thread, name: "Docs", waits: true } });
  expect(await (await linked(null)).machines.lookAtAgent(FAR, ["ses-1"])).toBe("older");
});

test("away: refused at once, never held for later", async () => {
  const { door, machines, close } = await linked({ status: 200, body: { closed: true } });
  await door.stop(true);
  for (let i = 0; i < 200 && machines.machinesView().find((m) => m.id === FAR)?.state === "online"; i++) await Bun.sleep(20);
  expect(await close()).toEqual(["machine_offline", false]);
});
