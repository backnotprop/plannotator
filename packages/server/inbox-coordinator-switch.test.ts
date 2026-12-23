/**
 * Giving a coordinator to another agent (inbox-coordinator-switch.ts) on a running Inbox over a temp data dir, with the
 * launch engine's fake host and sessions that poll the bridge as a connection does. What each test guards:
 * - a running agent takes the chat at the press: the commands, the person's unread words and answers to the former
 *   agent's questions go to it, the former agent is told once, its open `wait` ends, and its late post never takes the
 *   chat back;
 * - a new agent takes it only as it takes the note: while it starts, or when it can't, everything stays with the agent
 *   that has it; the run line, Stop's state and the watch then follow the new one, and nothing starts the old one again;
 * - cancelling, picking again and a press sent twice; an Inbox restart in the middle;
 * - another agent's words in the chat never make it the coordinator;
 * - Stop coordinator, a reply that gives the chat to another agent, or Cancel while one starts: it never takes the chat;
 * - the same agent under a new session id is still the coordinator (its commands too);
 * - an agent T3 Code or Orca runs writes under an id of its own: known by the note it answers, so the right one has the
 *   chat, the former agent is named and told, and a cancelled one or a newcomer never takes it;
 * - given back to an agent the Inbox launched, its launch is the chat's again (Stop, Restart); another agent's open
 *   permission prompt is never the new one's state;
 * - who is refused, and that nothing is written then.
 */
import { coordinatorStartAgents } from "@plannotator/shared/inbox/coordinator-fields";
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_AGENTS_LISTED_MAX, type InboxAgentsGroup, type InboxLaunchRecord, type InboxMessageWire, type InboxRun } from "@plannotator/core/inbox-types";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, inboxWakeText } from "@plannotator/shared/inbox/connection";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { makeFakeT3Home } from "../../tests/helpers/fake-t3";
import { startInboxServer, type InboxServer } from "./inbox";
import { agentAuthor } from "./inbox-mcp-read";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const restore: (() => void)[] = [];
afterEach(() => {
  for (const undo of restore.splice(0).reverse()) undo();
});
function setEnv(name: string, value: string) {
  const before = process.env[name];
  process.env[name] = value;
  restore.push(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });
async function until(check: () => boolean | Promise<boolean>, what = "") {
  for (let i = 0; i < 600; i++) {
    if (await check()) return;
    await Bun.sleep(5);
  }
  throw new Error(`timed out: ${what}`);
}

const OLD = "ses-old-coordinator";
const NEW = "ses-new-agent";
type Command = { id: string; thread_id: string; body: string; notice?: string; handed_away?: unknown };

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-coordinator-switch-")));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const folder = join(root, "ledger");
  for (const dir of [dataDir, folder]) mkdirSync(dir);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", dataDir);
  setEnv("PLANNOTATOR_EXPERIMENTAL", "coordinator");
  setEnv("HOME", join(root, "home"));
  setEnv("PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9");
  const fake = fakeLaunchHost();
  // A fresh Inbox counts every session as there for its first minute; `ahead` moves past it when a test needs one gone.
  const clock = { ahead: 0 };
  const boot = () => startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale, readProjectRepo: async () => null, sessionsNow: () => Date.now() + clock.ahead, launchHosts: () => [fake.host] });
  let server: InboxServer = await boot();
  restore.push(() => server.stop());
  const project = server.store.ensureProject({ name: "ledger", root: folder });

  const base = () => `http://127.0.0.1:${server.port}`;
  const window = (path: string, body: Record<string, unknown>) =>
    fetch(`${base()}${path}`, { method: "POST", headers: { Origin: base(), "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
  const bridge = async (path: string, body: Record<string, unknown>) =>
    (await fetch(`${base()}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` }, body: JSON.stringify(body) })).json();
  const poll = async (session: string, host = "claude-code", more: Record<string, unknown> = {}) => ((await bridge(INBOX_BRIDGE_POLL_PATH, { session, host, project_path: folder, waitMs: 0, tags: true, ...more })) as { commands: Command[] }).commands;
  const took = (session: string, id: string, host = "claude-code") => bridge(INBOX_BRIDGE_EVENT_PATH, { session, host, type: "delivered", id });
  const say = (session: string, body: string, replyTo: string, host = "claude-code") =>
    server.store.sendMessage({ project_id: project.id, author: { kind: "agent", host, session, name: "Claude Code" }, body, reply_to: replyTo, wakes: true }).message;
  const command = async (session: string, body: Record<string, unknown>, signal?: AbortSignal) => {
    const res = await fetch(`${base()}/api/inbox/coordinator`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ by: { host: "claude-code", session }, ...body }), ...(signal ? { signal } : {}) });
    return { status: res.status, ...((await res.json()) as { code?: string; text?: string }) };
  };
  const records = async () => {
    const res = await fetch(`${base()}/api/inbox/coordinators`, { headers: { Origin: base(), "Sec-Fetch-Site": "same-origin" } });
    return ((await res.json()) as { coordinators: InboxCoordinator[] }).coordinators;
  };
  const record = async () => (await records())[0]!;
  const switchTo = async (body: Record<string, unknown>) => {
    const res = await window(`/api/inbox/coordinators/${(await record()).id}/switch`, body);
    return { status: res.status, ...((await res.json()) as { code?: string; coordinator?: InboxCoordinator }) };
  };
  /** The person's words in the chat, answering `to`, as the window sends them. */
  const reply = async (to: string, words: string, extra: Record<string, unknown> = {}) => {
    const res = await window(`/api/inbox/messages/${to}/reply`, { idempotency_key: `${words}-${Math.random()}`, words, questions: [], ...extra });
    expect(res.status).toBe(200);
    return ((await res.json()) as { reply: InboxMessageWire }).reply;
  };
  const runOf = async (thread: string) => ((await (await fetch(`${base()}/api/inbox/threads/${thread}`)).json()) as { run?: InboxRun | null }).run ?? null;
  return {
    port: () => server.port,
    fake,
    clock,
    folder,
    project,
    window,
    poll,
    took,
    say,
    command,
    record,
    records,
    switchTo,
    reply,
    runOf,
    get store() {
      return server.store;
    },
    async restart() {
      server.stop();
      server = await boot();
    },
  };
}
type World = Awaited<ReturnType<typeof world>>;

