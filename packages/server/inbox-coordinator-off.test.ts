/**
 * The `coordinator` experimental switch on a running Inbox (docs/agent-guides/inbox-coordinator.md). Off (the
 * default) it adds nothing: its three routes answer the plain 404 a route that does not exist answers, and no file is
 * written. On, a window makes a coordinator of a thread the person started with a launched agent, and every window's
 * stream hears `event: coordinators`; an agent's bare call is refused. What regresses if this fails: a hidden switch
 * that leaks routes or a file while off, or one that is not wired into the Inbox at all. Every test runs under its own
 * temp data dir; nothing is launched (the launched root is written to the store as a Send writes it).
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];
const envBefore = { data: process.env.PLANNOTATOR_DATA_DIR, experimental: process.env.PLANNOTATOR_EXPERIMENTAL };

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (envBefore.data === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = envBefore.data;
  if (envBefore.experimental === undefined) delete process.env.PLANNOTATOR_EXPERIMENTAL;
  else process.env.PLANNOTATOR_EXPERIMENTAL = envBefore.experimental;
});

/** The names of the frames a window's stream carries, read as they come. */
function frameNames(response: Response) {
  const names: string[] = [];
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const done = (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const event = /^event: (.+)$/m.exec(buffer.slice(0, cut))?.[1];
        buffer = buffer.slice(cut + 2);
        if (event) names.push(event);
      }
    }
  })();
  return { names, stop: async () => (await reader.cancel().catch(() => {}), await done) };
}

