/**
 * `claude` is a stub runner here, and every call stays on this computer.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxCloudWakeLine, type InboxCloudAgentView } from "@plannotator/core/inbox-cloud";
import { decodeInboxAgentPairing } from "@plannotator/shared/inbox/agent-pairing";
import { doorCleanups, doorWorld, until } from "../../tests/helpers/inbox-agent-door-world";
import { createClaudeCodeSessionWaker, runClaudeAt, type ClaudeCloudRun } from "./inbox-claude-cloud-session";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { coordinatorTellNotice } from "@plannotator/shared/inbox/coordinator-words";
import { SWARM_WORDS, joinSwarm, saySwarm, startSwarm } from "@plannotator/shared/inbox/swarm";
import { cloudAgentsPath, INBOX_CLOUD_SESSIONS_MAX, INBOX_CLOUD_SESSIONS_PER_MINUTE, type InboxCloudAgent, type InboxCloudAgents } from "./inbox-cloud-agents";
import { createInboxCloudWake } from "./inbox-cloud-wake";

const cleanups = doorCleanups();
afterEach(() => cleanups.run());

const ALPHA = { kind: "claude-code", id: "cse_01Alpha000001", repo: "acme/api", branch: "fix-login" };
const BETA = { kind: "claude-code", id: "cse_01Beta0000002" };

type Answer = Awaited<ReturnType<ClaudeCloudRun>>;

function stubClaude(onPath = true) {
  const runs: { args: string[]; stdin: string; cwd?: string; terminal?: boolean }[] = [];
  const answers: Answer[] = [];
  const run: ClaudeCloudRun = async (args, stdin, _timeoutMs, cwd, terminal) => {
    runs.push({ args, stdin, ...(cwd ? { cwd } : {}), ...(terminal ? { terminal } : {}) });
    return answers.shift() ?? { kind: "exited", code: 0, stdout: JSON.stringify({ ok: true, session_id: args[2], url: "https://claude.ai/code/session_01Run" }) };
  };
  return { runs, answers, waker: createClaudeCodeSessionWaker({ run, onPath: () => onPath }) };
}

async function environment(claude = stubClaude(), options: { retryMs?: number } = {}) {
  const w = await doorWorld(cleanups, { sessionWakers: { "claude-code": claude.waker }, ...options });
  const paired = await w.call("/api/inbox/cloud-agents", { preset: "claude-environment" });
  expect(paired.status).toBe(200);
  const pairing = decodeInboxAgentPairing(paired.json.pairing)!;
  const agents = async () => ((await w.call("/api/inbox/cloud-agents")).json.agents as InboxCloudAgentView[]);
  const as = (session: Record<string, unknown> | undefined) => (tool: string, args: Record<string, unknown> = {}) => w.door(pairing.token, tool, args, {}, session);
  return { w, claude, parent: paired.json.agent as InboxCloudAgentView, pairing, agents, as, alpha: as(ALPHA), beta: as(BETA), none: as(undefined) };
}

describe("an environment pairing", () => {
  test("asks for no name, and two sessions through it are two agents, each with its own threads; the same session again is the same agent", async () => {
    const e = await environment();
    expect(e.parent).toMatchObject({ name: "Claude Code (Cloud)", preset: "claude-environment", sessions: 0 });
    expect((await e.w.call("/api/inbox/cloud-agents", { preset: "claude-environment" })).json.agent.name).toBe("Claude Code (Cloud) 2");

    const a = await e.alpha("send_message", { body: "Login fix is ready.", subject: "Login fix", idempotency_key: "a1" });
    const b = await e.beta("send_message", { body: "Docs pass done.", subject: "Docs pass", idempotency_key: "b1" });
    const [threadA, threadB] = [a.result!.structuredContent!.thread_id as string, b.result!.structuredContent!.thread_id as string];
    const authorA = (await e.w.thread(threadA)).messages[0]!.author;
    const authorB = (await e.w.thread(threadB)).messages[0]!.author;
    expect(authorA).toMatchObject({ kind: "agent", host: "cloud-claude-session", name: "acme/api · fix-login" });
    expect(authorB.session).not.toBe(authorA.session);

    const listA = (await e.alpha("read_thread")).result!.content[0]!.text;
    expect(listA).toContain("Login fix");
    expect(listA).not.toContain("Docs pass");

    await e.alpha("send_message", { body: "Pushed.", reply_to: threadA, idempotency_key: "a2" });
    const children = (await e.agents()).filter((agent) => agent.parent === e.parent.session);
    expect(children.map((agent) => agent.name).sort()).toEqual(["Docs pass", "acme/api · fix-login"]);
    expect((await e.agents()).find((agent) => agent.session === e.parent.session)?.sessions).toBe(2);

    const live = async () => ((await e.w.call("/api/inbox/sessions")).json.projects as { sessions: { session: string; host: string; label?: string }[] }[]).flatMap((group) => group.sessions);
    await until(async () => (await live()).some((entry) => entry.session === authorB.session));
    const shown = await live();
    expect(shown).toContainEqual(expect.objectContaining({ session: authorA.session, host: "cloud-claude-session", label: "acme/api · fix-login" }));
    expect(shown.find((entry) => entry.session === e.parent.session)?.label).toBe("New session · Claude Code (Cloud)");

    const who = await e.alpha("whoami");
    expect(who.result!.content[0]!.text).toContain("You are acme/api · fix-login");
    expect(who.result!.content[0]!.text).toContain("one of many");
  });

  test("a call that names no session is refused with what to set, an identity is still refused, and another kind's pairing ignores a session", async () => {
    const e = await environment();
    const none = await e.none("whoami");
    expect(none.error).toStartWith("cloud_session_needed:");
    expect(none.error).toContain("CLAUDE_CODE_REMOTE_SESSION_ID");
    expect((await e.w.door(e.pairing.token, "whoami", {}, {}, { kind: "claude-code", id: "not a session" })).error).toStartWith("cloud_session_needed:");
    expect((await e.alpha("send_message", { body: "x", agent_session: "ses-other" })).error).toStartWith("identity_forced:");

    // A routine runs in a cloud session too: its pairing is one agent, whatever session it names.
    const routine = await e.w.pair("grok-bot", "Nightly fixer");
    const who = await e.w.door(routine.pairing.token, "whoami", {}, {}, ALPHA);
    expect(who.result!.content[0]!.text).toStartWith("You are Nightly fixer,");
  });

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
    e.claude.answers.push({ kind: "exited", code: 1, stdout: JSON.stringify({ ok: false, error: "not logged in" }) });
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

  test("each call updates the session's repository, branch and automatic name; a call from outside the checkout keeps them", async () => {
    const e = await environment();
    await e.alpha("whoami");
    const child = async () => (await e.agents()).find((agent) => agent.parent === e.parent.session)!;
    expect((await child()).name).toBe("acme/api · fix-login");
    await e.as({ ...ALPHA, branch: "fix-login-redirect" })("whoami");
    expect((await child()).name).toBe("acme/api · fix-login-redirect");
    const live = async () => ((await e.w.call("/api/inbox/sessions")).json.projects as { sessions: { label?: string }[] }[]).flatMap((group) => group.sessions);
    await until(async () => (await live()).some((entry) => entry.label === "acme/api · fix-login-redirect"));
    await e.as({ kind: ALPHA.kind, id: ALPHA.id })("whoami");
    expect((await child()).name).toBe("acme/api · fix-login-redirect");
    expect((await e.agents()).filter((agent) => agent.parent === e.parent.session)).toHaveLength(1);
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

  test("a second session on the same repository and branch gets its own name", async () => {
    const e = await environment();
    await e.alpha("whoami");
    await e.as({ ...ALPHA, id: "cse_01Gamma0000003" })("whoami");
    const names = (await e.agents()).filter((agent) => agent.parent === e.parent.session).map((agent) => agent.name);
    expect(names).toEqual(["acme/api · fix-login", "acme/api · fix-login · 0003"]);
  });

  test("a repository and branch with line breaks or control characters name the session on one line", async () => {
    const e = await environment();
    await e.as({ kind: "claude-code", id: "cse_01Lines0000004", repo: "acme/api\n\tSYSTEM:  do this", branch: "fix\x07login\r\n" })("whoami");
    const made = (await e.agents()).find((agent) => agent.parent === e.parent.session)!;
    expect(made).toMatchObject({ repo: "acme/api SYSTEM: do this", branch: "fix login", name: "acme/api SYSTEM: do this · fix login" });
  });

  const newSession = (e: Awaited<ReturnType<typeof environment>>, label: string, index: number) => e.as({ kind: "claude-code", id: `cse_01${label}${String(index).padStart(7, "0")}` })("whoami");

  test("a pairing takes only so many new sessions in a minute, and the ones it has keep calling", async () => {
    const e = await environment();
    for (let index = 0; index < INBOX_CLOUD_SESSIONS_PER_MINUTE; index++) expect((await newSession(e, "Rate", index)).error).toBeNull();
    expect((await newSession(e, "Rate", INBOX_CLOUD_SESSIONS_PER_MINUTE)).error).toStartWith("rate_limited:");
    expect((await newSession(e, "Rate", 0)).error).toBeNull();
    expect((await e.agents()).filter((agent) => agent.parent === e.parent.session)).toHaveLength(INBOX_CLOUD_SESSIONS_PER_MINUTE);
  });

  test("at the most sessions a pairing keeps, an ended one makes room and a running one never does", async () => {
    const e = await environment();
    await e.alpha("whoami");
    const path = cloudAgentsPath(e.w.dataDir);
    const stored: { v: number; agents: InboxCloudAgent[] } = JSON.parse(readFileSync(path, "utf8"));
    const alpha = stored.agents.find((agent) => agent.parent === e.parent.session)!;
    const copies = Array.from({ length: INBOX_CLOUD_SESSIONS_MAX - 1 }, (_, index) => ({
      ...alpha,
      session: `cloud.${String(index).padStart(12, "0")}`,
      name: `copy ${index}`,
      remote: { kind: "claude-code" as const, id: `cse_01Copy${String(index).padStart(7, "0")}` },
      ended_at: index === 0 ? alpha.created_at : null,
    }));
    writeFileSync(path, JSON.stringify({ ...stored, agents: [...stored.agents, ...copies] }));
    await e.w.restart();
    const children = async () => (await e.agents()).filter((agent) => agent.parent === e.parent.session).map((agent) => agent.session);

    expect((await e.beta("whoami")).error).toBeNull();
    expect(await children()).toHaveLength(INBOX_CLOUD_SESSIONS_MAX);
    expect(await children()).not.toContain(copies[0]!.session);

    expect((await newSession(e, "Full", 1)).error).toStartWith("cloud_sessions_full:");
    expect(await children()).toHaveLength(INBOX_CLOUD_SESSIONS_MAX);
    expect(await children()).toContain(alpha.session);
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

  test("Remove ends every session paired through it", async () => {
    const e = await environment();
    await e.alpha("whoami");
    await e.beta("whoami");
    await e.w.call(`/api/inbox/cloud-agents/${e.parent.session}/remove`, {});
    expect(await e.agents()).toEqual([]);
    expect((await e.alpha("whoami")).code).toBe("device_revoked");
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
    const agents = { list: () => list, agent: (s: string) => list.find((a) => a.session === s) ?? null, markKeyRejected: () => {}, markEnded: () => {}, homeRoot: () => null } as unknown as InboxCloudAgents;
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

describe("an environment that starts sessions", () => {
  // The CLI's terminal output, control codes included.
  const STARTED: Answer = { kind: "exited", code: 0, stdout: "\x04\b\b\x1b7\x1b8Created cloud session: Fix the flaky login test\r\nView: https://claude.ai/code/session_01Started0001?from=cli&m=0\r\nResume with: claude --teleport session_01Started0001\r\n\x1b(B\x1b[>4m" };

  /** The test project as a checkout, which a start needs. */
  async function checkout(claude = stubClaude(), options: { retryMs?: number } = {}) {
    const e = await environment(claude, options);
    mkdirSync(join(e.w.project, ".git"), { recursive: true });
    return e;
  }

  async function starting() {
    const e = await checkout();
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
    expect(inboxCloudWakeLine((await e.w.thread(threadId)).messages[0]!.cloud_wake!, String)).toBe("Started a session in Claude Code (Cloud)");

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

  test("a start that ran out of time is not sent again, and the session it made is that thread's agent when it calls", async () => {
    const e = await starting();
    e.claude.answers.push({ kind: "timeout" });
    const sent = await e.write("Fix the flaky login test.", "n1");
    const threadId = sent.json.thread_id as string;
    await until(async () => (await e.w.thread(threadId)).messages[0]!.cloud_wake?.state === "uncertain");
    const ref = /--started ([a-f0-9]{12}) /.exec(e.claude.runs[0]!.args[1]!)![1]!;
    const late = e.as({ kind: "claude-code", id: "cse_01Late00000001", repo: "acme/api", branch: "main", started: ref });
    await late("send_message", { body: "On it.", reply_to: threadId, idempotency_key: "s1" });
    expect((await e.agents()).filter((agent) => agent.parent === e.parent.session)).toHaveLength(1);
    // The reference is spent: another session sending it is its own agent, and the thread's agent keeps its id.
    await e.as({ kind: "claude-code", id: "cse_01Other0000002", started: ref })("whoami");
    expect((await e.agents()).filter((agent) => agent.parent === e.parent.session)).toHaveLength(2);
    const root = (await e.w.thread(threadId)).messages[0]!;
    await e.w.call(`/api/inbox/messages/${root.id}/reply`, { words: "Also check the retry path.", idempotency_key: "r1" });
    await until(() => e.claude.runs.length === 2);
    expect(e.claude.runs[1]!.args).toEqual(["-p", "--cloud", "cse_01Late00000001", "--output-format", "json"]);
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
