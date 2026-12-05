/**
 * A linked machine's thread read through the forward (inbox-machine-thread-reads.ts): given up only after its silence
 * limit with no byte (while bytes arrive it goes on, however long), which routes it covers, and, on two real Inboxes
 * linked through B's tailnet door listener, answered `machine_offline` at once while B is marked away behind a link
 * that swallows packets.
 *
 * What regresses: a long thread on a slow link cut off at the forward's 15 s to its headers and said to be on a
 * machine that cannot be reached; the window's own slow reading counted as that machine's silence; a thread read of a
 * machine known to be away waiting out the request's limit (a Send's fresh read then fails instead of being held).
 *
 * Starts Inboxes: CI runs it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "./inbox";
import { isMachineThreadRead, silenceLimited } from "./inbox-machine-thread-reads";
import { waitFor } from "../../tests/helpers/inbox-world";

type Json = Record<string, any>;
const encoder = new TextEncoder();

/** A body that sends `chunks` pieces, `gapMs` apart, then ends (or, `stall`, never ends). */
function trickle(chunks: number, gapMs: number, stall = false): Response {
  let sent = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent === chunks) {
        if (!stall) controller.close();
        return new Promise(() => {});
      }
      return new Promise((resolve) => {
        timer = setTimeout(() => {
          sent += 1;
          controller.enqueue(encoder.encode(`chunk ${sent};`));
          resolve();
        }, gapMs);
      });
    },
    cancel() {
      if (timer) clearTimeout(timer);
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "application/json" } });
}

describe("the silence rule", () => {
  test("the routes it covers: a thread; not the list, the archived list or a thread's other reads", () => {
    expect(isMachineThreadRead("threads/msg_01K")).toBe(true);
    expect(isMachineThreadRead("threads/archived")).toBe(false);
    expect(isMachineThreadRead("threads/msg_01K/steps")).toBe(false);
    expect(isMachineThreadRead("threads/msg_01K/draft")).toBe(false);
    expect(isMachineThreadRead("threads")).toBe(false);
  });

  test("bytes that keep arriving are never cut, though the whole read is longer than the limit", async () => {
    let aborted = false;
    const started = Date.now();
    const text = await silenceLimited(trickle(8, 40), 120, () => (aborted = true)).text();
    expect(Date.now() - started).toBeGreaterThan(240);
    expect(text).toBe(Array.from({ length: 8 }, (_, i) => `chunk ${i + 1};`).join(""));
    expect(aborted).toBe(false);
  });

  test("silence past the limit gives the read up: the body fails and the far request is aborted", async () => {
    let aborted = false;
    const started = Date.now();
    const read = await silenceLimited(trickle(2, 20, true), 150, () => (aborted = true))
      .text()
      .then(
        () => "read",
        () => "failed",
      );
    expect(read).toBe("failed");
    expect(aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  test("a reader slower than the limit (the window on its own slow link) never counts as that machine's silence", async () => {
    let aborted = false;
    const reader = silenceLimited(trickle(3, 5), 60, () => (aborted = true)).body!.getReader();
    const got: string[] = [];
    for (;;) {
      await Bun.sleep(120);
      const { done, value } = await reader.read();
      if (done) break;
      got.push(new TextDecoder().decode(value));
    }
    expect(got).toEqual(["chunk 1;", "chunk 2;", "chunk 3;"]);
    expect(aborted).toBe(false);
  });

  test("an answer with no body is passed as it is", () => {
    const empty = new Response(null, { status: 204 });
    expect(silenceLimited(empty, 100, () => {})).toBe(empty);
  });
});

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

describe("a thread read of a linked machine marked away", () => {
  const dirs: string[] = [];
  const sandboxWas = process.env.PLANNOTATOR_TEST_SANDBOX;
  let a: InboxServer;
  let b: InboxServer;
  let doorB = "";
  let machineB = "";
  let thread = "";

  const scratch = (prefix: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    dirs.push(dir);
    return dir;
  };
  const at = (server: InboxServer) => `http://127.0.0.1:${server.port}`;
  const session = async (server: InboxServer) => ((await (await fetch(`${at(server)}/api/inbox/health`)).json()) as Json).serverSession as string;
  const post = async (server: InboxServer, path: string, body: Json) => fetch(`${at(server)}${path}`, { method: "POST", body: JSON.stringify({ serverSession: await session(server), ...body }) });
  const stateOfB = async () => (((await (await fetch(`${at(a)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((m) => m.id === machineB)?.state as string | undefined;

  beforeAll(async () => {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
    const tsB = scriptedTailscale();
    a = await startInboxServer({ dataDir: join(scratch("plannotator-thread-reads-a-"), "data"), binaryPath: null, phones: false, tailscale: scriptedTailscale().run });
    b = await startInboxServer({ dataDir: join(scratch("plannotator-thread-reads-b-"), "data"), binaryPath: null, phones: false, tailscale: tsB.run });
    // B publishes its door (the door-only listener tailscale serve points at) and offers; A links through it.
    const offered = (await (await post(b, "/api/inbox/machines/offer", { tailscale: true })).json()) as Json;
    doorB = tsB.serve.get(8443)!;
    machineB = offered.machine.id as string;
    expect((await post(a, "/api/inbox/machines/link", { link: offered.link, address: doorB, back: at(a) })).status).toBe(201);
    const client = new Client({ name: "inbox-machine-thread-reads", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${at(b)}/mcp`)));
    try {
      const result = (await client.callTool({ name: "send_message", arguments: { project_path: scratch("plannotator-thread-reads-project-"), agent_session: "ses_away", agent_host: "claude-code", agent_name: "Claude Code", body: "Before the link went." } })) as { structuredContent: Json };
      thread = result.structuredContent.thread_id as string;
    } finally {
      await client.close().catch(() => {});
    }
    await waitFor("B online on A", async () => (await stateOfB()) === "online");
  }, 60_000);

  afterAll(() => {
    a?.stop();
    b?.stop();
    if (sandboxWas === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
    else process.env.PLANNOTATOR_TEST_SANDBOX = sandboxWas;
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  test("B away behind a link that swallows packets: a thread read through A answers machine_offline at once, never after the 15 s request limit", async () => {
    const threadUrl = `${at(a)}/api/inbox/m/${machineB}/threads/${thread}`;
    expect((await fetch(threadUrl)).status).toBe(200);
    b.stop();
    await waitFor("A sees B away", async () => (await stateOfB()) === "offline", 30_000);
    // B's door port now takes connections and never answers (a link that drops packets: nothing refuses).
    const hole = Bun.listen({ hostname: "127.0.0.1", port: Number(new URL(doorB).port), socket: { data() {}, open() {} } });
    try {
      const started = Date.now();
      const read = await fetch(threadUrl);
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(read.status).toBe(503);
      expect(((await read.json()) as Json).code).toBe("machine_offline");
    } finally {
      hole.stop(true);
    }
  }, 60_000);
});