async function until(ready: () => boolean): Promise<void> {
  const end = Date.now() + 5_000;
  while (!ready()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

test("coordinator off adds nothing; on, a window makes one and its stream hears it; an agent's call is refused", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-coordinator-off-")));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  delete process.env.PLANNOTATOR_EXPERIMENTAL;
  const folder = join(root, "ledger");
  mkdirSync(folder, { recursive: true });
  const server = await startInboxServer({ dataDir, binaryPath: null });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const file = join(dataDir, "inbox", "coordinators.json");

  const project = server.store.ensureProject({ name: "ledger", root: folder });
  const chat = server.store.startPersonThread({
    project_id: project.id,
    body: "Keep the release moving.",
    to: { host: "claude-code", session: "launch:lch_test" },
    idempotency_key: "coordinator-off-1",
    launch: { id: "lch_test", agent: "claude-code", session_ref: null, folder, scratch: false, started_at: new Date().toISOString() },
  }).message;

  const window = { Origin: base, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" };
  const make = (headers: Record<string, string>, body: Record<string, unknown>) => fetch(`${base}/api/inbox/coordinators`, { method: "POST", headers, body: JSON.stringify(body) });
  const end = `${base}/api/inbox/coordinators/coo_01KBZ0000000000000000000AB/end`;

  // Off: the plain 404, from the window too, and nothing written.
  expect((await fetch(`${base}/api/inbox/coordinators`, { headers: window })).status).toBe(404);
  expect((await make(window, { thread_id: chat.thread_id, serverSession: server.serverSession })).status).toBe(404);
  expect((await fetch(end, { method: "POST", headers: window, body: JSON.stringify({ serverSession: server.serverSession }) })).status).toBe(404);
  // The window's other writes are not there either.
  for (const action of ["instructions", "settings", "flags", "clear"]) {
    const res = await fetch(end.replace(/end$/, action), { method: "POST", headers: window, body: JSON.stringify({ serverSession: server.serverSession, instructions: "x", summary: "x", lines: ["x"] }) });
    expect(res.status).toBe(404);
  }
  // Nor the coordinator's commands (`plannotator inbox coordinator`): the plain 404, the chat's own session too.
  const agentCall = (session: string, body: Record<string, unknown>) =>
    fetch(`${base}/api/inbox/coordinator`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ by: { host: "claude-code", session }, ...body }) });
  const offAnswer = await agentCall("launch:lch_test", { verb: "summary", text: "x" });
  expect([offAnswer.status, await offAnswer.json()]).toEqual([404, { error: "Not found", code: "not_found" }]);
  // Its pass, stop and restart the same.
  for (const body of [{ verb: "pass", pass: "start" }, { verb: "stop", thread: chat.thread_id }, { verb: "restart", thread: chat.thread_id }]) {
    const res = await agentCall("launch:lch_test", body);
    expect([res.status, await res.json()]).toEqual([404, { error: "Not found", code: "not_found" }]);
  }
  expect(existsSync(file)).toBe(false);
  // The settings answer says it is off, for its row in Settings → Capabilities → Experimental; a save of another
  // switch answers the same.
  const settings = async () => ((await (await fetch(`${base}/api/inbox/settings`)).json()) as { experimental: Record<string, unknown> }).experimental;
  expect((await settings()).coordinator).toEqual({ on: false, env: null });
  const saved = await fetch(`${base}/api/inbox/settings`, { method: "POST", headers: window, body: JSON.stringify({ serverSession: server.serverSession, experimental: { grid: true } }) });
  expect(saved.status).toBe(200);
  expect(((await saved.json()) as { experimental: Record<string, unknown> }).experimental.coordinator).toEqual({ on: false, env: null });
  // The row turns it on and off with no restart: its routes answer at once, and the plain 404 comes back.
  const turn = (on: boolean) => fetch(`${base}/api/inbox/settings`, { method: "POST", headers: window, body: JSON.stringify({ serverSession: server.serverSession, experimental: { coordinator: on } }) });
  const turnedOn = await turn(true);
  expect(turnedOn.status).toBe(200);
  expect(((await turnedOn.json()) as { experimental: Record<string, unknown> }).experimental.coordinator).toEqual({ on: true, env: null });
  expect((await fetch(`${base}/api/inbox/coordinators`, { headers: window })).status).toBe(200);
  const turnedOff = await turn(false);
  expect(((await turnedOff.json()) as { experimental: Record<string, unknown> }).experimental.coordinator).toEqual({ on: false, env: null });
  expect((await fetch(`${base}/api/inbox/coordinators`, { headers: window })).status).toBe(404);
  expect(existsSync(file)).toBe(false);

  process.env.PLANNOTATOR_EXPERIMENTAL = "coordinator";
  expect((await settings()).coordinator).toEqual({ on: true, env: true });
  // The environment variable decides over the row: a save is refused.
  const pinned = await turn(false);
  expect([pinned.status, ((await pinned.json()) as { code: string }).code]).toEqual([409, "experimental_env_decides"]);
  expect((await settings()).coordinator).toEqual({ on: true, env: true });
  const stream = frameNames(await fetch(`${base}/api/inbox/events?window=w-coordinator-1`, { headers: { "Sec-Fetch-Site": "same-origin" } }));
  try {
    await until(() => stream.names.includes("hello"));
    // An agent's bare call: refused, nothing written.
    expect((await make({ "Content-Type": "application/json" }, { thread_id: chat.thread_id })).status).toBe(403);
    expect(existsSync(file)).toBe(false);
    const listed = (await (await fetch(`${base}/api/inbox/coordinators`, { headers: window })).json()) as { coordinators: unknown[] };
    expect(listed.coordinators).toEqual([]);

    const made = await make(window, { thread_id: chat.thread_id, serverSession: server.serverSession });
    expect(made.status).toBe(200);
    expect(((await made.json()) as { coordinator: { thread_id: string } }).coordinator.thread_id).toBe(chat.thread_id);
    expect(existsSync(file)).toBe(true);
    await until(() => stream.names.includes("coordinators"));
    // On, the person's instructions save through the window and are refused to an agent's bare call.
    const id = ((await (await fetch(`${base}/api/inbox/coordinators`, { headers: window })).json()) as { coordinators: { id: string }[] }).coordinators[0]!.id;
    const instructions = `${base}/api/inbox/coordinators/${id}/instructions`;
    expect((await fetch(instructions, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ instructions: "Mine" }) })).status).toBe(403);
    const saved = await fetch(instructions, { method: "POST", headers: window, body: JSON.stringify({ serverSession: server.serverSession, instructions: "Propose first." }) });
    expect(((await saved.json()) as { coordinator: { instructions: { text: string } } }).coordinator.instructions.text).toBe("Propose first.");
    // On, the coordinator's commands answer the session that owns the chat (here the session it is addressed to), and
    // no other; its summary lands in the record.
    expect((await agentCall("ses_someone_else", { verb: "list" })).status).toBe(403);
    const listed2 = await agentCall("launch:lch_test", { verb: "list" });
    expect([listed2.status, ((await listed2.json()) as { json: { open: number } }).json.open]).toEqual([200, 0]);
    expect((await agentCall("launch:lch_test", { verb: "summary", text: "Nothing open yet." })).status).toBe(200);
    const after = (await (await fetch(`${base}/api/inbox/coordinators`, { headers: window })).json()) as { coordinators: { summary?: { text: string } }[] };
    expect(after.coordinators[0]!.summary?.text).toBe("Nothing open yet.");
    // Its pass lands in the record the window reads; stop reaches the launch engine's side (wired: not "not taken")
    // and is refused for a thread it does not hold.
    expect((await agentCall("launch:lch_test", { verb: "pass", pass: "start" })).status).toBe(200);
    expect((await agentCall("launch:lch_test", { verb: "pass", pass: "done" })).status).toBe(200);
    const passed = (await (await fetch(`${base}/api/inbox/coordinators`, { headers: window })).json()) as { coordinators: { pass?: { threads: number; ended_at: string | null } }[] };
    expect(passed.coordinators[0]!.pass).toMatchObject({ threads: 0, ended_at: expect.any(String) });
    const stopped = await agentCall("launch:lch_test", { verb: "stop", thread: "msg_ledger" });
    expect([stopped.status, ((await stopped.json()) as { code?: string }).code]).toEqual([409, "thread_not_managed"]);
    // A tag in the coordinator's chat names the agent to use and goes to no one: the reply keeps none (so no tagged
    // session is woken or added), while the same tag in an ordinary thread is resolved as a tag is (here refused: the
    // session is not live), and nothing of the coordinator's applies there.
    const reply = (messageId: string, key: string) =>
      fetch(`${base}/api/inbox/messages/${messageId}/reply`, { method: "POST", headers: window, body: JSON.stringify({ serverSession: server.serverSession, words: "@Codex for the ledger rounding bug.", idempotency_key: key, tags: [{ host: "codex", session: "ses_codex_gone" }] }) });
    const inChat = await reply(chat.id, "coordinator-tag-1");
    expect(inChat.status).toBe(200);
    const kept = server.store.thread(chat.thread_id)!.messages.at(-1)!;
    expect([kept.body, kept.tags ?? null]).toEqual(["@Codex for the ledger rounding bug.", null]);
    const plain = server.store.startPersonThread({ project_id: project.id, body: "An ordinary thread.", to: { host: "claude-code", session: "launch:lch_other" }, idempotency_key: "coordinator-off-2" }).message;
    const ordinary = await reply(plain.id, "coordinator-tag-2");
    expect([ordinary.status, ((await ordinary.json()) as { code?: string }).code]).toEqual([409, "session_not_live"]);
  } finally {
    await stream.stop();
  }
});