/** A coordinator whose chat is with a running session (OLD), holding one worker thread. */
async function withRunningCoordinator(w: World) {
  await w.poll(OLD);
  const chat = w.store.startPersonThread({ project_id: w.project.id, body: "Keep the release moving.", to: { host: "claude-code", session: OLD }, idempotency_key: "chat" }).message;
  for (const command of await w.poll(OLD)) await w.took(OLD, command.id);
  const first = w.say(OLD, "On it.\n\n:::question\nShip on Friday?\n\n- [ ] Yes\n- [ ] No\n:::", chat.id);
  expect((await w.window("/api/inbox/coordinators", { thread_id: chat.id, name: "Release week" })).status).toBe(200);
  const worker = w.store.startPersonThread({ project_id: w.project.id, body: "Fix the rounding.", to: { host: "claude-code", session: "ses-worker" }, idempotency_key: "worker", thread_name: "Rounding" }).message;
  await w.poll("ses-worker");
  for (const command of await w.poll("ses-worker")) await w.took("ses-worker", command.id);
  const c = await w.record();
  expect((await w.command(OLD, { verb: "adopt", thread: worker.id })).status).toBe(200);
  // The made note, so what waits afterwards is the test's own.
  for (const command of await w.poll(OLD)) await w.took(OLD, command.id);
  return { chat, first, worker, c };
}

/** A coordinator whose chat the Inbox launched, its first agent (`session-f1`) connected and resting. */
async function withLaunchedCoordinator(w: World, where: Record<string, unknown> = { project_id: w.project.id }) {
  const sent = await w.window("/api/inbox/messages", { idempotency_key: "chat", body: "Keep the release moving.", to: { launch: { agent: FAKE, ...where } } });
  expect(sent.status).toBe(200);
  const chat = ((await sent.json()) as { thread_id: string }).thread_id;
  await connect(w, chat, "f1");
  w.say("session-f1", "On it.", chat, FAKE);
  expect((await w.window("/api/inbox/coordinators", { thread_id: chat })).status).toBe(200);
  for (const command of await w.poll("session-f1", FAKE)) await w.took("session-f1", command.id, FAKE);
  return { chat };
}
/** The fake start of message `id` (as ref `ref`) came up, polled, and took what waited for it. */
async function connect(w: World, id: string, ref: string) {
  await until(() => w.store.message(id)!.launch!.session_ref === ref, `${ref} to start`);
  w.fake.poll(`session-${ref}`, true, Date.now());
  const commands = await w.poll(`session-${ref}`, FAKE);
  for (const command of commands) await w.took(`session-${ref}`, command.id, FAKE);
  w.fake.poll(`session-${ref}`, false, Date.now());
  return commands;
}

describe("to an agent already running", () => {
  test("the chat, its commands and the person's words go to it at once; the former agent is told, its wait ends, and it cannot take the chat back", async () => {
    const w = await world();
    const { chat, first } = await withRunningCoordinator(w);
    await w.poll(NEW);
    // The face the person picked for the coordinator.
    expect((await w.window("/api/inbox/agent-faces", { agent: OLD, sessions: [], face: "totman" })).status).toBe(200);
    const unread = await w.reply(first.id, "What is left?");
    // The watch's word to the former agent, not taken yet: the new one reads the threads itself.
    w.store.tellAsCoordinator(chat.id, { body: "Rounding needs the person.", to: { host: "claude-code", session: OLD }, coordinator_note: { coordinator: (await w.record()).id, name: "Release week", host: "claude-code", kind: "watch" } });
    const waiting = w.command(OLD, { verb: "wait", any: true, timeout: "10m" });
    await Bun.sleep(30);

    const answer = await w.switchTo({ session: NEW, idempotency_key: "press-1" });
    expect([answer.status, answer.coordinator?.chat_agent?.session, answer.coordinator?.switching]).toEqual([200, NEW, undefined]);
    expect((await waiting).code).toBe("coordinator_ended");

    // The new agent: the person's unread words and the note to catch up. The former one: the notice alone, once.
    const got = await w.poll(NEW);
    expect(got.map((c) => c.id)).toContain(unread.id);
    const note = got.find((c) => c.notice)!;
    expect(inboxWakeText(note as never)).toContain("coordinator --help");
    for (const command of got) await w.took(NEW, command.id);
    const told = await w.poll(OLD);
    expect(told.map((c) => !!c.handed_away)).toEqual([true]);
    await w.took(OLD, told[0]!.id);
    expect(await w.poll(OLD)).toEqual([]);

    expect((await w.command(NEW, { verb: "list" })).status).toBe(200);
    expect((await w.command(OLD, { verb: "list" })).code).toBe("not_a_coordinator");
    // It finishes a turn it was in: the chat stays where the person put it.
    w.say(OLD, "One more thing.", first.id);
    expect(w.store.threadOwner(chat.id)?.session).toBe(NEW);
    // Words on the former agent's open question (a window that read the chat before the switch) reach the agent there now.
    const late = await w.reply(first.id, "Use the old checklist.");
    expect(late.to?.session).toBe(NEW);
    expect((await w.record()).activity?.at(-1)?.kind).toBe("switched");
    const faces = (await (await fetch(`http://127.0.0.1:${w.port()}/api/inbox/agent-faces`)).json()) as { faces: Record<string, { face: string }> };
    expect(faces.faces[NEW]?.face).toBe("totman");
    // An agent that reads the chat does not take the note for the person's words.
    const readAs = (id: string) => agentAuthor(w.store.message(id)!.author, null, w.store.message(id)!.coordinator_note).kind;
    expect([readAs(note.id), readAs(unread.id)]).toEqual(["agent", "person"]);
  });

  test("a press sent twice is one switch, and switching back works", async () => {
    const w = await world();
    const { chat } = await withRunningCoordinator(w);
    await w.poll(NEW);
    await w.switchTo({ session: NEW, idempotency_key: "press-1" });
    const after = w.store.threadMessageIds(chat.id).length;
    expect((await w.switchTo({ session: NEW, idempotency_key: "press-1" })).status).toBe(200);
    expect(w.store.threadMessageIds(chat.id)).toHaveLength(after);
    expect((await w.switchTo({ session: OLD, idempotency_key: "press-2" })).coordinator?.chat_agent?.session).toBe(OLD);
    expect((await w.command(OLD, { verb: "list" })).status).toBe(200);
  });

  test("named with its host in front (`t3:<id>`, as its shell has it) it is the same agent, and an id that has a colon of its own still works alone", async () => {
    const w = await world();
    const { chat } = await withRunningCoordinator(w);
    const thread = "mcp:0b0e7c52-6a0e-4a43-9c0f-3f1f5f0c9a11";
    await w.poll(thread, "t3");
    expect((await w.switchTo({ session: `t3:${thread}` })).status).toBe(200);
    expect(w.store.threadOwner(chat.id)).toMatchObject({ host: "t3", session: thread });
    expect((await w.switchTo({ session: `claude-code:${OLD}` })).status).toBe(200);
    expect((await w.switchTo({ session: thread })).status).toBe(200);
    expect(w.store.threadOwner(chat.id)).toMatchObject({ host: "t3", session: thread });
    expect((await w.switchTo({ session: `t3:${thread}` })).code).toBe("already_its_agent");
    expect((await w.switchTo({ session: `codex:${OLD}` })).code).toBe("session_not_live");
  });

  test("refused, with nothing written: its own agent, one of its workers, another coordinator's agent, one that is not running", async () => {
    const w = await world();
    const { chat } = await withRunningCoordinator(w);
    await w.poll("ses-other");
    const other = w.store.startPersonThread({ project_id: w.project.id, body: "Docs.", to: { host: "claude-code", session: "ses-other" }, idempotency_key: "other" }).message;
    expect((await w.window("/api/inbox/coordinators", { thread_id: other.id })).status).toBe(200);
    const before = w.store.threadMessageIds(chat.id).length;
    const codes = [];
    for (const session of [OLD, "ses-worker", "ses-other", "ses-nobody"]) codes.push((await w.switchTo({ session })).code);
    expect(codes).toEqual(["already_its_agent", "agent_at_work", "already_coordinator", "session_not_live"]);
    expect(w.store.threadMessageIds(chat.id)).toHaveLength(before);
    expect(w.store.threadOwner(chat.id)?.session).toBe(OLD);
  });
});

