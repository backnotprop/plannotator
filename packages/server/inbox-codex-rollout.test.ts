/**
 * The rolling lines of a Codex session started by hand (inbox-codex-rollout.ts), read from a stand-in rollout written
 * in the shapes Codex records (codex-rs history `RolloutLine`, rollout `policy.rs`, protocol `TurnItem`/`ResponseItem`).
 *
 * What regresses:
 *  - the file of a session nobody looks at read, or read on after its thread left the window;
 *  - the turn under way when the thread opens shown from then, not from its own start, or its steps lost;
 *  - a command, a patch or a code-mode script's command missing, twice, or without its outcome;
 *  - the checklist tool shown as a step; the turn's end, or its last words, never said;
 *  - on two linked Inboxes, the other computer's window not seeing the session's line.
 *
 *  - an Inbox turn's last words not posted when no window shows its thread, posted beside the agent's own message, or
 *    for a stopped turn, or for a turn it was not the item's.
 *
 * The tests that start Inboxes: CI runs them.
 */
import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { createCodexRollouts, createCodexTurnWords } from "./inbox-codex-rollout";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createFakeAgents } from "../../tests/helpers/fake-agents";
import { codexRolloutDayFolders } from "./inbox-codex-wake";
import { createOutsideSteps } from "./inbox-outside-steps";
import { createRunSteps } from "./inbox-run-steps";
import { createRunStepFeeds } from "./inbox-run-steps-feed";
import { startInboxServer, type InboxServer } from "./inbox";
import { waitFor } from "../../tests/helpers/inbox-world";

type Json = Record<string, any>;
const undo: (() => unknown)[] = [];
afterAll(async () => {
  for (const one of undo.splice(0).reverse()) await one();
});
const scratch = (name: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `plannotator-${name}-`)));
  undo.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

let made = 0;
/** A Codex thread id as Codex makes them (UUIDv7: its time first). */
const threadId = () => {
  const time = Date.now().toString(16).padStart(12, "0");
  return `${time.slice(0, 8)}-${time.slice(8)}-7000-8000-${String(++made).padStart(12, "0")}`;
};

const line = (type: string, payload: object, at = Date.now()) => `${JSON.stringify({ timestamp: new Date(at).toISOString(), type, payload })}\n`;
const call = (name: string, args: object, id: string) => line("response_item", { type: "function_call", name, arguments: JSON.stringify(args), call_id: id });
const finished = (thread: string, item: object) => line("event_msg", { type: "item_completed", thread_id: thread, turn_id: "turn-1", item, completed_at_ms: Date.now() });
const zsh = (script: string) => ["/bin/zsh", "-lc", script];
const ANSWER = "The backoff doubles now; the upload tests pass.";

/** A rollout under `codexHome`, its session_meta written; returns its path. */
function rollout(codexHome: string, thread: string): string {
  const dir = join(codexHome, "sessions", codexRolloutDayFolders(thread)[0]!);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `rollout-2026-12-19T10-00-00-${thread}.jsonl`);
  writeFileSync(file, line("session_meta", { id: thread, cwd: "/w/harbor", originator: "codex_cli_rs", cli_version: "0.177.4", source: "cli", history_mode: "paginated" }));
  return file;
}

