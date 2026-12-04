/**
 * Two Inboxes on one computer (WSL and Windows, say) link both ways over loopback, with no Tailscale, outside a test
 * sandbox; and nothing that did not come from this same computer can make a link loopback (docs/agent-guides/
 * inbox-machines.md). Each Inbox here is the real door (inbox-devices.ts) and the real coordinator (inbox-machines.ts)
 * behind an in-process 127.0.0.1 listener standing in for its window port. The address checks read an injected
 * released env (`addressCheckEnv: {}`); the process's own test sandbox flag is left as it is.
 * What regresses: a loopback address taken from a pasted code, a broker, an agent's request or the owner's page over
 * the tailnet; a loopback link-back taken over the tailnet's door listener, through a proxy, or for a device paired
 * that way; a typed `localhost:<port>` refused; a link on one computer asking Tailscale for its way back, or leaving
 * the "not on your tailnet" callout; a saved loopback link lost at a restart.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { createInboxDevices } from "./inbox-devices";
import { buildLinkOffer, InboxLinks } from "./inbox-links";
import { createInboxMachines, type InboxMachines } from "./inbox-machines";
import { MACHINE_LINKS_PROTOCOL } from "./inbox-peer-link";
import { cameFromThisComputer } from "./inbox-same-computer";
import { checkTailnetAddress, type AddressSource } from "./inbox-transport-tailnet";

const SESSION = "srv_session";
const RELEASED = {};
type Json = Record<string, any>;

let root: string;
const cleanups: (() => void)[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "plannotator-link-same-computer-"));
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const readBody = async (req: Request) => ((await req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;

/** A route's answer, or its refusal as inbox.ts answers one (a `validation_error` is 422). */
async function answered(run: () => Promise<Response | null>): Promise<Response> {
  try {
    return (await run()) ?? Response.json({ code: "not_found" }, { status: 404 });
  } catch (error) {
    if (!(error instanceof InboxError)) throw error;
    return Response.json({ error: error.message, code: error.code }, { status: error.code === "validation_error" ? 422 : 409 });
  }
}

/** One Inbox: its door and coordinator behind a loopback listener (its window port), and the `tailscale` calls it made. */
function inbox(name: string, addressCheckEnv: Record<string, string | undefined> = RELEASED) {
  const dataDir = join(root, name);
  let port = 0;
  let machines: InboxMachines | null = null;
  const tailscaleCalls: string[][] = [];
  const devices = createInboxDevices({
    dataDir,
    serverSession: SESSION,
    port: () => port,
    registry: () => ({ v: 1, pid: process.pid, port, url: "", version: "dev", token: "t".repeat(64), serverSession: SESSION, startedAt: "" }),
    readBody,
    // The window's own answers the door hands a machine's request to.
    dispatch: async (req) => {
      const path = new URL(req.url).pathname;
      if (path === "/api/inbox/health") return Response.json({ ok: true, inbox_id: machines!.selfId, machine_links: MACHINE_LINKS_PROTOCOL, version: "0.28.90" });
      if (path === "/api/inbox/events") return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(`event: hello\ndata: {"cursor":0}\n\n`)) }), { headers: { "Content-Type": "text/event-stream" } });
      if (path === "/api/inbox/threads") return Response.json({ cursor: 0, sections: [], projects: [] });
      return Response.json({ ok: true });
    },
    phones: false,
    tailscale: (args) => {
      tailscaleCalls.push(args);
      return { status: 1, stdout: "", stderr: "Tailscale is not installed here." };
    },
    machines: () => machines,
  });
  machines = createInboxMachines({
    dataDir,
    serverSession: SESSION,
    computerName: () => name,
    door: devices.machineDoor,
    addressCheckEnv,
    windowPort: () => port,
    readBody,
    json: (body, status = 200) => Response.json(body, { status }),
    holds: () => false,
    timings: { silenceMs: 60_000, backoffMinMs: 50, backoffMaxMs: 200, requestMs: 2000, sendMs: 2000 },
  });
  const m = machines;
  // The window port: the door as inbox.ts mounts it (`via` local), and the CLI's control routes.
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname.startsWith("/api/inbox/device/")) return (await devices.door(req, url, "local")) ?? Response.json({ code: "not_found" }, { status: 404 });
      return answered(() => m.control(req, url.pathname));
    },
  });
  port = server.port as number;
  cleanups.push(() => {
    m.stop();
    server.stop(true);
  });
  const post = async (path: string, body: Json) => {
    const answer = await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: answer.status, body: (await answer.json().catch(() => ({}))) as Json };
  };
  return { name, port, devices, machines: m, tailscaleCalls, post };
}