describe("to a new agent", () => {
  const start = { launch: { agent: FAKE } };

  test("above the sidebar cap a starting replacement stays listed until it takes the coordinator chat", async () => {
    const w = await world();
    const { chat } = await withLaunchedCoordinator(w);
    for (let i = 0; i < INBOX_AGENTS_LISTED_MAX; i++) await w.poll(`ses-personal-${i}`);
    const pending = (await w.switchTo(start)).coordinator!.switching!;
    await until(() => w.store.message(pending.message_id)!.launch!.session_ref === "f2", "f2 to start");
    const sidebar = async () => {
      const res = await fetch(`http://127.0.0.1:${w.port()}/api/inbox/threads?machines=1`);
      const { agents } = (await res.json()) as { agents: InboxAgentsGroup[] };
      return agents[0]!.agents.map((a) => a.id);
    };
    expect((await w.record()).switching?.message_id).toBe(pending.message_id);
    expect(w.store.threadOwner(chat)?.session).toBe("session-f1");
    expect(await sidebar()).toContain(pending.launch_id);
    await connect(w, pending.message_id, "f2");
    expect(w.store.threadOwner(chat)?.session).toBe("session-f2");
    expect(await sidebar()).not.toContain(pending.launch_id);
  });

  test("it takes the chat as it takes the note, not before; the run line and Restart then follow it, and nothing starts the former agent again", async () => {
    const w = await world();
    const { chat } = await withLaunchedCoordinator(w);
    const answer = await w.switchTo({ ...start, idempotency_key: "press-1" });
    expect(answer.coordinator?.switching?.agent).toBe(FAKE);
    const note = answer.coordinator!.switching!.message_id;
    await until(() => w.store.message(note)!.launch!.session_ref === "f2", "f2 to start");
    // Starting: the chat's line is still its agent's (resting: none), and the person's words still go to that agent.
    expect(await w.runOf(chat)).toBeNull();
    const during = await w.reply(w.store.threadMessageIds(chat).at(-2)!, "Any news?");
    expect(w.store.threadOwner(chat)?.session).toBe("session-f1");
    expect((await w.poll("session-f1", FAKE)).map((c) => c.id)).toEqual([during.id]);

    // The former agent has not taken those words when the new one arrives: they go with the chat.
    const commands = await connect(w, note, "f2");
    expect(commands.map((c) => c.id)).toEqual([note]);
    expect(w.store.threadOwner(chat)?.session).toBe("session-f2");
    expect(w.store.message(during.id)?.to?.session).toBe("session-f2");
    expect((await w.record()).switching).toBeUndefined();

    // The former session ends: neither the notice to it, nor the person's words, nor a change in a thread resumes it.
    await w.window(`/api/inbox/launch/${w.store.message(chat)!.launch!.id}/stop`, {});
    w.clock.ahead = 10 * 60_000;
    await w.reply(note, "Carry on.");
    await Bun.sleep(40);
    expect(w.fake.calls.filter((call) => call === "resume f1")).toEqual([]);
    expect((await w.runOf(chat))?.state).not.toBe("stopped");
  });

  test("it starts with the ticked projects' folders open, a tick while it starts reaches it too, and a running agent picked instead changes no launch", async () => {
    const w = await world();
    const repo = (name: string) => {
      const root = join(w.folder, "..", name);
      mkdirSync(root);
      return w.store.ensureProject({ name, root: realpathSync(root) });
    };
    const [harbor, website] = [repo("harbor"), repo("website")];
    const { chat } = await withLaunchedCoordinator(w);
    const save = async (ids: string[]) => expect((await w.window(`/api/inbox/coordinators/${(await w.record()).id}/settings`, { settings: { looks_after: ids } })).status).toBe(200);
    const opened = (id: string) => w.store.message(id)!.launch!.also_folders;
    await save([w.project.id, harbor.id]);
    expect(opened(chat)).toEqual([harbor.root]);

    const note = (await w.switchTo(start)).coordinator!.switching!.message_id;
    expect(opened(note)).toEqual([harbor.root]);
    await save([w.project.id, harbor.id, website.id]);
    expect(opened(note)).toEqual([harbor.root, website.root]);
    await connect(w, note, "f2");
    expect(w.store.threadOwner(chat)?.session).toBe("session-f2");
    // The chat's agent now is the new one: the next tick is its own, and the former agent's launch is left alone.
    const former = opened(chat);
    await save([w.project.id, website.id]);
    expect(opened(note)).toEqual([website.root]);
    expect(opened(chat)).toEqual(former!);

    await w.poll(NEW);
    expect((await w.switchTo({ session: NEW })).code).toBeUndefined();
    await save([w.project.id, harbor.id]);
    expect(opened(note)).toEqual([website.root]);
    // A folder inside a repository added now, with no launch of the chat's agent to keep it: the next agent gets that folder, not the repository.
    const inside = join(w.folder, "..", "data", "agents-home", "mono", "packages", "api");
    mkdirSync(inside, { recursive: true });
    Bun.spawnSync(["git", "init", "-q"], { cwd: join(w.folder, "..", "data", "agents-home", "mono") });
    const added = await w.window(`/api/inbox/coordinators/${(await w.record()).id}/settings`, { settings: {}, add_folder: realpathSync(inside) });
    expect([added.status, added.status === 200 ? "" : await added.text()]).toEqual([200, ""]);
    // Given to a new one again: what is ticked now.
    const third = (await w.switchTo(start)).coordinator!.switching!.message_id;
    expect(opened(third)).toEqual([harbor.root, realpathSync(inside)]);
    await w.switchTo({ cancel: true });

    // Given back to the agent the chat started with: its old launch opens what is ticked now, not what was then.
    await w.poll("session-f1", FAKE);
    expect((await w.switchTo({ session: "session-f1" })).code).toBeUndefined();
    await until(() => opened(chat)?.length === 2, "its folders brought up to date");
    expect(opened(chat)).toEqual([harbor.root, realpathSync(inside)]);
  }, 30_000);

  test("one started in a folder inside its repository never gets the whole repository: not when given back, nor when its project is ticked again", async () => {
    const w = await world();
    const mono = join(w.folder, "..", "data", "agents-home", "mono");
    mkdirSync(join(mono, "packages", "api"), { recursive: true });
    Bun.spawnSync(["git", "init", "-q"], { cwd: mono });
    const inside = realpathSync(join(mono, "packages", "api"));
    const { chat } = await withLaunchedCoordinator(w, { folder: inside });
    const own = w.store.message(chat)!.project_id!;
    expect(w.store.message(chat)!.launch!.folder).toBe(inside);
    const save = async (ids: string[]) => expect((await w.window(`/api/inbox/coordinators/${(await w.record()).id}/settings`, { settings: { looks_after: ids } })).status).toBe(200);
    const opened = () => w.store.message(chat)!.launch!.also_folders ?? [];
    await save([own]);
    await w.poll(NEW);
    expect((await w.switchTo({ session: NEW })).code).toBeUndefined();
    await w.poll("session-f1", FAKE);
    expect((await w.switchTo({ session: "session-f1" })).code).toBeUndefined();
    await save([own, w.project.id]);
    expect(opened()).toEqual([w.project.root!]);
    await save([w.project.id]);
    await save([own, w.project.id]);
    expect(opened()).toEqual([w.project.root!]);
  }, 30_000);

  test("a start that fails leaves the chat with its agent; Cancel takes the line away, and another pick works", async () => {
    const w = await world();
    const { chat } = await withLaunchedCoordinator(w);
    w.fake.faults.untrusted = true;
    const note = (await w.switchTo(start)).coordinator!.switching!.message_id;
    await until(async () => (await w.record()).switching?.over === true, "the start to fail");
    expect(w.store.threadOwner(chat)?.session).toBe("session-f1");
    expect((await w.runOf(chat))?.state).not.toBe("failed");
    expect((await w.command("session-f1", { verb: "list" })).status).toBe(200);
    expect((await w.switchTo({ cancel: true })).coordinator?.switching).toBeUndefined();

    w.fake.faults.untrusted = false;
    const again = (await w.switchTo(start)).coordinator!.switching!.message_id;
    expect(again).not.toBe(note);
    await connect(w, again, "f2");
    expect(w.store.threadOwner(chat)?.session).toBe("session-f2");
  });

  test("cancelled while it starts, or another agent picked meanwhile: the first never takes the chat, and its session is stopped", async () => {
    const w = await world();
    const { chat } = await withLaunchedCoordinator(w);
    const first = (await w.switchTo(start)).coordinator!.switching!.message_id;
    await w.switchTo({ cancel: true });
    await until(() => w.fake.calls.includes("stop f2"), "the cancelled agent to stop");
    expect(await w.poll("session-f2", FAKE)).toEqual([]);

    await w.poll(NEW);
    const second = (await w.switchTo(start)).coordinator!.switching!.message_id;
    await until(() => w.store.message(second)!.launch!.session_ref === "f3", "f3 to start");
    expect((await w.switchTo({ session: NEW })).code).toBeUndefined();
    await until(() => w.fake.calls.includes("stop f3"), "the replaced agent to stop");
    expect(await w.poll("session-f3", FAKE)).toEqual([]);
    expect(w.store.threadOwner(chat)?.session).toBe(NEW);
    expect(w.store.message(first)?.delivery ?? null).toBeNull();
  });

  test("an Inbox restart in the middle: the switch is still there, and it goes through", async () => {
    const w = await world();
    const { chat } = await withLaunchedCoordinator(w);
    const note = (await w.switchTo(start)).coordinator!.switching!.message_id;
    await until(() => w.store.message(note)!.launch!.session_ref === "f2", "f2 to start");
    await w.restart();
    expect((await w.record()).switching?.message_id).toBe(note);
    expect(w.store.threadOwner(chat)?.session).toBe("session-f1");
    await connect(w, note, "f2");
    expect(w.store.threadOwner(chat)?.session).toBe("session-f2");
    await until(async () => (await w.record()).activity?.at(-1)?.kind === "switched", "the record to say so");
  });

  test("a coordinator whose agent is gone can be given to a new one", async () => {
    const w = await world();
    const { chat } = await withRunningCoordinator(w);
    w.clock.ahead = 10 * 60_000;
    const note = (await w.switchTo(start)).coordinator!.switching!.message_id;
    await connect(w, note, "f1");
    expect(w.store.threadOwner(chat.id)?.session).toBe("session-f1");
    // Nobody is there to read a notice, so none is written.
    await Bun.sleep(20);
    expect(w.store.message(note)?.tags ?? []).toEqual([]);
  });
});