/** A turn's start and its work, up to its answer: a reasoning summary, the checklist, two commands, a patch, a code-mode script's command. */
const turnWork = (thread: string, started: number) =>
  [
    line("event_msg", { type: "task_started", turn_id: "turn-1" }, started),
    line("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "Upload tests are flaky again." }] }),
    line("response_item", { type: "reasoning", summary: [{ type: "summary_text", text: "**Reading the retry test**" }], content: null, encrypted_content: "x" }),
    call("update_plan", { plan: [{ step: "Reproduce the timeout", status: "in_progress" }, { step: "Fix the backoff", status: "pending" }] }, "call_plan"),
    line("response_item", { type: "function_call_output", call_id: "call_plan", output: "Plan updated" }),
    call("exec_command", { cmd: "bun test src/upload" }, "call_1"),
    finished(thread, { type: "CommandExecution", id: "call_1", command: zsh("bun test src/upload"), cwd: "/w/harbor", process_id: null, source: "unified_exec_startup", status: "failed", parsed_cmd: [], aggregated_output: "retry.test.ts:\n 1 fail\n", exit_code: 1, duration: { secs: 2, nanos: 0 } }),
    line("response_item", { type: "function_call_output", call_id: "call_1", output: "Wall time: 2.0000 seconds\nProcess exited with code 1\nOutput:\nretry.test.ts:\n 1 fail\n" }),
    line("response_item", { type: "custom_tool_call", name: "apply_patch", input: "*** Begin Patch\n*** Update File: src/upload/retry.ts\n@@\n-  return 500 * attempt;\n+  return 500 * 2 ** attempt;\n*** End Patch", call_id: "call_2" }),
    finished(thread, { type: "FileChange", id: "call_2", changes: { "src/upload/retry.ts": { type: "update", unified_diff: "@@ -2 +2 @@\n-  return 500 * attempt;\n+  return 500 * 2 ** attempt;\n", move_path: null } }, status: "completed" }),
    line("response_item", { type: "custom_tool_call_output", call_id: "call_2", output: "Success." }),
    line("response_item", { type: "custom_tool_call", name: "exec", input: 'text(await tools.exec_command({cmd:"git diff --stat"}))', call_id: "call_3" }),
    finished(thread, { type: "CommandExecution", id: "exec-1", command: zsh("git diff --stat"), cwd: "/w/harbor", process_id: null, source: "unified_exec_startup", status: "completed", parsed_cmd: [], aggregated_output: " src/upload/retry.ts | 2 +-\n", exit_code: 0, duration: { secs: 0, nanos: 1 } }),
    line("response_item", { type: "custom_tool_call_output", call_id: "call_3", output: [{ type: "input_text", text: "Script completed" }] }),
    call("exec_command", { cmd: "bun test src/upload" }, "call_4"),
    finished(thread, { type: "CommandExecution", id: "call_4", command: zsh("bun test src/upload"), cwd: "/w/harbor", process_id: null, source: "unified_exec_startup", status: "completed", parsed_cmd: [], aggregated_output: " 3 pass\n 0 fail\n", exit_code: 0, duration: { secs: 2, nanos: 0 } }),
    line("response_item", { type: "function_call_output", call_id: "call_4", output: "Process exited with code 0\nOutput:\n 3 pass\n 0 fail\n" }),
    line("response_item", { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: ANSWER }] }),
  ].join("");
const turnEnd = () => line("event_msg", { type: "task_complete", turn_id: "turn-1", last_agent_message: ANSWER });

const EXPECTED = [
  ["Thinking", "done"],
  ["Ran bun test src/upload", "Exit 1 · 1 fail", "failed"],
  ["Edited retry.ts", "+1 −1", "done"],
  ["Ran git diff --stat", "src/upload/retry.ts | 2 +-", "done"],
  ["Ran bun test src/upload", "0 fail", "done"],
  ["Writing", ANSWER],
];
const shown = (steps: { label: string; detail?: string; end?: number; failed?: true }[]) =>
  steps.map((s) => (s.label === "Thinking" ? [s.label, s.end === undefined ? "open" : "done"] : s.label === "Writing" ? [s.label, s.detail] : [s.label, s.detail ?? null, s.failed ? "failed" : "done"]));

