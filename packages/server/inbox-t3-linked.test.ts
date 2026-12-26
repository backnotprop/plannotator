/**
 * T3 Code threads across two real Inboxes linked both ways, each with its own scratch T3 (tests/helpers/fake-t3.ts).
 *
 * What regresses: a T3 thread on the linked computer missing from the sidebar or not to be picked there; a reply that
 * goes into it twice when its ended Codex is ticked too, or when both are tagged from a thread on the other computer; a
 * settled one that stays in the sidebar; the agent, model, effort or context T3 names missing on either computer, or still
 * the agent the thread was started on once T3 changed to another.
 *
 * Starts Inboxes: CI runs it.
 */
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { type FakeT3Home, makeFakeT3Home } from "../../tests/helpers/fake-t3";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer, type InboxServer } from "./inbox";
import { createAgentEnvironmentFor } from "./inbox-agents";
realProcessTimeout();

type Json = Record<string, any>;
interface Machine {
  name: string;
  start: () => Promise<InboxServer>;
  server: InboxServer;
  id: string;
  t3: FakeT3Home;
  codex: string;
  thread: string;
  /** The Inbox thread whose agent runs in T3, and one of an ordinary agent. */
  root: string;
  other: string;
}
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });
const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
const getJson = async (m: Machine, path: string): Promise<Json> => (await (await fetch(`${at(m)}${path}`, { headers: { "Sec-Fetch-Site": "same-origin" } })).json()) as Json;
const post = (m: Machine, path: string, body: object) => fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${m.server.token}` }, body: JSON.stringify(body) });
const fromWindow = (m: Machine, path: string, body: object) =>
  fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(m), "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ serverSession: m.server.serverSession, ...body }) });

/** T3's newest turn there: after every message this Inbox heard. */
const ACTIVE_AT = new Date(Date.now() + 3_600_000).toISOString();
const ON_CLAUDE = { providerInstanceId: "claudeAgent", modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5", options: [{ id: "effort", value: "high" }] } };
const ON_CODEX = { providerInstanceId: "codex", modelSelection: { instanceId: "codex", model: "gpt-5.5", options: [{ id: "reasoningEffort", value: "medium" }] } };
const nowOn = (m: Machine, payload: object) => {
  const db = new Database(join(m.t3.dir, "userdata", "statev2.sqlite"));
  db.query("UPDATE orchestration_v2_projection_threads SET payload_json = ? WHERE thread_id = ?").run(JSON.stringify({ id: m.thread, ...payload }), m.thread);
  db.close();
};

const undo: (() => unknown)[] = [];
let studio: Machine;
let laptop: Machine;
const pairs = () => [[studio, laptop], [laptop, studio]] as const;
/** `m`'s T3 thread in the sidebar of `here`'s window. */
const listed = async (here: Machine, m: Machine): Promise<Json | undefined> =>
  ((await getJson(here, "/api/inbox/threads?machines=1")).agents as Json[]).flatMap((group) => group.agents as Json[]).find((a) => a.session === m.thread && a.state !== "ended");
const turnsWith = (m: Machine, words: string) => m.t3.turns().filter(([thread, text]) => thread === m.thread && text.includes(words)).length;

beforeAll(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-t3-linked-")));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  for (const [key, value] of [["PLANNOTATOR_TEST_SANDBOX", "1"], ["PLANNOTATOR_DATA_DIR", root]] as const) {
    const before = process.env[key];
    process.env[key] = value;
    undo.push(() => (before === undefined ? delete process.env[key] : (process.env[key] = before)));
  }
  const machines: Machine[] = [];
  for (const [n, name] of ["Studio", "Laptop"].entries()) {
    const home = join(root, name, "home");
    const folder = join(root, name, "harbor");
    const dataDir = join(root, name, "data");
    const codex = `019a7c00-0000-7000-8000-0000000000a${n}`;
    const thread = `thread:project:5b1d2c3e-0f1a-4b2c-8d3e-4f5a6b7c8d9e:7c6d5e4f-3a2b-4c1d-9e0f-1a2b3c4d5e6${n}`;
    const rollouts = join(home, ".codex", "sessions", "2026", "12", "25");
    for (const dir of [folder, rollouts]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(rollouts, `rollout-2026-12-25T10-00-00-${codex}.jsonl`), `${JSON.stringify({ type: "session_meta", payload: { id: codex, source: "vscode", originator: "T3 Code", cwd: folder } })}\n`);
    const t3 = makeFakeT3Home(home, { [codex]: thread }, { t3Threads: [thread] });
    // A Codex is offered only where a Codex CLI is.
    const cli = join(t3.dir, "bin", "codex");
    writeFileSync(cli, '#!/bin/sh\necho "codex-cli 0.160.0"\n');
    chmodSync(cli, 0o755);
    const db = new Database(join(t3.dir, "userdata", "statev2.sqlite"));
    db.run("CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, active_provider_thread_id TEXT, archived_at TEXT, deleted_at TEXT, payload_json TEXT NOT NULL)");
    db.query("INSERT INTO orchestration_v2_projection_threads VALUES (?, 'p-claude', NULL, NULL, ?)").run(thread, JSON.stringify({ ...ON_CLAUDE, id: thread, settledAt: null, settledOverride: null }));
    db.query("INSERT INTO orchestration_v2_projection_provider_threads SELECT 'p-claude', NULL, NULL, 'claudeAgent', 'claudeAgent', 'claudeAgent', NULL, 'idle', 2, 2, '', ?").run(JSON.stringify({ driver: "claudeAgent", providerInstanceId: "claudeAgent" }));
    // Its turn is over there, whether or not its agent answered in the Inbox.
    db.query("INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, status) VALUES ('run-1', ?, 1, 'completed')").run(thread);
    db.run("CREATE TABLE orchestration_v2_projection_provider_turns (provider_turn_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, provider_thread_id TEXT NOT NULL, node_id TEXT NOT NULL, run_attempt_id TEXT, ordinal INTEGER NOT NULL, status TEXT NOT NULL, started_at TEXT, completed_at TEXT, payload_json TEXT NOT NULL)");
    for (const [ordinal, usedTokens] of [[1, 20_000], [2, 84_000]] as const) {
      db.query("INSERT INTO orchestration_v2_projection_provider_turns VALUES (?, ?, 'p-claude', 'n', NULL, ?, 'completed', ?, ?, ?)").run(`turn-${ordinal}`, thread, ordinal, ACTIVE_AT, ACTIVE_AT, JSON.stringify({ tokenUsage: { usedTokens, maxTokens: 200_000, updatedAt: ACTIVE_AT } }));
    }
    db.close();

    // Started from the Inbox in T3 with Codex, which answered under its own session id; T3 then changed to Claude.
    const seed = InboxStore.open(dataDir);
    const project = seed.ensureProject({ name: "harbor", root: folder });
    const launch = `lch_01J0000000000000000000000${n}`;
    const asked = seed.startPersonThread({ project_id: project.id, body: "Fix the totals.", to: { host: "t3", session: `launch:${launch}` }, idempotency_key: `l-${n}`, launch: { id: launch, agent: "codex", folder, scratch: false, started_at: new Date(Date.now() - 600_000).toISOString(), t3: {} } }).message;
    seed.settleLaunch(asked.id, { to: { host: "t3", session: thread }, session_ref: thread, delivered: true, inner: { provider: "codex", model: "gpt-5.5", agent: "Codex" } });
    seed.sendMessage({ project_id: project.id, reply_to: asked.id, author: { kind: "agent", host: "codex", session: codex, name: "Codex" }, body: "Fixed.", wakes: true });
    const other = seed.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `ses-desk-${n}`, name: "Claude Code" }, subject: "Desk", body: "Who can check this?", wakes: true }).message;

    const start = () => startInboxServer({
      dataDir, binaryPath: null, phones: false, windowGraceMs: 200, tailscale,
      agentEnvironment: createAgentEnvironmentFor({ homeDir: home, env: { PATH: `${join(t3.dir, "bin")}:/usr/bin:/bin`, HOME: home, CODEX_HOME: join(home, ".codex"), T3CODE_HOME: t3.dir, PLANNOTATOR_TEST_SANDBOX: "1" } }),
    });
    const m: Machine = { name, start, server: await start(), id: "", t3, codex, thread, root: asked.thread_id, other: other.thread_id };
    undo.push(() => m.server.stop());
    m.id = (await getJson(m, "/api/inbox/health")).inbox_id as string;
    machines.push(m);
  }
  [studio, laptop] = machines as [Machine, Machine];
  const offered = (await (await post(laptop, "/api/inbox/machines/offer", {})).json()) as Json;
  expect((await post(studio, "/api/inbox/machines/link", { link: offered.link, address: at(laptop), back: at(studio) })).status).toBe(201);
  for (const [here, there] of pairs()) {
    await waitFor(`${here.name} has read ${there.name}'s list`, async () => ((await getJson(here, "/api/inbox/machines")).machines as Json[]).find((x) => x.id === there.id)?.state === "online");
  }
}, 120_000);

