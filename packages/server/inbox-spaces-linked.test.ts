/**
 * Local spaces across linked computers, on two real Inboxes linked both ways (the rule: one experience across a
 * person's devices). A space lives on the computer that made it; A's window makes, reads and writes B's through the
 * forward, B's door and B's own routes. Starts two Inboxes: CI runs it.
 *
 * What this catches: B's spaces unreachable from A (no door row, or the forward refusing the write as unclassified); a
 * create from A landing on A; a create's answer trimmed at the door (no id); `since` not reaching B; a field the
 * person's write never sends taken through the door; a bare call through the forward writing as the person.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer } from "./inbox";

type Json = Record<string, any>;

/** A `tailscale` stand-in that keeps a serve config (as inbox-scheduled-linked.test.ts does). */
function scriptedTailscale(): TailscaleRunner {
  const serve = new Map<number, string>();
  return (args) => {
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[1] === "status") {
      if (serve.size === 0) return ok("{}");
      const TCP = Object.fromEntries([...serve.keys()].map((p) => [String(p), { HTTPS: true }]));
      const Web = Object.fromEntries([...serve].map(([p, proxy]) => [`laptop.tail0000.ts.net:${p}`, { Handlers: { "/": { Proxy: proxy } } }]));
      return ok(JSON.stringify({ TCP, Web }));
    }
    const httpsPort = Number(/--https=(\d+)/.exec(args.join(" "))![1]);
    if (args.includes("off")) {
      serve.delete(httpsPort);
      return ok();
    }
    serve.set(httpsPort, args.at(-1)!);
    return ok(`Available within your tailnet:\n\nhttps://laptop.tail0000.ts.net:${httpsPort}/\n|-- proxy ${args.at(-1)}\n`);
  };
}

describe("local spaces across linked computers", () => {
  const envWas = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME, experimental: process.env.PLANNOTATOR_EXPERIMENTAL };
  let root = "";
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-spaces-linked-")));
    process.env.PLANNOTATOR_TEST_SANDBOX = root;
    process.env.HOME = join(root, "home");
    mkdirSync(process.env.HOME, { recursive: true });
    // Both Inboxes run in this one process: the switch on for both.
    process.env.PLANNOTATOR_EXPERIMENTAL = "spaces";
  });
  afterAll(() => {
    for (const [name, was] of [["PLANNOTATOR_TEST_SANDBOX", envWas.sandbox], ["HOME", envWas.home], ["PLANNOTATOR_EXPERIMENTAL", envWas.experimental]] as const) {
      if (was === undefined) delete process.env[name];
      else process.env[name] = was;
    }
    rmSync(root, { recursive: true, force: true });
  });
  const dataDir = (name: string) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  const start = (dir: string) => startInboxServer({ dataDir: dir, binaryPath: null, phones: false, tailscale: scriptedTailscale() });
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const get = async (port: number, path: string) => (await (await fetch(`${at(port)}${path}`)).json()) as Json;
  let keys = 0;
  /** A press in A's window: its Origin and page session, and the window's key. */
  const press = async (port: number, path: string, body: Json) => {
    const health = await get(port, "/api/inbox/health");
    return fetch(`${at(port)}${path}`, { method: "POST", headers: { Origin: at(port), "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: health.serverSession, idempotency_key: `window-space-${++keys}`, ...body }) });
  };
  /** The same call with no Origin: an agent's or a script's, not a press. */
  const bare = (port: number, path: string, body: Json) => fetch(`${at(port)}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idempotency_key: `bare-${++keys}`, ...body }) });

  test("A's window makes, reads and writes a space on B; only the person's fields; a bare call cannot", async () => {
    const dataA = dataDir("a");
    const dataB = dataDir("b");
    const a = await start(dataA);
    const b = await start(dataB);
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) });
      expect(linked.status).toBe(201);
      const bId = (JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const far = `/api/inbox/m/${bId}`;
      await waitFor("B online on A", async () => ((await get(a.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === bId)?.state === "online", 15_000);

      // Made on B from A's window: the answer whole (its id), the space on B only.
      const made = await press(a.port, `${far}/spaces`, { title: "Passkeys", summary: "Replace email codes." });
      expect(made.status).toBe(200);
      const { id, seq } = (await made.json()) as Json;
      expect([typeof id, seq]).toEqual(["string", 1]);
      expect(((await get(b.port, "/api/inbox/spaces")).spaces as Json[]).map((s) => s.id)).toEqual([id]);
      expect((await get(a.port, "/api/inbox/spaces")).spaces).toEqual([]);

      // A's window lists and reads it there, and writes to it as the person.
      expect(((await get(a.port, `${far}/spaces`)).spaces as Json[]).map((s) => [s.id, s.title])).toEqual([[id, "Passkeys"]]);
      const posted = await press(a.port, `${far}/spaces/${id}/events`, { event: { type: "message.posted", text: "From the other computer." } });
      expect(posted.status).toBe(200);
      expect(await posted.json()).toMatchObject({ seq: 2, replayed: false });
      const read = await get(a.port, `${far}/spaces/${id}?since=1`);
      expect((read.events as Json[]).map((e) => [e.seq, e.by.kind, e.event.text])).toEqual([[2, "person", "From the other computer."]]);
      expect(read.state.title).toBe("Passkeys");

      // B's door takes only the fields the person's write sends; a bare call through the forward writes nothing.
      expect((await press(a.port, `${far}/spaces`, { title: "x", summary: "", origin: "elsewhere" })).status).toBe(422);
      expect((await press(a.port, `${far}/spaces/${id}/events`, { event: { type: "message.posted", text: "x" }, by: "agt_x" })).status).toBe(422);
      expect((await bare(a.port, `${far}/spaces/${id}/events`, { event: { type: "message.posted", text: "Not the person." } })).status).toBe(403);
      expect((await get(b.port, `/api/inbox/spaces/${id}`)).seq).toBe(2);
      expect(((await get(b.port, "/api/inbox/spaces")).spaces as Json[]).length).toBe(1);
    } finally {
      a.stop();
      b.stop();
    }
  }, 60_000);
});