test("the person's Rename coordinator… (its chat's rename) names it at once: every window hears it, over a name it was made with too", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-coordinator-rename-")));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  process.env.PLANNOTATOR_EXPERIMENTAL = "coordinator";
  const folder = join(root, "ledger");
  mkdirSync(folder, { recursive: true });
  const server = await startInboxServer({ dataDir, binaryPath: null });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const project = server.store.ensureProject({ name: "ledger", root: folder });
  const chat = server.store.startPersonThread({
    project_id: project.id,
    body: "Keep the release moving.",
    to: { host: "claude-code", session: "launch:lch_rename" },
    idempotency_key: "coordinator-rename-1",
    launch: { id: "lch_rename", agent: "claude-code", session_ref: null, folder, scratch: false, started_at: new Date().toISOString() },
  }).message;
  const window = { Origin: base, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" };
  const made = await fetch(`${base}/api/inbox/coordinators`, { method: "POST", headers: window, body: JSON.stringify({ thread_id: chat.thread_id, name: "Ops desk", serverSession: server.serverSession }) });
  expect(made.status).toBe(200);
  const named = async () => ((await (await fetch(`${base}/api/inbox/coordinators`, { headers: window })).json()) as { coordinators: { name: string | null }[] }).coordinators[0]!.name;
  expect(await named()).toBe("Ops desk");
  const stream = frameNames(await fetch(`${base}/api/inbox/events?window=w-coordinator-rename`, { headers: { "Sec-Fetch-Site": "same-origin" } }));
  try {
    await until(() => stream.names.includes("hello"));
    const heard = stream.names.length;
    const renamed = await fetch(`${base}/api/inbox/threads/${chat.thread_id}/name`, { method: "POST", headers: window, body: JSON.stringify({ name: "Release desk", serverSession: server.serverSession }) });
    expect(renamed.status).toBe(200);
    await until(() => stream.names.slice(heard).includes("coordinators"));
    expect(await named()).toBe("Release desk");
  } finally {
    await stream.stop();
  }
});

