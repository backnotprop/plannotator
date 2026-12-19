/**
 * Two real Inboxes linked through B's tailnet door listener: with B away behind a link that swallows packets, a thread
 * read of B through A's forward is answered `machine_offline` after the short wait (MACHINE_AWAY_THREAD_WAIT_MS,
 * inbox-machine-thread-reads.ts), within the window's own 8 s, never after the forward's 15 s limit to the headers.
 *
 * What regresses: a thread read of a machine known to be away waiting out the request's limit, so the window gives up
 * with "The Inbox did not answer" first, and a Send's fresh read in Decision mode fails instead of being held for that
 * machine (`awayThreadRead` knows only `machine_offline`).
 *
 * Starts Inboxes: CI runs it. The rule itself, without an Inbox: inbox-machine-thread-reads.test.ts.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { THREAD_READ_TIMEOUT_MS } from "../inbox/app/constants";
import { startInboxServer, type InboxServer } from "./inbox";
import { waitFor } from "../../tests/helpers/inbox-world";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { DEAD_RELAY } from "../../tests/helpers/relay-pin-scan";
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

describe("a thread read of a linked machine marked away", () => {
  const dirs: string[] = [];
  const envWas = {
    PLANNOTATOR_TEST_SANDBOX: process.env.PLANNOTATOR_TEST_SANDBOX,
    PLANNOTATOR_RELAY_URL: process.env.PLANNOTATOR_RELAY_URL,
    PLANNOTATOR_BROWSER: process.env.PLANNOTATOR_BROWSER,
  };
  let a: InboxServer | undefined;
  let b: InboxServer | undefined;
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
  const stateOfB = async () => (((await (await fetch(`${at(a!)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((m) => m.id === machineB)?.state as string | undefined;

  beforeAll(async () => {
    // Sandboxed: temp data dirs, no browser, the relay pinned to a dead local port, never the real Tailscale.
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
    process.env.PLANNOTATOR_RELAY_URL = DEAD_RELAY;
    process.env.PLANNOTATOR_BROWSER = NO_BROWSER;
    const tsB = scriptedTailscale();
    a = await startInboxServer({ dataDir: join(scratch("plannotator-thread-reads-a-"), "data"), binaryPath: null, phones: false, tailscale: scriptedTailscale().run });
    b = await startInboxServer({ dataDir: join(scratch("plannotator-thread-reads-b-"), "data"), binaryPath: null, phones: false, tailscale: tsB.run });
    // B publishes its door (the door-only listener tailscale serve points at) and offers; A links through it.
    const offered = (await (await post(b, "/api/inbox/machines/offer", { tailscale: true })).json()) as Json;
    doorB = tsB.serve.get(8443)!;
    machineB = offered.machine.id as string;
    expect((await post(a, "/api/inbox/machines/link", { link: offered.link, address: doorB, back: at(a) })).status).toBe(201);
    const client = new Client({ name: "inbox-machine-thread-reads-away", version: "1.0.0" });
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
    for (const [name, value] of Object.entries(envWas)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  test("B away behind a link that swallows packets: a thread read through A answers machine_offline after the short wait, within the pane's 8 s, never after the 15 s request limit", async () => {
    const threadUrl = `${at(a!)}/api/inbox/m/${machineB}/threads/${thread}`;
    expect((await fetch(threadUrl)).status).toBe(200);
    b!.stop();
    await waitFor("A sees B away", async () => (await stateOfB()) === "offline", 30_000);
    // B's door port now takes connections and never answers (a link that drops packets: nothing refuses).
    const hole = Bun.listen({ hostname: "127.0.0.1", port: Number(new URL(doorB).port), socket: { data() {}, open() {} } });
    try {
      for (const attempt of ["first", "after the poke's redial into the hole (B stays marked away)"]) {
        const started = Date.now();
        const read = await fetch(threadUrl);
        const took = Date.now() - started;
        expect([attempt, read.status, ((await read.json()) as Json).code]).toEqual([attempt, 503, "machine_offline"]);
        expect(took).toBeLessThan(THREAD_READ_TIMEOUT_MS);
      }
    } finally {
      hole.stop(true);
    }
  }, 60_000);
});
