import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { createFakeAgents, type FakeAgents } from "../../tests/helpers/fake-agents";
import { startInboxServer, type InboxServer } from "./inbox";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createReloadHold, INBOX_RELOAD_HOLD_MS, reloadsOnlyWhenWritten, type ReloadQuietDeps } from "./inbox-reload-hold";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

// After an update the person does not want every agent running /reload-plugins.
// The regressions this catches: an agent a coordinator looks after, or a
// finished one, reloading with nothing to do; a written-to agent answering on
// the old version; words stuck behind a reload that never runs; and the
// person's own sessions no longer reloading.

const AT = "2026-01-01T00:00:00.000Z";
const coordinator = (id: string, chat: string, held: { thread_id: string; done_at?: string; released_at?: string }[], ended = false) =>
  ({ id, thread_id: chat, ended_at: ended ? AT : null, managed: held.map((h) => ({ how: "started", from_message_id: null, added_at: AT, ...h })) }) as unknown as InboxCoordinator;

function quiet(input: { coordinators?: InboxCoordinator[]; on?: boolean; owners: Record<string, string>; archived?: string[]; notes?: Record<string, { kind: string; coordinator: string }> }) {
  const deps: ReloadQuietDeps = {
    on: () => input.on ?? true,
    coordinators: () => input.coordinators ?? [],
    owner: (thread) => input.owners[thread] ?? null,
    wrote: (session) => Object.entries(input.owners).filter(([, owner]) => owner === session).map(([thread_id]) => ({ thread_id, archived: input.archived?.includes(thread_id) === true })),
    messages: (thread) => (input.notes?.[thread] ? [{ coordinator_note: input.notes[thread] as never }] : [{}]),
  };
  return (session: string, ...earlier: string[]) => reloadsOnlyWhenWritten([session, ...earlier], deps);
}

describe("which agents reload only when written to", () => {
  test("one a coordinator looks after, finished or not; never the coordinator itself, one it released, or with coordinators off", () => {
    const coordinators = [coordinator("coo", "chat", [{ thread_id: "t1" }, { thread_id: "t2", done_at: AT }, { thread_id: "t3", released_at: AT }])];
    const owners = { chat: "boss", t1: "worker", t2: "finished", t3: "released" };
    const ask = quiet({ coordinators, owners });
    expect([ask("worker"), ask("finished"), ask("boss"), ask("released")]).toEqual([true, true, false, false]);
    // A conversation that went on under a new session id is the same agent.
    expect(ask("worker-resumed", "worker")).toBe(true);
    expect(quiet({ coordinators, owners, on: false })("worker")).toBe(false);
  });

  test("one whose threads are all archived; an open thread, or none at all, keeps the automatic reload", () => {
    const ask = quiet({ owners: { a: "done", b: "busy", c: "busy" }, archived: ["a", "b"] });
    expect([ask("done"), ask("busy"), ask("fresh")]).toEqual([true, false, false]);
  });

  test("one handed work by a coordinator on a linked computer", () => {
    const owners = { there: "worker", here: "mine" };
    const notes = { there: { kind: "start", coordinator: "coo_elsewhere" }, here: { kind: "watch", coordinator: "coo_elsewhere" } };
    const ask = quiet({ owners, notes });
    expect([ask("worker"), ask("mine")]).toEqual([true, false]);
  });
});

describe("holding words for the reload", () => {
  const input = { version: "2", busy: false, onlyWhenWritten: () => true };

  test("words go after the hold when the reload never runs, and are not held again for that version", () => {
    let at = 0;
    const hold = createReloadHold(() => at);
    expect(hold.next("s", { ...input, waiting: true })).toEqual({ offer: true, holdMs: INBOX_RELOAD_HOLD_MS, first: true });
    at = 1_000;
    expect(hold.next("s", { ...input, waiting: true })).toEqual({ offer: true, holdMs: INBOX_RELOAD_HOLD_MS - 1_000, first: false });
    at = INBOX_RELOAD_HOLD_MS;
    expect(hold.next("s", { ...input, waiting: true })).toEqual({ offer: false, holdMs: null, first: false });
    expect(hold.next("s", { ...input, waiting: true }).holdMs).toBeNull();
    expect(hold.next("s", { ...input, waiting: false }).offer).toBe(false);
    expect(hold.next("s", { ...input, version: "3", waiting: true }).holdMs).toBe(INBOX_RELOAD_HOLD_MS);
  });

  test("a busy agent gets its words at once", () => {
    const hold = createReloadHold(() => 0);
    expect(hold.next("s", { ...input, busy: true, waiting: true })).toEqual({ offer: false, holdMs: null, first: false });
  });

  test("words that reopen a finished thread are still held: it was quiet before them", () => {
    let finished = true;
    const hold = createReloadHold(() => 0);
    const onlyWhenWritten = () => finished;
    expect(hold.next("s", { ...input, onlyWhenWritten, waiting: false }).offer).toBe(false);
    finished = false;
    expect(hold.next("s", { ...input, onlyWhenWritten, waiting: true }).holdMs).toBe(INBOX_RELOAD_HOLD_MS);
  });
});

