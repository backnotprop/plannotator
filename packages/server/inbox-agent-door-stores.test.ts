/**
 * Multiple Inboxes: a paired cloud agent reaches a thread in a second Inbox through the agent door as it reaches one
 * in the first, with no Inbox running (the door's own handler on a router of stores).
 *
 * The failures this guards: fetch_file of a file on a message in a second Inbox answered "No message" (or was asked
 * of a linked computer), and a thread there read as out of the agent's scope.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordInboxAttachments } from "@plannotator/shared/inbox/attachments";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxAgentDoor } from "./inbox-agent-door";
import type { InboxCloudAgent, InboxCloudAgents } from "./inbox-cloud-agents";
import type { InboxMcpContext } from "./inbox-mcp";

const TOKEN = `tok_${"A".repeat(43)}`;
const WORK = `box_01KWRK${"0".repeat(20)}`;
type Result = { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, any> };

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-door-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const store = stores.first;
  const ledgerRoot = join(root, "ledger");
  mkdirSync(ledgerRoot, { recursive: true });
  writeFileSync(join(ledgerRoot, "notes.md"), "# Notes\n\nRetry with backoff.\n");
  const ledger = store.ensureProject({ name: "ledger", root: ledgerRoot });
  const agent: InboxCloudAgent = { session: "cloud.0123456789ab", name: "Fixer", preset: "other", url: null, key: null, project_id: null, created_at: "2026-11-21T00:00:00.000Z", key_set_at: null, key_rejected_at: null, device_id: "dev_1" };
  const place = join(store.dir, "cloud-agents", agent.session, "Fixer");
  mkdirSync(place, { recursive: true });
  const agents = { byDevice: (id: string) => (id === "dev_1" ? agent : null), homeRoot: () => place, home: () => store.ensureProject({ name: "Fixer", root: place }), homeName: () => "Fixer", seen: () => {} } as unknown as InboxCloudAgents;
  const device = { id: "dev_1", revoked_at: null };
  const devices = { byToken: (token: string) => (token === TOKEN ? device : null), byId: () => device, isOtherDevice: () => false, touch: () => {} };
  const door = createInboxAgentDoor({
    store,
    agents,
    devices: () => devices as never,
    mcp: { store, stores, baseUrl: () => "http://localhost:1/", resolveProject: async (path: string) => store.projectByRoot(path) ?? ledger } as unknown as InboxMcpContext,
  });
  const call = async (tool: string, args: Record<string, unknown>): Promise<Result> => {
    const response = await door.handle(new Request("http://127.0.0.1/api/inbox/agent/call", { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify({ tool, arguments: args }) }));
    return ((await response.json()) as { result: Result }).result;
  };
  // The agent's thread, in the second Inbox (written there directly: there is no move yet), with a file on it.
  const work = stores.of(WORK);
  const workLedger = work.ensureProject({ name: "ledger", root: ledgerRoot });
  const [notes] = await recordInboxAttachments(work.dir, ["notes.md"], { base: ledgerRoot, at: new Date().toISOString() });
  const asked = work.sendMessage({ project_id: workLedger.id, author: { kind: "agent", host: "other", session: agent.session, name: "Fixer" }, subject: "Retry order", body: "The notes.", attachments: [notes!] }).message;
  return { stores, work, call, asked, ledgerRoot, door };
}

test("fetch_file reads a file on a message held in a second Inbox", async () => {
  const w = await world();
  const fetched = await w.call("fetch_file", { message_id: w.asked.id, file: "notes.md" });
  expect(fetched.isError).toBeFalsy();
  expect(fetched.structuredContent?.size).toBe("# Notes\n\nRetry with backoff.\n".length);
});

test("a file the agent sends as bytes in a reply to a second Inbox's thread is kept in that Inbox's folder", async () => {
  const w = await world();
  const sent = await w.call("send_message", { reply_to: w.asked.id, body: "The plan, attached.", attachments: [{ name: "plan.txt", data: Buffer.from("step one").toString("base64") }] });
  expect(sent.isError).toBeFalsy();
  const reply = w.work.message(w.work.threadMessageIds(w.asked.thread_id).at(-1)!)!;
  expect(reply.attachments?.map((file) => file.name)).toEqual(["plan.txt"]);
  expect(reply.attachments![0]!.path.startsWith(w.work.dir)).toBe(true);
});

test("the door counts a second Inbox's thread in scope for the agent that wrote in it", async () => {
  const w = await world();
  expect(w.door.inScopeOf(w.asked.thread_id, "dev_1")).toBe(true);
});
