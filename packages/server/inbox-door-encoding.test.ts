/**
 * The device door's own listener compresses its JSON answers (inbox-encoding.ts), and a linked machine's transport
 * asks for them and hands on the decoded answer (inbox-transport-tailnet.ts `decodedAnswer`). Two real Inboxes: A
 * links with B through B's tailnet door listener (the one `tailscale serve` points at), as a tailnet peer would.
 *
 * What regresses:
 *  - the door's list and thread reads sent whole over a slow link (they compress 4-8x);
 *  - the event stream buffered to be compressed;
 *  - a forwarded answer handed to the window with the compressed bytes' `Content-Encoding` or a `Content-Length` that
 *    is not the decoded body's.
 * The transport and the forward without an Inbox: inbox-forward-compressed.test.ts.
 *
 * Starts Inboxes: CI runs it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "./inbox";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

/** Tailscale's serve config, kept by a scripted CLI through the seam the Inbox runs the real one with (as inbox-machines.test.ts does). */
function scriptedTailscale() {
  const serve = new Map<number, string>();
  const run: TailscaleRunner = (args) => {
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
  return { serve, run };
}

describe("the device door's answers compressed, read through a linked machine's transport", () => {
  const dirs: string[] = [];
  const sandboxWas = process.env.PLANNOTATOR_TEST_SANDBOX;
  let a: InboxServer;
  let b: InboxServer;
  let dataA = "";
  let doorB = "";
  let machineB = "";
  let tokenAOnB = "";
  let thread = "";

  const scratch = (prefix: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    dirs.push(dir);
    return dir;
  };
  const at = (server: InboxServer) => `http://127.0.0.1:${server.port}`;
  const session = async (server: InboxServer) => ((await (await fetch(`${at(server)}/api/inbox/health`)).json()) as Json).serverSession as string;
  const post = async (server: InboxServer, route: string, body: Json) => fetch(`${at(server)}${route}`, { method: "POST", body: JSON.stringify({ serverSession: await session(server), ...body }) });

  beforeAll(async () => {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
    const tsB = scriptedTailscale();
    dataA = join(scratch("plannotator-door-encoding-a-"), "data");
    a = await startInboxServer({ dataDir: dataA, binaryPath: null, phones: false, tailscale: scriptedTailscale().run });
    b = await startInboxServer({ dataDir: join(scratch("plannotator-door-encoding-b-"), "data"), binaryPath: null, phones: false, tailscale: tsB.run });
    // B publishes its door (the door-only listener tailscale serve points at) and offers; A links through it.
    const offered = (await (await post(b, "/api/inbox/machines/offer", { tailscale: true })).json()) as Json;
    doorB = tsB.serve.get(8443)!;
    expect(doorB).not.toBe(at(b));
    machineB = offered.machine.id as string;
    expect((await post(a, "/api/inbox/machines/link", { link: offered.link, address: doorB, back: at(a) })).status).toBe(201);
    tokenAOnB = ((JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")) as Json).links as Json[]).find((l) => l.id === machineB)!.token as string;
    // A thread on B long enough to be worth compressing.
    const project = scratch("plannotator-door-encoding-project-");
    const client = new Client({ name: "inbox-door-encoding", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${at(b)}/mcp`)));
    try {
      const words = Array.from({ length: 400 }, (_, i) => `Line ${i}: the plan for the slow link, step by step.`).join("\n");
      const result = (await client.callTool({ name: "send_message", arguments: { project_path: project, agent_session: "ses_door", agent_host: "claude-code", agent_name: "Claude Code", body: words } })) as { structuredContent: Json };
      thread = result.structuredContent.thread_id as string;
    } finally {
      await client.close().catch(() => {});
    }
    await waitFor("B online on A", async () => (((await (await fetch(`${at(a)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((m) => m.id === machineB)?.state === "online");
  }, 60_000);

  afterAll(() => {
    a?.stop();
    b?.stop();
    if (sandboxWas === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
    else process.env.PLANNOTATOR_TEST_SANDBOX = sandboxWas;
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  test("B's door listener compresses a thread read for a caller that takes gzip or br, and sends identity to one that does not; never the event stream", async () => {
    const url = `${doorB}/api/inbox/device/threads/${thread}`;
    const auth = { Authorization: `Bearer ${tokenAOnB}` };
    // On the wire (fetch told not to decode).
    const zipped = await fetch(url, { headers: { ...auth, "Accept-Encoding": "gzip" }, decompress: false } as RequestInit);
    expect(zipped.status).toBe(200);
    expect(zipped.headers.get("content-encoding")).toBe("gzip");
    const zippedBytes = (await zipped.arrayBuffer()).byteLength;
    const brotli = await fetch(url, { headers: { ...auth, "Accept-Encoding": "br" }, decompress: false } as RequestInit);
    expect(brotli.headers.get("content-encoding")).toBe("br");
    await brotli.arrayBuffer();
    const plain = await fetch(url, { headers: { ...auth, "Accept-Encoding": "identity" } });
    expect(plain.headers.get("content-encoding")).toBeNull();
    const plainText = await plain.text();
    expect(zippedBytes * 4).toBeLessThan(plainText.length);
    const events = await fetch(`${doorB}/api/inbox/device/events`, { headers: { ...auth, Accept: "text/event-stream", "Accept-Encoding": "gzip" } });
    expect(events.status).toBe(200);
    expect(events.headers.get("content-encoding")).toBeNull();
    await events.body?.cancel();
  }, 30_000);

  test("A's forward reads B's thread through its transport: decoded, with no Content-Encoding and an honest length; B's rows are in A's list", async () => {
    const plain = (await (await fetch(`${doorB}/api/inbox/device/threads/${thread}`, { headers: { Authorization: `Bearer ${tokenAOnB}`, "Accept-Encoding": "identity" } })).json()) as Json;
    const forwarded = await fetch(`${at(a)}/api/inbox/m/${machineB}/threads/${thread}`, { headers: { "Accept-Encoding": "identity" } });
    expect(forwarded.status).toBe(200);
    expect(forwarded.headers.get("content-encoding")).toBeNull();
    const text = await forwarded.text();
    const length = forwarded.headers.get("content-length");
    if (length !== null) expect(Number(length)).toBe(Buffer.byteLength(text));
    expect((JSON.parse(text) as Json).thread).toEqual(plain.thread);
    await waitFor("B's thread in A's list", async () => JSON.stringify(await (await fetch(`${at(a)}/api/inbox/threads?machines=1`)).json()).includes(thread));
  }, 30_000);

  test("both ways, a cold linked open forwards the newest read and the owner still supplies all history", async () => {
    for (const [owner, viewer] of [[a, b], [b, a]] as const) {
      const project = owner.store.ensureProject({ name: "desk", root: scratch("plannotator-linked-window-") });
      const author = { kind: "agent", host: "codex", session: "ses_desk", name: null } as const;
      const send = (reply_to: string | null, i: number) => owner.store.sendMessage({ project_id: project.id, author, reply_to, body: "Report " + i + " " + "words ".repeat(200) }).message;
      const id = send(null, 0).id;
      for (let i = 1; i < 50; i++) send(id, i);
      owner.store.markSeen(id);
      await waitFor("the thread on the linked list", async () => JSON.stringify(await (await fetch(`${at(viewer)}/api/inbox/threads?machines=1`)).json()).includes(id));
      const cold = await fetch(`${at(viewer)}/api/inbox/threads/${id}?machines=1&newest=24`);
      const machine = cold.headers.get("X-Plannotator-Thread-Owner");
      expect(machine).toBeTruthy();
      const part = (await cold.json()) as Json;
      expect(part.thread.message_window).toMatchObject({ start: 26, total: 50 });
      expect(part.message_stamp).toBeUndefined();
      const path = `${at(viewer)}/api/inbox/m/${machine}/threads/${id}`;
      const refresh = path + "?known_gap=" + part.thread.message_window.gap;
      const same = (await (await fetch(refresh)).json()) as Json;
      expect(same.thread.message_window).toEqual(part.thread.message_window);
      expect(same.thread.messages).toHaveLength(25);
      const full = (await (await fetch(path)).json()) as Json;
      expect(full.thread.messages).toHaveLength(50);
      expect(full.thread.message_window).toBeUndefined();
      expect(part.thread.messages).toEqual([full.thread.messages[0], ...full.thread.messages.slice(-24)]);
      const latest = send(id, 50);
      const unread = (await (await fetch(path + "?newest=24")).json()) as Json;
      expect(unread.thread.messages).toHaveLength(51);
      expect(unread.thread.messages.at(-1).id).toBe(latest.id);
      owner.store.markSeen(id);
      const shifted = (await (await fetch(refresh)).json()) as Json;
      expect(shifted.thread.messages).toHaveLength(51);
      expect(shifted.thread.message_window).toBeUndefined();
    }
  }, 30_000);
});
