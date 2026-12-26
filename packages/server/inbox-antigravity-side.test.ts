/**
 * The side chat on an Antigravity thread, through a running Inbox on a temp data dir and a fake `agy acp`
 * (tests/helpers/fake-agy-launch.ts). Guards: the question goes to a copy and never into the session, the copy reads
 * what agy has only in its write-ahead log, it changes nothing, and it leaves nothing behind.
 */
import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installFakeAgyLaunch, type FakeAgyLaunchState } from "../../tests/helpers/fake-agy-launch";
import { aiSession, fromWindow, postAsk, readAsk, runQuery, type AskAnswer } from "../../tests/helpers/inbox-ask-window";
import { startInboxServer, type InboxServer } from "./inbox";
import { ANTIGRAVITY_SIDE_NO_AGY, ANTIGRAVITY_SIDE_NOTE, conversationModel, copyConversation, INBOX_ANTIGRAVITY_SIDE_DIR } from "./inbox-antigravity-side";

const CONVERSATION = "0f1e2d3c-4b5a-4678-9abc-def012345678";
const undo: (() => void)[] = [];
afterEach(() => {
  for (const one of undo.splice(0).reverse()) one();
});

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-agy-side-")));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function setEnv(name: string, value: string): void {
  const was = process.env[name];
  process.env[name] = value;
  undo.push(() => {
    if (was === undefined) delete process.env[name];
    else process.env[name] = was;
  });
}

async function setup(agyState: FakeAgyLaunchState | null) {
  const root = tempRoot();
  const dataDir = join(root, "data");
  const home = join(dataDir, "agents-home");
  const project = join(root, "api");
  const conversations = join(home, ".gemini", "antigravity-cli", "conversations");
  for (const dir of [project, conversations]) mkdirSync(dir, { recursive: true });
  const saved = join(conversations, `${CONVERSATION}.db`);
  const db = new Database(saved);
  db.run("CREATE TABLE steps (idx INTEGER)");
  db.close();
  const agy = agyState && installFakeAgyLaunch(root, { forks: true, turnMs: 0, ...agyState });
  setEnv("PLANNOTATOR_TEST_SANDBOX", root);
  setEnv("PLANNOTATOR_TEST_LAUNCH_PATH", agy ? `${join(root, "bin")}:${process.env.PATH}` : "");
  const server: InboxServer = await startInboxServer({ dataDir, binaryPath: null, phones: false });
  undo.push(() => server.stop());
  const sent = await fetch(`http://127.0.0.1:${server.port}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", _meta: { "antigravity.google/conversation_id": CONVERSATION }, arguments: { body: "The cap is 5.", project_path: project, agent_session: CONVERSATION, agent_host: "antigravity" } } }),
  });
  const text = await sent.text();
  const threadId = /msg_[0-9A-Z]+/.exec(text)![0];
  const ask = async (question: string) => {
    const turnId = crypto.randomUUID();
    const claimed = (await (await postAsk(server, threadId, turnId, question)).json()) as AskAnswer;
    expect(claimed.provider_id).not.toBeNull();
    const query = runQuery(server, await aiSession(server, claimed.provider_id!, threadId), question);
    await query.finished;
    for (let n = 0; n < 100; n++) {
      const { conversation, running } = await readAsk(server, threadId);
      if (!running) return { ...conversation!.turns.find((t) => t.id === turnId)!, told: query.messages };
      await Bun.sleep(20);
    }
    throw new Error("never settled");
  };
  return { root, home, project, saved, agy, dataDir, server, threadId, ask };
}

test("a side question is answered by a copy, and the session is never asked", async () => {
  const t = await setup({ reply: "Five." });
  const surface = (await (await fromWindow(t.server, `/api/inbox/threads/${t.threadId}/ask`)).json()) as { can_ask: boolean };
  expect(surface.can_ask).toBe(true);
  const before = readFileSync(t.saved);

  expect(await t.ask("What is the cap?")).toMatchObject({ answer: "Five." });
  await t.ask("And why?");

  const calls = t.agy!.calls().flatMap((c) => (c.event === "call" ? [c] : []));
  expect(calls.filter((c) => c.method === "session/fork").map((c) => c.params)).toEqual([
    { sessionId: CONVERSATION, cwd: t.project, mcpServers: [] },
    { sessionId: CONVERSATION, cwd: t.project, mcpServers: [] },
  ]);
  expect(calls.filter((c) => c.method === "session/load" || c.method === "session/new")).toEqual([]);
  const prompts = calls.filter((c) => c.method === "session/prompt").map((c) => c.params.prompt[0].text as string);
  expect(prompts[0]!.startsWith(ANTIGRAVITY_SIDE_NOTE)).toBe(true);
  expect(prompts[0]!.endsWith("What is the cap?")).toBe(true);
  // The session never saw the first question, so the second copy is told of it.
  expect(prompts[1]).toContain("Question: What is the cap?\nYour answer: Five.");
  expect(readFileSync(t.saved).equals(before)).toBe(true);
  expect(readdirSync(join(t.home, ".gemini"))).toEqual(["antigravity-cli"]);
});

test("what the copy may not do is refused, it answers all the same, and its folder goes", async () => {
  const t = await setup({ reply: "Not from here.", stopsAtRefusal: true, askTools: [{ title: "touch oops.txt", kind: "execute", rawInput: { CommandLine: "touch oops.txt" } }] });
  expect(await t.ask("Make oops.txt")).toMatchObject({ answer: "Not from here." });
  const answers = t.agy!.calls().flatMap((c) => (c.event === "answer" ? [c.result] : []));
  expect(answers).toEqual([{ outcome: { outcome: "selected", optionId: "deny" } }]);
  const copies = join(t.dataDir, "inbox", INBOX_ANTIGRAVITY_SIDE_DIR);
  for (let n = 0; n < 200 && readdirSync(copies).length > 0; n++) await Bun.sleep(20);
  expect(readdirSync(copies)).toEqual([]);
});

test("with no agy command it says so", async () => {
  const t = await setup(null);
  expect(await t.ask("What is the cap?")).toMatchObject({ told: [{ type: "error", error: ANTIGRAVITY_SIDE_NO_AGY }] });
});

test("a copy holds what agy has only in its write-ahead log", async () => {
  const root = tempRoot();
  const from = join(root, "live.db");
  const live = new Database(from);
  live.run("PRAGMA journal_mode = WAL");
  live.run("PRAGMA wal_autocheckpoint = 0");
  live.run("CREATE TABLE gen_metadata (idx INTEGER, data BLOB)");
  live.query("INSERT INTO gen_metadata VALUES (1, ?)").run(Buffer.from("\x01gemini-4-carbon-ultra-a\x02"));
  expect(existsSync(`${from}-wal`)).toBe(true);
  await copyConversation(from, join(root, "copy.db"));
  live.close();
  expect(conversationModel(join(root, "copy.db"), ["gemini-4", "gemini-4-carbon"])).toBe("gemini-4-carbon");
});
