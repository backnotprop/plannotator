/**
 * Inbox hooks across linked machines, on two real Inboxes: an event fires once, on the machine that holds the thread,
 * whichever machine's window acted on it.
 *
 * What this catches: a far thread's change fired by the machine whose window pressed it (or by both), an Archive or a
 * reply sent from the other machine's window not firing at all, and the event naming the wrong machine.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer } from "./inbox";
import type { InboxHookEvent } from "./inbox-hooks";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

/** A `tailscale` stand-in that keeps a serve config (as inbox-machines.test.ts does). */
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

describe("Inbox hooks on two linked machines", () => {
  const dirs: string[] = [];
  const sandboxWas = process.env.PLANNOTATOR_TEST_SANDBOX;
  const dataDirWas = process.env.PLANNOTATOR_DATA_DIR;
  const scratch = (prefix: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    dirs.push(dir);
    return dir;
  };
  beforeAll(() => {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
    process.env.PLANNOTATOR_DATA_DIR = scratch("plannotator-hooks-linked-config-");
  });
  afterAll(() => {
    if (sandboxWas === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
    else process.env.PLANNOTATOR_TEST_SANDBOX = sandboxWas;
    if (dataDirWas === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
    else process.env.PLANNOTATOR_DATA_DIR = dataDirWas;
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const start = (dataDir: string) => startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: scriptedTailscale() });
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const get = async (port: number, path: string) => (await (await fetch(`${at(port)}${path}`)).json()) as Json;
  let keys = 0;
  /** A press in A's window (its Origin and page session), forwarded to the machine that holds the thread. */
  const press = async (port: number, path: string, body: Json) => {
    const health = await get(port, "/api/inbox/health");
    return fetch(`${at(port)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(port) }, body: JSON.stringify({ serverSession: health.serverSession, idempotency_key: `hooks-linked-${++keys}`, ...body }) });
  };

  test("B's thread: created by B's agent, archived and answered from A's window; only B fires, and names itself", async () => {
    const received: InboxHookEvent[] = [];
    const sink = Bun.serve({ port: 0, fetch: async (req) => (received.push((await req.json()) as InboxHookEvent), new Response("ok")) });
    const dataA = scratch("plannotator-hooks-linked-a-");
    const dataB = scratch("plannotator-hooks-linked-b-");
    for (const dir of [dataA, dataB]) writeFileSync(join(dir, "hooks.json"), JSON.stringify({ hooks: [{ on: ["*"], url: `http://127.0.0.1:${sink.port}/hook` }] }));
    const a = await start(dataA);
    const b = await start(dataB);
    let client: Client | null = null;
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) });
      expect(linked.status).toBe(201);
      const bId = (JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const aId = (JSON.parse(readFileSync(join(dataB, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;

      client = new Client({ name: "inbox-hooks-linked", version: "1.0.0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${at(b.port)}/mcp`)));
      const project = scratch("plannotator-hooks-linked-project-");
      const sent = ((await client.callTool({ name: "send_message", arguments: { project_path: project, agent_session: "ses_b", body: "Deploy is ready." } })) as { structuredContent: { thread_id: string; message_id: string } }).structuredContent;
      await waitFor("B's thread on A", async () => ((await get(a.port, "/api/inbox/threads?machines=1")).sections as Json[]).flatMap((s) => s.threads).some((r: Json) => r.thread_id === sent.thread_id));

      // From A's window: a reply, then Archive, both on B's thread.
      const opened = await get(a.port, `/api/inbox/m/${bId}/threads/${sent.thread_id}`);
      const replied = await press(a.port, `/api/inbox/m/${bId}/messages/${sent.message_id}/reply`, { words: "Ship it.", seen_through_seq: opened.cursor });
      expect(replied.status, await replied.clone().text()).toBe(200);
      expect((await press(a.port, `/api/inbox/m/${bId}/messages/${sent.thread_id}/resolve`, { resolved: true })).status).toBe(200);
      expect(b.store.message(sent.thread_id)!.resolved_at).not.toBeNull();

      const kinds = () => received.filter((e) => e.thread_id === sent.thread_id).map((e) => `${e.event}:${e.author?.kind ?? "-"}`);
      await waitFor("B's events", () => kinds().includes("thread.archived:-"), 15_000);
      await Bun.sleep(300);
      expect(kinds()).toEqual(["thread.created:agent", "message.received:agent", "message.received:person", "thread.archived:-"]);
      // Every one from B, under B's own id (the one A knows it by), none from A.
      expect(new Set(received.map((e) => e.machine.id))).toEqual(new Set([bId]));
      expect(received.some((e) => e.machine.id === aId)).toBe(false);
      // Each event once: their ids are unique.
      expect(new Set(received.map((e) => e.id)).size).toBe(received.length);
    } finally {
      await client?.close().catch(() => {});
      a.stop();
      b.stop();
      sink.stop(true);
    }
  }, 120_000);
});