describe("through the Inbox's own poll", () => {
  let fake: FakeAgents;
  let server: InboxServer;
  let cache: string;
  const saved = { data: process.env.PLANNOTATOR_DATA_DIR, experimental: process.env.PLANNOTATOR_EXPERIMENTAL };

  beforeEach(async () => {
    fake = createFakeAgents("plannotator-reload-hold-");
    const dataDir = join(fake.root, "data");
    const claude = join(fake.home, ".claude");
    cache = join(claude, "plugins", "cache", "plannotator", "plannotator");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(join(cache, "999.0.0"), { recursive: true });
    writeFileSync(join(claude, "settings.json"), JSON.stringify({ enabledPlugins: { "plannotator@plannotator": true } }));
    writeFileSync(
      join(claude, "plugins", "installed_plugins.json"),
      JSON.stringify({ version: 2, plugins: { "plannotator@plannotator": [{ scope: "user", version: "999.0.0", installPath: join(cache, "999.0.0"), lastUpdated: AT }] } }),
    );
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    process.env.PLANNOTATOR_EXPERIMENTAL = "coordinator";
    server = await startInboxServer({ dataDir, binaryPath: null, phones: false, agentEnvironment: createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: fake.env }) });
  });
  afterEach(() => {
    server.stop();
    for (const [key, value] of [["PLANNOTATOR_DATA_DIR", saved.data], ["PLANNOTATOR_EXPERIMENTAL", saved.experimental]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fake.remove();
  });

  async function poll(session: string, version = "1.0.0") {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/inbox/bridge/poll`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
      body: JSON.stringify({ session, host: "claude-code", waitMs: 0, auto_reload: true, plugin: { version, root: join(cache, version), loaded_at: Date.now() } }),
    });
    const body = (await res.json()) as { commands: { id: string }[]; reload?: { installed: string } };
    return { words: body.commands.length, reload: body.reload?.installed ?? null };
  }

  async function thread(session: string, key: string) {
    const project = server.store.ensureProject({ name: "ledger", root: fake.root });
    const root = server.store.startPersonThread({ project_id: project.id, body: "Fix the ledger.", to: { host: "claude-code", session }, idempotency_key: key }).message;
    await fetch(`http://127.0.0.1:${server.port}/api/inbox/bridge/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
      body: JSON.stringify({ session, host: "claude-code", type: "delivered", id: root.id }),
    });
    server.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session, name: "Claude Code" }, body: "Done.", reply_to: root.id });
    return { project, id: root.id };
  }

  test("a finished agent is left alone, then reloads before it takes what the person writes", async () => {
    await poll("ses-done");
    const done = await thread("ses-done", "a");
    server.store.resolveThread(done.id, true);
    expect(await poll("ses-done")).toEqual({ words: 0, reload: null });
    server.store.startPersonThread({ project_id: done.project.id, body: "One more thing.", to: { host: "claude-code", session: "ses-done" }, idempotency_key: "b" });
    expect(await poll("ses-done")).toEqual({ words: 0, reload: "999.0.0" });
    expect(await poll("ses-done", "999.0.0")).toEqual({ words: 1, reload: null });
  });

  test("a coordinator's agent is left alone; the person's own session and the coordinator are not", async () => {
    await poll("ses-boss");
    await poll("ses-worker");
    await poll("ses-mine");
    const chat = await thread("ses-boss", "chat");
    const work = await thread("ses-worker", "work");
    await thread("ses-mine", "mine");
    const window = await fetch(`http://127.0.0.1:${server.port}/api/inbox/coordinators`, {
      method: "POST",
      headers: { Origin: `http://127.0.0.1:${server.port}`, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: server.serverSession, thread_id: chat.id, name: "Release" }),
    });
    expect(window.status).toBe(200);
    const adopt = await fetch(`http://127.0.0.1:${server.port}/api/inbox/coordinator`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ by: { host: "claude-code", session: "ses-boss" }, verb: "adopt", thread: work.id }),
    });
    expect(adopt.status).toBe(200);
    expect((await poll("ses-worker")).reload).toBeNull();
    expect((await poll("ses-mine")).reload).toBe("999.0.0");
    expect((await poll("ses-boss")).reload).toBe("999.0.0");
  });
});