test("a hand-started Codex session's rollout: read only while its thread shows, from its turn's start, its steps and its last words", async () => {
  const home = scratch("codex-rollout");
  const session = threadId();
  const thread = "msg_codex";
  const file = rollout(home, session);
  const started = Date.now() - 90_000;
  appendFileSync(file, turnWork(session, started));

  const runSteps = createRunSteps({ frameMs: 0 });
  let watched: string[] = [];
  const ended: [string, string, string][] = [];
  let looks = 0;
  const outside = createOutsideSteps({
    steps: runSteps,
    feeds: createRunStepFeeds(runSteps),
    watched: () => watched,
    agentOf: (t) => (t === thread ? session : null),
    state: (s) => rollouts.state(s),
    belongs: () => true,
    quiet: () => false,
    now: Date.now,
    onWatch: () => rollouts.sync(),
    onTurnEnd: (...args) => void ended.push(args),
  });
  const rollouts = createCodexRollouts({
    home: () => (looks++, home),
    wanted: () => watched.filter((t) => outside.wants(session) && t === thread).map(() => session),
    take: (s, events) => outside.take(s, events, "codex"),
    tickMs: 20,
  });
  undo.push(() => rollouts.stop());

  // Nobody looks: nothing is looked for or read.
  outside.watchChanged();
  await Bun.sleep(100);
  expect(looks).toBe(0);
  expect(rollouts.state(session)).toBeNull();

  // The thread opens mid-turn: the turn has its own start, and its steps so far.
  watched = [thread];
  outside.watchChanged();
  await waitFor("the turn under way, read from its start", () => runSteps.read(thread)?.steps.some((s) => s.label === "Writing") === true);
  const turn = runSteps.read(thread)!;
  expect(turn.turn_at).toBe(started);
  expect(turn.ended_at).toBeUndefined();
  expect(shown(turn.steps)).toEqual(EXPECTED);
  expect(rollouts.state(session)).toEqual({ busy: true, busySince: started, idleSince: null });
  expect(rollouts.busyOf(session)).toBe(true);

  // Its end, with its last words.
  appendFileSync(file, turnEnd());
  await waitFor("the turn's end", () => runSteps.read(thread)?.ended_at !== undefined);
  expect(ended).toEqual([[thread, session, ANSWER]]);
  expect(rollouts.state(session)?.busy).toBe(false);

  // The window leaves: the next turn is not read, and nothing is kept.
  watched = [];
  outside.watchChanged();
  outside.sync();
  expect(rollouts.state(session)).toBeNull();
  expect(runSteps.read(thread)).toBeNull();
  const before = looks;
  appendFileSync(file, turnWork(session, Date.now()));
  await Bun.sleep(150);
  expect(looks).toBe(before);
  expect(runSteps.read(thread)).toBeNull();

  // Back while that turn runs: it is read from its start again; a turn ended before the thread opened shows nothing.
  watched = [thread];
  outside.watchChanged();
  await waitFor("the second turn, read again", () => runSteps.read(thread)?.steps.some((s) => s.label === "Writing") === true);
  expect(shown(runSteps.read(thread)!.steps)).toEqual(EXPECTED);
  appendFileSync(file, turnEnd());
  await waitFor("its end", () => runSteps.read(thread)?.ended_at !== undefined);
  watched = [];
  outside.watchChanged();
  outside.sync();
  watched = [thread];
  outside.watchChanged();
  await waitFor("idle as its file says", () => rollouts.state(session)?.busy === false);
  expect(runSteps.read(thread)).toBeNull();
});

/** No real tailscale ever runs. */
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });

