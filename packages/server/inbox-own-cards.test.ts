import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_CARD_ACTION_ON } from "@plannotator/core/inbox-types";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { startInboxServer, type InboxServer } from "./inbox";
import { parseLinkOffer } from "./inbox-links";

const ENV_KEYS = ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_INBOX_TAILSCALE", "PLANNOTATOR_BROWSER", "HOME", "PLANNOTATOR_TEST_SANDBOX"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

type Json = Record<string, any>;
type Result = { isError?: boolean; content: { text: string }[]; structuredContent: Json };

const MAGIC = "inbox-host.tail0000.ts.net";

function scriptedTailscale(): TailscaleRunner {
  const serve = new Map<number, string>();
  return (args) => {
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[0] === "status") return ok(JSON.stringify({ Self: { DNSName: `${MAGIC}.`, UserID: 42, TailscaleIPs: ["100.100.1.1"] }, User: { "42": { ID: 42, LoginName: "owner@example.com" } } }));
    if (args[1] === "status") {
      if (serve.size === 0) return ok("{}");
      return ok(JSON.stringify({ TCP: Object.fromEntries([...serve.keys()].map((p) => [String(p), { HTTPS: true }])), Web: Object.fromEntries([...serve].map(([p, proxy]) => [`${MAGIC}:${p}`, { Handlers: { "/": { Proxy: proxy } } }])) }));
    }
    const httpsPort = Number(/--https=(\d+)/.exec(args.join(" "))![1]);
    if (args.includes("off")) serve.delete(httpsPort);
    else serve.set(httpsPort, args.at(-1)!);
    return ok(`https://${MAGIC}:${httpsPort}/\n`);
  };
}

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-own-cards-")));
  roots.push(root);
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const folder = join(root, "harbor");
  for (const dir of [dataDir, home, folder]) mkdirSync(dir, { recursive: true });
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  process.env.HOME = home;
  process.env.PLANNOTATOR_BROWSER = NO_BROWSER;
  process.env.PLANNOTATOR_TEST_SANDBOX = dataDir;
  delete process.env.PLANNOTATOR_INBOX_TAILSCALE;
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ updateCheck: false, inboxTailscale: true, inboxSteps: false }));
  const server = await startInboxServer({ dataDir, binaryPath: null, phones: true, board: true, tailscale: scriptedTailscale(), readProjectRepo: async () => null });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const client = new Client({ name: "inbox-own-cards-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  clients.push(client);
  const call = async (args: Json) => (await client.callTool({ name: "card", arguments: { project_path: folder, agent_session: "ses_a", agent_host: "claude-code", ...args } })) as Result;
  await client.callTool({ name: "send_message", arguments: { project_path: folder, agent_session: "ses_seed", body: "seed" } });
  return { base, server, post, call };
}

test.if(INBOX_CARD_ACTION_ON)("only the person's New card makes a card with no project, and an agent's card calls never see or touch it", async () => {
  const w = await world();
  const made = await w.post("/api/inbox/cards", { project: null, title: "Renew passport" });
  expect(made.status).toBe(200);
  const card = ((await made.json()) as Json).card;
  expect(card.project_id).toBeNull();
  expect((await w.post("/api/inbox/cards", { title: "No field" })).status).toBe(422);

  const listed = await w.call({ op: "list", asked_by: "anyone", include_resolved: true });
  expect(JSON.stringify(listed)).not.toContain(card.id);
  const said = await w.call({ op: "say", card_id: card.id, say: "on it" });
  expect(said.isError).toBe(true);
  expect(said.content[0]!.text).toContain("card_not_found");
  expect(w.server.store.card(card.id)!.said).toBeNull();
});

test.if(INBOX_CARD_ACTION_ON)("a linked machine reads cards with no project only when it asks with own=1", async () => {
  const w = await world();
  const card = ((await (await w.post("/api/inbox/cards", { project: null, title: "Renew passport" })).json()) as Json).card;
  const offered = (await (await w.post("/api/inbox/machines/offer", {})).json()) as { link: string };
  const { token } = (await (await w.post("/api/inbox/device/pair", { name: "MacBook", platform: "machine", secret: parseLinkOffer(offered.link)!.secret })).json()) as { token: string };
  const read = async (search: string) => ((await (await fetch(`${w.base}/api/inbox/device/cards${search}`, { headers: { Authorization: `Bearer ${token}` } })).json()) as Json).cards.map((c: Json) => c.id);
  expect(await read("")).not.toContain(card.id);
  expect(await read("?own=1")).toContain(card.id);
  const window = ((await (await fetch(`${w.base}/api/inbox/cards`)).json()) as Json).cards.map((c: Json) => c.id);
  expect(window).toContain(card.id);
});