describe("while a new agent starts", () => {
  const start = { launch: { agent: FAKE } };
  const starting = async (w: World) => {
    const note = (await w.switchTo(start)).coordinator!.switching!.message_id;
    await until(() => !!w.store.message(note)!.launch!.session_ref, "the new agent to start");
    return note;
  };

  test("Stop coordinator cancels it: the chat stays with its agent and the new one is stopped", async () => {
    const w = await world();
    const { chat } = await withLaunchedCoordinator(w);
    await starting(w);
    expect((await w.window(`/api/inbox/coordinators/${(await w.record()).id}/end`, {})).status).toBe(200);
    await until(() => w.fake.calls.includes("stop f2"), "the new agent to stop");
    expect(await w.poll("session-f2", FAKE)).toEqual([]);
    expect(w.store.threadOwner(chat)?.session).toBe("session-f1");
  });

  test("a reply that gives the chat to another agent meanwhile wins, and the starting one is stopped", async () => {
    const w = await world();
    const { chat, first } = await withRunningCoordinator(w);
    w.clock.ahead = 10 * 60_000;
    await w.poll(NEW);
    const note = await starting(w);
    const sent = w.store.sendReply(first.id, { idempotency_key: "take", words: "You take it.", questions: [], to: { host: "claude-code", session: NEW }, took_over: true });
    expect(sent.reply.took_over).toBe(true);
    await until(() => w.fake.calls.includes("stop f1"), "the starting agent to stop");
    expect(w.store.recordDelivery(note, { host: FAKE, session: "session-f1" }) && w.store.threadOwner(chat.id)?.session).toBe(NEW);
    expect((await w.record()).switching).toBeUndefined();
    expect(w.store.message(note)?.handoff?.undone_at).toBeTruthy();
  });

  test("so does a waiting message, written before it, that the person sends on to another agent", async () => {
    const w = await world();
    const { chat, first } = await withRunningCoordinator(w);
    const waiting = await w.reply(first.id, "What is left?");
    w.clock.ahead = 10 * 60_000;
    await w.poll(NEW);
    const note = await starting(w);
    w.store.readdressMessage(waiting.id, { host: "claude-code", session: NEW }, { askerEnded: true, tookOver: true });
    await until(() => !!w.store.message(note)?.handoff?.undone_at, "the start to be cancelled");
    expect(w.store.threadOwner(chat.id)?.session).not.toBe("session-f1");
  });

  test("an agent that writes before its connection says it took the note is not its own former agent", async () => {
    const w = await world();
    const { chat, first } = await withRunningCoordinator(w);
    const unread = await w.reply(first.id, "What is left?");
    w.clock.ahead = 10 * 60_000;
    const note = await starting(w);
    w.say("session-f1", "I have taken over.", note, FAKE);
    await connect(w, note, "f1");
    expect(w.store.message(note)?.handoff?.from?.session).toBe(OLD);
    expect(w.store.message(unread.id)?.to?.session).toBe("session-f1");
    expect(w.store.threadOwner(chat.id)?.session).toBe("session-f1");
  });

  test("one that runs on after Cancel (T3 Code, Orca) never takes the chat by writing there, even when its agent is gone", async () => {
    const w = await world();
    const { chat, first } = await withRunningCoordinator(w);
    w.clock.ahead = 10 * 60_000;
    const note = await starting(w);
    await w.switchTo({ cancel: true });
    w.say("session-f1", "I have taken over.", first.id, FAKE);
    expect(w.store.threadOwner(chat.id)?.session).toBe(OLD);
    expect(w.store.message(note)?.delivery ?? null).toBeNull();
  });
});

