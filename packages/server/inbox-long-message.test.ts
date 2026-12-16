/**
 * send_message after a long message (the owner, 2026-12-09: "it's just a
 * warning"): the message is sent and stored exactly as written, and the
 * result gains one line and `long_message: true`. A short send and a replay
 * get neither; a reply sent into a thread on a linked computer gets it too,
 * once. The send_message tool runs in process over a temp store (no Inbox,
 * no browser).
 *
 * What regresses if this fails: a long send is refused, changed or delayed;
 * the note goes missing, nags a short message or a retry, or is doubled on a
 * linked computer's answer.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_LONG_MESSAGE_TEXT } from "@plannotator/shared/inbox/long-message";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";

type Result = { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, any> };
type Tool = { handler: (input: Record<string, unknown>, ctx: unknown) => Promise<Result> };

const roots: string[] = [];
let savedDataDir: string | undefined;
let dataDir = "";
beforeAll(() => {
  savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-long-message-data-")));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
});
afterAll(() => {
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function world(farReply?: InboxMcpContext["farReply"]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-long-message-")));
  roots.push(root);
  const projectRoot = join(root, "shop");
  mkdirSync(projectRoot, { recursive: true });
  const store = InboxStore.open(join(root, "data"));
  const project = store.ensureProject({ name: "shop", root: projectRoot });
  const context = { store, baseUrl: () => "http://localhost:1/", resolveProject: async () => project, ...(farReply ? { farReply } : {}) } as unknown as InboxMcpContext;
  const send = async (args: Record<string, unknown>) => {
    const tools = (createInboxMcpServer(context) as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
    const result = await tools.send_message!.handler({ project_path: projectRoot, agent_session: "ses_long", agent_host: "claude-code", agent_name: "Builder", ...args }, {});
    if (result.isError) throw new Error(result.content[0]!.text);
    return { text: result.content.map((part) => part.text).join("\n"), structured: result.structuredContent! };
  };
  return { store, send };
}

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
const QUESTION = [":::question", "Which fee do we charge for a no-show?", "", "- [ ] None", "- [ ] Half the visit", ":::"].join("\n");
const LONG = `${words(320)}\n\n${QUESTION}`;
const SHORT = `${words(80)}\n\n${QUESTION}`;
const lineCount = (text: string) => text.split(INBOX_LONG_MESSAGE_TEXT).length - 1;

test("a long send goes through as written, with the note and long_message", async () => {
  const { store, send } = world();
  const { text, structured } = await send({ body: LONG, idempotency_key: "long-1" });
  expect(lineCount(text)).toBe(1);
  expect(text.split("\n")).toContain(INBOX_LONG_MESSAGE_TEXT);
  expect(structured.long_message).toBe(true);
  expect(structured.questions).toHaveLength(1);
  expect(store.message(String(structured.message_id))!.body).toBe(LONG);
});

test("a short send gets no note", async () => {
  const { send } = world();
  const { text, structured } = await send({ body: SHORT });
  expect(text).not.toContain(INBOX_LONG_MESSAGE_TEXT);
  expect(structured.long_message).toBeUndefined();
});

test("a replay of a long send gets no note", async () => {
  const { send } = world();
  await send({ body: LONG, idempotency_key: "long-2" });
  const again = await send({ body: LONG, idempotency_key: "long-2" });
  expect(again.structured.replayed).toBe(true);
  expect(again.text).not.toContain(INBOX_LONG_MESSAGE_TEXT);
  expect(again.structured.long_message).toBeUndefined();
});

test("a long reply into a linked computer's thread: the note once, whichever computer adds it", async () => {
  const FAR = `msg_${"01JFAR".padEnd(26, "0")}`;
  const answers: { text: string; structured: Record<string, unknown> }[] = [
    // An older Plannotator there: no note in its answer.
    { text: "Sent to the Plannotator Inbox, thread thr_far: http://far/", structured: { thread_id: "thr_far" } },
    // This Plannotator there: its answer has the note already.
    { text: `Sent to the Plannotator Inbox, thread thr_far: http://far/\n${INBOX_LONG_MESSAGE_TEXT}`, structured: { thread_id: "thr_far", long_message: true } },
    // A replay there.
    { text: "Already sent to the Plannotator Inbox, thread thr_far: http://far/", structured: { thread_id: "thr_far", replayed: true } },
  ];
  const { send } = world(async () => answers.shift()!);
  const older = await send({ body: LONG, reply_to: FAR });
  expect(lineCount(older.text)).toBe(1);
  expect(older.structured.long_message).toBe(true);
  const current = await send({ body: LONG, reply_to: FAR });
  expect(lineCount(current.text)).toBe(1);
  const replayed = await send({ body: LONG, reply_to: FAR });
  expect(lineCount(replayed.text)).toBe(0);
  expect(replayed.structured.long_message).toBeUndefined();
});

test("a short reply into a linked computer's thread gets no note", async () => {
  const { send } = world(async () => ({ text: "Sent.", structured: { thread_id: "thr_far" } }));
  const short = await send({ body: SHORT, reply_to: `msg_${"01JFAR".padEnd(26, "0")}` });
  expect(short.text).toBe("Sent.");
  expect(short.structured.long_message).toBeUndefined();
});