afterAll(async () => {
  for (const one of undo.splice(0).reverse()) await one();
});

test("its T3 thread is in the sidebar and can be picked; a reply there with its ended Codex ticked too goes in once", async () => {
  for (const [here, there] of pairs()) {
    await waitFor(`${there.name}'s T3 thread listed on both`, async () => !!(await listed(there, there)) && !!(await listed(here, there)));
    const rows = (await getJson(here, `/api/inbox/m/${there.id}/threads/${there.root}/taggable`)).sessions as Json[];
    expect(rows.find((row) => row.session === there.thread)).toMatchObject({ host: "t3", taggable: true });

    const words = `Go on, from ${here.name}.`;
    const newest = there.server.store.threadMessageIds(there.root).at(-1)!;
    const seen = (await getJson(here, `/api/inbox/m/${there.id}/threads/${there.root}`)).cursor as number;
    const sent = await fromWindow(here, `/api/inbox/m/${there.id}/messages/${newest}/reply`, { idempotency_key: `r-${here.name}`, seen_through_seq: seen, words, to: { host: "t3", session: there.thread }, tags: [{ host: "codex", session: there.codex }] });
    expect(sent.status, await sent.clone().text()).toBe(200);
    const reply = ((await sent.json()) as Json).reply.id as string;
    await waitFor("delivered to both", () => { const now = there.server.store.message(reply)!; return !!now.delivery && now.tags?.every((tag) => tag.delivery) === true; });
    await Bun.sleep(2_500);
    expect(turnsWith(there, words)).toBe(1);
  }
}, 90_000);

