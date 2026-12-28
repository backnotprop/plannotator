/**
 * Waking the sessions of an environment pairing through `claude --cloud <id>`. `claude` is a stub runner here, and
 * every call stays on this computer.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { coordinatorTellNotice } from "@plannotator/shared/inbox/coordinator-words";
import { SWARM_WORDS, joinSwarm, saySwarm, startSwarm } from "@plannotator/shared/inbox/swarm";
import { doorCleanups, until } from "../../tests/helpers/inbox-agent-door-world";
import { ALPHA, BETA, cloudEnvironments, stubClaude, type Answer } from "../../tests/helpers/inbox-cloud-environment-world";
import { createClaudeCodeSessionWaker, runClaudeAt, type ClaudeCloudRun } from "./inbox-claude-cloud-session";
import { cloudAgentsPath, type InboxCloudAgent, type InboxCloudAgents } from "./inbox-cloud-agents";
import { createInboxCloudWake } from "./inbox-cloud-wake";

const cleanups = doorCleanups();
afterEach(() => cleanups.run());
const environment = cloudEnvironments(cleanups);

describe("an environment pairing", () => {
  test("a reply to a session wakes it through claude --cloud with the wake text on stdin, and the thread shows the run", async () => {
    const e = await environment();
    const sent = await e.alpha("send_message", { body: "Merge it?", subject: "Login fix", idempotency_key: "a1" });
    const threadId = sent.result!.structuredContent!.thread_id as string;
    const first = (await e.w.thread(threadId)).messages[0]!;
    await e.w.call(`/api/inbox/messages/${first.id}/reply`, { words: "Yes, merge it.", idempotency_key: "r1" });
    await until(() => e.claude.runs.length === 1);
    expect(e.claude.runs[0]!.args).toEqual(["-p", "--cloud", ALPHA.id, "--output-format", "json"]);
    expect(e.claude.runs[0]!.stdin).toContain("Yes, merge it.");
    expect(e.claude.runs[0]!.stdin).toContain(`Thread id: ${threadId}`);
    await until(async () => (await e.w.thread(threadId)).messages.some((m) => m.cloud_wake?.state === "started" && m.cloud_wake.run_url === "https://claude.ai/code/session_01Run"));
  });

  test.each<{ name: string; answer: Answer; state: string; ended: boolean }>([
    { name: "an archived session reads ended", answer: { kind: "exited", code: 1, stdout: JSON.stringify({ ok: false, error: "session not found" }) }, state: "unpaired", ended: true },
    { name: "no answer in time is uncertain and never sent again", answer: { kind: "timeout" }, state: "uncertain", ended: false },
    { name: "output that is not the CLI's own error never ends a session", answer: { kind: "exited", code: 1, stdout: "proxy: 404 not found" }, state: "retrying", ended: false },
    { name: "an error that only sounds like a missing session is tried again", answer: { kind: "exited", code: 1, stdout: JSON.stringify({ ok: false, error: "OAuth token not found" }) }, state: "retrying", ended: false },
    { name: "a failure that queued nothing is tried again later", answer: { kind: "exited", code: 1, stdout: JSON.stringify({ ok: false, error: "not logged in" }) }, state: "retrying", ended: false },
  ])("$name", async ({ answer, state, ended }) => {
    const e = await environment();
    e.claude.answers.push(answer);
    const sent = await e.alpha("send_message", { body: "Merge it?", idempotency_key: "a1" });
    const threadId = sent.result!.structuredContent!.thread_id as string;
    const first = (await e.w.thread(threadId)).messages[0]!;
    await e.w.call(`/api/inbox/messages/${first.id}/reply`, { words: "Yes.", idempotency_key: "r1" });
    await until(async () => (await e.w.thread(threadId)).messages.some((m) => m.cloud_wake?.state === state));
    await Bun.sleep(200);
    expect(e.claude.runs).toHaveLength(1);
    const child = (await e.agents()).find((agent) => agent.parent === e.parent.session)!;
    expect(!!child.ended_at).toBe(ended);
  });

  test("a failed wake is sent again, and the session starts once it goes through", async () => {
    const e = await environment(stubClaude(), { retryMs: 100 });
    e.claude.answers.push({ kind: "exited", code: 1, stdout: JSON.stringify({ ok: false, error: "fetch failed" }) });
    const sent = await e.alpha("send_message", { body: "Merge it?", idempotency_key: "a1" });
    const threadId = sent.result!.structuredContent!.thread_id as string;
    const first = (await e.w.thread(threadId)).messages[0]!;
    await e.w.call(`/api/inbox/messages/${first.id}/reply`, { words: "Yes.", idempotency_key: "r1" });
    await until(async () => (await e.w.thread(threadId)).messages.some((m) => m.cloud_wake?.state === "started"));
    expect(e.claude.runs.map((run) => [run.args[2], run.stdin.includes("Yes.")])).toEqual([
      [ALPHA.id, true],
      [ALPHA.id, true],
    ]);
  });

  test("a session that was not found once is tried again by the next reply, with the words it never got", async () => {
    const e = await environment();
    e.claude.answers.push({ kind: "exited", code: 1, stdout: JSON.stringify({ ok: false, error: "Session not found" }) });
    const threadId = (await e.alpha("send_message", { body: "Merge it?", idempotency_key: "a1" })).result!.structuredContent!.thread_id as string;
    await e.w.call(`/api/inbox/messages/${threadId}/reply`, { words: "Yes.", idempotency_key: "r1" });
    await until(async () => (await e.w.thread(threadId)).messages.some((m) => m.cloud_wake?.state === "unpaired"));
    expect((await e.w.thread(threadId)).messages.at(-1)!.cloud_wake!.run_url).toBe("https://claude.ai/code/session_01Alpha000001");
    await e.w.call(`/api/inbox/messages/${threadId}/reply`, { words: "And tag it.", idempotency_key: "r2" });
    await until(() => e.claude.runs.length === 2);
    expect(e.claude.runs[1]!.stdin).toContain("Yes.");
    expect(e.claude.runs[1]!.stdin).toContain("And tag it.");
    await until(async () => !(await e.agents()).find((agent) => agent.parent === e.parent.session)!.ended_at);
  });

  test("a claude that hangs for one session holds no other session's wake", async () => {
    const runs: string[] = [];
    const run: ClaudeCloudRun = async (args) => {
      runs.push(args[2]!);
      return args[2] === ALPHA.id ? new Promise<Answer>(() => {}) : { kind: "exited", code: 0, stdout: JSON.stringify({ ok: true }) };
    };
    const e = await environment({ runs: [], answers: [], waker: createClaudeCodeSessionWaker({ run, onPath: () => true }) });
    const ask = async (as: typeof e.alpha, key: string) => (await as("send_message", { body: "Merge it?", idempotency_key: key })).result!.structuredContent!.thread_id as string;
    const [a, b] = [await ask(e.alpha, "a1"), await ask(e.beta, "b1")];
    await e.w.call(`/api/inbox/messages/${a}/reply`, { words: "Yes.", idempotency_key: "r1" });
    await until(() => runs.length === 1);
    await e.w.call(`/api/inbox/messages/${b}/reply`, { words: "Yes.", idempotency_key: "r2" });
    await until(async () => (await e.w.thread(b)).messages.at(-1)!.cloud_wake?.state === "started");
  });

  test("with no claude on this computer nothing runs", async () => {
    const e = await environment(stubClaude(false));
    const sent = await e.alpha("send_message", { body: "Merge it?", idempotency_key: "a1" });
    const threadId = sent.result!.structuredContent!.thread_id as string;
    const first = (await e.w.thread(threadId)).messages[0]!;
    expect((await e.agents()).find((agent) => agent.parent === e.parent.session)!.wake).toBe(false);
    await e.w.call(`/api/inbox/messages/${first.id}/reply`, { words: "Yes.", idempotency_key: "r1" });
    await Bun.sleep(300);
    expect(e.claude.runs).toEqual([]);
  });

  test("Send a test goes to the session that called last", async () => {
    const e = await environment();
    await e.alpha("whoami");
    await e.beta("whoami");
    const tested = await e.w.call(`/api/inbox/cloud-agents/${e.parent.session}/test`, {});
    expect(tested.json.test).toMatchObject({ started: true });
    expect(e.claude.runs.map((run) => run.args[2])).toEqual([BETA.id]);
  });

  /** Rewrites the stored sessions while the Inbox is stopped, as time passing would leave them. */
  const age = async (e: Awaited<ReturnType<typeof environment>>, change: (agent: InboxCloudAgent) => InboxCloudAgent) => {
    const path = cloudAgentsPath(e.w.dataDir);
    const stored: { v: number; agents: InboxCloudAgent[] } = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...stored, agents: stored.agents.map(change) }));
    await e.w.restart();
  };
  const liveSessions = async (e: Awaited<ReturnType<typeof environment>>) =>
    ((await e.w.call("/api/inbox/sessions")).json.projects as { sessions: { session: string }[] }[]).flatMap((group) => group.sessions.map((entry) => entry.session)).filter((session) => session !== e.parent.session);

  test("a session that has not called for a week leaves the running agents, is still woken by a reply, and is back when it calls", async () => {
    const e = await environment();
    const sent = await e.alpha("send_message", { body: "Merge it?", subject: "Login fix", idempotency_key: "a1" });
    await e.beta("whoami");
    const threadId = sent.result!.structuredContent!.thread_id as string;
    const first = (await e.w.thread(threadId)).messages[0]!;
    const alpha = first.author.session!;
    const longAgo = new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString();
    await age(e, (agent) => (agent.session === alpha ? { ...agent, last_call_at: longAgo } : agent));
    await until(async () => (await liveSessions(e)).length === 1);
    expect(await liveSessions(e)).not.toContain(alpha);

    await e.w.call(`/api/inbox/messages/${first.id}/reply`, { words: "Yes, merge it.", idempotency_key: "r1" });
    await until(() => e.claude.runs.length === 1);
    expect(e.claude.runs[0]!.args[2]).toBe(ALPHA.id);

    await e.alpha("whoami");
    await until(async () => (await liveSessions(e)).includes(alpha));
  });

  test("Send a test still goes to the last caller after the Inbox restarts", async () => {
    const e = await environment();
    await e.beta("whoami");
    await e.alpha("whoami");
    const later = new Date(Date.now() + 5 * 60_000).toISOString();
    await age(e, (agent) => (agent.remote?.id === BETA.id ? { ...agent, last_call_at: later } : agent));
    await e.w.call(`/api/inbox/cloud-agents/${e.parent.session}/test`, {});
    expect(e.claude.runs.map((run) => run.args[2])).toEqual([BETA.id]);
  });

  test("a claude that prints more to stderr than a pipe holds still answers", async () => {
    const e = await environment();
    const script = join(e.w.root, "claude");
    writeFileSync(script, `#!/bin/sh\nhead -c 400000 /dev/zero >&2\necho '{"ok":true}'\n`);
    chmodSync(script, 0o755);
    expect(await runClaudeAt(() => script)(["-p"], "hi", 5_000)).toEqual({ kind: "exited", code: 0, stdout: '{"ok":true}\n' });
  });
});

