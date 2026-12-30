/**
 * A coordinator's `show`, `agent`, `agents` and `close` on two real Inboxes linked both ways
 * (docs/agent-guides/inbox-coordinator.md), every proof made both ways: Studio's coordinator holds a thread whose agent
 * runs on Laptop, and Laptop's one whose agent runs on Studio. Processes and terminals are stand-ins on both.
 *
 * What regresses: an agent on the other computer reads as not known, or with no word of where it runs; a close that
 * ends a process on this computer, or skips the other one's own checks; a refusal there that does not reach the
 * coordinator in its words; a close of a thread that is not finished, or of one with the person's unsent reply.
 *
 * Starts Inboxes: CI runs it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_PLACE_POLL_FIELD } from "@plannotator/shared/inbox/connection";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "./inbox";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });

interface Machine {
  name: string;
  id: string;
  folder: string;
  server: InboxServer;
  coordinator: string;
  worker: string;
  /** What its stand-in processes were asked to end, and when its worker's terminal was last typed in. */
  ended: number[];
  typedAt: number | null;
}

const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
const post = async (m: Machine, path: string, body: Json, headers: Record<string, string> = {}) => {
  const res = await fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Json };
};
const bridge = (m: Machine) => ({ Authorization: `Bearer ${m.server.token}` });
/** One poll of a session's connection, in a Ghostty window: what waits for it is taken. */
async function poll(m: Machine, session: string) {
  const { json } = await post(m, INBOX_BRIDGE_POLL_PATH, { session, host: "claude-code", project_path: m.folder, waitMs: 0, tags: true, busy: false, [INBOX_PLACE_POLL_FIELD]: { kind: "terminal", app: "ghostty" } }, bridge(m));
  for (const { id } of json.commands as { id: string }[]) await post(m, INBOX_BRIDGE_EVENT_PATH, { session, host: "claude-code", type: "delivered", id }, bridge(m));
}
const command = (m: Machine, body: Json) => post(m, "/api/inbox/coordinator", { by: { host: "claude-code", session: m.coordinator }, ...body });

