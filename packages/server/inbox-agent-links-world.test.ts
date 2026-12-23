/**
 * The links a real Inbox hands agents (inbox-agent-links.ts), and a tailnet link
 * opened on this computer staying on the tailnet address with this computer's
 * screen actions (inbox.ts `screenVia`, `ownNode`), through the tailnet listener
 * exactly as `tailscale serve` hands it requests. Scripted `tailscale` (never the
 * real one), temp PLANNOTATOR_DATA_DIR.
 * The pure rules are in inbox-agent-links.test.ts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "./inbox";

type Json = Record<string, any>;

const MAGIC = "macbook-pro.tail0000.ts.net";
const OWNER = "owner@example.com";
/** This computer's own tailnet address: what serve puts in X-Forwarded-For for a browser here. */
const SELF_IP = "100.64.0.7";
/** A phone of the same tailnet. */
const PHONE_IP = "100.64.0.9";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];
const restoreEnv: (() => void)[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => undefined);
  for (const server of servers.splice(0)) server.stop();
  for (const restore of restoreEnv.splice(0).reverse()) restore();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setEnv(name: string, value: string | undefined): void {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  restoreEnv.push(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

function fakeTailscale(): TailscaleRunner {
  const serve = new Map<number, string>();
  return (args) => {
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[0] === "status") {
      return ok(JSON.stringify({ BackendState: "Running", Self: { DNSName: `${MAGIC}.`, UserID: 42, TailscaleIPs: [SELF_IP] }, User: { "42": { ID: 42, LoginName: OWNER } } }));
    }
    if (args[1] === "status") {
      if (serve.size === 0) return ok("{}");
      return ok(
        JSON.stringify({
          TCP: Object.fromEntries([...serve.keys()].map((p) => [String(p), { HTTPS: true }])),
          Web: Object.fromEntries([...serve].map(([p, proxy]) => [`${MAGIC}:${p}`, { Handlers: { "/": { Proxy: proxy } } }])),
        }),
      );
    }
    const httpsPort = Number(/--https=(\d+)/.exec(args.join(" "))![1]);
    if (args.includes("off")) serve.delete(httpsPort);
    else serve.set(httpsPort, args.at(-1)!);
    return ok(`Available within your tailnet:\n\nhttps://${MAGIC}:${httpsPort}/\n`);
  };
}

/** A scratch Inbox whose config.json holds `config`, one git project, and an MCP client on /mcp. */
async function world(config: Json) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-agent-links-")));
  roots.push(root);
  const project = join(root, "harbor");
  mkdirSync(project);
  Bun.spawnSync(["git", "init", "-q"], { cwd: project, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ updateCheck: false, ...config }));
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  for (const name of ["PLANNOTATOR_INBOX_TAILSCALE", "PLANNOTATOR_INBOX_PUBLIC_URL", "PLANNOTATOR_URL_HOST"]) setEnv(name, undefined);
  const inbox = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: fakeTailscale() });
  servers.push(inbox);
  const client = new Client({ name: "inbox-agent-links-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${inbox.port}/mcp`)));
  clients.push(client);
  const call = async (name: string, args: Json) => {
    const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[]; structuredContent?: Json };
    if (result.isError) throw new Error(result.content[0]!.text);
    return result.structuredContent as Json;
  };
  const common = { project_path: project, agent_session: "ses_a", agent_host: "claude-code", agent_name: "Claude Code" };
  /** send_message, read_thread and the person's reply as the bridge delivers it: the three links an agent gets. */
  const links = async (key: string) => {
    const sent = await call("send_message", { ...common, body: `Which layout? (${key})\n\n:::question\nCards or a table?\n\n- [ ] Cards\n- [ ] A table\n:::` });
    const read = await call("read_thread", { project_path: project, agent_session: "ses_a", thread_id: sent.thread_id });
    const replied = await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/messages/${sent.message_id}/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${inbox.port}` },
      body: JSON.stringify({ serverSession: inbox.serverSession, idempotency_key: `reply-${key}`, words: "Cards." }),
    });
    expect(replied.status).toBe(200);
    const polled = (await (
      await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/bridge/poll`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${inbox.token}` },
        body: JSON.stringify({ session: "ses_a", host: "claude-code", waitMs: 0 }),
      })
    ).json()) as { commands: { thread_id: string; url: string }[] };
    const delivered = polled.commands.find((c) => c.thread_id === sent.thread_id);
    return { thread: sent.thread_id as string, sent: sent.url as string, read: read.url as string, delivered: delivered?.url };
  };
  return { inbox, dataDir, links };
}

/** A request as `tailscale serve` hands it to the tailnet listener: the owner's login, the served Host, and the peer's address. */
function throughServe(inbox: InboxServer, path: string, from: string, headers: Record<string, string> = {}) {
  const listener = inbox.tailscale.listenerPort();
  if (listener === null) throw new Error("not published");
  return fetch(`http://127.0.0.1:${listener}${path}`, {
    redirect: "manual",
    headers: { Host: `${MAGIC}:${inbox.port}`, "Tailscale-User-Login": OWNER, "X-Forwarded-For": from, "X-Forwarded-Proto": "https", ...headers },
  });
}