test("two linked Inboxes: each one's Codex session shows its line in a window here and in one on the other computer", async () => {
  const root = scratch("codex-rollout-linked");
  for (const [key, value] of [["PLANNOTATOR_TEST_SANDBOX", "1"], ["PLANNOTATOR_DATA_DIR", root]] as const) {
    const before = process.env[key];
    process.env[key] = value;
    undo.push(() => (before === undefined ? delete process.env[key] : (process.env[key] = before)));
  }
  interface Machine {
    name: string;
    server: InboxServer;
    id: string;
    thread: string;
    session: string;
    file: string;
  }
  const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
  const getJson = async (m: Machine, path: string): Promise<Json> => (await (await fetch(`${at(m)}${path}`)).json()) as Json;
  const post = (m: Machine, path: string, body: object) => fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  const machines: Machine[] = [];
  for (const name of ["Studio", "Laptop"]) {
    const dataDir = join(root, name, "data");
    const folder = join(root, name, "harbor");
    mkdirSync(folder, { recursive: true });
    const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, windowGraceMs: 200, tailscale });
    undo.push(() => server.stop());
    const m: Machine = { name, server, id: "", thread: "", session: threadId(), file: "" };
    m.id = (await getJson(m, "/api/inbox/health")).inbox_id as string;
    // In the test sandbox the Inbox's agents live under its data folder: Codex's home is there.
    m.file = rollout(join(dataDir, "agents-home", ".codex"), m.session);
    const client = new Client({ name: "codex-rollout-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${at(m)}/mcp`)));
    const sent = (await client.callTool({ name: "send_message", arguments: { project_path: folder, subject: "Upload retries", body: "Looking at the flaky upload tests.", agent_session: m.session, agent_host: "codex" } })) as { structuredContent: Json };
    await client.close();
    m.thread = sent.structuredContent.thread_id as string;
    machines.push(m);
  }
  const [studio, laptop] = machines as [Machine, Machine];
  const offered = (await (await post(laptop, "/api/inbox/machines/offer", {})).json()) as Json;
  expect((await post(studio, "/api/inbox/machines/link", { link: offered.link, address: at(laptop), back: at(studio) })).status).toBe(201);
  for (const [here, there] of [[studio, laptop], [laptop, studio]] as const) {
    await waitFor(`${here.name} has read ${there.name}'s list with the mark`, async () => {
      const view = ((await getJson(here, "/api/inbox/machines")).machines as Json[]).find((x) => x.id === there.id);
      return view?.state === "online" && (view.marks as string[]).includes("run-steps");
    });
  }

  let windows = 0;
  for (const [here, there] of [[studio, studio], [laptop, laptop], [studio, laptop], [laptop, studio]] as const) {
    const own = here === there;
    const window = `window-${++windows}-0001`;
    const stop = new AbortController();
    const stream = await fetch(`${at(here)}/api/inbox/events?machines=1&window=${window}`, { signal: stop.signal });
    void stream.body?.pipeTo(new WritableStream()).catch(() => {});
    const turn = async () => (await getJson(here, `/api/inbox/${own ? "" : `m/${there.id}/`}launch/${there.thread}/steps`)).steps as Json | null;
    const show = async (shown: boolean) =>
      expect((await post(here, "/api/inbox/machines/steps-watch", { window, at: Date.now() + windows, watch: shown ? [{ machine: own ? null : there.id, launch_id: there.thread }] : [] })).status).toBe(200);

    const started = Date.now() - 30_000;
    appendFileSync(there.file, turnWork(there.session, started));
    expect(await turn()).toBeNull();
    await show(true);
    await waitFor(`${here.name}'s window shows ${there.name}'s Codex at work`, async () => ((await turn())?.steps as Json[] | undefined)?.some((s) => s.label === "Writing") === true);
    const live = (await turn())!;
    expect(live.turn_at).toBe(started);
    expect(shown(live.steps)).toEqual(EXPECTED);
    appendFileSync(there.file, turnEnd());
    await waitFor(`${here.name}'s window hears the turn's end`, async () => typeof (await turn())?.ended_at === "number");
    await show(false);
    stop.abort();
    await waitFor(`${there.name} forgets it once no window shows it`, async () => (await getJson(there, `/api/inbox/launch/${there.thread}/steps`)).steps === null);
  }
}, 120_000);

test("a turn's last words: looked for only while an item waits, once the file is still; a stopped turn and an earlier one say none", async () => {
  const home = scratch("codex-words");
  const session = threadId();
  const file = rollout(home, session);
  const posted: [string, string, number, string][] = [];
  let looks = 0;
  const words = createCodexTurnWords({ home: () => (looks++, home), post: (...args) => void posted.push(args), tickMs: 20, quietMs: 60 });
  undo.push(() => words.stop());

  // A turn the person began in Codex itself: no item, nothing looked at.
  appendFileSync(file, turnWork(session, Date.now() - 60_000) + turnEnd());
  await Bun.sleep(150);
  expect(looks).toBe(0);

  // An item queued while a turn runs: that turn is not its own; the next one is, and its words are posted once.
  appendFileSync(file, line("event_msg", { type: "task_started", turn_id: "t2" }, Date.now() - 5_000));
  const queuedAt = Date.now();
  words.expect(session, "msg_item1", queuedAt);
  await Bun.sleep(10);
  appendFileSync(file, line("event_msg", { type: "task_complete", turn_id: "t2", last_agent_message: "Not this one." }));
  await Bun.sleep(150);
  expect(posted).toEqual([]);
  const began = Date.now() + 5;
  appendFileSync(file, turnWork(session, began) + turnEnd());
  await waitFor("its words", () => posted.length === 1);
  expect(posted).toEqual([[session, "msg_item1", began, ANSWER]]);
  expect(words.waiting(session)).toBe(0);

  // A stopped turn: no words, and nothing waits after it.
  words.expect(session, "msg_item2", Date.now());
  await Bun.sleep(10);
  appendFileSync(file, line("event_msg", { type: "task_started", turn_id: "t4" }) + line("event_msg", { type: "turn_aborted", turn_id: "t4", reason: "interrupted" }));
  await waitFor("the stopped turn seen", () => words.waiting(session) === 0);
  await Bun.sleep(100);
  expect(posted).toHaveLength(1);
  const before = looks;
  await Bun.sleep(150);
  expect(looks).toBe(before);
});

