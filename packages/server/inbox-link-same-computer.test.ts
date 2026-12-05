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
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { createInboxDevices } from "./inbox-devices";
import { buildLinkOffer, InboxLinks } from "./inbox-links";
import { createInboxMachines, type InboxMachines } from "./inbox-machines";
import { MACHINE_LINKS_PROTOCOL } from "./inbox-peer-link";
import { cameFromThisComputer } from "./inbox-same-computer";
import { checkTailnetAddress, tailnetTransport, type AddressSource } from "./inbox-transport-tailnet";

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
function inbox(name: string, addressCheckEnv: Record<string, string | undefined> = RELEASED, options: { backPort?: () => number; windowHost?: string } = {}) {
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
    // `backPort`: the port this Inbox hands out as its way back, where the other one may not reach it (WSL to Windows).
    windowPort: options.backPort ?? (() => port),
    // The window's own address' hostname, as inbox.ts hands it (its canonical base URL's): `localhost` unless configured.
    windowHost: () => options.windowHost ?? "localhost",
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
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    m.stop();
    server.stop(true);
  };
  cleanups.push(stop);
  const post = async (path: string, body: Json) => {
    const answer = await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: answer.status, body: (await answer.json().catch(() => ({}))) as Json };
  };
  return { name, port, devices, machines: m, tailscaleCalls, post, stop };
}

/** A loopback port where nothing listens now. */
function closedPort(): number {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = server.port as number;
  server.stop(true);
  return port;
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
    // A name PLANNOTATOR_ALLOWED_HOSTS could add is not a loopback Host.
    expect(cameFromThisComputer(at({ Host: "plannotator.localhost:4100" }), 4100)).toBe(false);
    for (const carried of [
      { "X-Forwarded-For": "127.0.0.1" },
      { "X-Forwarded-For": "100.101.102.103" },
      { "X-Forwarded-Host": "localhost:4100" },
      { "X-Forwarded-Port": "4100" },
      { "X-Forwarded-Proto": "http" },
      { "X-Forwarded-Server": "proxy" },
      { Forwarded: "for=127.0.0.1" },
      { Via: "1.1 proxy" },
      { "X-Real-IP": "127.0.0.1" },
      { "Tailscale-User-Login": "ada@example.com" },
      { "Tailscale-Headers-Info": "x" },
      { "Cf-Ray": "abc" },
    ]) {
      expect([carried, cameFromThisComputer(at({ Host: "localhost:4100", ...carried }), 4100)]).toEqual([carried, false]);
    }
  });
});