test("both tagged from a thread on the other computer: one turn", async () => {
  for (const [here, there] of pairs()) {
    const words = `Look at this, from ${here.name}'s desk.`;
    const root = here.server.store.threadMessageIds(here.other)[0]!;
    await waitFor("offered here", async () => ((await getJson(here, `/api/inbox/threads/${here.other}/taggable`)).sessions as Json[]).filter((row) => row.machine === there.id && [there.thread, there.codex].includes(row.session)).length === 2);
    const sent = await fromWindow(here, `/api/inbox/messages/${root}/reply`, { idempotency_key: `t-${here.name}`, words, tags: [{ host: "codex", session: there.codex, machine: there.id }, { host: "t3", session: there.thread, machine: there.id }] });
    expect(sent.status, await sent.clone().text()).toBe(200);
    const reply = ((await sent.json()) as Json).reply.id as string;
    await waitFor("both delivered, as this computer reads it", () => here.server.store.message(reply)!.tags!.every((tag) => tag.delivery));
    await Bun.sleep(2_500);
    expect(turnsWith(there, words)).toBe(1);
  }
}, 90_000);

test("a reply in the other computer's thread that T3 holds behind its running turn waits there on both, until its turn", async () => {
  for (const [here, there] of pairs()) {
    const root = here.server.store.message(here.other)!;
    const asked = here.server.store.sendMessage({ project_id: root.project_id, reply_to: root.id, author: { kind: "agent", host: "t3", session: there.thread, name: "Claude Code", machine: there.id }, body: "Shall I?", wakes: true }).message;
    there.t3.setState("busy");
    const words = `Yes, from ${here.name}.`;
    const seen = (await getJson(here, `/api/inbox/threads/${here.other}`)).cursor as number;
    const sent = await fromWindow(here, `/api/inbox/messages/${asked.id}/reply`, { idempotency_key: `q-${here.name}`, seen_through_seq: seen, words });
    expect(sent.status, await sent.clone().text()).toBe(200);
    const reply = ((await sent.json()) as Json).reply.id as string;
    const read = async (m: Machine) => ((await getJson(m, m === here ? `/api/inbox/threads/${here.other}` : `/api/inbox/m/${here.id}/threads/${here.other}`)).thread.messages as Json[]).find((one) => one.id === reply)!;
    for (const m of [here, there]) await waitFor(`${m.name} says it waits in T3`, async () => (await read(m)).t3_queued === true);
    expect((await read(here)).delivery ?? null).toBeNull();
    expect(() => here.server.store.takeBack(reply)).toThrow("already has");
    there.t3.startQueued();
    there.t3.setState("up");
    for (const m of [here, there]) await waitFor(`${m.name} says it is delivered`, async () => !!(await read(m)).delivery);
    expect((await read(here)).t3_queued ?? null).toBeNull();
    expect(turnsWith(there, words)).toBe(1);
  }
}, 90_000);