test("the same agent under a new session id is still the coordinator: for its commands once the old id is gone, and for the person's words once it writes", async () => {
  const w = await world();
  const { chat, first } = await withRunningCoordinator(w);
  await w.poll(NEW);
  await w.switchTo({ session: NEW });
  await w.poll("ses-new-2", "claude-code", { continues: [NEW] });
  // Both run (a branched conversation): its commands wait until it speaks there.
  expect((await w.command("ses-new-2", { verb: "list" })).code).toBe("not_a_coordinator");
  w.say("ses-new-2", "Carrying on.", first.id);
  await until(() => w.store.threadOwner(chat.id)?.session === "ses-new-2", "the chat to follow it");
  expect((await w.command("ses-new-2", { verb: "list" })).status).toBe(200);

  w.clock.ahead = 10 * 60_000;
  await w.poll("ses-new-3", "claude-code", { continues: ["ses-new-2", NEW] });
  expect((await w.command("ses-new-3", { verb: "list" })).status).toBe(200);
  expect((await w.reply(first.id, "And now?")).to?.session).toBe("ses-new-3");
});

describe("an agent T3 Code or Orca runs, which writes under an id of its own", () => {
  /** The switch note of a Codex start in `app`, as the engine leaves it once the app made its chat. Nothing runs. */
  const startIn = async (w: World, chat: string, app: "t3" | "orca", ref: string) => {
    const c = await w.record();
    const launch = { id: `lch_${ref}`, agent: "codex", session_ref: null, session: undefined, folder: w.folder, scratch: false, started_at: new Date(Date.now() - 500).toISOString(), [app]: {} } as unknown as InboxLaunchRecord;
    const note = w.store.switchCoordinatorAgent(chat, { body: "Catch up.", to: { host: "codex", session: `launch:lch_${ref}` }, launch, coordinator_note: { coordinator: c.id, name: "Release week", host: "codex", kind: "switch" } });
    w.store.settleLaunch(note.id, { to: { host: app, session: ref }, session_ref: ref, ...(app === "t3" ? { delivered: true } : {}) });
    return note.id;
  };
  const codex = (w: World, session: string, body: string, to: string) => w.say(session, body, to, "codex");
  const status = async (w: World, session: string) => (await w.command(session, { verb: "list" })).status;

  for (const gone of [false, true]) {
    test(`Orca, the former agent ${gone ? "gone" : "running"}: its first words give it the chat, the former agent is named, and its unread words move`, async () => {
      const w = await world();
      const { chat, first } = await withRunningCoordinator(w);
      const unread = await w.reply(first.id, "What is left?");
      if (gone) w.clock.ahead = 10 * 60_000;
      const note = await startIn(w, chat.id, "orca", "orca-1");
      codex(w, "codex-new", "Catching up.", note);
      await until(() => !!w.store.message(note)?.handoff, "the chat to move");
      expect(w.store.threadOwner(chat.id)?.session).toBe("codex-new");
      expect(w.store.message(note)?.handoff?.from?.session).toBe(OLD);
      expect(w.store.message(unread.id)?.to?.session).toBe("codex-new");
      expect(await status(w, "codex-new")).toBe(200);
      if (!gone) expect((await w.poll(OLD)).map((c) => !!c.handed_away)).toEqual([true]);
    });
  }

  test("T3 Code: the chat follows the Codex that answers the note, not another newcomer; its commands work from then", async () => {
    const w = await world();
    const { chat } = await withRunningCoordinator(w);
    const note = await startIn(w, chat.id, "t3", "t3-1");
    codex(w, "codex-other", "Hello?", chat.id);
    codex(w, "codex-new", "Catching up.", note);
    await until(() => w.store.threadOwner(chat.id)?.session === "codex-new", "the chat to follow it");
    expect([await status(w, "codex-new"), await status(w, "codex-other"), await status(w, OLD)]).toEqual([200, 403, 403]);
  });

  test("T3 Code: a newcomer taken for it is put right once the agent itself answers the note", async () => {
    const w = await world();
    const { chat } = await withRunningCoordinator(w);
    const note = await startIn(w, chat.id, "t3", "t3-1");
    codex(w, "codex-other", "Hello?", chat.id);
    await Bun.sleep(20);
    codex(w, "codex-new", "Catching up.", note);
    await until(() => w.store.threadOwner(chat.id)?.session === "codex-new", "the chat to follow it");
    expect([await status(w, "codex-new"), await status(w, "codex-other")]).toEqual([200, 403]);
    // The newcomer answering the note later changes nothing.
    codex(w, "codex-other", "I can help.", note);
    await Bun.sleep(20);
    expect(w.store.threadOwner(chat.id)?.session).toBe("codex-new");
  });

  for (const app of ["t3", "orca"] as const) {
    test(`${app}: a worker of the same kind that answers the note first does not hide the new agent`, async () => {
      const w = await world();
      const { chat } = await withRunningCoordinator(w);
      w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: "codex", session: "codex-worker", name: "Codex" }, subject: "Rounding", body: "Started." });
      const note = await startIn(w, chat.id, app, `${app}-1`);
      codex(w, "codex-worker", "The rounding is fixed.", note);
      codex(w, "codex-new", "Catching up.", note);
      await until(() => w.store.threadOwner(chat.id)?.session === "codex-new", "the new agent to have it");
      expect([await status(w, "codex-new"), await status(w, "codex-worker")]).toEqual([200, 403]);
    });
  }

  test("its conversation went on under a new id: a late word from the old id never takes the chat back", async () => {
    const w = await world();
    const { chat } = await withRunningCoordinator(w);
    const note = await startIn(w, chat.id, "orca", "orca-1");
    codex(w, "codex-1", "Catching up.", note);
    await until(() => w.store.threadOwner(chat.id)?.session === "codex-1", "the chat to move");
    await w.poll("codex-2", "codex", { continues: ["codex-1"] });
    codex(w, "codex-2", "Carrying on.", note);
    await until(() => w.store.threadOwner(chat.id)?.session === "codex-2", "the chat to follow it");
    codex(w, "codex-1", "One last thing.", note);
    await Bun.sleep(20);
    expect(w.store.threadOwner(chat.id)?.session).toBe("codex-2");
  });

  test("never switched, Claude Code in T3 Code: another Claude's words never take the chat from it", async () => {
    const w = await world();
    const OWN = "0d7cf2a4-95d4-4b39-8f3a-2f1f6d1f7a10";
    const launch = { id: "lch_own", agent: "claude-code", session_ref: null, folder: w.folder, scratch: false, started_at: new Date(Date.now() - 500).toISOString(), t3: {} } as unknown as InboxLaunchRecord;
    const chat = w.store.startPersonThread({ project_id: w.project.id, body: "Keep the release moving.", to: { host: "claude-code", session: "launch:lch_own" }, launch, idempotency_key: "chat" }).message.id;
    w.store.settleLaunch(chat, { to: { host: "t3", session: OWN }, session_ref: OWN, delivered: true });
    w.say(OWN, "On it.", chat, "t3");
    expect((await w.window("/api/inbox/coordinators", { thread_id: chat })).status).toBe(200);
    w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: "claude-code", session: "ses-worker", name: "Claude Code" }, subject: "Rounding", body: "Started." });
    w.say("ses-worker", "The rounding is fixed.", chat);
    expect(w.store.threadOwner(chat)?.session).toBe(OWN);
  });

  test("never switched: its own agent has the chat also when it wrote in another thread first", async () => {
    const w = await world();
    const launch = { id: "lch_own", agent: "codex", session_ref: null, folder: w.folder, scratch: false, started_at: new Date(Date.now() - 500).toISOString(), t3: {} } as unknown as InboxLaunchRecord;
    const chat = w.store.startPersonThread({ project_id: w.project.id, body: "Keep the release moving.", to: { host: "codex", session: "launch:lch_own" }, launch, idempotency_key: "chat" }).message.id;
    w.store.settleLaunch(chat, { to: { host: "t3", session: "t3-own" }, session_ref: "t3-own", delivered: true });
    expect((await w.window("/api/inbox/coordinators", { thread_id: chat })).status).toBe(200);
    w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: "codex", session: "codex-own", name: "Codex" }, subject: "Rounding", body: "Started." });
    codex(w, "codex-own", "On it.", chat);
    expect(w.store.threadOwner(chat)?.session).toBe("codex-own");
    expect(await status(w, "codex-own")).toBe(200);
  });

  test("never switched, once its own agent wrote: a new subagent's words never take the chat, another agent in its T3 thread goes on with it", async () => {
    const w = await world();
    const T3 = "mcp:0b0e7c52-6a0e-4a43-9c0f-3f1f5f0c9a11";
    const t3 = makeFakeT3Home(join(w.folder, "..", "home"), { "codex-back": T3 });
    const db = new Database(join(t3.dir, "userdata", "statev2.sqlite"));
    db.run("INSERT INTO orchestration_v2_projection_provider_threads VALUES ('sub', ?, 'node-1', 'codex', 'codex', 'codex', NULL, 'idle', 1, 1, 'now', ?)", [T3, JSON.stringify({ nativeThreadRef: { nativeId: "codex-sub" } })]);
    db.close();
    const launch = { id: "lch_own", agent: "codex", session_ref: null, folder: w.folder, scratch: false, started_at: new Date(Date.now() - 500).toISOString(), t3: {} } as unknown as InboxLaunchRecord;
    const chat = w.store.startPersonThread({ project_id: w.project.id, body: "Keep the release moving.", to: { host: "codex", session: "launch:lch_own" }, launch, idempotency_key: "chat" }).message.id;
    w.store.settleLaunch(chat, { to: { host: "t3", session: T3 }, session_ref: T3, delivered: true });
    expect((await w.window("/api/inbox/coordinators", { thread_id: chat })).status).toBe(200);
    codex(w, "codex-own", "On it.", chat);
    expect(w.store.threadOwner(chat)?.session).toBe("codex-own");

    for (const sub of ["codex-sub", "codex-elsewhere"]) expect(codex(w, sub, "The rounding is fixed.", chat).coordinator_guest).toBe(true);
    expect(w.store.threadOwner(chat)?.session).toBe("codex-own");
    expect([await status(w, "codex-own"), await status(w, "codex-sub")]).toEqual([200, 403]);

    w.say(T3, "Now on Claude.", chat, "t3");
    expect(w.store.threadOwner(chat)?.session).toBe(T3);
    codex(w, "codex-back", "Back on Codex.", chat);
    expect(w.store.threadOwner(chat)?.session).toBe("codex-back");
  });

  test("never switched: its T3 thread went from Codex to Claude, so the commands show Claude, and `wake` asks whether Claude runs", async () => {
    const w = await world();
    const T3 = "mcp:0b0e7c52-6a0e-4a43-9c0f-3f1f5f0c9a11";
    const launch = { id: "lch_own", agent: "codex", session_ref: null, folder: w.folder, scratch: false, started_at: new Date(Date.now() - 500).toISOString(), t3: {} } as unknown as InboxLaunchRecord;
    const chat = w.store.startPersonThread({ project_id: w.project.id, body: "Keep the release moving.", to: { host: "codex", session: "launch:lch_own" }, launch, idempotency_key: "chat" }).message.id;
    w.store.settleLaunch(chat, { to: { host: "t3", session: T3 }, session_ref: T3, delivered: true });
    await w.poll("codex-own", "codex");
    codex(w, "codex-own", "On it.", chat);
    expect((await w.window("/api/inbox/coordinators", { thread_id: chat })).status).toBe(200);
    const { id } = await w.record();
    const shown = async () => ((await w.command("ses-bystander", { verb: "coordinators" })) as unknown as { json: { coordinators: { agent: { host: string } | null }[] } }).json.coordinators[0]!.agent?.host;
    expect(await shown()).toBe("codex");
    w.clock.ahead = 10 * 60_000;
    await w.poll(T3, "t3");
    w.say(T3, "Now on Claude.", chat, "t3");
    expect(await status(w, T3)).toBe(200);
    expect(await shown()).toBe("t3");
    expect((await w.command("ses-bystander", { verb: "wake", of: id })).text).toContain("running already");
  });

  test("a cancelled start does not shut out the chat's agent when its conversation goes on under a new id", async () => {
    const w = await world();
    const { chat, first } = await withRunningCoordinator(w);
    const c = await w.record();
    const launch = { id: "lch_c", agent: "claude-code", session_ref: null, folder: w.folder, scratch: false, started_at: new Date().toISOString(), t3: {} } as unknown as InboxLaunchRecord;
    const note = w.store.switchCoordinatorAgent(chat.id, { body: "Catch up.", to: { host: "claude-code", session: "launch:lch_c" }, launch, coordinator_note: { coordinator: c.id, name: "Release week", host: "claude-code", kind: "switch" } });
    expect(w.store.cancelCoordinatorSwitch(note.id)).toBe(true);
    await w.poll("ses-old-2", "claude-code", { continues: [OLD] });
    w.say("ses-old-2", "Carrying on.", first.id);
    expect(w.store.threadOwner(chat.id)?.session).toBe("ses-old-2");
    expect(await status(w, "ses-old-2")).toBe(200);
  });

  test("while it starts, a newcomer's words never take the chat from its running agent", async () => {
    const w = await world();
    const { chat } = await withRunningCoordinator(w);
    await startIn(w, chat.id, "orca", "orca-1");
    w.say("ses-newcomer", "Hello?", chat.id);
    expect(w.store.threadOwner(chat.id)?.session).toBe(OLD);
    expect([await status(w, OLD), await status(w, "ses-newcomer")]).toEqual([200, 403]);
  });

  test("cancelled, its agent gone too: what it still writes never takes the chat, and a second start is not confused with it", async () => {
    const w = await world();
    const { chat } = await withRunningCoordinator(w);
    w.clock.ahead = 10 * 60_000;
    const first = await startIn(w, chat.id, "orca", "orca-1");
    await w.switchTo({ cancel: true });
    codex(w, "codex-cancelled", "I have taken over.", first);
    codex(w, "codex-cancelled", "Anything else?", chat.id);
    expect(w.store.threadOwner(chat.id)?.session).toBe(OLD);
    expect(await status(w, "codex-cancelled")).toBe(403);

    const second = await startIn(w, chat.id, "t3", "t3-2");
    codex(w, "codex-cancelled", "Still here.", first);
    codex(w, "codex-second", "Catching up.", second);
    await until(() => w.store.threadOwner(chat.id)?.session === "codex-second", "the second to have it");
    expect([await status(w, "codex-second"), await status(w, "codex-cancelled")]).toEqual([200, 403]);
  });

  test("from one Codex in an app to another: the old one's late words never pass for the new one's", async () => {
    const w = await world();
    const { chat } = await withRunningCoordinator(w);
    codex(w, "codex-old", "Catching up.", await startIn(w, chat.id, "t3", "t3-1"));
    await until(() => w.store.threadOwner(chat.id)?.session === "codex-old", "the first to have it");
    const second = await startIn(w, chat.id, "orca", "orca-2");
    codex(w, "codex-old", "Nearly done.", chat.id);
    await Bun.sleep(20);
    expect(w.store.message(second)?.handoff ?? null).toBeNull();
    codex(w, "codex-new", "Catching up.", second);
    await until(() => w.store.threadOwner(chat.id)?.session === "codex-new", "the second to have it");
    expect(w.store.message(second)?.handoff?.from?.session).toBe("codex-old");
  });
});

