/**
 * Multiple Inboxes: the one sentence an agent is told when the person moved its thread to another Inbox, on the
 * real read_thread and send_message handlers over two stores (no Inbox running).
 *
 * The failures this guards: the agent never told (it would wonder why the thread changed, or think its words are
 * lost), told on every read or send (noise in every answer), told about a move that was undone, not told again after a
 * second move to another Inbox, told with words other than the approved sentence, or anything told with one Inbox.
 */
import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_MOVES_FILE } from "@plannotator/shared/inbox/move";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";
import { moveThreadTelling } from "./inbox-moved-line";

type Result = { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, any> };
type Tool = { handler: (input: Record<string, unknown>, ctx: unknown) => Promise<Result> };

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const WORK = `box_01KWRM${"0".repeat(20)}`;
const HOME = `box_01KWRM${"1".repeat(20)}`;
const SESSION = "ses_moved";
const told = (name: string) => `The person moved this thread to their "${name}" Inbox. Nothing changes for you: keep replying here.`;
const count = (text: string, part: string) => text.split(part).length - 1;
/** Every answer's words: the move's time and the agent's contact never fall in one millisecond. */
const tick = () => Bun.sleep(3);

function world(boxes = true) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-moved-line-")));
  roots.push(root);
  const projectRoot = join(root, "harbor");
  mkdirSync(projectRoot, { recursive: true });
  const dataDir = join(root, "data");
  const stores = openInboxStores(dataDir);
  const project = stores.first.ensureProject({ name: "harbor", root: projectRoot });
  // The Inboxes are named either way; without `boxes` none was ever written to, so only the first store exists.
  stores.first.inboxes.create("Work", "green", WORK);
  stores.first.inboxes.create("Home", "blue", HOME);
  if (boxes) {
    stores.of(WORK);
    stores.of(HOME);
  }
  const asked = stores.first.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: SESSION, name: "Builder" }, subject: "Retry order", body: "Backoff or fixed?" }).message;
  stores.first.sendReply(asked.id, { words: "Backoff.", idempotency_key: "r1" });
  const agentOn = (on: typeof stores) => {
    const context = { store: on.first, stores: on, baseUrl: () => "http://localhost:1/", resolveProject: async () => project } as unknown as InboxMcpContext;
    const tools = () => (createInboxMcpServer(context) as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
    return {
      read: async (session = SESSION) => (await tools().read_thread!.handler({ thread_id: asked.id, agent_session: session }, {})).content[0]!.text,
      send: async (body: string, session = SESSION) => (await tools().send_message!.handler({ reply_to: asked.id, body, project_path: projectRoot, agent_session: session, agent_host: "claude-code" }, {})).content[0]!.text,
      /** The agent's thread list of its project (no id): it shows the row. */
      list: async (session = SESSION) => (await tools().read_thread!.handler({ project_path: projectRoot, agent_session: session }, {})).content[0]!.text,
    };
  };
  /** The Inbox started again on the same folder: nothing kept in memory survives. */
  const restart = () => agentOn(openInboxStores(dataDir));
  return { stores, asked, ...agentOn(stores), restart, agentOn, dataDir };
}

test("a session that only read the thread before a restart is told of a move made after it, once", async () => {
  const w = world();
  const reader = "ses_reader";
  await w.read(reader);
  await tick();
  const stores = openInboxStores(w.dataDir);
  const again = w.agentOn(stores);
  moveThreadTelling(stores, w.asked.id, WORK);
  await tick();
  expect(count(await again.read(reader), told("Work"))).toBe(1);
  expect(count(await again.read(reader), "The person moved")).toBe(0);
});

test("a torn last line in the told file never makes a session be told twice", async () => {
  const w = world();
  await w.read();
  await tick();
  moveThreadTelling(w.stores, w.asked.id, WORK);
  // A crash cut an earlier tell's line short.
  appendFileSync(join(w.stores.first.dir, "moves-told.jsonl"), `{"v":1,"session":"ses_other","mo`);
  await tick();
  expect(count(await w.read(), told("Work"))).toBe(1);
  await tick();
  expect(count(await w.restart().read(), "The person moved")).toBe(0);
});

test("the first send after a move by a session that read the thread is not told it never read it", async () => {
  const w = world();
  const reader = "ses_reader";
  await w.read(reader);
  await tick();
  moveThreadTelling(w.stores, w.asked.id, WORK);
  await tick();
  const sent = await w.send("Read it; here is my answer.", reader);
  expect(sent).not.toContain("You have not read this thread");
});