/** A thread on `here` in which `there`'s T3 agent asked, and the person's reply to it, held in T3. */
const heldIn = async (here: Machine, there: Machine, words: string): Promise<string> => {
  const root = here.server.store.message(here.other)!;
  const asked = here.server.store.sendMessage({ project_id: root.project_id, reply_to: root.id, author: { kind: "agent", host: "t3", session: there.thread, name: "Claude Code", machine: there.id }, body: "Shall I?", wakes: true }).message;
  there.t3.setState("busy");
  const seen = (await getJson(here, `/api/inbox/threads/${here.other}`)).cursor as number;
  const sent = await fromWindow(here, `/api/inbox/messages/${asked.id}/reply`, { idempotency_key: crypto.randomUUID(), seen_through_seq: seen, words });
  expect(sent.status, await sent.clone().text()).toBe(200);
  const reply = ((await sent.json()) as Json).reply.id as string;
  await waitFor("held in T3", () => here.server.store.message(reply)?.t3_queued === true);
  return reply;
};
const rowOf = async (m: Machine, here: Machine) =>
  ((await getJson(m, "/api/inbox/threads?machines=1")).sections as Json[]).flatMap((section) => section.threads as Json[]).find((row) => row.thread_id === here.other)?.delivery as Json | undefined;

test("taken back before the other computer could say T3 holds it: that computer keeps it and says when its turn ran", async () => {
  for (const [here, there] of pairs()) {
    const words = `Never mind, from ${here.name}.`;
    const reply = await heldIn(here, there, words);
    // As if the link was down when T3 took it.
    here.server.store.recordT3Wait(reply, null, there.thread);
    here.server.store.takeBack(reply);
    await Bun.sleep(2_500);
    there.t3.startQueued();
    for (const m of [here, there]) m.t3.setState("up");
    await waitFor("its delivery is told", () => !!here.server.store.message(reply)!.delivery);
    expect(turnsWith(there, words)).toBe(1);
  }
}, 90_000);

test("removed from T3's queue on the other computer: saved on the thread's computer, and can be taken back", async () => {
  for (const [here, there] of pairs()) {
    const words = `Later, from ${here.name}.`;
    const reply = await heldIn(here, there, words);
    there.t3.removeQueued();
    there.t3.setState("up");
    await waitFor("removal told", () => here.server.store.message(reply)?.t3_removed === true);
    for (const m of [here, there]) await waitFor(`saved, on ${m.name}`, async () => (await rowOf(m, here))?.state === "saved");
    const back = await fromWindow(here, `/api/inbox/messages/${reply}/take-back`, {});
    expect(back.status, await back.clone().text()).toBe(200);
    expect(turnsWith(there, words)).toBe(1);
  }
}, 90_000);

test("a reply that only tags the other computer's agent: held in T3 its tag says so and it stays sent; then delivered", async () => {
  for (const [here, there] of pairs()) {
    there.t3.setState("busy");
    const words = `And you, from ${here.name}?`;
    const root = here.server.store.threadMessageIds(here.other)[0]!;
    const sent = await fromWindow(here, `/api/inbox/messages/${root}/reply`, { idempotency_key: `h-${here.name}`, words, seen_through_seq: (await getJson(here, `/api/inbox/threads/${here.other}`)).cursor, tags: [{ host: "t3", session: there.thread, machine: there.id }] });
    expect(sent.status, await sent.clone().text()).toBe(200);
    const reply = ((await sent.json()) as Json).reply.id as string;
    const tag = () => here.server.store.message(reply)!.tags![0]!;
    await waitFor("its tag waits in T3", () => tag().t3_queued === true);
    expect(() => here.server.store.takeBack(reply)).toThrow("already has");
    there.t3.startQueued();
    for (const m of [here, there]) m.t3.setState("up");
    await waitFor("its tag is delivered", () => !!tag().delivery);
    expect(tag().t3_queued ?? null).toBeNull();
    expect(turnsWith(there, words)).toBe(1);
  }
}, 90_000);

test("each computer lists what T3 says it runs now, and follows a change to another agent", async () => {
  for (const [here, there] of pairs()) {
    for (const m of [there, here]) {
      expect(await listed(m, there), m.name).toMatchObject({ in_t3: { agent: "claude-code", name: "Claude Code" }, model: "claude-opus-5-5", effort: "high", context: 42, last_seen_at: ACTIVE_AT, project: { name: "harbor" }, launch: { inner: { agent: "Claude Code", model: "claude-opus-5-5" } } });
    }
    nowOn(there, ON_CODEX);
    for (const m of [there, here]) {
      const agent = await waitFor(`${m.name} says Codex`, async () => { const one = await listed(m, there); return one?.in_t3?.agent === "codex" ? one : null; });
      expect(agent).toMatchObject({ in_t3: { agent: "codex", name: "Codex" }, model: "gpt-5.5", effort: "medium" });
      // Codex has run no turn yet: Claude's context is not its own.
      expect(agent!.context).toBeUndefined();
    }
  }
}, 60_000);