async function namedCoordinator() {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-coordinator-name-")));
  roots.push(dataDir);
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  process.env.PLANNOTATOR_EXPERIMENTAL = "coordinator";
  const server = await startInboxServer({ dataDir, binaryPath: null });
  servers.push(server);
  const origin = `http://127.0.0.1:${server.port}`;
  const base = origin + "/api/inbox";
  const headers = { Origin: origin, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" };
  const post = async (path: string, fields: Record<string, unknown>) => {
    const response = await fetch(base + path, { method: "POST", headers, body: JSON.stringify(path === "/coordinator" ? fields : { ...fields, serverSession: server.serverSession }) });
    expect(response.status, await response.text()).toBe(200);
  };
  const store = server.store;
  const project = store.ensureProject({ name: "ledger", root: dataDir });
  const start = (session: string, thread_name: string) =>
    store.startPersonThread({ project_id: project.id, body: "Check the release.", to: { host: "claude-code", session }, idempotency_key: session, thread_name }).message.thread_id;
  const chat = start("ses_desk", "Release");
  await post("/coordinators", { thread_id: chat, name: "Ops desk" });
  const name = async () => ((await (await fetch(base + "/coordinators", { headers })).json()) as { coordinators: { name: string | null }[] }).coordinators[0]!.name;
  expect(await name()).toBe("Ops desk");
  return { store, start, chat, name, post };
}

test("changing only a chat's subject preserves the coordinator's explicit name", async () => {
  const { store, chat, name } = await namedCoordinator();
  expect(store.renameThreadByAgent(chat, { subject: "New release date" }).changed).toBe(true);
  expect(await name()).toBe("Ops desk");
});

test("a person can rename a coordinator to its chat's existing thread name", async () => {
  const { chat, name, post } = await namedCoordinator();
  await post(`/threads/${chat}/name`, { name: "Release" });
  expect(await name()).toBe("Release");
});

test("a worker sees the coordinator's new name on a note sent after the person's rename", async () => {
  const { store, start, chat, name, post } = await namedCoordinator();
  await post(`/threads/${chat}/name`, { name: "Release desk" });
  expect(await name()).toBe("Release desk");
  const thread = start("ses_worker", "Changelog");
  const by = { host: "claude-code", session: "ses_desk" };
  await post("/coordinator", { by, verb: "adopt", thread });
  await post("/coordinator", { by, verb: "tell", thread, text: "Check the date." });
  expect(store.thread(thread)!.messages.at(-1)!.coordinator_note).toMatchObject({ kind: "tell", name: "Release desk" });
});

test("the person's name for a coordinator stays when an agent renames its chat", async () => {
  const { store, chat, name, post } = await namedCoordinator();
  await post(`/threads/${chat}/name`, { name: "Release desk" });
  expect(store.renameThreadByAgent(chat, { name: "Agent desk" }).changed).toBe(true);
  expect(await name()).toBe("Release desk");
});

test("naming a coordinator by its chat copies no coordinator's record on a thread's write: each holds its whole history", async () => {
  const { store, start, chat } = await namedCoordinator();
  const plain = start("ses_plain", "Notes");
  const real = globalThis.structuredClone;
  let copied = 0;
  globalThis.structuredClone = ((value: unknown, options?: StructuredSerializeOptions) => {
    if (value && typeof value === "object" && "managed" in value) copied += 1;
    return real(value, options);
  }) as typeof structuredClone;
  try {
    store.renameThread(plain, "Release notes");
    store.renameThreadByAgent(chat, { subject: "New release date" });
  } finally {
    globalThis.structuredClone = real;
  }
  // At most the watch's own look at which coordinators are live, one for each of the two writes.
  expect(copied).toBeLessThanOrEqual(2);
});
