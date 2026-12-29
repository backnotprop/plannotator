/**
 * An environment pairing that starts sessions through `claude --cloud "<task>"`. `claude` is a stub runner here
 * (or a stand-in script for the real runner), and every call stays on this computer.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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

  type Row = { thread_id: string; session_ended?: boolean; project: { id: string }; addressee: { session: string }; delivery: unknown };
  const rowsOf = async (e: Awaited<ReturnType<typeof checkout>>) => ((await e.w.call("/api/inbox/threads")).json.sections as { threads: Row[] }[]).flatMap((section) => section.threads);

  async function starting(claude = stubClaude(), options: { retryMs?: number } = {}) {
    const e = await checkout(claude, options);
    const projectId = (await e.w.thread(e.w.local.thread_id)).project.id;
    const write = (body: string, key: string, launch: Record<string, unknown> = {}) =>
      e.w.call("/api/inbox/messages", { body, to: { launch: { agent: "claude-code", project_id: projectId, start_in: "claude-cloud", ...launch } }, thread_name: key === "n1" ? "Flaky login test" : `Flaky ${key}`, idempotency_key: key });
    const wake = async (threadId: string) => (await e.w.thread(threadId)).messages[0]!.cloud_wake;
    return { ...e, write, wake };
  }

  test("New thread offers it as a place to start in, with its pairings, and never as a session", async () => {
    const e = await starting();
    const answer = (await e.w.call("/api/inbox/sessions")).json;
    expect(answer.launch.start_in.claude_cloud).toEqual({ agents: ["claude-code"], ready: true, pairings: [{ session: e.parent.session, name: "Claude Code (Cloud)", connected: false }] });
    expect(JSON.stringify(answer.projects)).not.toContain(e.parent.session);
  });

  test("a start that can't work is refused before anything is written", async () => {
    const e = await environment();
    const projectId = (await e.w.thread(e.w.local.thread_id)).project.id;
    const field = async (launch: Record<string, unknown>) => {
      const sent = await e.w.call("/api/inbox/messages", { body: "Fix it.", to: { launch: { agent: "claude-code", project_id: projectId, start_in: "claude-cloud", ...launch } }, idempotency_key: JSON.stringify(launch) });
      return [sent.status >= 400, sent.json.field];
    };
    expect(await field({})).toEqual([true, "to.launch.project_id"]);
    expect(await field({ pairing: "cloud.000000000000" })).toEqual([true, "to.launch.pairing"]);
    expect(await field({ model: "opus" })).toEqual([true, "to.launch.model"]);
    expect(e.claude.runs).toHaveLength(0);
  });

  test("a signed-out Claude Code waits for the person: not tried again by itself, started by Try again", async () => {
    const e = await starting(stubClaude(), { retryMs: 40 });
    e.claude.answers.push({ kind: "exited", code: 1, stdout: "Select login method:\r\n1. Claude account\r\nhttps://claude.ai/oauth?code=SECRET123\r\n" }, STARTED);
    const threadId = (await e.write("Fix it.", "n1")).json.thread_id as string;
    await until(async () => !!(await e.wake(threadId))?.stopped);
    await Bun.sleep(300);
    expect(e.claude.runs).toHaveLength(1);
    const wake = (await e.wake(threadId))!;
    expect(wake.next_at).toBeUndefined();
    expect(wake.words).toContain("signed out");
    expect(JSON.stringify(wake)).not.toContain("SECRET123");
    // Nothing started: no session ended, and the pairing the message still names is no agent.
    const row = (await rowsOf(e)).find((one) => one.thread_id === threadId)!;
    expect([(row.delivery as { state: string }).state, row.session_ended]).toEqual(["undelivered", undefined]);
    const model = (await e.w.call("/api/inbox/threads")).json as { agents: { agents: { session: string }[] }[] };
    expect(model.agents.flatMap((group) => group.agents).map((agent) => agent.session)).not.toContain(e.parent.session);
    expect((await e.w.call(`/api/inbox/messages/${threadId}/cloud-retry`, {})).status).toBe(200);
    await until(async () => (await e.wake(threadId))?.state === "started");
    expect(e.claude.runs).toHaveLength(2);
    expect((await e.w.call(`/api/inbox/messages/${threadId}/cloud-retry`, {})).status).toBe(409);
  });

  test("Take back cancels a start that waits, and is refused once Claude was run for it", async () => {
    const e = await starting(stubClaude(), { retryMs: 60_000 });
    e.claude.answers.push({ kind: "exited", code: 1, stdout: "Error: no route to host\r\n" }, { kind: "timeout" });
    const waiting = (await e.write("Fix it.", "n1")).json.thread_id as string;
    await until(async () => (await e.wake(waiting))?.state === "retrying");
    const back = await e.w.call(`/api/inbox/messages/${waiting}/take-back`, {});
    expect([back.status, back.json.error]).toEqual([200, undefined]);
    expect(back.json.compose).toMatchObject({ body: "Fix it.", to: null, start_in: "claude-cloud", pairing: e.parent.session });
    expect((await e.w.call(`/api/inbox/messages/${waiting}/cloud-retry`, {})).status).toBe(409);
    const gone = (await e.write("Fix that.", "n2")).json.thread_id as string;
    await until(async () => (await e.wake(gone))?.state === "uncertain");
    expect((await e.w.call(`/api/inbox/messages/${gone}/take-back`, {})).status).toBeGreaterThanOrEqual(400);
    expect(e.claude.runs).toHaveLength(2);
  });

  test("the worktree picked for its branch is where Claude runs, and never another folder once it is gone", async () => {
    const e = await starting(stubClaude(), { retryMs: 60_000 });
    rmSync(join(e.w.project, ".git"), { recursive: true });
    const git = (...args: string[]) => expect(Bun.spawnSync(["git", "-c", "user.name=T", "-c", "user.email=t@example.invalid", ...args], { cwd: e.w.project }).exitCode).toBe(0);
    git("init", "-q", "-b", "main");
    git("commit", "-q", "--allow-empty", "-m", "start");
    const tree = join(realpathSync(mkdtempSync(join(tmpdir(), "plannotator-cloud-tree-"))), "tide");
    cleanups.push(() => rmSync(join(tree, ".."), { recursive: true, force: true }));
    git("worktree", "add", "-q", "-b", "fix/tide", tree);
    expect((await e.write("Fix it.", "n0", { checkout: tmpdir() })).json.field).toBe("to.launch.checkout");
    e.claude.answers.push({ kind: "exited", code: 1, stdout: "Error: no route to host\r\n" });
    const threadId = (await e.write("Fix it.", "n1", { checkout: tree })).json.thread_id as string;
    await until(async () => (await e.wake(threadId))?.state === "retrying");
    expect(e.claude.runs.map((run) => run.cwd)).toEqual([tree]);
    git("worktree", "remove", "--force", tree);
    await e.w.call(`/api/inbox/messages/${threadId}/cloud-retry`, {});
    await until(async () => !!(await e.wake(threadId))?.stopped);
    expect(e.claude.runs).toHaveLength(1);
    expect((await e.w.call(`/api/inbox/messages/${threadId}/take-back`, {})).json.compose).toMatchObject({ start_in: "claude-cloud", checkout: tree });
  });

  test("a start that answers after its time is the thread's session after all", async () => {
    const e = await starting();
    let late!: (value: Extract<Answer, { kind: "exited" }>) => void;
    e.claude.answers.push({ kind: "timeout", late: new Promise((resolve) => (late = resolve)) });
    const threadId = (await e.write("Fix it.", "n1")).json.thread_id as string;
    await until(async () => (await e.wake(threadId))?.state === "uncertain");
    late(STARTED as Extract<Answer, { kind: "exited" }>);
    await until(async () => (await e.wake(threadId))?.state === "started");
    expect((await e.wake(threadId))!.run_url).toBe("https://claude.ai/code/session_01Started0001");
  });

  test("Send later starts it at its time", async () => {
    const e = await starting();
    e.claude.answers.push(STARTED);
    const projectId = (await e.w.thread(e.w.local.thread_id)).project.id;
    // The person's own press, as the window sends it.
    const settings = (await e.w.call("/api/inbox/settings")).json;
    const press = async (path: string, body: Record<string, unknown>) => {
      const answer = await fetch(`${e.w.base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: e.w.base }, body: JSON.stringify({ serverSession: settings.serverSession, ...body }) });
      return { status: answer.status, json: (await answer.json()) as Record<string, any> };
    };
    const made = await press("/api/inbox/later", { kind: "new", send_at: new Date(Date.now() + 1_500).toISOString(), request: { to: { launch: { agent: "claude-code", project_id: projectId, start_in: "claude-cloud" } }, body: "Fix it tonight." } });
    expect([made.status, made.json.error]).toEqual([200, undefined]);
    expect(e.claude.runs).toHaveLength(0);
    expect(made.json.later.needs_ok).toBeUndefined();
    await until(() => e.claude.runs.length === 1, 10_000);
    expect(e.claude.runs[0]!.args[1]).toContain("Fix it tonight.");
  }, 20_000);

  test("a thread whose session was archived goes on in a new one", async () => {
    const e = await starting();
    e.claude.answers.push(STARTED, { kind: "exited", code: 1, stdout: JSON.stringify({ ok: false, error: "cloud session session_01Started0001 is archived and cannot accept new messages" }) }, { kind: "exited", code: 0, stdout: (STARTED as { stdout: string }).stdout.replaceAll("01Started0001", "01Started0002") });
    const threadId = (await e.write("Fix it.", "n1")).json.thread_id as string;
    await until(async () => (await e.wake(threadId))?.state === "started");
    await e.w.call(`/api/inbox/messages/${threadId}/reply`, { words: "And the docs.", idempotency_key: "r1" });
    await until(async () => (await e.w.thread(threadId)).messages.at(-1)!.cloud_wake?.state === "started");
    expect(e.claude.runs.map((run) => run.args[0])).toEqual(["--cloud", "-p", "--cloud"]);
    expect(e.claude.runs[2]!.args[1]).toContain("And the docs.");
  });

  test("a new thread to it starts one session from the folder with the words as its first prompt; a second message goes to that session; its first call is that agent", async () => {
    const e = await starting();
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
    expect(inboxCloudWakeLine((await e.w.thread(threadId)).messages[0]!.cloud_wake!, String)).toBe(`Started. Waiting to hear from it. ${INBOX_CLOUD_UPLOADS_WORDS}`);
    expect((await e.agents()).find((agent) => agent.parent === e.parent.session)?.session).toBe(sent.json.cloud_session);

    const row = async () => (await rowsOf(e)).find((one) => one.thread_id === threadId)!;
    // Nothing was heard from it, so its row has no ticks.
    expect((await row()).delivery).toMatchObject({ state: "queued", at: null });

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
    expect(children.map((agent) => [agent.name, agent.repo, agent.branch])).toEqual([[e.parent.name, "acme/api", "main"]]);
    expect((await e.w.thread(threadId)).messages.at(-1)!.author).toMatchObject({ session: children[0]!.session, host: "cloud-claude-session" });
    // Only now is the start known to have worked.
    await until(async () => !!(await e.wake(threadId))?.heard_at);
    expect(inboxCloudWakeLine((await e.wake(threadId))!, String)).toStartWith("Started a session in Claude Code (Cloud)");
    // The thread has one agent, the session, and what it writes next is in the thread's project.
    const session = children[0]!.session;
    const heard = await e.w.thread(threadId);
    expect(heard.messages.filter((m) => m.to).map((m) => [m.to!.session, m.delivery?.session])).toEqual([[session, session], [session, session]]);
    const listed = await row();
    expect(listed.addressee.session).toBe(session);
    expect(JSON.stringify(listed)).not.toContain(e.parent.session);
    await started("send_message", { thread: "Retry path", body: "Found the cause.", idempotency_key: "s2" });
    const written = (await rowsOf(e)).find((one) => one.thread_id !== threadId && JSON.stringify(one).includes("Found the cause."))!;
    expect(written.project.id).toBe(heard.project.id);
  });

  test("a started session has the name its thread gave the environment, whoever wrote there before it called", async () => {
    const e = await starting();
    e.claude.answers.push(STARTED);
    const threadId = (await e.write("Fix the flaky login test.", "n1")).json.thread_id as string;
    await until(async () => (await e.wake(threadId))?.state === "started");
    await e.beta("send_message", { body: "I saw it too.", reply_to: threadId, idempotency_key: "b1" });
    await e.as({ kind: "claude-code", id: "cse_01Started0001" })("send_message", { body: "On it.", reply_to: threadId, idempotency_key: "s1" });
    await until(async () => !!(await e.wake(threadId))?.heard_at);
    const { messages } = await e.w.thread(threadId);
    const [beta, started] = messages.slice(1).map((m) => (m.author as { session: string }).session);
    const names = messages[0]!.agent_names!;
    expect(names.map((one) => one.session)).toEqual([started!, beta!]);
    expect(names[0]!.name).toBe("Claude Code (Cloud)");
  });

  test("the place of a session begun on claude.ai is no folder to start in", async () => {
    const e = await starting();
    await e.alpha("send_message", { thread: "Login", body: "The login is fixed.", idempotency_key: "p1" });
    const place = (await rowsOf(e)).find((one) => JSON.stringify(one).includes("The login is fixed."))!.project.id;
    const offered = (await e.w.call("/api/inbox/sessions")).json.launch.projects as { id: string }[];
    expect(offered.map((project) => project.id)).toContain((await e.w.thread(e.w.local.thread_id)).project.id);
    expect(offered.map((project) => project.id)).not.toContain(place);
  });

  test("a checkout whose origin is on GitHub starts with no word about an upload", async () => {
    const e = await starting();
    rmSync(join(e.w.project, ".git"), { recursive: true });
    const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: e.w.project, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
    git("init", "-q");
    git("remote", "add", "origin", "git@github.com:acme/api.git");
    e.claude.answers.push(STARTED);
    const sent = await e.write("Fix it.", "n1");
    const threadId = sent.json.thread_id as string;
    await until(async () => (await e.w.thread(threadId)).messages[0]!.cloud_wake?.state === "started");
    const wake = (await e.w.thread(threadId)).messages[0]!.cloud_wake!;
    expect(wake.uploads).toBeUndefined();
    expect(inboxCloudWakeLine(wake, String)).toBe("Started. Waiting to hear from it.");
  });

  test("a start that fails is tried again and starts one session", async () => {
    const e = await starting(stubClaude(), { retryMs: 40 });
    e.claude.answers.push({ kind: "exited", code: 1, stdout: "Error: Branch topic is not on GitHub\r\n" }, STARTED);
    const sent = await e.write("Fix it.", "n1");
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

  test.skipIf(process.platform === "win32")("the real runner answers once the session is made, with what Claude left out, and leaves the CLI running", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-cloud-open-")));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const cli = join(root, "claude");
    writeFileSync(cli, `#!/bin/sh\ntrap 'touch "${root}/killed"; exit 1' TERM HUP INT\nprintf 'Branch topic is not pushed to origin; remote agents will run against the repository default branch.\\r\\nCreated cloud session: Ready\\r\\nView: https://claude.ai/code/session_01Open00000001\\r\\n'\nsleep 6\ntouch "${root}/finished"\n`);
    chmodSync(cli, 0o755);
    const waker = createClaudeCodeSessionWaker({ run: runClaudeAt(() => cli), onPath: () => true });
    const started = await waker.start!({ text: "Fix it.", root }, 20_000);
    expect(started).toMatchObject({ kind: "started", id: "session_01Open00000001", note: "Your branch isn’t on GitHub, so it started from the default branch." });
    expect(existsSync(join(root, "finished"))).toBe(false);
    await until(() => existsSync(join(root, "finished")));
    expect(existsSync(join(root, "killed"))).toBe(false);
  }, 20_000);
});