test("given back to the agent the Inbox launched: its launch is the chat's again, so its Stop shows and Restart resumes it", async () => {
  const w = await world();
  const { chat } = await withLaunchedCoordinator(w);
  await w.poll(NEW);
  await w.switchTo({ session: NEW });
  expect(await w.runOf(chat)).toBeNull();
  w.fake.poll("session-f1", false, Date.now());
  expect((await w.switchTo({ session: "session-f1" })).coordinator?.chat_agent?.session).toBe("session-f1");
  for (const command of await w.poll("session-f1", FAKE)) await w.took("session-f1", command.id, FAKE);
  expect((await w.window(`/api/inbox/launch/${w.store.message(chat)!.launch!.id}/stop`, {})).status).toBe(200);
  expect((await w.runOf(chat))?.state).toBe("stopped");
  expect((await w.window(`/api/inbox/coordinators/${(await w.record()).id}/restart`, {})).status).toBe(200);
  await until(() => w.fake.calls.includes("resume f1"), "its session to resume");
});

test("the former agent's open permission prompt is not the new agent's state", async () => {
  const w = await world();
  const { chat } = await withLaunchedCoordinator(w);
  w.fake.poll("session-f1", true, Date.now());
  w.fake.ask(w.store.message(chat)!, "session-f1");
  expect((await w.runOf(chat))?.state).toBe("waiting_answer");
  const note = (await w.switchTo({ launch: { agent: FAKE } })).coordinator!.switching!.message_id;
  await until(() => w.store.message(note)!.launch!.session_ref === "f2", "f2 to start");
  expect((await w.record()).switching?.run?.state).not.toBe("waiting_answer");
  await connect(w, note, "f2");
  expect((await w.runOf(chat))?.state).not.toBe("waiting_answer");
});

