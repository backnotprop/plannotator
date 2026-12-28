/**
 * The side chat on an Antigravity thread, through a running Inbox on a temp data dir and a fake `agy acp`
 * (tests/helpers/fake-agy-launch.ts). Guards: the question goes to a copy and never into the session, the copy reads
 * what agy has only in its write-ahead log, reads the session's own checkout, changes nothing, and leaves nothing behind;
 * Stop frees the next question at once, and a failure never shows agy's own log lines.
 */
import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { installFakeAgyLaunch, type FakeAgyLaunchState } from "../../tests/helpers/fake-agy-launch";
import { aiSession, fromWindow, postAsk, readAsk, runQuery, type AskAnswer } from "../../tests/helpers/inbox-ask-window";
import { startInboxServer, type InboxServer } from "./inbox";
import { ANTIGRAVITY_SIDE_NO_AGY, ANTIGRAVITY_SIDE_NO_ANSWER, ANTIGRAVITY_SIDE_NO_FOLDER, ANTIGRAVITY_SIDE_NOTE, ANTIGRAVITY_SIDE_SILENT, ANTIGRAVITY_SIDE_TOO_OLD, conversationFolder, conversationModel, copyConversation, createAntigravitySide, INBOX_ANTIGRAVITY_SIDE_DIR } from "./inbox-antigravity-side";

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

/** agy's own record of the folder a conversation works in, as agy 1.6.4 writes it (protobuf, folder first). */
function folderRecord(folder: string): Buffer {
  const field = (bytes: Buffer) => Buffer.concat([Buffer.from([0x0a, (bytes.length & 0x7f) | 0x80, bytes.length >> 7]), bytes]);
  return field(field(Buffer.from(pathToFileURL(folder).href)));
}

/** `worksIn`: the folder agy's record names, when it is not the project the message names. */
async function setup(agyState: FakeAgyLaunchState | null, worksIn?: string) {
  const root = tempRoot();
  const dataDir = join(root, "data");
  const home = join(dataDir, "agents-home");
  const project = join(root, "api");
  const conversations = join(home, ".gemini", "antigravity-cli", "conversations");
  for (const dir of [project, conversations]) mkdirSync(dir, { recursive: true });
  const saved = join(conversations, `${CONVERSATION}.db`);
  const db = new Database(saved);
  db.run("CREATE TABLE trajectory_metadata_blob (id TEXT, data BLOB)");
  db.query("INSERT INTO trajectory_metadata_blob VALUES ('main', ?)").run(folderRecord(worksIn ? join(root, worksIn) : project));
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

/** One question to a side chat made this moment, as when an Inbox starts: the answer, or what it says instead. */
function askNew(t: Awaited<ReturnType<typeof setup>>, silentMs?: number): Promise<string | undefined> {
  const side = createAntigravitySide({ dir: join(t.dataDir, "inbox"), environment: { platform: process.platform, homeDir: t.home, env: process.env }, loginEnv: async () => ({ PATH: `${t.agy!.bin}:${process.env.PATH}`, HOME: t.home }), conversationOf: (session) => session, ...(silentMs ? { silentMs } : {}) });
  return new Promise((resolve) => side.bridge(CONVERSATION, () => ({ folder: null, earlier: [] })).ask({ askId: "1", text: "What is the cap?", mode: "turn" }, { delta() {}, done: resolve, error: (_code, message) => resolve(message) }, new AbortController().signal));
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

test("a session in a git worktree is answered from that worktree, never from the main checkout", async () => {
  const t = await setup({ reply: "Nine." }, "api-fix");
  expect(await t.ask("What is the cap?")).toMatchObject({ told: [{ type: "error", error: ANTIGRAVITY_SIDE_NO_FOLDER }] });
  expect(t.agy!.execs()).toEqual([]);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: t.project, stdio: "pipe" });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "a");
  git("worktree", "add", "-q", join(t.root, "api-fix"));
  expect(await t.ask("What is the cap?")).toMatchObject({ answer: "Nine." });
  expect(t.agy!.rpc("session/fork").map((c) => c.params.cwd)).toEqual([join(t.root, "api-fix")]);
  const [run] = t.agy!.starts();
  expect(run!.cwd).toBe(join(t.root, "api-fix"));
  // Its git answers there too: the sandbox is told of the shared `.git`.
  expect(run!.argv.slice(-2)).toEqual(["--add-dir", join(t.project, ".git")]);
});

test("a folder record cut off anywhere names no folder, and never hangs", () => {
  const root = tempRoot();
  const whole = folderRecord(join(root, "api-fix"));
  const db = new Database(join(root, "cut.db"));
  // Nothing here has to survive a power cut, and a busy disk makes each such write slow.
  db.run("PRAGMA synchronous = OFF");
  db.run("CREATE TABLE trajectory_metadata_blob (id TEXT, data BLOB)");
  db.query("INSERT INTO trajectory_metadata_blob VALUES ('main', ?)").run(whole);
  expect(conversationFolder(join(root, "cut.db"))).toBe(join(root, "api-fix"));
  // In and after each tag and length, in the address, and one short of the end.
  for (const size of [0, 1, 2, 3, 4, 5, 6, 7, 20, whole.length - 1]) {
    db.query("UPDATE trajectory_metadata_blob SET data = ?").run(whole.subarray(0, size));
    expect(conversationFolder(join(root, "cut.db"))).toBeNull();
  }
  db.close();
});