test("the sentence is said once per move, also across a restart", async () => {
  const w = world();
  await w.read();
  await tick();
  moveThreadTelling(w.stores, w.asked.id, WORK);
  await tick();
  expect(count(await w.read(), told("Work"))).toBe(1);
  await tick();
  const again = w.restart();
  expect(count(await again.read(), "The person moved")).toBe(0);
  expect(count(await again.send("After the restart."), "The person moved")).toBe(0);
});

test("a thread list read after the move does not stand in for being told; a session that first saw it after the move is not told", async () => {
  const w = world();
  await w.read();
  await tick();
  moveThreadTelling(w.stores, w.asked.id, WORK);
  await tick();
  expect(await w.list()).toContain("Retry order");
  await tick();
  expect(count(await w.read(), told("Work"))).toBe(1);
  const late = "ses_late";
  await w.list(late);
  await tick();
  expect(count(await w.read(late), "The person moved")).toBe(0);
});

test("after a move the agent's next read says the sentence once; its later reads and sends do not", async () => {
  const w = world();
  expect(count(await w.read(), "The person moved")).toBe(0);
  await tick();
  moveThreadTelling(w.stores,w.asked.id, WORK);
  await tick();
  const first = await w.read();
  expect(count(first, told("Work"))).toBe(1);
  expect(count(first, "The person moved")).toBe(1);
  await tick();
  expect(count(await w.read(), "The person moved")).toBe(0);
  expect(count(await w.send("Going with backoff."), "The person moved")).toBe(0);
});

test("after a move the agent's next send says the sentence once, the destination's name; a later move to another Inbox says it again", async () => {
  const w = world();
  await w.send("Starting.");
  await tick();
  moveThreadTelling(w.stores,w.asked.id, WORK);
  await tick();
  const sent = await w.send("Still here?");
  expect(count(sent, told("Work"))).toBe(1);
  await tick();
  expect(count(await w.send("And again."), "The person moved")).toBe(0);
  await tick();
  moveThreadTelling(w.stores,w.asked.id, HOME);
  await tick();
  expect(count(await w.read(), told("Home"))).toBe(1);
});

test("a move undone before it settled says nothing, and moves that end where the agent last saw the thread say nothing", async () => {
  const w = world();
  await w.read();
  await tick();
  // The copy's stage throws (a full disk): the move is undone at once (the journal says `aborted`).
  const work = w.stores.opened(WORK)!;
  const take = work.takeMovedThreads.bind(work);
  work.takeMovedThreads = () => {
    throw new Error("disk full");
  };
  expect(() => moveThreadTelling(w.stores,w.asked.id, WORK)).toThrow("disk full");
  work.takeMovedThreads = take;
  expect(w.stores.ofThread(w.asked.id)).toBe(w.stores.first);
  await tick();
  expect(count(await w.read(), "The person moved")).toBe(0);
  await tick();
  moveThreadTelling(w.stores,w.asked.id, WORK);
  moveThreadTelling(w.stores,w.asked.id, HOME);
  moveThreadTelling(w.stores,w.asked.id, WORK);
  moveThreadTelling(w.stores,w.asked.id, w.stores.boxes()[0]!);
  await tick();
  expect(count(await w.read(), "The person moved")).toBe(0);
});

test("a placement the start-up fold carried out (the person did not move it now) is never told", async () => {
  const w = world();
  expect(count(await w.read(), "The person moved")).toBe(0);
  await tick();
  moveThreadTelling(w.stores,w.asked.id, WORK, { placed: true });
  await tick();
  expect(count(await w.read(), "The person moved")).toBe(0);
  expect(count(await w.send("Hello."), "The person moved")).toBe(0);
});

test("with one Inbox nothing is ever told, whatever the journal says", async () => {
  const w = world(false);
  await w.read();
  await tick();
  const at = new Date().toISOString();
  appendFileSync(join(w.stores.first.dir, INBOX_MOVES_FILE), `${JSON.stringify({ v: 1, move: "mov_x", thread: w.asked.id, from: "inbox", to: WORK, project: w.asked.project_id, at, phase: "done" })}\n`);
  await tick();
  expect(count(await w.read(), "The person moved")).toBe(0);
  expect(count(await w.send("Hello."), "The person moved")).toBe(0);
});