test("made a coordinator again after it was stopped: the new record does not tell the old switch as its own", async () => {
  const w = await world();
  const { chat } = await withRunningCoordinator(w);
  await w.poll(NEW);
  await w.switchTo({ session: NEW });
  await w.window(`/api/inbox/coordinators/${(await w.record()).id}/end`, {});
  expect((await w.window("/api/inbox/coordinators", { thread_id: chat.id })).status).toBe(200);
  w.say(NEW, "Here.", chat.id);
  await Bun.sleep(20);
  const live = (await w.records()).find((c) => !c.ended_at)!;
  expect((live.activity ?? []).filter((a) => a.kind === "switched")).toEqual([]);
});

test("another agent's words in the chat do not make it the coordinator, and the person's next words go to the coordinator", async () => {
  const w = await world();
  const { chat, first } = await withRunningCoordinator(w);
  w.say("ses-worker", "The rounding is fixed.", first.id);
  expect(w.store.threadOwner(chat.id)?.session).toBe(OLD);
  expect((await w.command(OLD, { verb: "list" })).status).toBe(200);
  expect((await w.command("ses-worker", { verb: "list" })).code).toBe("not_a_coordinator");
  expect((await w.reply(first.id, "Thanks. What next?")).to?.session ?? w.store.threadOwner(chat.id)?.session).toBe(OLD);
});

test("every agent the page offers for \"Starts new threads with\" is kept, the ones the Inbox cannot wake too", async () => {
  const w = await world();
  await withRunningCoordinator(w);
  const { id } = await w.record();
  for (const agent of coordinatorStartAgents(() => true)) {
    expect([agent, (await w.window(`/api/inbox/coordinators/${id}/settings`, { settings: { starts_with: agent } })).status]).toEqual([agent, 200]);
    expect((await w.record()).settings?.starts_with).toBe(agent);
  }
  expect((await w.window(`/api/inbox/coordinators/${id}/settings`, { settings: { starts_with: "nobody" } })).status).toBe(422);
});