/** A stand-in Inbox's door that answers a pairing and its health as `id`, and what reached it. */
function standIn(id: string) {
  const seen: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
      seen.push(route);
      if (route === "pair") return Response.json({ device: { id: "dev_far" }, token: `tok_${id}`, computer: { name: "Laptop" } }, { status: 201 });
      if (route === "health") return Response.json({ ok: true, inbox_id: id, machine_links: MACHINE_LINKS_PROTOCOL, version: "0.28.90" });
      return Response.json({ code: "device_route_not_found" }, { status: 404 });
    },
  });
  cleanups.push(() => server.stop(true));
  return { url: `http://localhost:${server.port}`, seen };
}

const LAPTOP = "ibx_01K0000000000000000000000A";

describe("where a link's address came from", () => {
  const check = (raw: string, source: AddressSource, env: Record<string, string | undefined> = RELEASED) => checkTailnetAddress(raw, source, env);

  test("typed on this computer, a loopback address is taken outside a test sandbox, as plain http on any port", () => {
    expect(check("localhost:59813", "typed_here")).toBe("http://localhost:59813");
    expect(check("127.0.0.1:4100", "typed_here")).toBe("http://127.0.0.1:4100");
    expect(check("http://[::1]:4100/", "typed_here")).toBe("http://[::1]:4100");
    expect(check("http://localhost:4100", "this_computer")).toBe("http://localhost:4100");
    expect(check("http://localhost:4100", "kept")).toBe("http://localhost:4100");
    // The tailnet as before, from anyone.
    expect(check("mini.tail1234.ts.net:8443", "typed_here")).toBe("https://mini.tail1234.ts.net:8443");
  });

  test("from elsewhere, loopback is refused outside a test sandbox; another http host or a LAN address is refused from anyone", () => {
    for (const loopback of ["http://localhost:59813", "http://127.0.0.1:4100", "http://[::1]:4100", "localhost:59813"]) expect([loopback, check(loopback, "elsewhere")]).toEqual([loopback, null]);
    for (const source of ["typed_here", "this_computer", "kept", "elsewhere"] as const) {
      for (const other of ["http://192.168.1.4:4100", "192.168.1.4:4100", "http://10.0.0.2:59813", "http://mini.tail1234.ts.net:8443", "http://studio.local:59813", "https://localhost:59813", "http://localhost.evil.example:59813", "http://127.0.0.1.evil.example:80", "http://user:pw@localhost:4100", "http://localhost:4100/api"]) {
        expect([source, other, check(other, source)]).toEqual([source, other, null]);
      }
    }
  });

  test("inside a test sandbox, as before: loopback http from anywhere, a bare loopback address from elsewhere still not", () => {
    const sandbox = { PLANNOTATOR_TEST_SANDBOX: "/tmp/x" };
    expect(check("http://127.0.0.1:4100", "elsewhere", sandbox)).toBe("http://127.0.0.1:4100");
    expect(check("127.0.0.1:4100", "elsewhere", sandbox)).toBeNull();
    expect(check("http://192.168.1.4:4100", "elsewhere", sandbox)).toBeNull();
  });
});

describe("a request from this computer", () => {
  const at = (headers: Record<string, string>) => new Request("http://127.0.0.1:4100/api/inbox/device/link-back", { method: "POST", headers });

  test("names this port on a loopback host and carries nothing a proxy, Tailscale or Cloudflare adds", () => {
    expect(cameFromThisComputer(at({ Host: "localhost:4100" }), 4100)).toBe(true);
    expect(cameFromThisComputer(at({ Host: "127.0.0.1:4100" }), 4100)).toBe(true);
    expect(cameFromThisComputer(at({ Host: "localhost:4101" }), 4100)).toBe(false);
    expect(cameFromThisComputer(at({ Host: "studio.tail1234.ts.net:8443" }), 4100)).toBe(false);
    expect(cameFromThisComputer(at({}), 4100)).toBe(false);
    for (const carried of [{ "X-Forwarded-For": "127.0.0.1" }, { "X-Forwarded-For": "100.101.102.103" }, { Forwarded: "for=127.0.0.1" }, { "X-Real-IP": "127.0.0.1" }, { "Tailscale-User-Login": "ada@example.com" }, { "Tailscale-Headers-Info": "x" }, { "Cf-Ray": "abc" }]) {
      expect([carried, cameFromThisComputer(at({ Host: "localhost:4100", ...carried }), 4100)]).toEqual([carried, false]);
    }
  });
});