test("settled in T3, it leaves the sidebar on both computers", async () => {
  for (const [here, there] of pairs()) {
    expect(await listed(here, there)).toBeTruthy();
    nowOn(there, { ...ON_CODEX, settledAt: new Date().toISOString(), settledOverride: "settled" });
    await waitFor("gone on both", async () => !(await listed(there, there)) && !(await listed(here, there)));
  }
}, 60_000);

test("T3 runs on both, closed on the agent's computer: this computer's T3 never takes the other's session, so its reply can be taken back", async () => {
  for (const [here, there] of pairs()) {
    const words = `Not yet, from ${here.name}.`;
    const root = here.server.store.message(here.other)!;
    const asked = here.server.store.sendMessage({ project_id: root.project_id, reply_to: root.id, author: { kind: "agent", host: "t3", session: there.thread, name: "Claude Code", machine: there.id }, body: "Shall I?", wakes: true }).message;
    there.t3.setState("down");
    const seen = (await getJson(here, `/api/inbox/threads/${here.other}`)).cursor as number;
    const sent = (await (await fromWindow(here, `/api/inbox/messages/${asked.id}/reply`, { idempotency_key: crypto.randomUUID(), seen_through_seq: seen, words })).json()) as Json;
    await waitFor("T3 is closed there", () => here.server.store.message(sent.reply.id)?.t3_wait === "closed");
    // Long enough for this computer's own T3 to have been tried, had it been.
    await Bun.sleep(4_000);
    expect(turnsWith(here, words)).toBe(0);
    const back = await fromWindow(here, `/api/inbox/messages/${sent.reply.id}/take-back`, {});
    expect(back.status, await back.clone().text()).toBe(200);
    there.t3.setState("up");
    await Bun.sleep(2_500);
    expect(turnsWith(there, words) + turnsWith(here, words)).toBe(0);
  }
}, 90_000);

// Last: it unlinks the two.
test("unlinked while T3 on the other computer holds a reply, or its tag: neither waits in T3 any more and it can be taken back; linked again, what T3 still holds is said again", async () => {
  const [here, there] = [studio, laptop];
  // The oldest T3 holds: the one it starts first.
  const ran = await heldIn(here, there, "Runs while unlinked.");
  const reply = await heldIn(here, there, "Before the unlink.");
  const kept = await heldIn(here, there, "Still held after.");
  const root = here.server.store.threadMessageIds(here.other)[0]!;
  const tagging = (await (await fromWindow(here, `/api/inbox/messages/${root}/reply`, { idempotency_key: "u-tag", words: "You too?", seen_through_seq: (await getJson(here, `/api/inbox/threads/${here.other}`)).cursor, tags: [{ host: "t3", session: there.thread, machine: there.id }] })).json()) as Json;
  const tag = () => here.server.store.message(tagging.reply.id)!.tags![0]!;
  await waitFor("its tag waits in T3", () => tag().t3_queued === true);

  expect((await fromWindow(here, `/api/inbox/machines/${there.id}/unlink`, {})).status).toBe(200);
  for (const id of [reply, kept]) expect(here.server.store.message(id)!.t3_queued ?? null).toBeNull();
  expect(tag().t3_queued ?? null).toBeNull();
  const back = await fromWindow(here, `/api/inbox/messages/${reply}/take-back`, {});
  expect(back.status, await back.clone().text()).toBe(200);

  const line = async () => ((await getJson(here, `/api/inbox/threads/${here.other}/sessions?asker=${encodeURIComponent(there.thread)}`)).asker);
  expect(await line()).toMatchObject({ live: true, connection: null });
  await here.server.stop();
  here.server = await here.start();
  expect(await line()).toMatchObject({ live: true, connection: null });
  there.t3.startQueued();
  await Bun.sleep(4_000);
  expect(here.server.store.message(ran)!.delivery ?? null).toBeNull();

  const offered = (await (await post(there, "/api/inbox/machines/offer", {})).json()) as Json;
  expect((await post(here, "/api/inbox/machines/link", { link: offered.link, address: at(there), back: at(here) })).status).toBe(201);
  await waitFor("held in T3, said again", () => here.server.store.message(kept)!.t3_queued === true);
  expect(here.server.store.message(reply)!.t3_queued ?? null).toBeNull();
  await waitFor("delivered, said on linking again", () => !!here.server.store.message(ran)!.delivery);
}, 90_000);