test("an Inbox reply's Codex turn, no window open: its last words become Codex's message, unless it wrote in the thread or the turn was stopped", async () => {
  const fake = createFakeAgents("plannotator-codex-words-");
  undo.push(() => fake.remove());
  fake.install("codex");
  const session = threadId();
  const file = rollout(fake.env.CODEX_HOME!, session);
  const project = join(fake.root, "harbor");
  mkdirSync(project, { recursive: true });
  const server = await startInboxServer({
    dataDir: join(fake.root, "data"),
    agentEnvironment: createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: fake.env }),
    codexWake: { extraClis: [], wholeReadLookMs: 100 },
    codexTurnWords: { tickMs: 20, quietMs: 60 },
    binaryPath: null,
    phones: false,
  });
  undo.push(() => server.stop());
  const base = `http://127.0.0.1:${server.port}`;
  const client = new Client({ name: "codex-mcp-client", version: "0.160.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  undo.push(() => client.close().catch(() => {}));
  const codexSends = async (body: string, reply_to?: string) =>
    (
      (await client.callTool({
        name: "send_message",
        arguments: { body, project_path: project, agent_session: session, agent_host: "codex", agent_name: "Codex", ...(reply_to ? { reply_to } : {}) },
        _meta: { threadId: session, sessionId: session, "x-codex-turn-metadata": { thread_id: session, turn_started_at_unix_ms: Date.now(), turn_trigger: "user", codex_version: "0.177.4" } },
      })) as { structuredContent: Json }
    ).structuredContent as { message_id: string; thread_id: string };
  const messages = async (thread: string) => ((await (await fetch(`${base}/api/inbox/threads/${thread}`)).json()) as Json).thread.messages as Json[];
  let replied = 0;
  const replies = async (to: string, words: string) => {
    const answer = await fetch(`${base}/api/inbox/messages/${to}/reply`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: `k${++replied}`, words }) });
    expect(answer.status).toBe(200);
    await server.codexWake.sweep();
    expect(fake.calls().filter((call) => call.name === "codex" && call.args[0] === "queue").at(-1)?.args.join(" ")).toContain(words);
  };
  const turn = (end: string) => line("event_msg", { type: "task_started", turn_id: end }) + line("response_item", { type: "reasoning", summary: [{ type: "summary_text", text: "Looking." }] });

  const asked = await codexSends("Ship the retry fix today?");
  await replies(asked.message_id, "Yes, and tell me when the tests pass.");
  appendFileSync(file, turn("w1"));
  await Bun.sleep(20);
  appendFileSync(file, line("event_msg", { type: "task_complete", turn_id: "w1", last_agent_message: ANSWER }));
  await waitFor("Codex's last words as its message", async () => (await messages(asked.thread_id)).some((m) => m.body === ANSWER));
  const said = (await messages(asked.thread_id)).filter((m) => m.body === ANSWER);
  expect(said).toHaveLength(1);
  expect(said[0]!.author).toMatchObject({ kind: "agent", host: "codex", session, name: "Codex" });

  // It wrote in the thread during the turn: that is its answer.
  await replies(asked.message_id, "Thanks. Also check the docs search.");
  appendFileSync(file, turn("w2"));
  await Bun.sleep(20);
  await codexSends("Docs search is fine; nothing to change.", asked.message_id);
  appendFileSync(file, line("event_msg", { type: "task_complete", turn_id: "w2", last_agent_message: "Checked the docs search." }));
  // A stopped turn: nothing.
  await replies(asked.message_id, "One more: the release notes.");
  appendFileSync(file, turn("w3"));
  await Bun.sleep(20);
  appendFileSync(file, line("event_msg", { type: "turn_aborted", turn_id: "w3", reason: "interrupted" }));
  await Bun.sleep(600);
  const bodies = (await messages(asked.thread_id)).map((m) => m.body);
  expect(bodies).not.toContain("Checked the docs search.");
  expect(bodies.filter((b) => b === ANSWER)).toHaveLength(1);
}, 60_000);