describe("two Inboxes on one computer, outside a test sandbox", () => {
  test("a typed localhost address and six digits link both ways, each reaching the other on its window port, with no Tailscale asked", async () => {
    const studio = inbox("Studio");
    const laptop = inbox("Laptop");
    const offered = await studio.post("/api/inbox/control/machines/offer", {});
    expect(offered.status).toBe(201);
    expect(offered.body.tailnet).toBeNull();
    const linked = await laptop.post("/api/inbox/control/machines/link", { address: `localhost:${studio.port}`, code: offered.body.code });
    expect(linked).toMatchObject({ status: 201, body: { machine: { id: studio.machines.selfId, both_ways: true } } });
    const there = studio.machines.machinesView().find((m) => !m.self)!;
    expect(there).toMatchObject({ id: laptop.machines.selfId, both_ways: true, address: `localhost:${laptop.port}` });
    expect(laptop.machines.machinesView().find((m) => !m.self)!.address).toBe(`localhost:${studio.port}`);
    expect([...studio.tailscaleCalls, ...laptop.tailscaleCalls]).toEqual([]);
    expect(laptop.machines.hasTailnetLinks()).toBe(false);
  });

  test("in a test sandbox loopback stands in for a tailnet machine; PLANNOTATOR_TEST_SAME_COMPUTER=1 reads it as a release does", async () => {
    const sandbox = { PLANNOTATOR_TEST_SANDBOX: "1" };
    const studio = inbox("Studio", sandbox);
    const laptop = inbox("Laptop", sandbox);
    const offered = await studio.post("/api/inbox/control/machines/offer", {});
    // As before: the way back is this Inbox's tailnet door, which Tailscale did not publish here.
    const refused = await laptop.post("/api/inbox/control/machines/link", { address: `localhost:${studio.port}`, code: offered.body.code });
    expect(refused.body.code).toBe("no_way_back");
    expect(laptop.tailscaleCalls.length).toBeGreaterThan(0);

    const knob = { PLANNOTATOR_TEST_SANDBOX: "1", PLANNOTATOR_TEST_SAME_COMPUTER: "1" };
    const desk = inbox("Desk", knob);
    const den = inbox("Den", knob);
    const code = (await desk.post("/api/inbox/control/machines/offer", {})).body.code;
    const linked = await den.post("/api/inbox/control/machines/link", { address: `localhost:${desk.port}`, code });
    expect(linked).toMatchObject({ status: 201, body: { machine: { id: desk.machines.selfId, both_ways: true } } });
    expect(desk.machines.machinesView().find((m) => !m.self)!.address).toBe(`localhost:${den.port}`);
    expect([...desk.tailscaleCalls, ...den.tailscaleCalls]).toEqual([]);
  });

  test("the window's link takes a typed loopback address only from this page's own press on this computer's port", async () => {
    const studio = inbox("Studio");
    const laptop = inbox("Laptop");
    const press = (headers: Record<string, string>, body: Json) =>
      new Request(`http://localhost:${laptop.port}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    const page = { Origin: `http://localhost:${laptop.port}`, Host: `localhost:${laptop.port}` };
    const code = (await studio.post("/api/inbox/control/machines/offer", {})).body.code as string;
    const body = { address: `localhost:${studio.port}`, code, serverSession: SESSION };
    const url = new URL(`http://localhost:${laptop.port}/api/inbox/machines/link`);
    // An agent's bare call, and the owner's page over the tailnet: as from elsewhere.
    const bare = await answered(() => laptop.machines.route(press({}, body), url, "local"));
    expect(bare.status).toBe(422);
    expect(((await bare.json()) as Json).error).toStartWith("address:");
    const overTailnet = await answered(() => laptop.machines.route(press({ Origin: "https://laptop.tail1234.ts.net", Host: "laptop.tail1234.ts.net" }, body), url, "tailnet"));
    expect(overTailnet.status).toBe(422);
    // This page's own press here: linked.
    const pressed = await answered(() => laptop.machines.route(press(page, body), url, "local"));
    expect(pressed.status).toBe(201);
  });

  test("a pasted code's loopback address is from elsewhere: refused, and its machine never reached", async () => {
    const laptop = inbox("Laptop");
    const far = standIn(LAPTOP);
    const code = buildLinkOffer({ id: LAPTOP, name: "Laptop", tailnet: far.url, secret: "s".repeat(43), code: null });
    const refused = await laptop.post("/api/inbox/control/machines/link", { link: code });
    expect(refused).toMatchObject({ status: 422, body: { code: "validation_error" } });
    expect(far.seen).toEqual([]);
  });

  test("a link-back's loopback address is taken only when it and its device's pairing both came over this computer's window port", async () => {
    const studio = inbox("Studio");
    const door = (path: string) => new URL(`http://127.0.0.1:${studio.port}/api/inbox/device/${path}`);
    /** Pair as a machine with an offer of Studio's, through `via` with these headers. */
    const pair = async (via: "local" | "tailnet", headers: Record<string, string>) => {
      const secret = studio.devices.machineDoor.openMachineOffer().secret;
      const answer = await studio.devices.door(new Request(door("pair"), { method: "POST", headers, body: JSON.stringify({ name: "Laptop", platform: "machine", secret }) }), door("pair"), via);
      return ((await answer!.json()) as Json).token as string;
    };
    const linkBack = async (token: string, via: "local" | "tailnet", headers: Record<string, string>) => {
      const far = standIn(LAPTOP);
      const body = JSON.stringify({ link: buildLinkOffer({ id: LAPTOP, name: "Laptop", tailnet: far.url, secret: "s".repeat(43), code: null }) });
      const answer = await studio.devices.door(new Request(door("link-back"), { method: "POST", headers: { Authorization: `Bearer ${token}`, ...headers }, body }), door("link-back"), via);
      return { status: answer!.status, body: (await answer!.json()) as Json, reached: far.seen };
    };
    const here = { Host: `localhost:${studio.port}` };

    // Over the tailnet's door listener: refused, even for a device paired here.
    const local = await pair("local", here);
    expect(await linkBack(local, "tailnet", here)).toMatchObject({ status: 422, reached: [] });
    // Carried through a proxy, Tailscale or Cloudflare: refused.
    for (const carried of [{ "X-Forwarded-For": "127.0.0.1" }, { "Tailscale-User-Login": "ada@example.com" }, { "Cf-Ray": "abc" }]) {
      expect(await linkBack(await pair("local", here), "local", { ...here, ...carried })).toMatchObject({ status: 422, reached: [] });
    }
    // A device paired over the tailnet's door listener, or through a proxy, never takes one, even asked here.
    expect(await linkBack(await pair("tailnet", here), "local", here)).toMatchObject({ status: 422, reached: [] });
    expect(await linkBack(await pair("local", { ...here, "X-Forwarded-For": "127.0.0.1" }), "local", here)).toMatchObject({ status: 422, reached: [] });
    // Both over this computer's window port: linked.
    const linked = await linkBack(local, "local", here);
    expect(linked.status).toBe(201);
    expect(linked.reached).toEqual(["pair", "health"]);
  });

  test("a link only to an Inbox on this computer leaves no \"not on your tailnet\" reason, and asks for no tailnet door", async () => {
    const studio = inbox("Studio");
    const laptop = inbox("Laptop");
    // Show link code asks Tailscale, which is not there: said, as before, while nothing is linked.
    const offered = await studio.post("/api/inbox/control/machines/offer", { tailscale: true });
    expect(offered.body.tailnet_error).toBeTruthy();
    expect(studio.machines.machinesView().find((m) => m.self)!.reason).toBeTruthy();
    expect((await laptop.post("/api/inbox/control/machines/link", { address: `localhost:${studio.port}`, code: offered.body.code })).status).toBe(201);
    expect(studio.machines.machinesView().find((m) => m.self)!.reason).toBeNull();
    expect(studio.machines.hasTailnetLinks()).toBe(false);
  });

  test("a saved loopback link is kept across a restart outside a test sandbox; a LAN address is never saved", () => {
    const saved = process.env.PLANNOTATOR_TEST_SANDBOX;
    delete process.env.PLANNOTATOR_TEST_SANDBOX;
    try {
      const dataDir = join(root, "kept");
      const links = InboxLinks.open(dataDir);
      const record = (id: string, url: string) => ({ id, name: "Studio", token: "tok_x", transport: { kind: "tailnet" as const, url }, device_id: null, linked_at: "2026-12-04T09:00:00.000Z" });
      links.put(record(LAPTOP, "http://localhost:59813"));
      expect(() => links.put(record("ibx_01K0000000000000000000000L", "http://192.168.1.4:59813"))).toThrow();
      const reopened = InboxLinks.open(dataDir);
      expect(reopened.get(LAPTOP)?.transport.url).toBe("http://localhost:59813");
      expect(reopened.list()).toHaveLength(1);
    } finally {
      if (saved === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
      else process.env.PLANNOTATOR_TEST_SANDBOX = saved;
    }
  });
});
