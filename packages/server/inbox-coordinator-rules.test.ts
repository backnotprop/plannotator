/**
 * The person's rules only for coordinators ("Only for coordinators: …"), on a running Inbox: who gets them, by every
 * path this Inbox hands rules or a coordinator's lines out. What regresses (the person, 2026-12-16): an agent that is
 * not a coordinator reads a coordinator's rules, takes itself for one and stops its work; or a coordinator loses them.
 *
 * Starts an Inbox: CI runs it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_MCP_CLIENT_HEADER, INBOX_SUBAGENT_META_KEY } from "@plannotator/shared/inbox/connection";
import { startInboxServer, type InboxServer } from "./inbox";

type Json = Record<string, any>;
const COORD = "ses-coord";
const WORKER = "ses-worker";
const PLAIN = "ses-plain";
const ONLY = "Only for coordinators: A coordinator never codes; it gives that to an agent.";
const RULES = `Be brief.\n${ONLY}\nMerge when green.`;

const saved = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, dir: process.env.PLANNOTATOR_DATA_DIR };
let root: string;
let folder: string;
let server: InboxServer;
let project: string;
let chat: string;
let coordinator: string;
let keys = 0;

const post = async (path: string, body: Json, headers: Record<string, string> = {}) => {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Json };
};
const bridge = async (path: string, session: string, body: Json) => (await post(path, { session, host: "claude-code", ...body }, { Authorization: `Bearer ${server.token}` })).json;
/** One poll of a session whose wakes carry the rules paragraph; every wake it got, as JSON text, and settled. */
const wakes = async (session: string, since?: string, carries = true): Promise<string> => {
  const { commands } = await bridge(INBOX_BRIDGE_POLL_PATH, session, { project_path: folder, waitMs: 0, tags: true, busy: false, rules_changed: carries, ...(since ? { context_since: since } : {}) });
  for (const { id } of commands as { id: string }[]) await bridge(INBOX_BRIDGE_EVENT_PATH, session, { type: "delivered", id });
  return JSON.stringify(commands);
};
const window_ = () => ({ Origin: `http://127.0.0.1:${server.port}`, "Sec-Fetch-Site": "same-origin" });
const say = (threadId: string, body: string) => server.store.sendReply(threadId, { words: body, idempotency_key: `say-${++keys}` });
/** One Inbox tool call by `session`: its whole result as text. */
const tool = async (session: string, name: string, args: Json, subagent?: string): Promise<string> => {
  const res = await fetch(`http://127.0.0.1:${server.port}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", [INBOX_MCP_CLIENT_HEADER]: "codex-mcp-client" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { ...args, agent_session: session, ...(name === "add_rule" ? { agent_host: "claude-code" } : {}) }, ...(subagent ? { _meta: { [INBOX_SUBAGENT_META_KEY]: { id: subagent, name: "Subagent" } } } : {}) } }),
  });
  return res.text();
};
const typeRules = (rules: string) => post("/api/inbox/settings", { serverSession: server.serverSession, prompts: { inbox: { rules } } }, window_());
const rulesKept = () => (JSON.parse(readFileSync(join(root, "data", "config.json"), "utf8")) as Json).prompts.inbox.rules as string;

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-coordinator-rules-")));
  process.env.PLANNOTATOR_TEST_SANDBOX = "1";
  process.env.PLANNOTATOR_DATA_DIR = join(root, "data");
  folder = join(root, "ledger");
  mkdirSync(folder);
  mkdirSync(join(root, "data"));
  writeFileSync(join(root, "data", "config.json"), JSON.stringify({ prompts: { inbox: { rules: RULES } } }));
  server = await startInboxServer({ dataDir: join(root, "data"), binaryPath: null, phones: false, coordinator: true, readProjectRepo: async () => null, launchHosts: () => [] });
  for (const session of [COORD, WORKER, PLAIN]) await wakes(session);
  project = server.store.ensureProject({ name: "ledger", root: folder }).id;
  chat = server.store.startPersonThread({ project_id: project, body: "Keep the release moving.", to: { host: "claude-code", session: COORD }, idempotency_key: "chat" }).message.id;
  expect(await wakes(COORD)).not.toContain(ONLY);
  coordinator = (await post("/api/inbox/coordinators", { serverSession: server.serverSession, thread_id: chat, name: "Release week" }, window_())).json.coordinator.id;
}, 60_000);

afterAll(() => {
  server?.stop();
  for (const [key, value] of [["PLANNOTATOR_TEST_SANDBOX", saved.sandbox], ["PLANNOTATOR_DATA_DIR", saved.dir]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

test("becoming a coordinator brings them and its setup page once, without the marking words; again only once its context starts fresh", async () => {
  say(chat, "Ship the importer.");
  const started = new Date(Date.now() - 3_600_000).toISOString();
  const first = await wakes(COORD, started);
  expect(first).toContain("as their coordinator. Follow them while you coordinate.]\\nA coordinator never codes");
  expect(first).not.toContain("Only for coordinators");
  // Its setup page in words came with them, once.
  expect(first.split("Their ids and folders").length - 1).toBe(1);
  say(chat, "And the exporter.");
  const later = await wakes(COORD, started);
  expect(later).toContain("[Threads you coordinate now:");
  expect(later).not.toContain("never codes");
  expect(later).not.toContain("Their ids and folders");
  // A compaction: its next poll says its context started again.
  say(chat, "Status?");
  const fresh = await wakes(COORD, new Date(Date.now() + 1000).toISOString());
  expect(fresh).toContain("A coordinator never codes");
  expect(fresh).toContain("Their ids and folders");
});

test("no other session gets them: not an ordinary one, nor one the coordinator works with, nor its subagent, in a wake, a tool result or after a change", async () => {
  const thread = server.store.sendMessage({ project_id: project, author: { kind: "agent", host: "claude-code", session: WORKER, name: "Worker" }, body: "The PR is up." }).message.id;
  expect((await post("/api/inbox/coordinator", { by: { host: "claude-code", session: COORD }, verb: "adopt", thread })).status).toBe(200);
  expect((await post("/api/inbox/coordinator", { by: { host: "claude-code", session: COORD }, verb: "tell", thread, text: "Rebase it." })).status).toBe(200);
  const told = await wakes(WORKER);
  expect(told).toContain("Rebase it.");
  expect(told).not.toContain(ONLY);
  // A change of the coordinators' rules alone is no change for it.
  await typeRules(`${RULES}\nOnly for coordinators: Use boat by default.`);
  say(thread, "Looks right.");
  const quiet = await wakes(WORKER);
  expect(quiet).toContain("Looks right.");
  expect(quiet).not.toContain("Their rules changed");
  // A change for everyone reaches it, without them.
  await typeRules(`${RULES}\nOnly for coordinators: Use boat by default.\nShip on Fridays.`);
  const result = await tool(WORKER, "read_thread", { thread_id: thread });
  expect(result).toContain("Ship on Fridays.");
  expect(result).not.toContain("Only for coordinators");
  expect(await tool(PLAIN, "read_thread", { thread_id: thread })).not.toContain("Only for coordinators");
  // The coordinator's own subagent neither gets them nor uses up the coordinator's notice.
  expect(await tool(COORD, "read_thread", { thread_id: thread }, "a1")).not.toContain("Only for coordinators");
  expect(await tool(COORD, "read_thread", { thread_id: thread })).toContain("New: Use boat by default.");
});

test("another agent's message answered in the coordinator's chat wakes that agent with nothing of the coordinator's", async () => {
  const guest = server.store.sendMessage({ project_id: project, author: { kind: "agent", host: "claude-code", session: PLAIN, name: "Guest" }, body: "The date format differs.", reply_to: chat }).message.id;
  server.store.sendReply(guest, { words: "Use ISO.", idempotency_key: "guest" });
  const heard = await wakes(PLAIN);
  expect(heard).toContain("Use ISO.");
  expect(heard).not.toContain("Only for coordinators");
  expect(heard).not.toContain("Threads you coordinate");
});

test("only a coordinator saves one, and it must say who a rule is for; nothing of the person's list is lost", async () => {
  expect(await tool(PLAIN, "add_rule", { rule: "Never sleep.", for: "coordinators" })).toContain("go to every agent");
  expect(await tool(PLAIN, "add_rule", { rule: "only for  Coordinators : Never sleep." })).toContain("go to every agent");
  expect(await tool(PLAIN, "add_rule", { rule: "", replaces: ONLY })).toContain("no rule reads exactly that");
  expect(await tool(PLAIN, "add_rule", { rule: "Name the file." })).toContain("Saved to the person's rules: Name the file.");
  expect(await tool(COORD, "add_rule", { rule: "Two agents at most." })).toContain("who is it for?");
  await tool(COORD, "add_rule", { rule: "Two agents at most.", for: "everyone" });
  await tool(COORD, "add_rule", { rule: "Two agents at most.", replaces: "Two agents at most.", for: "coordinators" });
  // Reworded, it stays what it was.
  await tool(COORD, "add_rule", { rule: "Three agents at most.", replaces: "Only for coordinators: Two agents at most." });
  expect(rulesKept().split("\n")).toEqual([...RULES.split("\n"), "Only for coordinators: Use boat by default.", "Ship on Fridays.", "Name the file.", "Only for coordinators: Three agents at most."]);
});

test("the person changes its instructions: the change's note says them once, and the next wakes say nothing again", async () => {
  expect((await post(`/api/inbox/coordinators/${coordinator}/instructions`, { serverSession: server.serverSession, instructions: "Ship small pull requests." }, window_())).status).toBe(200);
  const noted = await wakes(COORD);
  expect(noted.split("Ship small pull requests.").length - 1).toBe(1);
  expect(noted).not.toContain("Their ids and folders");
  say(chat, "Go on.");
  const next = await wakes(COORD);
  expect(next).toContain("Go on.");
  expect(next).not.toContain("Ship small pull requests.");
  expect(next).not.toContain("Their ids and folders");
});

test("an older connection, whose wakes never show the rules paragraph, still reads its setup under each of the person's messages", async () => {
  const OLD = "ses-old-coord";
  await wakes(OLD, undefined, false);
  const oldChat = server.store.startPersonThread({ project_id: project, body: "Look after the docs.", to: { host: "claude-code", session: OLD }, idempotency_key: "old-chat" }).message.id;
  expect((await post("/api/inbox/coordinators", { serverSession: server.serverSession, thread_id: oldChat, name: "Docs week" }, window_())).status).toBe(200);
  await wakes(OLD, undefined, false);
  for (const words of ["Status?", "And the index?"]) {
    say(oldChat, words);
    const got = await wakes(OLD, undefined, false);
    expect(got).toContain(words);
    expect(got.split("Their ids and folders").length - 1).toBe(1);
  }
  // A connection whose wakes show it does not get it under each recap.
  say(chat, "Next?");
  expect(await wakes(COORD)).not.toContain("Their ids and folders");
});

test("an older connection, whose wakes never show the rules paragraph, still reads them under each wake it gets as the coordinator", async () => {
  const OLD = "ses-old-rules";
  await wakes(OLD, undefined, false);
  const oldChat = server.store.startPersonThread({ project_id: project, body: "Look after the site.", to: { host: "claude-code", session: OLD }, idempotency_key: "old-rules-chat" }).message.id;
  expect((await post("/api/inbox/coordinators", { serverSession: server.serverSession, thread_id: oldChat, name: "Site week" }, window_())).status).toBe(200);
  await wakes(OLD, undefined, false);
  for (const words of ["Status?", "And the footer?", "Done yet?"]) {
    say(oldChat, words);
    const got = await wakes(OLD, undefined, false);
    expect(got).toContain(words);
    expect(got.split("A coordinator never codes").length - 1).toBe(1);
    expect(got).not.toContain("Only for coordinators");
  }
  // A connection whose wakes show the paragraph is not given them again under each wake.
  say(chat, "Next?");
  expect(await wakes(COORD)).not.toContain("A coordinator never codes");
});

test("stopped, it is told they no longer apply, and a note that waited for the coordinator goes to nobody", async () => {
  server.store.tellAsCoordinator(chat, { body: "[Threads you coordinate now: 1 stuck.]", to: { host: "claude-code", session: COORD }, coordinator_note: { coordinator, name: "Release week", host: "claude-code", kind: "watch" } });
  expect(server.store.pendingReplies(COORD).map((m) => m.body)).toEqual(["[Threads you coordinate now: 1 stuck.]"]);
  expect((await post(`/api/inbox/coordinators/${coordinator}/end`, { serverSession: server.serverSession }, window_())).status).toBe(200);
  expect(await wakes(COORD)).toBe("[]");
  say(chat, "Fix the typo yourself.");
  const after = await wakes(COORD);
  expect(after).toContain("Fix the typo yourself.");
  expect(after).toContain("You no longer coordinate");
  expect(after).not.toContain("Only for coordinators");
  expect(after).not.toContain("Threads you coordinate");
});