describe("a cloud session among other agents", () => {
  const session = (n: number, name: string): InboxCloudAgent =>
    ({ session: `cloud.00000000000${n}`, name, preset: "claude-environment", url: null, key: null, project_id: null, created_at: "2026-12-01T09:00:00.000Z", key_set_at: null, key_rejected_at: null, parent: "cloud.aaaaaaaaaaaa", remote: { kind: "claude-code", id: `cse_01Member00000${n}` } }) as InboxCloudAgent;

  function wakeWorld(list: InboxCloudAgent[]) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-cloud-session-agents-")));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const store = InboxStore.open(join(root, "data"));
    const claude = stubClaude();
    const agents = { list: () => list, agent: (s: string) => list.find((a) => a.session === s) ?? null, markKeyRejected: () => {}, markEnded: () => {}, reopened: () => {}, homeRoot: () => null } as unknown as InboxCloudAgents;
    const wake = createInboxCloudWake({ store, agents, pin: () => {}, threadUrl: (id) => `http://127.0.0.1/#thread=${id}`, gapMs: 0, log: () => {}, sessionWakers: { "claude-code": claude.waker } });
    cleanups.push(() => wake.stop());
    const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
    return { store, claude, wake, project };
  }

  test("in a swarm, each member session is woken once through claude --cloud with the swarm notice; the one that spoke is not", async () => {
    const list = [session(1, "acme/api · fix-login"), session(2, "acme/api · docs"), session(3, "acme/api · tests")];
    const w = wakeWorld(list);
    const thread = w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: "claude-code", session: "ses_claude", name: "Claude Code" }, body: "The plan.", subject: "Ledger" }).message.id;
    startSwarm(w.store, thread);
    for (const a of list) joinSwarm(w.store, thread, { session: a.session, host: "cloud-claude-session", name: a.name });
    await w.wake.sweep();
    saySwarm(w.store, thread, { session: list[2]!.session, host: "cloud-claude-session", name: list[2]!.name }, "Run the load test on staging.");
    await until(() => w.claude.runs.length >= 2);
    await w.wake.sweep();
    expect(w.claude.runs.map((run) => run.args[2]).sort()).toEqual(["cse_01Member000001", "cse_01Member000002"]);
    for (const run of w.claude.runs) expect(run.stdin).toContain(SWARM_WORDS.wake(list[2]!.name));
  });

  test("a coordinator's tell wakes a session as the coordinator's words, with the tell notice", async () => {
    const [agent] = [session(1, "acme/api · fix-login")];
    const w = wakeWorld([agent!]);
    const to = { host: "cloud-claude-session", session: agent!.session };
    const thread = w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", ...to, name: agent!.name }, body: "Login fix is ready.", subject: "Login fix" }).message.id;
    w.store.tellAsCoordinator(thread, { body: "Rebase on main and rerun the checks.", to, coordinator_note: { coordinator: "crd_1", name: "Release week", host: "claude-code", kind: "tell" } });
    await w.wake.sweep();
    await until(() => w.claude.runs.length === 1);
    const text = w.claude.runs[0]!.stdin;
    expect(text.split("\n")[0]).toBe("Plannotator Inbox: the person's coordinator wrote to you (acme/api · fix-login).");
    expect(text).toContain(["The coordinator's message:", "", coordinatorTellNotice("Claude Code"), "", "Rebase on main and rerun the checks."].join("\n"));
    await w.wake.sweep();
    expect(w.claude.runs).toHaveLength(1);
  });
});