describe("a coordinator and an agent on the other linked computer", () => {
  const dirs: string[] = [];
  const saved = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, relay: process.env.PLANNOTATOR_RELAY_URL };
  let machines: [Machine, Machine];

  beforeAll(async () => {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
    process.env.PLANNOTATOR_RELAY_URL = "http://127.0.0.1:9";
    const made: Machine[] = [];
    for (const name of ["Studio", "Laptop"]) {
      const root = realpathSync(mkdtempSync(join(tmpdir(), `plannotator-close-${name.toLowerCase()}-`)));
      dirs.push(root);
      const folder = join(root, "ledger");
      mkdirSync(folder);
      const m = { name, folder, coordinator: `ses-coord-${name.toLowerCase()}`, worker: `ses-worker-${name.toLowerCase()}`, ended: [], typedAt: null } as unknown as Machine;
      m.server = await startInboxServer({
        dataDir: join(root, "data"), binaryPath: null, phones: false, coordinator: true, tailscale, readProjectRepo: async () => null, launchHosts: () => [],
        agentClose: { listing: async () => `  900   1 claude --resume ${m.worker}\n  901   1 claude --resume ${m.coordinator}`, endProcess: (pid) => (m.ended.push(pid), true), typedAt: async () => m.typedAt },
      });
      m.id = ((await (await fetch(`${at(m)}/api/inbox/health`)).json()) as Json).inbox_id;
      made.push(m);
    }
    machines = made as [Machine, Machine];
    const [studio, laptop] = machines;
    const offered = (await post(laptop, "/api/inbox/machines/offer", {})).json;
    expect((await post(studio, "/api/inbox/machines/link", { link: offered.link, address: at(laptop), back: at(studio) })).status).toBe(201);
    for (const m of machines) {
      await poll(m, m.coordinator);
      await poll(m, m.worker);
      const project = m.server.store.ensureProject({ name: "ledger", root: m.folder });
      const chat = m.server.store.startPersonThread({ project_id: project.id, body: "Keep the release moving.", to: { host: "claude-code", session: m.coordinator }, idempotency_key: m.coordinator }).message;
      await poll(m, m.coordinator);
      await post(m, "/api/inbox/coordinators", { serverSession: m.server.serverSession, thread_id: chat.id, name: "Release week" }, { Origin: at(m), "Sec-Fetch-Site": "same-origin" });
      await poll(m, m.coordinator);
    }
    for (const [here, there] of [[studio, laptop], [laptop, studio]] as const) {
      await waitFor(`${here.name} lists ${there.name}'s worker with where it runs`, async () => {
        const groups = ((await (await fetch(`${at(here)}/api/inbox/threads?machines=1`, { headers: { Origin: at(here), "Sec-Fetch-Site": "same-origin" } })).json()) as Json).agents as Json[] | undefined;
        return groups?.some((g) => g.machine === there.id && (g.agents as Json[]).some((a) => a.session === there.worker));
      }, 30_000);
      // The window's read says what each computer's agents run in, as that computer knows it (the Threads panel's tooltip).
      const read = ((await (await fetch(`${at(here)}/api/inbox/threads?machines=1`, { headers: { Origin: at(here), "Sec-Fetch-Site": "same-origin" } })).json()) as Json).agents as Json[];
      for (const m of [here, there]) expect(read.flatMap((g) => g.agents as Json[]).find((a) => a.session === m.worker)?.runs_in).toEqual({ in: "terminal", app: "ghostty" });
    }
  }, 120_000);

  afterAll(() => {
    for (const m of machines ?? []) m.server.stop();
    for (const [name, value] of [["PLANNOTATOR_TEST_SANDBOX", saved.sandbox], ["PLANNOTATOR_RELAY_URL", saved.relay]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  test("where it runs and what it does are read from its computer; close goes there, makes that computer's checks, and ends nothing here", async () => {
    for (const [here, there] of [machines, [machines[1], machines[0]]] as const) {
      const { store } = here.server;
      const project = store.ensureProject({ name: "ledger", root: here.folder });
      // The other computer's agent writes here, so the thread is its own.
      const thread = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: there.worker, name: "Claude Code", machine: there.id, machine_name: there.name }, body: "The rounding is fixed." }).message.id;
      expect((await command(here, { verb: "adopt", thread })).status).toBe(200);

      const name = (((await (await fetch(`${at(here)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((x) => x.id === there.id)!.name as string;
      const agent = await command(here, { verb: "agent", thread });
      expect(agent.json.json).toMatchObject({ session: "live", runs_in: "a terminal (Ghostty)", machine: name, doing: "idle", you_run_in: "a terminal (Ghostty)" });
      expect((await command(here, { verb: "show", thread })).json.json.agent).toMatchObject({ runs_in: "a terminal (Ghostty)", machine: name, doing: "idle" });
      const listed = await command(here, { verb: "agents" });
      expect(listed.json.text.split("\n")[0]).toBe("You run in a terminal (Ghostty).");
      expect((listed.json.json.agents as Json[]).find((a) => a.session === here.worker)).toMatchObject({ runs_in: "a terminal (Ghostty)" });

      expect([(await command(here, { verb: "close", thread })).json.code, there.ended]).toEqual(["not_finished", []]);
      await command(here, { verb: "done", thread });
      await waitFor(`${there.name} sees the completed worker and activity from ${here.name}`, async () => {
        const response = await fetch(`${at(there)}/api/inbox/coordinators?machines=1`, { headers: { Origin: at(there), "Sec-Fetch-Site": "same-origin" } });
        const far = ((await response.json()) as Json).coordinators.find((c: Json) => c.machine === here.id);
        const done = far?.managed.find((m: Json) => m.thread_id === thread)?.done_at;
        return !!done && far.activity?.some((a: Json) => a.kind === "done" && a.thread_id === thread && a.at === done);
      }, 30_000);
      // The other computer's own check, in its words, with its name.
      there.typedAt = Date.now();
      const typing = await command(here, { verb: "close", thread });
      expect([typing.status, typing.json.code]).toEqual([409, "person_is_there"]);
      expect(typing.json.error).toStartWith(`On ${name}: `);
      expect(there.ended).toEqual([]);
      there.typedAt = null;
      const closed = await command(here, { verb: "close", thread });
      expect(closed.json.error).toBeUndefined();
      expect(closed.json.json).toEqual({ thread, closed: true, runs_in: "a terminal (Ghostty)", machine: name, left: "shell" });
      expect([there.ended, here.ended]).toEqual([[900], []]);
      // The thread is as it was: not archived, and its agent still its own.
      expect(store.threadOwner(thread)?.session).toBe(there.worker);
      there.ended.length = 0;
    }
  }, 60_000);

  test("an open question holds it back on either computer: in the finished thread, in another, snoozed", async () => {
    for (const [here, there] of [machines, [machines[1], machines[0]]] as const) {
      const { store } = here.server;
      const project = store.ensureProject({ name: "ledger", root: here.folder });
      const author = { kind: "agent" as const, host: "claude-code", session: there.worker, name: "Claude Code", machine: there.id, machine_name: there.name };
      const ask = "Two ways.\n\n:::question\nRound half up?\n\n- [ ] Yes\n- [ ] No\n:::";
      // Its question is in a thread here that no coordinator holds; the thread to close is on the other computer, its own.
      const asks = store.sendMessage({ project_id: project.id, author, body: ask, wakes: true }).message.id;
      const theirs = there.server.store;
      const own = theirs.sendMessage({ project_id: theirs.ensureProject({ name: "ledger", root: there.folder }).id, author: { kind: "agent", host: "claude-code", session: there.worker, name: "Claude Code" }, body: "The totals match." }).message.id;
      await command(there, { verb: "adopt", thread: own });
      await command(there, { verb: "done", thread: own });
      const blocked = await command(there, { verb: "close", thread: own });
      expect([blocked.json.code, blocked.json.thread]).toEqual(["agent_waits_on_person", asks]);
      // The thread that asks is itself marked done: still refused, from this computer.
      await command(here, { verb: "adopt", thread: asks });
      await command(here, { verb: "done", thread: asks });
      expect((await command(here, { verb: "close", thread: asks })).json.code).toBe("agent_waits_on_person");
      // Snoozed: out of the list's "waiting", and the agent still waits for it.
      expect((await post(here, `/api/inbox/threads/${asks}/snooze`, { serverSession: here.server.serverSession, until: new Date(Date.now() + 3_600_000).toISOString() }, { Origin: at(here), "Sec-Fetch-Site": "same-origin" })).status).toBe(200);
      expect((await command(here, { verb: "close", thread: asks })).json.code).toBe("agent_waits_on_person");
      expect([here.ended, there.ended]).toEqual([[], []]);
      for (const [m, id] of [[here, asks], [there, own]] as const) m.server.store.resolveThread?.(id, true);
    }
  }, 60_000);

  test("a thread whose agent only waits on the person's answer is closed by its computer only when their reply starts the agent again; a done thread's `stop` points to close", async () => {
    for (const [here, there] of [machines, [machines[1], machines[0]]] as const) {
      const { store } = here.server;
      const project = store.ensureProject({ name: "ledger", root: here.folder });
      const name = (((await (await fetch(`${at(here)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((x) => x.id === there.id)!.name as string;
      const author = { kind: "agent" as const, host: "claude-code", session: there.worker, name: "Claude Code", machine: there.id, machine_name: there.name };
      const asks = store.sendMessage({ project_id: project.id, author, body: "Two ways.\n\n:::question\nRound half up?\n\n- [ ] Yes\n- [ ] No\n:::", wakes: true }).message.id;
      await command(here, { verb: "adopt", thread: asks });
      // Not done, only waiting: past `not_finished`, and the other computer's own check says its terminal would not start it again.
      const refused = await command(here, { verb: "close", thread: asks });
      expect([refused.status, refused.json.code]).toEqual([409, "agent_waits_on_person"]);
      expect(refused.json.error).toBe(`On ${name}: Its agent waits on the person's answer, and their reply would not start it again. Nothing was closed.`);
      expect([here.ended, there.ended]).toEqual([[], []]);
      await command(here, { verb: "done", thread: asks });
      const stop = await command(here, { verb: "stop", thread: asks });
      expect([stop.json.code, stop.json.error]).toEqual(["thread_not_managed", `${asks} is done, so it is off your open list. To end its agent: plannotator inbox coordinator close ${asks}.`]);
      store.resolveThread(asks, true);
    }
  }, 60_000);

  test("the other computer's coordinator is never closed from here", async () => {
    const [here, there] = machines;
    const { store } = here.server;
    const project = store.ensureProject({ name: "ledger", root: here.folder });
    const thread = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: there.coordinator, name: "Claude Code", machine: there.id, machine_name: there.name }, body: "Notes are ready." }).message.id;
    await command(here, { verb: "adopt", thread });
    await command(here, { verb: "done", thread });
    expect((await command(here, { verb: "close", thread })).json.code).toBe("own_session");
    expect(there.ended).toEqual([]);
  });

  test("a thread marked done here that another coordinator looks after now is theirs to close", async () => {
    const [m] = machines;
    const { store } = m.server;
    const project = store.ensureProject({ name: "ledger", root: m.folder });
    const other = "ses-coord-second";
    await poll(m, other);
    const chat = store.startPersonThread({ project_id: project.id, body: "Look after the docs.", to: { host: "claude-code", session: other }, idempotency_key: other }).message;
    await poll(m, other);
    expect((await post(m, "/api/inbox/coordinators", { serverSession: m.server.serverSession, thread_id: chat.id, name: "Docs" }, { Origin: at(m), "Sec-Fetch-Site": "same-origin" })).status).toBeLessThan(300);
    await poll(m, other);
    const thread = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: m.worker, name: "Claude Code" }, body: "The index is written." }).message.id;
    await command(m, { verb: "adopt", thread });
    await command(m, { verb: "done", thread });
    expect((await command(m, { by: { host: "claude-code", session: other }, verb: "adopt", thread })).status).toBe(200);
    expect((await command(m, { verb: "close", thread })).json.code).toBe("thread_held");
    expect(m.ended).toEqual([]);
    store.resolveThread(thread, true);
  }, 60_000);

  test("an agent here: refused while the person has an unsent reply in its thread, another unfinished thread, or a message on its way; then ended here", async () => {
    const [m] = machines;
    const { store } = m.server;
    const project = store.ensureProject({ name: "ledger", root: m.folder });
    const by = { kind: "agent" as const, host: "claude-code", session: m.worker, name: "Claude Code" };
    const [thread, second] = ["The totals match.", "The docs are next."].map((body) => store.sendMessage({ project_id: project.id, author: by, body }).message.id) as [string, string];
    for (const id of [thread, second]) await command(m, { verb: "adopt", thread: id });
    await command(m, { verb: "done", thread });
    expect((await command(m, { verb: "close", thread })).json.code).toBe("agent_has_other_work");
    await command(m, { verb: "done", thread: second });
    const reply = store.sendReply(thread, { words: "One more thing.", idempotency_key: "late" }).reply!;
    expect((await command(m, { verb: "close", thread })).json.code).toBe("message_waiting");
    await poll(m, m.worker);
    expect(store.message(reply.id)?.delivery?.state).toBe("delivered");
    store.saveReplyDraft(thread, { body: "And could you", idempotency_key: "draft" } as never);
    expect((await command(m, { verb: "close", thread })).json.code).toBe("person_is_there");
    expect(m.ended).toEqual([]);
  }, 60_000);

  test("a coordinator's own session is never closed, even for a thread it owns", async () => {
    const [m] = machines;
    const { store } = m.server;
    const project = store.ensureProject({ name: "ledger", root: m.folder });
    const thread = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: m.coordinator, name: "Claude Code" }, body: "Release notes are ready." }).message.id;
    await command(m, { verb: "adopt", thread });
    await command(m, { verb: "done", thread });
    const closed = await command(m, { verb: "close", thread });
    expect(closed.json.code).toBe("own_session");
    expect(m.ended).toEqual([]);
  });

  // Last: it stops the other computer.
  test("a linked computer that is away holds a close back only when its thread with the agent was not over", async () => {
    const [m, away] = machines;
    const second = "ses-worker-second";
    await poll(m, second);
    const theirs = away.server.store;
    const project = theirs.ensureProject({ name: "ledger", root: away.folder });
    const threadThere = async (session: string, body: string) => {
      const id = theirs.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session, name: "Claude Code", machine: m.id, machine_name: m.name }, body, wakes: true }).message.id;
      const reply = theirs.sendReply(id, { words: "Go on.", idempotency_key: `go-${session}` }).reply!;
      await waitFor(`${session} took the reply written on ${away.name}`, async () => {
        await poll(m, session);
        return theirs.message(reply.id)?.delivery?.state === "delivered";
      }, 30_000);
      return id;
    };
    const over = await threadThere(m.worker, "The notes are out.");
    const asks = await threadThere(second, "Two ways.\n\n:::question\nRound half up?\n\n- [ ] Yes\n- [ ] No\n:::");
    theirs.resolveThread(over, true);
    await waitFor(`${m.name} read both threads as they are`, async () => {
      const list = (await (await fetch(`${at(m)}/api/inbox/threads?machines=1`, { headers: { Origin: at(m), "Sec-Fetch-Site": "same-origin" } })).json()) as Json;
      const ids = (list.sections as Json[]).flatMap((x) => x.threads as Json[]).filter((row) => !row.resolved_at).map((row) => row.thread_id);
      return ids.includes(asks) && !ids.includes(over);
    }, 30_000);
    away.server.stop();
    const { store } = m.server;
    const here = store.ensureProject({ name: "ledger", root: m.folder });
    const [mine, seconds] = [m.worker, second].map((session) => store.sendMessage({ project_id: here.id, author: { kind: "agent", host: "claude-code", session, name: "Claude Code" }, body: "Done." }).message.id) as [string, string];
    for (const thread of [mine, seconds]) {
      await command(m, { verb: "adopt", thread });
      await command(m, { verb: "done", thread });
    }
    expect((await command(m, { verb: "close", thread: seconds })).json.code).toBe("machine_offline");
    expect(m.ended).toEqual([]);
    expect((await command(m, { verb: "close", thread: mine })).json.json).toMatchObject({ closed: true });
    expect(m.ended).toEqual([900]);
  }, 90_000);
});