const NAVIGATE = { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document", "Sec-Fetch-Site": "none" };

describe("the links an Inbox hands agents", () => {
  test("published on the tailnet: every link is the tailnet address; the Inbox's own URL and the registry stay local", async () => {
    const { inbox, dataDir, links } = await world({ inboxTailscale: true });
    const tailnet = `https://${MAGIC}:${inbox.port}/`;
    expect(inbox.tailscale.state().url).toBe(tailnet);
    // The MCP calls reach the window's port at 127.0.0.1, yet every link names the tailnet: never the request's Host.
    const got = await links("one");
    expect(got).toEqual({ thread: got.thread, sent: `${tailnet}#thread=${got.thread}`, read: `${tailnet}#thread=${got.thread}`, delivered: `${tailnet}#thread=${got.thread}` });
    expect(inbox.url).toBe(`http://localhost:${inbox.port}/`);
    expect(JSON.parse(readFileSync(join(dataDir, "inbox", "inbox.json"), "utf8")).url).toBe(inbox.url);
  });

  test("tailnet off: localhost, as before; switched off while running, the next link is local again", async () => {
    const off = await world({});
    const local = await off.links("off");
    expect(local.sent).toBe(`${off.inbox.url}#thread=${local.thread}`);
    expect(local.delivered).toBe(local.sent);

    const on = await world({ inboxTailscale: true });
    const origin = `http://127.0.0.1:${on.inbox.port}`;
    const switched = await fetch(`${origin}/api/inbox/settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ serverSession: on.inbox.serverSession, tailscale: { on: false } }),
    });
    expect(switched.status).toBe(200);
    expect(on.inbox.tailscale.state().url).toBeNull();
    const after = await on.links("after");
    expect(after.sent).toBe(`${on.inbox.url}#thread=${after.thread}`);
  });

  test("the address the person set wins over the tailnet's", async () => {
    const { links } = await world({ inboxTailscale: true, inboxPublicUrl: "https://inbox.example.com/plannotator" });
    const got = await links("set");
    expect([got.sent, got.read, got.delivered]).toEqual(Array(3).fill(`https://inbox.example.com/plannotator/#thread=${got.thread}`));
  });
});

describe("a tailnet link opened in a browser on this computer", () => {
  test("stays on the tailnet address, and acts on this computer's screen; a phone does not", async () => {
    const { inbox } = await world({ inboxTailscale: true });
    for (const from of [SELF_IP, PHONE_IP]) {
      const page = await throughServe(inbox, "/?from=agent", from, NAVIGATE);
      expect(page.status).not.toBe(307);
      expect(page.headers.get("location")).toBeNull();
    }
    // Open in's app list: the screen routes' guard, read without launching anything.
    const FETCH = { "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "empty" };
    expect((await throughServe(inbox, "/api/inbox/open-in/apps", SELF_IP, FETCH)).status).toBe(200);
    const phone = await throughServe(inbox, "/api/inbox/open-in/apps", PHONE_IP, FETCH);
    expect(phone.status).toBe(403);
    expect(((await phone.json()) as Json).code).toBe("local_only");
  });

  test("its first open carries the localhost window's look, once; a phone gets nothing, an unknown cookie never goes", async () => {
    const { inbox } = await world({ inboxTailscale: true });
    const setOn = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]);
    // The localhost window's requests carry its cookies: look ones, a session-like one, and another port's.
    await fetch(`http://127.0.0.1:${inbox.port}/api/inbox/threads`, {
      headers: { Cookie: "plannotator-theme=dark; plannotator-inbox-sidebar-width=312; plannotator-session=secret; other-app=x" },
    });
    expect(await setOn(await throughServe(inbox, "/", PHONE_IP, NAVIGATE))).toEqual([]);
    const first = await setOn(await throughServe(inbox, "/", SELF_IP, NAVIGATE));
    expect(first.sort()).toEqual(["plannotator-inbox-sidebar-width=312", "plannotator-theme=dark"]);
    // The person changed the theme on the tailnet address: it is theirs, not written over.
    expect(await setOn(await throughServe(inbox, "/", SELF_IP, { ...NAVIGATE, Cookie: "plannotator-theme=light" }))).toEqual([]);
  });

  test("the listener's own guards come first; the data routes answer this computer", async () => {
    const { inbox } = await world({ inboxTailscale: true });
    // Another Tailscale account on this computer's address: refused.
    const listener = inbox.tailscale.listenerPort()!;
    const stranger = await fetch(`http://127.0.0.1:${listener}/`, {
      redirect: "manual",
      headers: { Host: `${MAGIC}:${inbox.port}`, "Tailscale-User-Login": "someone@example.com", "X-Forwarded-For": SELF_IP, ...NAVIGATE },
    });
    expect(stranger.status).toBe(403);
    // A Host that is not the served name: refused before anything else.
    const wrongHost = await throughServe(inbox, "/", SELF_IP, { ...NAVIGATE, Host: `127.0.0.1:${inbox.port}` });
    expect(wrongHost.status).toBe(403);
    const threads = await throughServe(inbox, "/api/inbox/threads", SELF_IP, { "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "empty" });
    expect(threads.status).toBe(200);
  });
});
