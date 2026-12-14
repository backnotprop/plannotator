/**
 * The `coordinator` switch across linked computers (mark `coordinators`), on two real Inboxes linked both ways. A
 * coordinator lives on the computer whose chat it is; each Inbox's window read (`GET /api/inbox/coordinators?machines=1`)
 * lists the other's live ones with `machine`, so its workers fold in this window's list as a local one's do, and every
 * press on one goes there through the forward and the door. Starts two Inboxes: CI runs it.
 *
 * What this catches: a linked computer's coordinator missing from the window read, either way, or not named by its
 * computer (its presses would go to the wrong Inbox), or echoed back to the computer it came from; a change there not
 * reaching this window's stream; a press not landing there, landing here, or taken from an agent's bare call; an
 * agent's bare read of the other's coordinators through the forward; the other computer's switch turned off (its own
 * Settings save) still listing its coordinator here, or turned on again not bringing it back. The switch is
 * config.json's, one file for this process, so Studio's is decided by its `coordinator` option and Laptop's by its save.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer, type InboxServer } from "./inbox";

type Json = Record<string, any>;

/** A `tailscale` stand-in that keeps a serve config (as inbox-decisions-linked.test.ts does). */
function scriptedTailscale(): TailscaleRunner {
  const serve = new Map<number, string>();
  return (args) => {
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[1] === "status") {
      if (serve.size === 0) return ok("{}");
      const TCP = Object.fromEntries([...serve.keys()].map((p) => [String(p), { HTTPS: true }]));
      const Web = Object.fromEntries([...serve].map(([p, proxy]) => [`studio.tail0000.ts.net:${p}`, { Handlers: { "/": { Proxy: proxy } } }]));
      return ok(JSON.stringify({ TCP, Web }));
    }
    const httpsPort = Number(/--https=(\d+)/.exec(args.join(" "))![1]);
    if (args.includes("off")) {
      serve.delete(httpsPort);
      return ok();
    }
    serve.set(httpsPort, args.at(-1)!);
    return ok(`Available within your tailnet:\n\nhttps://studio.tail0000.ts.net:${httpsPort}/\n|-- proxy ${args.at(-1)}\n`);
  };
}

/** The names of the frames a window's stream carries, read as they come. */
function frameNames(response: Response) {
  const names: string[] = [];
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const done = (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const event = /^event: (.+)$/m.exec(buffer.slice(0, cut))?.[1];
        buffer = buffer.slice(cut + 2);
        if (event) names.push(event);
      }
    }
  })();
  return { names, stop: async () => (await reader.cancel().catch(() => {}), await done) };
}

