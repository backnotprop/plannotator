/**
 * An environment pairing that starts sessions through `claude --cloud "<task>"`. `claude` is a stub runner here
 * (or a stand-in script for the real runner), and every call stays on this computer.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_CLOUD_UPLOADS_WORDS, inboxCloudWakeLine } from "@plannotator/core/inbox-cloud";
import { doorCleanups, until } from "../../tests/helpers/inbox-agent-door-world";
import { cloudEnvironments, stubClaude, type Answer } from "../../tests/helpers/inbox-cloud-environment-world";
import { createClaudeCodeSessionWaker, runClaudeAt, type ClaudeCloudRun } from "./inbox-claude-cloud-session";

const cleanups = doorCleanups();
afterEach(() => cleanups.run());
const environment = cloudEnvironments(cleanups);

describe("an environment that starts sessions", () => {
  // The CLI's terminal output, control codes included.
  const STARTED: Answer = { kind: "exited", code: 0, stdout: "\x04\b\b\x1b7\x1b8Created cloud session: Fix the flaky login test\r\nView: https://claude.ai/code/session_01Started0001?from=cli&m=0\r\nResume with: claude --teleport session_01Started0001\r\n\x1b(B\x1b[>4m" };

  /** The test project as a checkout, which a start needs. */
  async function checkout(claude = stubClaude(), options: { retryMs?: number } = {}) {
    const e = await environment(claude, options);
    mkdirSync(join(e.w.project, ".git"), { recursive: true });
    return e;
  }

  async function starting(claude = stubClaude(), options: { retryMs?: number } = {}) {
    const e = await checkout(claude, options);
    const set = await e.w.call(`/api/inbox/cloud-agents/${e.parent.session}/launch`, { folder: e.w.project });
    expect(set.json.agent.launch).toEqual({ folder: e.w.project, ready: true });
    const sessions = async () => ((await e.w.call("/api/inbox/sessions")).json.projects as { sessions: { session: string; host: string; label?: string }[] }[]).flatMap((group) => group.sessions);
    await until(async () => (await sessions()).some((entry) => entry.session === e.parent.session));
    const write = (body: string, key: string) => e.w.call("/api/inbox/messages", { body, to: { host: "cloud-claude-session", session: e.parent.session }, thread_name: "Flaky login test", idempotency_key: key });
    return { ...e, sessions, write };
  }

  test("is listed with no setup, and a folder that is not a checkout is refused", async () => {
    const e = await environment();
    expect(e.parent.launch).toEqual({ folder: "", ready: true });
    const gone = await e.w.call(`/api/inbox/cloud-agents/${e.parent.session}/launch`, { folder: join(e.w.root, "nowhere") });
    expect([gone.status, gone.json.field]).toEqual([422, "folder"]);
  });

  test("a thread outside a checkout, with no folder set, says where to set one and starts nothing", async () => {
    const e = await environment();
    await until(async () => ((await e.w.call("/api/inbox/sessions")).json.projects as { sessions: { session: string }[] }[]).some((group) => group.sessions.some((entry) => entry.session === e.parent.session)));
    const sent = await e.w.call("/api/inbox/messages", { body: "Fix it.", to: { host: "cloud-claude-session", session: e.parent.session }, idempotency_key: "n1" });
    await until(async () => !!(await e.w.thread(sent.json.thread_id)).messages[0]!.cloud_wake?.words?.includes("Settings"));
    expect(e.claude.runs).toHaveLength(0);
  });

  test("a new thread to it starts one session from the folder with the words as its first prompt; a second message goes to that session; its first call is that agent", async () => {
    const e = await starting();
    expect((await e.sessions()).find((entry) => entry.session === e.parent.session)?.label).toBe("New session · Claude Code (Cloud)");
    e.claude.answers.push(STARTED);
    const sent = await e.write("Fix the flaky login test.", "n1");
    expect(sent.status).toBe(200);
    const threadId = sent.json.thread_id as string;
    await until(() => e.claude.runs.length === 1);
    expect([e.claude.runs[0]!.args[0], e.claude.runs[0]!.args.length, e.claude.runs[0]!.cwd, e.claude.runs[0]!.terminal]).toEqual(["--cloud", 2, e.w.project, true]);
    expect(e.claude.runs[0]!.args[1]).toContain("Fix the flaky login test.");
    expect(e.claude.runs[0]!.args[1]).toContain(`Thread id: ${threadId}`);
    await until(async () => (await e.w.thread(threadId)).messages[0]!.cloud_wake?.state === "started");
    expect((await e.w.thread(threadId)).messages[0]!.cloud_wake?.run_url).toBe("https://claude.ai/code/session_01Started0001");
    // The test project has no `origin`, so the CLI uploads the folder, and the line says so.
    expect((await e.w.thread(threadId)).messages[0]!.cloud_wake?.uploads).toBe(true);
    expect(inboxCloudWakeLine((await e.w.thread(threadId)).messages[0]!.cloud_wake!, String)).toBe(`Started a session in Claude Code (Cloud). ${INBOX_CLOUD_UPLOADS_WORDS}`);

    const root = (await e.w.thread(threadId)).messages[0]!;
    await e.w.call(`/api/inbox/messages/${root.id}/reply`, { words: "Also check the retry path.", idempotency_key: "r1" });
    await until(() => e.claude.runs.length === 2);
    expect(e.claude.runs[1]!.args).toEqual(["-p", "--cloud", "session_01Started0001", "--output-format", "json"]);
    await until(async () => (await e.w.thread(threadId)).messages.some((m) => m.id !== root.id && m.cloud_wake?.state === "started"));
    const again = (await e.w.thread(threadId)).messages.find((m) => m.id !== root.id && m.cloud_wake)!.cloud_wake!;
    expect(inboxCloudWakeLine(again, String)).toMatch(/^Woke /);

    // The session's own environment names it cse_…: its first call is the agent the Inbox reserved.
    const started = e.as({ kind: "claude-code", id: "cse_01Started0001", repo: "acme/api", branch: "main" });
    await started("send_message", { body: "On it.", reply_to: threadId, idempotency_key: "s1" });
    const children = (await e.agents()).filter((agent) => agent.parent === e.parent.session);
    expect(children.map((agent) => agent.name)).toEqual(["acme/api · main"]);
    expect((await e.w.thread(threadId)).messages.at(-1)!.author).toMatchObject({ session: children[0]!.session, host: "cloud-claude-session" });
  });

  test("a checkout whose origin is on GitHub starts with no word about an upload", async () => {
    const e = await environment();
    const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: e.w.project, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
    git("init", "-q");
    git("remote", "add", "origin", "git@github.com:acme/api.git");
    await e.w.call(`/api/inbox/cloud-agents/${e.parent.session}/launch`, { folder: e.w.project });
    await until(async () => ((await e.w.call("/api/inbox/sessions")).json.projects as { sessions: { session: string }[] }[]).some((group) => group.sessions.some((entry) => entry.session === e.parent.session)));
    e.claude.answers.push(STARTED);
    const sent = await e.w.call("/api/inbox/messages", { body: "Fix it.", to: { host: "cloud-claude-session", session: e.parent.session }, idempotency_key: "n1" });
    const threadId = sent.json.thread_id as string;
    await until(async () => (await e.w.thread(threadId)).messages[0]!.cloud_wake?.state === "started");
    const wake = (await e.w.thread(threadId)).messages[0]!.cloud_wake!;
    expect(wake.uploads).toBeUndefined();
    expect(inboxCloudWakeLine(wake, String)).toBe("Started a session in Claude Code (Cloud)");
  });

  test("a start that fails is tried again and starts one session", async () => {
    const e = await checkout(stubClaude(), { retryMs: 40 });
    await e.w.call(`/api/inbox/cloud-agents/${e.parent.session}/launch`, { folder: e.w.project });
    await until(async () => ((await e.w.call("/api/inbox/sessions")).json.projects as { sessions: { session: string }[] }[]).some((group) => group.sessions.some((entry) => entry.session === e.parent.session)));
    e.claude.answers.push({ kind: "exited", code: 1, stdout: "Error: Branch topic is not on GitHub\r\n" }, STARTED);
    const sent = await e.w.call("/api/inbox/messages", { body: "Fix it.", to: { host: "cloud-claude-session", session: e.parent.session }, idempotency_key: "n1" });
    const threadId = sent.json.thread_id as string;
    await until(async () => (await e.w.thread(threadId)).messages[0]!.cloud_wake?.state === "started");
    expect(e.claude.runs).toHaveLength(2);
    expect((await e.agents()).filter((agent) => agent.parent === e.parent.session)).toHaveLength(1);
  });

  // A CLI that changes how it prints the id must not make a new session on each retry.
  test.each<{ name: string; answer: Answer }>([
    { name: "a start that exited 0 with no id it can read", answer: { kind: "exited", code: 0, stdout: "View: https://claude.ai/code/cse_01Odd0000001\r\n" } },
    { name: "a start that said it created a session, with no id it can read", answer: { kind: "exited", code: 143, stdout: "\x1b[1mCreated\x1b[2Ccloud session:\x1b[0m Fix it\r\n" } },
  ])("$name is uncertain and never started again", async ({ answer }) => {
    const e = await starting(stubClaude(), { retryMs: 40 });
    e.claude.answers.push(answer);
    const sent = await e.write("Fix it.", "n1");
    const threadId = sent.json.thread_id as string;
    await until(async () => (await e.w.thread(threadId)).messages[0]!.cloud_wake?.state === "uncertain");
    await Bun.sleep(300);
    expect(e.claude.runs).toHaveLength(1);
    expect((await e.w.thread(threadId)).messages[0]!.cloud_wake?.state).toBe("uncertain");
  });

  test("a start that failed is tried again from the folder as it is now, after the person changes it", async () => {
    const e = await checkout(stubClaude(), { retryMs: 1500 });
    await e.w.call(`/api/inbox/cloud-agents/${e.parent.session}/launch`, { folder: e.w.project });
    await until(async () => ((await e.w.call("/api/inbox/sessions")).json.projects as { sessions: { session: string }[] }[]).some((group) => group.sessions.some((entry) => entry.session === e.parent.session)));
    const fixed = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-cloud-fixed-")));
    cleanups.push(() => rmSync(fixed, { recursive: true, force: true }));
    mkdirSync(join(fixed, ".git"));
    e.claude.answers.push({ kind: "exited", code: 1, stdout: "Error: not trusted\r\n" }, STARTED);
    const sent = await e.w.call("/api/inbox/messages", { body: "Fix it.", to: { host: "cloud-claude-session", session: e.parent.session }, idempotency_key: "n1" });
    const threadId = sent.json.thread_id as string;
    await until(async () => (await e.w.thread(threadId)).messages[0]!.cloud_wake?.state === "retrying");
    await e.w.call(`/api/inbox/cloud-agents/${e.parent.session}/launch`, { folder: fixed });
    await until(async () => (await e.w.thread(threadId)).messages[0]!.cloud_wake?.state === "started");
    expect(e.claude.runs.map((run) => run.cwd)).toEqual([e.w.project, fixed]);
    expect((await e.agents()).filter((agent) => agent.parent === e.parent.session)).toHaveLength(1);
  });

  test("a start that ran out of time is not sent again, its thread's replies wait for the session it made, and that session is the thread's agent when it calls", async () => {
    const e = await starting(stubClaude(), { retryMs: 200 });
    e.claude.answers.push({ kind: "timeout" });
    const sent = await e.write("Fix the flaky login test.", "n1");
    const threadId = sent.json.thread_id as string;
    await until(async () => (await e.w.thread(threadId)).messages[0]!.cloud_wake?.state === "uncertain");
    const ref = /--started ([a-f0-9]{12}) /.exec(e.claude.runs[0]!.args[1]!)![1]!;
    // A reply before that session calls waits for it, and doesn't start a second session.
    const root0 = (await e.w.thread(threadId)).messages[0]!;
    await e.w.call(`/api/inbox/messages/${root0.id}/reply`, { words: "Start with the retry path.", idempotency_key: "r0" });
    await until(async () => (await e.w.thread(threadId)).messages.at(-1)!.cloud_wake?.state === "held");
    expect(e.claude.runs).toHaveLength(1);
    const late = e.as({ kind: "claude-code", id: "cse_01Late00000001", repo: "acme/api", branch: "main", started: ref });
    await late("send_message", { body: "On it.", reply_to: threadId, idempotency_key: "s1" });
    expect((await e.agents()).filter((agent) => agent.parent === e.parent.session)).toHaveLength(1);
    // The reference is spent: another session sending it is its own agent, and the thread's agent keeps its id.
    await e.as({ kind: "claude-code", id: "cse_01Other0000002", started: ref })("whoami");
    expect((await e.agents()).filter((agent) => agent.parent === e.parent.session)).toHaveLength(2);
    const root = (await e.w.thread(threadId)).messages[0]!;
    await until(() => e.claude.runs.length === 2);
    expect(e.claude.runs[1]!.args).toEqual(["-p", "--cloud", "cse_01Late00000001", "--output-format", "json"]);
    expect(e.claude.runs[1]!.stdin).toContain("Start with the retry path.");
  });

  test("the Inbox restarting while a start runs makes no second session: the thread's replies wait for the first one", async () => {
    const runs: ReturnType<typeof stubClaude>["runs"] = [];
    const run: ClaudeCloudRun = async (args, stdin) => {
      runs.push({ args, stdin });
      return new Promise<Answer>(() => {});
    };
    const e = await starting({ runs, answers: [], waker: createClaudeCodeSessionWaker({ run, onPath: () => true }) });
    const threadId = (await e.write("Fix the flaky login test.", "n1")).json.thread_id as string;
    await until(() => runs.length === 1);
    await e.w.restart();
    await until(async () => (await e.w.thread(threadId)).messages[0]!.cloud_wake?.state === "uncertain");
    const root = (await e.w.thread(threadId)).messages[0]!;
    await e.w.call(`/api/inbox/messages/${root.id}/reply`, { words: "Start with the retry path.", idempotency_key: "r0" });
    await until(async () => (await e.w.thread(threadId)).messages.at(-1)!.cloud_wake?.state === "held");
    expect(runs).toHaveLength(1);
  });

  test("a session that calls with its reference before the start answers keeps its own id when the start prints another", async () => {
    const runs: ReturnType<typeof stubClaude>["runs"] = [];
    let answer!: (value: Answer) => void;
    const held = new Promise<Answer>((resolve) => (answer = resolve));
    const run: ClaudeCloudRun = async (args, stdin, _timeoutMs, cwd, terminal) => {
      runs.push({ args, stdin, ...(cwd ? { cwd } : {}), ...(terminal ? { terminal } : {}) });
      return runs.length === 1 ? held : { kind: "exited", code: 0, stdout: JSON.stringify({ ok: true }) };
    };
    const e = await starting({ runs, answers: [], waker: createClaudeCodeSessionWaker({ run, onPath: () => true }) });
    const sent = await e.write("Fix the flaky login test.", "n1");
    const threadId = sent.json.thread_id as string;
    await until(() => runs.length === 1);
    const ref = /--started ([a-f0-9]{12}) /.exec(runs[0]!.args[1]!)![1]!;
    await e.as({ kind: "claude-code", id: "cse_01Early0000001", started: ref })("send_message", { body: "On it.", reply_to: threadId, idempotency_key: "s1" });
    answer(STARTED);
    await until(async () => (await e.w.thread(threadId)).messages[0]!.cloud_wake?.state === "started");
    expect((await e.agents()).filter((agent) => agent.parent === e.parent.session)).toHaveLength(1);
    const root = (await e.w.thread(threadId)).messages[0]!;
    await e.w.call(`/api/inbox/messages/${root.id}/reply`, { words: "Also check the retry path.", idempotency_key: "r1" });
    await until(() => runs.length === 2);
    expect(runs[1]!.args).toEqual(["-p", "--cloud", "cse_01Early0000001", "--output-format", "json"]);
  });

  test.skipIf(process.platform === "win32")("the real runner reports a checkout that is gone as a failed start", async () => {
    const waker = createClaudeCodeSessionWaker({ run: runClaudeAt(() => "/bin/sh"), onPath: () => true });
    const started = await waker.start!({ text: "Fix it.", root: join(tmpdir(), "plannotator-no-such-checkout") }, 10_000);
    expect(started.kind).toBe("failed");
  });

  test.skipIf(process.platform === "win32")("a folder Claude Code has not trusted fails the start at once with what to do, and does not wait out the clock", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-cloud-untrusted-")));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const cli = join(root, "claude");
    // The stand-in draws the trust prompt with cursor moves between words, as the CLI does, then waits for a key.
    writeFileSync(cli, `#!/bin/sh\nprintf 'Quick\\033[8Gsafety\\033[15Gcheck\\r\\n\\033[4GYes,\\033[9GI\\033[11Gtrust\\033[17Gthis\\033[22Gfolder\\r\\nEnter to confirm\\r\\n'\nsleep 30\n`);
    chmodSync(cli, 0o755);
    const waker = createClaudeCodeSessionWaker({ run: runClaudeAt(() => cli), onPath: () => true });
    const began = Date.now();
    const started = await waker.start!({ text: "Fix it.", root }, 20_000);
    expect(started).toMatchObject({ kind: "failed", words: expect.stringContaining("trust the folder") });
    expect(Date.now() - began).toBeLessThan(10_000);
  });

  test.skipIf(process.platform === "win32")("the real runner gives the CLI a terminal, the words as one argument and the checkout as its folder", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-cloud-start-")));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const cli = join(root, "claude");
    // The stand-in refuses as the CLI does without a terminal.
    writeFileSync(cli, `#!/bin/sh\nif ! test -t 1; then echo "Error: --cloud requires an interactive terminal."; exit 1; fi\nprintf '%s\\n%s\\n%s\\n' "$#" "$2" "$PWD" > "${root}/seen"\nprintf 'Created cloud session: Ready\\r\\nView: https://claude.ai/code/session_01Real00000001?from=cli\\r\\n'\n`);
    chmodSync(cli, 0o755);
    const waker = createClaudeCodeSessionWaker({ run: runClaudeAt(() => cli), onPath: () => true });
    const started = await waker.start!({ text: "Fix it.\nThread id: msg_1", root }, 10_000);
    expect(started).toEqual({ kind: "started", id: "session_01Real00000001", run_url: "https://claude.ai/code/session_01Real00000001" });
    expect(readFileSync(join(root, "seen"), "utf8")).toBe(`2\nFix it.\nThread id: msg_1\n${root}\n`);
  });
});