test("a worktree inside a bare repository does not open its sibling checkouts", async () => {
  const t = await setup({ reply: "Nine.", recordEnv: true }, "api.git/fix");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: t.root, stdio: "pipe" });
  git("init", "-q", "api");
  git("-C", "api", "commit", "-q", "--allow-empty", "-m", "a");
  git("clone", "-q", "--bare", "api", "api.git");
  git("-C", "api.git", "worktree", "add", "-q", "-b", "fix", "fix");
  expect(await t.ask("What is the cap?")).toMatchObject({ answer: "Nine." });
  const [run] = t.agy!.starts();
  expect(run!.cwd).toBe(join(t.root, "api.git", "fix"));
  expect(run!.argv).not.toContain("--add-dir");
  // Nothing it runs reaches the person's Inbox.
  expect(run!.env).toMatchObject({ PLANNOTATOR_ASK_AI_CHILD: "1", PLANNOTATOR_INBOX: "off" });
});

for (const [when, state] of [["answering", {}], ["starting", { hangInitialize: true }]] as const) {
  test.skipIf(process.platform === "win32")(`Stop while agy is ${when} frees the next question at once, and the folder waits for agy to go`, async () => {
    const t = await setup({ reply: "Five.", stubborn: true, turnMs: 600_000, ...state });
    const turnId = crypto.randomUUID();
    const claimed = (await (await postAsk(t.server, t.threadId, turnId, "And the queue?")).json()) as AskAnswer;
    const query = runQuery(t.server, await aiSession(t.server, claimed.provider_id!, t.threadId), "And the queue?");
    while (t.agy!.rpc(when === "answering" ? "session/prompt" : "initialize").length === 0) await Bun.sleep(10);
    const { pid } = t.agy!.execs()[0]!;
    const copies = join(t.dataDir, "inbox", INBOX_ANTIGRAVITY_SIDE_DIR);
    const own = join(copies, readdirSync(copies)[0]!);
    await fromWindow(t.server, `/api/inbox/threads/${t.threadId}/ask/stop`, { turn_id: turnId });
    await query.finished;
    t.agy!.set({ forks: true, turnMs: 0, reply: "Five." });
    expect(await t.ask("What is the cap?")).toMatchObject({ answer: "Five." });
    // The stopped agy took no hint, so it was killed a while later: its folder is there until it is gone.
    while (existsSync(own)) await Bun.sleep(5);
    expect(t.agy!.alive(pid)).toBe(false);
    while (readdirSync(copies).length > 0) await Bun.sleep(20);
  }, 15_000);
}

test("a failure never shows agy's own lines, and an agy without `acp` is too old", async () => {
  const noise = "I1225 12:00:00 server.go:88] listening /home/x/.plannotator/inbox/antigravity-side/copy-abc/app/log";
  const t = await setup({ reply: "", noise });
  expect(await t.ask("q")).toMatchObject({ told: [{ type: "error", error: ANTIGRAVITY_SIDE_NO_ANSWER }] });
  t.agy!.set({ forks: true, failPrompt: { code: -32603, message: `open ${t.home}/x: no such file` } });
  expect(await t.ask("q")).toMatchObject({ told: [{ type: "error", error: ANTIGRAVITY_SIDE_NO_ANSWER }] });
  t.agy!.set({ noAcp: true });
  expect(await t.ask("q")).toMatchObject({ told: [{ type: "error", error: ANTIGRAVITY_SIDE_TOO_OLD }] });
  const kept = (await readAsk(t.server, t.threadId)).conversation!.turns.map((turn) => turn.unanswered?.error);
  expect(kept).toEqual([ANTIGRAVITY_SIDE_NO_ANSWER, ANTIGRAVITY_SIDE_NO_ANSWER, ANTIGRAVITY_SIDE_TOO_OLD]);
});

test("only an agy that sends nothing at all is given up on", async () => {
  const t = await setup({ reply: "Five.", turnMs: 600_000 });
  expect(await askNew(t, 1_500)).toBe(ANTIGRAVITY_SIDE_SILENT);
}, 15_000);

test("a question asked while a new Inbox still clears old copies keeps its own", async () => {
  const t = await setup({ reply: "Five." });
  const left = join(t.dataDir, "inbox", INBOX_ANTIGRAVITY_SIDE_DIR, "copy-old");
  mkdirSync(left, { recursive: true });
  for (let n = 0; n < 2_000; n++) writeFileSync(join(left, `${n}`), "");
  expect(await askNew(t)).toBe("Five.");
  while (existsSync(left)) await Bun.sleep(20);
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