describe("coordinators on a linked computer", () => {
  const dirs: string[] = [];
  const envWas = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME, experimental: process.env.PLANNOTATOR_EXPERIMENTAL, data: process.env.PLANNOTATOR_DATA_DIR };
  let root = "";
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-coordinators-linked-")));
    dirs.push(root);
    process.env.PLANNOTATOR_TEST_SANDBOX = root;
    process.env.HOME = join(root, "home");
    process.env.PLANNOTATOR_DATA_DIR = join(root, "config");
    delete process.env.PLANNOTATOR_EXPERIMENTAL;
    mkdirSync(process.env.HOME, { recursive: true });
    mkdirSync(process.env.PLANNOTATOR_DATA_DIR, { recursive: true });
  });
  afterAll(() => {
    for (const [name, was] of [["PLANNOTATOR_TEST_SANDBOX", envWas.sandbox], ["HOME", envWas.home], ["PLANNOTATOR_EXPERIMENTAL", envWas.experimental], ["PLANNOTATOR_DATA_DIR", envWas.data]] as const) {
      if (was === undefined) delete process.env[name];
      else process.env[name] = was;
    }
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const dataDir = (name: string) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "config.json"), "{}");
    return dir;
  };
  const start = (dir: string, coordinator?: boolean) => startInboxServer({ dataDir: dir, binaryPath: null, phones: false, tailscale: scriptedTailscale(), ...(coordinator === undefined ? {} : { coordinator }) });
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const own = (port: number) => ({ Origin: at(port), "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" });
  /** The window's coordinators read, with each linked computer's. */
  const listed = async (port: number) => {
    const res = await fetch(`${at(port)}/api/inbox/coordinators?machines=1`, { headers: own(port) });
    return res.status === 200 ? (((await res.json()) as Json).coordinators as Json[]) : null;
  };
  let keys = 0;
  /** A press in that Inbox's window: its Origin and page session, and the window's key for a write to another machine. */
  const press = (server: InboxServer, path: string, body: Json = {}) =>
    fetch(`${at(server.port)}${path}`, { method: "POST", headers: own(server.port), body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: `window-coordinator-${++keys}`, ...body }) });
  /** A coordinator on that Inbox: a launched chat the person started, made one in its window, holding one agent's thread. */
  const coordinatorOn = async (server: InboxServer, name: string) => {
    const folder = join(root, `ledger-${name}`);
    mkdirSync(folder, { recursive: true });
    const project = server.store.ensureProject({ name: `ledger-${name}`, root: folder });
    const launch = `lch_${name}`;
    const chat = server.store.startPersonThread({
      project_id: project.id,
      body: "Keep the release moving.",
      to: { host: "claude-code", session: `launch:${launch}` },
      idempotency_key: `chat-${name}`,
      launch: { id: launch, agent: "claude-code", session_ref: null, folder, scratch: false, started_at: new Date().toISOString() },
    }).message;
    const worker = server.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `ses_worker_${name}`, name: "Claude Code" }, subject: "Fix the rounding", body: "Looking at the rounding in the ledger totals.", wakes: true }).message;
    const made = await press(server, "/api/inbox/coordinators", { thread_id: chat.thread_id, name: `Release ${name}` });
    expect(made.status).toBe(200);
    const id = ((await made.json()) as Json).coordinator.id as string;
    const agent = (body: Json) => fetch(`${at(server.port)}/api/inbox/coordinator`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ by: { host: "claude-code", session: `launch:${launch}` }, ...body }) });
    expect((await agent({ verb: "adopt", thread: worker.thread_id })).status).toBe(200);
    return { id, chat: chat.thread_id, worker: worker.thread_id, agent };
  };

  test("each window lists the other's coordinator with its computer, hears its changes, and its presses land there; off there, it is gone", async () => {
    const dataStudio = dataDir("studio");
    const dataLaptop = dataDir("laptop");
    const studio = await start(dataStudio, true);
    const laptop = await start(dataLaptop);
    /** Laptop's Settings row for the switch: its window's save. */
    const turnLaptop = async (on: boolean) => expect((await press(laptop, "/api/inbox/settings", { experimental: { coordinator: on } })).status).toBe(200);
    let stream: ReturnType<typeof frameNames> | null = null;
    try {
      const offered = (await (await fetch(`${at(laptop.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(laptop.port), back: at(studio.port) }) });
      expect(linked.status).toBe(201);
      const laptopId = (JSON.parse(readFileSync(join(dataStudio, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const studioId = (JSON.parse(readFileSync(join(dataLaptop, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const takes = async (port: number, id: string) => ((await (await fetch(`${at(port)}/api/inbox/machines`)).json()) as Json).machines.find((m: Json) => m.id === id)?.marks?.includes("coordinators") === true;
      await waitFor("Laptop's list on Studio", () => takes(studio.port, laptopId), 15_000);
      await waitFor("Studio's list on Laptop", () => takes(laptop.port, studioId), 15_000);
      stream = frameNames(await fetch(`${at(studio.port)}/api/inbox/events?window=w-coordinators-linked&machines=1`, { headers: { "Sec-Fetch-Site": "same-origin" } }));
      await waitFor("Studio's window stream", () => stream!.names.includes("hello"));
      await turnLaptop(true);

      // A coordinator on each computer: each window lists its own, then the other's, named by computer, each once.
      const onLaptop = await coordinatorOn(laptop, "laptop");
      const onStudio = await coordinatorOn(studio, "studio");
      const shape = (list: Json[] | null) => (list ?? []).map((c) => [c.id, c.machine ?? null, c.thread_id, c.managed.map((m: Json) => m.thread_id)]);
      await waitFor("both ways", async () => (await listed(studio.port))?.length === 2 && (await listed(laptop.port))?.length === 2, 15_000);
      expect(shape(await listed(studio.port))).toEqual([
        [onStudio.id, null, onStudio.chat, [onStudio.worker]],
        [onLaptop.id, laptopId, onLaptop.chat, [onLaptop.worker]],
      ]);
      expect(shape(await listed(laptop.port))).toEqual([
        [onLaptop.id, null, onLaptop.chat, [onLaptop.worker]],
        [onStudio.id, studioId, onStudio.chat, [onStudio.worker]],
      ]);

      // A change on Laptop (its coordinator's summary) reaches Studio's window: its stream says so and the read has it.
      const heard = stream.names.filter((name) => name === "coordinators").length;
      expect((await onLaptop.agent({ verb: "summary", text: "Rounding fix is in review." })).status).toBe(200);
      await waitFor("Studio's window told", () => stream!.names.filter((name) => name === "coordinators").length > heard, 15_000);
      await waitFor("the summary on Studio", async () => (await listed(studio.port))?.find((c) => c.id === onLaptop.id)?.summary?.text === "Rounding fix is in review.", 15_000);

      // A press in Studio's window on Laptop's coordinator goes to Laptop and lands there, never here.
      const saved = await press(studio, `/api/inbox/m/${laptopId}/coordinators/${onLaptop.id}/instructions`, { instructions: "Propose first." });
      expect(saved.status).toBe(200);
      expect(((await saved.json()) as Json).coordinator.instructions.text).toBe("Propose first.");
      expect((await listed(laptop.port))!.find((c) => c.id === onLaptop.id)?.instructions?.text).toBe("Propose first.");
      expect(readFileSync(join(dataStudio, "inbox", "coordinators.json"), "utf8")).not.toContain(onLaptop.id);
      // An agent's bare call through the forward is refused, and nothing changes there.
      const bare = await fetch(`${at(studio.port)}/api/inbox/m/${laptopId}/coordinators/${onLaptop.id}/end`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idempotency_key: "bare-end" }) });
      expect(bare.status).toBe(403);
      expect((await listed(laptop.port))!.find((c) => c.id === onLaptop.id)?.ended_at ?? null).toBeNull();
      // An agent's bare read of Laptop's coordinators through Studio's forward is refused, as Studio's own route refuses it.
      const read = await fetch(`${at(studio.port)}/api/inbox/m/${laptopId}/coordinators`);
      expect([read.status, ((await read.json()) as Json).coordinators]).toEqual([404, undefined]);

      // Laptop's switch turned off in its Settings: Studio's window is told and no longer lists its coordinator; on
      // again, it comes back. Studio's own switch never moved.
      const before = stream.names.filter((name) => name === "coordinators").length;
      await turnLaptop(false);
      await waitFor("Studio's window told of Laptop's switch", () => stream!.names.filter((name) => name === "coordinators").length > before, 15_000);
      await waitFor("Laptop's coordinator gone from Studio", async () => shape(await listed(studio.port)).length === 1, 15_000);
      expect(shape(await listed(studio.port))).toEqual([[onStudio.id, null, onStudio.chat, [onStudio.worker]]]);
      await turnLaptop(true);
      await waitFor("Laptop's coordinator back on Studio", async () => (await listed(studio.port))?.some((c) => c.id === onLaptop.id && c.machine === laptopId), 15_000);

      // Ended from Studio's window: gone from both windows' lists of live ones there.
      expect((await press(studio, `/api/inbox/m/${laptopId}/coordinators/${onLaptop.id}/end`)).status).toBe(200);
      await waitFor("ended on Studio", async () => !(await listed(studio.port))?.some((c) => c.id === onLaptop.id), 15_000);
    } finally {
      await stream?.stop();
      studio.stop();
      laptop.stop();
    }
  }, 120_000);
});
