/**
 * A coordinator's `stop` and `restart` (inbox-coordinator-stop.ts), through its commands' route as the Inbox calls it,
 * over a real file store in a temp data dir; the launch engine's Stop, Try again and run line are stand-ins that record
 * what they were asked. What regresses if one fails: a coordinator stopping or starting an agent it did not start (an
 * adopted thread, a thread not on its list, another coordinator's), a restart that makes a new session instead of
 * going on in the same one, a running agent "restarted", an agent the person stopped started again by a coordinator's
 * restart or tell, or any of it while off, to another session, after the coordinator ended, or past its cap.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxMessage, InboxRun } from "@plannotator/core/inbox-types";
import { createCoordinatorAgentRoute, INBOX_COORDINATOR_AGENT_ROUTE } from "./inbox-coordinator-agent";
import { oneAgentEach } from "../../tests/helpers/thread-agents";
import { createCoordinatorRun } from "./inbox-coordinator-run";
import { RESTART_WORDS } from "./inbox-coordinator-stop";
import { createInboxCoordinators } from "./inbox-coordinators";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const T0 = Date.parse("2026-12-04T09:00:00Z");
const runOf = (state: InboxRun["state"], extra: Partial<InboxRun> = {}) => ({ state, launch_id: "lch_x", agent: "codex", project: "ledger", folder: "/work/ledger", since: null, again: false, stopped_by_person: false, cause: null, untrusted: false, attach_command: null, ...extra }) as InboxRun;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-coordinator-stop-"));
  dirs.push(dir);
  const state = { on: true, now: T0 };
  const coordinators = createInboxCoordinators(dir);
  const c = coordinators.make({ thread_id: "msg_chat", name: "Release week" });
  coordinators.add(c.id, { thread_id: "msg_ledger", how: "started", from_message_id: null });
  coordinators.add(c.id, { thread_id: "msg_harbor", how: "adopted", from_message_id: null });
  const other = coordinators.make({ thread_id: "msg_chat2", name: null });
  coordinators.add(other.id, { thread_id: "msg_fern", how: "started", from_message_id: null });
  // What each thread's launch line reads now; absent: no launch the Inbox runs there.
  const runs: Record<string, { run: InboxRun | null }> = { msg_ledger: { run: runOf("working") }, msg_harbor: { run: runOf("working") }, msg_fern: { run: runOf("working") } };
  // The thread root's own launch, when it differs from the newest (a session the person started later in the thread).
  const roots: Record<string, { run: InboxRun | null }> = {};
  const asked: { stop: string[]; retry: string[] } = { stop: [], retry: [] };
  const told: { thread: string; input: Record<string, any> }[] = [];
  const names: Record<string, string> = { msg_ledger: "Ledger rounding bug", msg_harbor: "Migration dry run" };
  const given = new Set<string>();
  const run = createCoordinatorRun({
    coordinators,
    root: (id) => ({ id, thread_id: id, thread_name: names[id] ?? null }) as unknown as InboxMessage,
    threadOwner: (id) => (id === "msg_chat" ? { host: "claude-code", session: "ses_coord" } : id === "msg_chat2" ? { host: "codex", session: "ses_coord2" } : { host: "codex", session: `ses_${id}` }),
    agents: oneAgentEach((id) => ({ host: "codex", session: `ses_${id}` })),
    handedOn: (id) => given.has(id),
    projects: () => [],
    trusts: () => true,
    home: "/home/charlie",
    start: async () => {
      throw new Error("no start here");
    },
    tell: (thread, input) => {
      told.push({ thread, input });
      return { id: `msg_note${told.length}` } as InboxMessage;
    },
    newestChatMessage: () => null,
    launches: {
      run: (id) => runs[id] ?? null,
      // A root of its own here: the person started a later session in the thread (it is the newest).
      root: (id) => (roots[id] ?? runs[id] ? { run: (roots[id] ?? runs[id])!.run, taken_over: !!roots[id], to: { host: "codex", session: `ses_root_${id}` } } : null),
      stop: async (id) => {
        asked.stop.push(id);
        runs[id] = { run: runOf("stopped") };
        return runs[id]!.run;
      },
      retry: async (id) => {
        asked.retry.push(id);
        return runOf("starting");
      },
    },
    now: () => state.now,
  });
  const route = createCoordinatorAgentRoute({
    on: () => state.on,
    coordinators,
    threadOwner: (id) => (id === "msg_chat" ? { host: "claude-code", session: "ses_coord" } : id === "msg_chat2" ? { host: "codex", session: "ses_coord2" } : null),
    thread: () => null,
    threadOfMessage: () => null,
    list: () => ({ rows: [], agents: [] }),
    steps: () => null,
    projects: () => [],
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    run,
    now: () => state.now,
  });
  const call = async (body: Record<string, unknown>, session = "ses_coord") => {
    const req = new Request(`http://127.0.0.1:4100${INBOX_COORDINATOR_AGENT_ROUTE}`, { method: "POST", headers: { host: "127.0.0.1:4100", "content-type": "application/json" }, body: JSON.stringify({ by: { host: "claude-code", session }, ...body }) });
    const res = await route(req, new URL(req.url), false);
    return { status: res!.status, json: (await res!.json()) as Record<string, any> };
  };
  const activity = () => (coordinators.get(c.id)!.activity ?? []).map((a) => [a.kind, a.thread_id, a.text]);
  return { state, coordinators, id: c.id, runs, roots, asked, told, given, call, activity };
}

test("stop: only a thread it started and holds; the engine's own Stop; logged; an agent not running is left as it is", async () => {
  const w = setup();
  const stopped = await w.call({ verb: "stop", thread: "msg_ledger" });
  expect(stopped).toMatchObject({ status: 200, json: { json: { thread: "msg_ledger", stopped: true, run: "stopped" } } });
  expect(w.asked.stop).toEqual(["msg_ledger"]);
  expect(w.activity()).toEqual([["stopped", "msg_ledger", "Stopped Ledger rounding bug"]]);
  // Already stopped: nothing asked of the engine, nothing logged.
  expect(await w.call({ verb: "stop", thread: "msg_ledger" })).toMatchObject({ status: 200, json: { json: { stopped: false, run: "stopped" } } });
  expect(w.asked.stop).toEqual(["msg_ledger"]);
  // Adopted (the person's or another agent's), another coordinator's, not on its list, no launch here.
  expect(await w.call({ verb: "stop", thread: "msg_harbor" })).toMatchObject({ status: 409, json: { code: "not_started_by_you" } });
  // A thread it sent to an agent already running: that agent is not one it started, even with a launch line there.
  w.coordinators.add(w.id, { thread_id: "msg_sent", how: "sent", from_message_id: null });
  for (const verb of ["stop", "restart"]) expect(await w.call({ verb, thread: "msg_sent" })).toMatchObject({ status: 409, json: { code: "not_started_by_you", error: "You did not start msg_sent, so its agent is not yours to stop or start: tell the person, or release the thread." } });
  expect(await w.call({ verb: "stop", thread: "msg_fern" })).toMatchObject({ status: 409, json: { code: "thread_not_managed" } });
  w.coordinators.add(w.id, { thread_id: "msg_bare", how: "started", from_message_id: null });
  expect(await w.call({ verb: "stop", thread: "msg_bare" })).toMatchObject({ status: 404, json: { code: "launch_not_found" } });
  expect(w.asked.stop).toEqual(["msg_ledger"]);
  expect(w.activity().length).toBe(1);
});

test("a thread the person gave to an agent already running: restart and stop name it and leave the first agent alone", async () => {
  const w = setup();
  w.runs.msg_ledger = { run: runOf("stopped") };
  w.given.add("msg_ledger");
  for (const verb of ["restart", "stop"]) expect(await w.call({ verb, thread: "msg_ledger" })).toMatchObject({ status: 409, json: { code: "person_took_over", error: expect.stringContaining("gave msg_ledger to codex") } });
  expect([w.asked.stop, w.told]).toEqual([[], []]);
});

test("stop of an agent whose last turn failed ends its session, so a restart goes on in a new process; a start that never ran has nothing to stop", async () => {
  const w = setup();
  w.runs.msg_ledger = { run: runOf("failed", { turn_error: true, cause: "The model is not supported." }) };
  expect(await w.call({ verb: "stop", thread: "msg_ledger" })).toMatchObject({ status: 200, json: { json: { stopped: true, run: "stopped" } } });
  expect(w.asked.stop).toEqual(["msg_ledger"]);
  expect(await w.call({ verb: "restart", thread: "msg_ledger" })).toMatchObject({ status: 200, json: { json: { restarted: true, how: "note" } } });
  for (const run of [runOf("failed"), runOf("clone_failed"), runOf("missing")]) {
    w.runs.msg_ledger = { run };
    expect(await w.call({ verb: "stop", thread: "msg_ledger" })).toMatchObject({ status: 200, json: { json: { stopped: false, run: run.state } } });
  }
  expect(w.asked.stop).toEqual(["msg_ledger"]);
});

test("restart of a stopped agent goes on in the same thread and session, by its note; never while it runs", async () => {
  const w = setup();
  // Running, or live and idle: refused, nothing written.
  expect(await w.call({ verb: "restart", thread: "msg_ledger" })).toMatchObject({ status: 409, json: { code: "still_running" } });
  // Nothing on its line (live and idle, or its CLI gone with nothing waiting): not stopped, and never called running.
  w.runs.msg_ledger = { run: null };
  const idle = await w.call({ verb: "restart", thread: "msg_ledger" });
  expect(idle).toMatchObject({ status: 409, json: { code: "not_stopped" } });
  expect(idle.json.error).not.toContain("running");
  w.runs.msg_ledger = { run: runOf("working") };
  await w.call({ verb: "stop", thread: "msg_ledger" });
  const again = await w.call({ verb: "restart", thread: "msg_ledger" });
  expect(again).toMatchObject({ status: 200, json: { json: { thread: "msg_ledger", restarted: true, how: "note", words_sent: true } } });
  // The coordinator's note to the root launch's own session (what starts it again, as the person's reply does), never
  // a start, and never to the thread's owner now.
  expect(w.told).toEqual([{ thread: "msg_ledger", input: { body: RESTART_WORDS, to: { host: "codex", session: "ses_root_msg_ledger" }, coordinator_note: { coordinator: w.id, name: "Release week", host: "claude-code", kind: "tell" } } }]);
  expect(w.asked.retry).toEqual([]);
  // The restart's note is a tell: logged as told.
  expect(w.activity().filter((a) => a[0] === "told")).toEqual([["told", "msg_ledger", RESTART_WORDS]]);
  w.runs.msg_ledger = { run: runOf("stopped") };
  // Its own words, cleaned, in the same instant (once one note a minute, 429 rate_limited).
  expect((await w.call({ verb: "restart", thread: "msg_ledger", text: "  Fix only the rounding.‮ " })).status).toBe(200);
  expect(w.told[1]!.input.body).toBe("Fix only the rounding.");
  expect(w.activity().filter((a) => a[0] === "told")).toHaveLength(2);
  expect(w.activity().filter((a) => a[0] === "restarted")).toEqual([["restarted", "msg_ledger", "Started Ledger rounding bug again"], ["restarted", "msg_ledger", "Started Ledger rounding bug again"]]);
});

test("restart of a failed start is Try again; one the person must trust, one gone, one the Inbox cannot start: refused", async () => {
  const w = setup();
  w.runs.msg_ledger = { run: runOf("failed", { cause: "It exited." }) };
  expect(await w.call({ verb: "restart", thread: "msg_ledger", text: "Go on." })).toMatchObject({ status: 200, json: { json: { how: "try_again", run: "starting", words_sent: false } } });
  expect(w.asked.retry).toEqual(["msg_ledger"]);
  expect(w.told).toEqual([]);
  // A clone it stopped (or that failed) clones again, then starts: the restart its stop promised. A turn that ended in
  // an error sends that message once more. Neither sends the words.
  for (const [run, how] of [
    [runOf("clone_cancelled"), "clone_again"],
    [runOf("clone_failed"), "clone_again"],
    [runOf("failed", { turn_error: true }), "send_again"],
  ] as const) {
    w.runs.msg_ledger = { run };
    const answer = await w.call({ verb: "restart", thread: "msg_ledger", text: "Go on." });
    expect(answer).toMatchObject({ status: 200, json: { json: { how, words_sent: false } } });
    expect(answer.json.text).toContain("Your words were not sent");
  }
  expect(w.asked.retry).toEqual(["msg_ledger", "msg_ledger", "msg_ledger", "msg_ledger"]);
  expect(w.told).toEqual([]);
  // Past the route's restarts a minute.
  w.state.now += 61_000;
  for (const [run, code] of [
    [runOf("failed", { untrusted: true }), "folder_untrusted"],
    [runOf("missing"), "agent_unavailable"],
    [runOf("failed", { no_retry: true }), "cannot_restart"],
    // A failed turn with nothing to send again: its session is live, so the answer points to tell, not to the person.
    [runOf("failed", { turn_error: true, no_retry: true }), "not_stopped"],
  ] as const) {
    w.runs.msg_ledger = { run };
    expect(await w.call({ verb: "restart", thread: "msg_ledger" })).toMatchObject({ status: 409, json: { code } });
  }
  expect(w.asked.retry.length).toBe(4);
  expect(w.told).toEqual([]);
});

test("once the person took the thread over with a session of their own, stop and restart are refused; nothing is asked or told", async () => {
  const w = setup();
  // The person replied in the thread to a new session of their own, which works now; the coordinator's own has stopped.
  w.runs.msg_ledger = { run: runOf("working") };
  w.roots.msg_ledger = { run: runOf("stopped") };
  expect(await w.call({ verb: "stop", thread: "msg_ledger" })).toMatchObject({ status: 409, json: { code: "person_took_over" } });
  expect(await w.call({ verb: "restart", thread: "msg_ledger" })).toMatchObject({ status: 409, json: { code: "person_took_over" } });
  expect(w.asked).toEqual({ stop: [], retry: [] });
  expect(w.told).toEqual([]);
});

test("an agent the person stopped stays stopped: no restart, no tell; after their own reply starts it, a tell goes", async () => {
  const w = setup();
  w.runs.msg_ledger = { run: runOf("stopped", { stopped_by_person: true, since: new Date(T0).toISOString() }) };
  expect(await w.call({ verb: "restart", thread: "msg_ledger" })).toMatchObject({ status: 409, json: { code: "stopped_by_person" } });
  expect(await w.call({ verb: "tell", thread: "msg_ledger", text: "Go on." })).toMatchObject({ status: 409, json: { code: "stopped_by_person" } });
  // An adopted thread too: a tell would start it again.
  w.runs.msg_harbor = { run: runOf("stopped", { stopped_by_person: true }) };
  expect(await w.call({ verb: "tell", thread: "msg_harbor", text: "Go on." })).toMatchObject({ status: 409, json: { code: "stopped_by_person" } });
  expect(w.told).toEqual([]);
  expect(w.asked).toEqual({ stop: [], retry: [] });
  w.runs.msg_ledger = { run: runOf("working") };
  expect((await w.call({ verb: "tell", thread: "msg_ledger", text: "Go on." })).status).toBe(200);
});

test("only the chat's agent, only while on and while it lives; no cap", async () => {
  const w = setup();
  expect((await w.call({ verb: "stop", thread: "msg_ledger" }, "ses_msg_ledger")).status).toBe(403);
  // Another coordinator's agent cannot stop this one's thread either.
  expect(await w.call({ verb: "stop", thread: "msg_ledger" }, "ses_coord2")).toMatchObject({ status: 409, json: { code: "thread_not_managed" } });
  w.state.on = false;
  expect((await w.call({ verb: "stop", thread: "msg_ledger" })).status).toBe(404);
  w.state.on = true;
  expect(w.asked.stop).toEqual([]);
  // Once 10 a minute (429 rate_limited): 15 in the same instant all go through.
  for (let i = 0; i < 15; i++) expect((await w.call({ verb: "stop", thread: "msg_ledger" })).status).toBe(200);
  w.coordinators.end(w.id);
  expect(await w.call({ verb: "restart", thread: "msg_ledger" })).toMatchObject({ status: 403, json: { code: "not_a_coordinator" } });
  expect(w.told).toEqual([]);
});