describe("the transport to an Inbox on this computer", () => {
  test("never goes through a proxy the shell exports", async () => {
    const far = standIn(LAPTOP);
    const keys = ["HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy"] as const;
    const saved = keys.map((key) => [key, process.env[key]] as const);
    const proxy = `http://127.0.0.1:${closedPort()}`;
    try {
      process.env.HTTP_PROXY = proxy;
      process.env.http_proxy = proxy;
      process.env.NO_PROXY = "";
      process.env.no_proxy = "";
      const answer = await tailnetTransport({ kind: "tailnet", url: far.url }).request("health", "", { method: "GET", headers: {}, signal: AbortSignal.timeout(5000) });
      expect(answer.status).toBe(200);
      expect(far.seen).toEqual(["health"]);
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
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
    // Its way back is the address the Inbox listens on (127.0.0.1 only).
    expect(there).toMatchObject({ id: laptop.machines.selfId, both_ways: true, address: `127.0.0.1:${laptop.port}` });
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
    expect(desk.machines.machinesView().find((m) => !m.self)!.address).toBe(`127.0.0.1:${den.port}`);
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
    // The page's press on another name for this port (one PLANNOTATOR_ALLOWED_HOSTS lets in): not a loopback Host.
    const named = { Origin: `http://plannotator.localhost:${laptop.port}`, Host: `plannotator.localhost:${laptop.port}` };
    expect((await answered(() => laptop.machines.route(press(named, body), url, "local"))).status).toBe(422);
    // This page's headers, but through the tailnet's listener: as from elsewhere.
    expect((await answered(() => laptop.machines.route(press(page, body), url, "tailnet"))).status).toBe(422);
    // This page's own press here: linked.
    const pressed = await answered(() => laptop.machines.route(press(page, body), url, "local"));
    expect(pressed.status).toBe(201);
  });

  test("with \"Open Plannotator at plannotator.localhost\" on, the page's press at that name counts; another *.localhost or an allowed host does not", async () => {
    const studio = inbox("Studio");
    const laptop = inbox("Laptop", RELEASED, { windowHost: "plannotator.localhost" });
    const url = new URL(`http://plannotator.localhost:${laptop.port}/api/inbox/machines/link`);
    const press = (host: string, code: string) =>
      new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: `http://${host}`, Host: host },
        body: JSON.stringify({ address: `localhost:${studio.port}`, code, serverSession: SESSION }),
      });
    const code = async () => (await studio.post("/api/inbox/control/machines/offer", {})).body.code as string;
    // An unconfigured *.localhost name (a local proxy's), and a name PLANNOTATOR_ALLOWED_HOSTS would let in: from elsewhere.
    for (const host of [`harbor.localhost:${laptop.port}`, `laptop.example.test:${laptop.port}`]) {
      const refused = await answered(() => laptop.machines.route(press(host, "000000"), url, "local"));
      expect(refused.status).toBe(422);
      expect(((await refused.json()) as Json).error).toStartWith("address:");
    }
    // The configured name with this port: typed here, linked.
    const pressed = await answered(async () => laptop.machines.route(press(`plannotator.localhost:${laptop.port}`, await code()), url, "local"));
    expect(pressed.status).toBe(201);
    expect(laptop.machines.machinesView().find((m) => !m.self)!.id).toBe(studio.machines.selfId);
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

  test("an introduction's device never takes a loopback way back, even paired and asked over this computer's window port", async () => {
    const studio = inbox("Studio");
    const door = (path: string) => new URL(`http://127.0.0.1:${studio.port}/api/inbox/device/${path}`);
    const here = { Host: `localhost:${studio.port}` };
    const { secret } = studio.devices.machineDoor.openIntroductionOffer(LAPTOP, "ibx_01K0000000000000000000000B");
    const pairedAnswer = await studio.devices.door(new Request(door("pair"), { method: "POST", headers: here, body: JSON.stringify({ name: "Laptop", platform: "machine", secret }) }), door("pair"), "local");
    const paired = (await pairedAnswer!.json()) as Json;
    expect(studio.devices.machineDoor.introduction(paired.device.id)).toMatchObject({ for: LAPTOP });
    const far = standIn(LAPTOP);
    const body = { link: buildLinkOffer({ id: LAPTOP, name: "Laptop", tailnet: far.url, secret: "s".repeat(43), code: null }) };
    // Through the door, over this computer's window port with a loopback Host: refused, nothing reached.
    const answer = await studio.devices.door(new Request(door("link-back"), { method: "POST", headers: { ...here, Authorization: `Bearer ${paired.token}` }, body: JSON.stringify(body) }), door("link-back"), "local");
    expect(answer!.status).toBe(422);
    // And the coordinator's own check, even if the door said this computer: an introduction is from elsewhere.
    expect((await studio.machines.linkBack(paired.device.id, body, true)).status).toBe(422);
    expect(far.seen).toEqual([]);
    expect(studio.machines.machinesView().filter((m) => !m.self)).toEqual([]);
  });

  test("an Inbox on this computer that cannot reach this one's port (WSL to Windows) is linked one way, nothing half-made", async () => {
    // Windows (`win`) types WSL's address; WSL reaches nothing at the way back Windows hands it.
    const wsl = inbox("Wsl");
    const unreachable = closedPort();
    const win = inbox("Win", RELEASED, { backPort: () => unreachable });
    const code = (await wsl.post("/api/inbox/control/machines/offer", {})).body.code;
    const linked = await win.post("/api/inbox/control/machines/link", { address: `localhost:${wsl.port}`, code });
    expect(linked).toMatchObject({ status: 201, body: { machine: { id: wsl.machines.selfId, both_ways: false } } });
    // Windows keeps it one way, as --one-way does: no device of WSL's on its door, and its own way-back offer closed.
    const kept = InboxLinks.open(join(root, "Win")).get(wsl.machines.selfId)!;
    expect(kept).toMatchObject({ device_id: null, transport: { url: `http://localhost:${wsl.port}` } });
    // WSL saved nothing; the device Windows' pairing made there stays, as for any one-way link.
    expect(wsl.machines.machinesView().filter((m) => !m.self)).toEqual([]);
    expect([...win.tailscaleCalls, ...wsl.tailscaleCalls]).toEqual([]);
    // Windows reads WSL's door with its token.
    const health = await fetch(`http://127.0.0.1:${wsl.port}/api/inbox/device/health`, { headers: { Authorization: `Bearer ${kept.token}`, Host: `localhost:${wsl.port}` } });
    expect(health.status).toBe(200);

    // Any other refusal of the way back still fails the whole link, as before.
    const other = inbox("Other", RELEASED, { backPort: () => wsl.port });
    const code2 = (await wsl.post("/api/inbox/control/machines/offer", {})).body.code;
    const refused = await other.post("/api/inbox/control/machines/link", { address: `localhost:${wsl.port}`, code: code2 });
    expect(refused.status).not.toBe(201);
    expect(other.machines.machinesView().filter((m) => !m.self)).toEqual([]);
  });

  test("unlinking an Inbox on this computer that is not running keeps no tailnet door for it, and says none", async () => {
    const studio = inbox("Studio");
    const laptop = inbox("Laptop");
    const code = (await studio.post("/api/inbox/control/machines/offer", {})).body.code;
    expect((await laptop.post("/api/inbox/control/machines/link", { address: `localhost:${studio.port}`, code })).status).toBe(201);
    studio.stop();
    const unlinked = await laptop.post("/api/inbox/control/machines/unlink", { machine: studio.machines.selfId });
    expect(unlinked).toMatchObject({ status: 200, body: { told: false, door_kept: false } });
    // No refusal is owed over the tailnet (nothing written that a restart would publish the door for), and no door now.
    const kept = readFileSync(join(root, "Laptop", "inbox", "devices.jsonl"), "utf8");
    expect(kept).toContain("revoked_at");
    expect(kept).not.toMatch(/"refusal_owed_until":"/);
    expect(laptop.tailscaleCalls).toEqual([]);
    expect(laptop.devices.machineDoor.tailnetAddress()).toBeNull();
  });

  test("after unlinking an Inbox on this computer that is not running, its old token is refused at this door as revoked", async () => {
    const studio = inbox("Studio");
    const laptop = inbox("Laptop");
    const code = (await studio.post("/api/inbox/control/machines/offer", {})).body.code;
    expect((await laptop.post("/api/inbox/control/machines/link", { address: `localhost:${studio.port}`, code })).status).toBe(201);
    // The token Studio holds for Laptop's door (its side of the link back).
    const token = InboxLinks.open(join(root, "Studio")).get(laptop.machines.selfId)!.token;
    const ask = () => fetch(`http://127.0.0.1:${laptop.port}/api/inbox/device/health`, { headers: { Authorization: `Bearer ${token}` } });
    expect((await ask()).status).toBe(200);
    studio.stop();
    expect((await laptop.post("/api/inbox/control/machines/unlink", { machine: studio.machines.selfId })).body.told).toBe(false);
    const refused = await ask();
    expect(refused.status).toBe(401);
    expect(((await refused.json()) as Json).code).toBe("device_revoked");
  });

  test("a link over the tailnet whose far side cannot reach the way back fails whole: never kept one way, the far side told to forget it", async () => {
    // In a test sandbox loopback stands in for a tailnet machine: not an Inbox on this computer.
    const laptop = inbox("Laptop", { PLANNOTATOR_TEST_SANDBOX: "1" });
    const seen: string[] = [];
    const far = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
        seen.push(route);
        if (route === "pair") return Response.json({ device: { id: "dev_far" }, token: `tok_${LAPTOP}`, computer: { name: "Mini" } }, { status: 201 });
        if (route === "health") return Response.json({ ok: true, inbox_id: LAPTOP, machine_links: MACHINE_LINKS_PROTOCOL, version: "0.28.90" });
        if (route === "link-back") return Response.json({ code: "machine_unreachable", error: "Could not reach the way back." }, { status: 409 });
        if (route === "unlink") return Response.json({ ok: true });
        return Response.json({ code: "device_route_not_found" }, { status: 404 });
      },
    });
    cleanups.push(() => far.stop(true));
    const refused = await laptop.post("/api/inbox/control/machines/link", { address: `localhost:${far.port}`, code: "123456", back: `localhost:${laptop.port}` });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("machine_unreachable");
    expect(seen).toContain("link-back");
    expect(seen.at(-1)).toBe("unlink");
    expect(laptop.machines.machinesView().filter((m) => !m.self)).toEqual([]);
  });

  test("a link only to an Inbox on this computer leaves no \"not on your tailnet\" reason, and asks for no tailnet door", async () => {
    const studio = inbox("Studio");
    const laptop = inbox("Laptop");
    // Show link code asks Tailscale, which is not there: its answer says so (the code's card), but with nothing linked
    // no machine is cut off, so this Inbox keeps no reason (Settings → Machines draws no standing callout).
    const offered = await studio.post("/api/inbox/control/machines/offer", { tailscale: true });
    expect(offered.body.tailnet_error).toBeTruthy();
    expect(studio.machines.machinesView().find((m) => m.self)!.reason).toBeNull();
    expect((await laptop.post("/api/inbox/control/machines/link", { address: `localhost:${studio.port}`, code: offered.body.code })).status).toBe(201);
    expect(studio.machines.machinesView().find((m) => m.self)!.reason).toBeNull();
    expect(studio.machines.hasTailnetLinks()).toBe(false);
  });

  test("a link over the tailnet, or a refusal owed to a machine unlinked there, still says why this Inbox is not on the tailnet", async () => {
    // In a test sandbox loopback stands in for a tailnet machine: these links go over the tailnet.
    const sandbox = { PLANNOTATOR_TEST_SANDBOX: "1" };
    const studio = inbox("Studio", sandbox);
    const laptop = inbox("Laptop", sandbox);
    const reason = (i: ReturnType<typeof inbox>) => i.machines.machinesView().find((m) => m.self)!.reason;
    const failed = (await laptop.post("/api/inbox/control/machines/offer", { tailscale: true })).body.tailnet_error;
    expect(failed).toBeTruthy();
    expect(reason(laptop)).toBeNull();
    // Laptop links to Studio over the tailnet (one way: its own door could not be published): Studio cannot reach it, said.
    const offered = await studio.post("/api/inbox/control/machines/offer", { tailscale: true });
    const linked = await laptop.post("/api/inbox/control/machines/link", { address: `localhost:${studio.port}`, code: offered.body.code, one_way: true });
    expect(linked.status).toBe(201);
    expect(laptop.machines.hasTailnetLinks()).toBe(true);
    expect(reason(laptop)).toBe(failed);
    // Studio holds no link, only Laptop's device: no reason, until that machine is unlinked unheard and owed its refusal there.
    expect(reason(studio)).toBeNull();
    const device = studio.devices.devices.list().find((d) => d.revoked_at === null)!;
    studio.devices.machineDoor.revokeDevice(device.id, { oweRefusal: true });
    expect(reason(studio)).toBe(offered.body.tailnet_error);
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
