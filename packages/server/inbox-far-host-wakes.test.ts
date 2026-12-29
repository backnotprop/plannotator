/**
 * Tag an agent on another linked computer when this Inbox wakes that agent itself (inbox-far-host-wakes.ts): a wake
 * the thread's computer handed a Codex thread here goes in through the Codex wake's own `codex queue --thread
 * --message`, as a tag here does. A real store and the real Codex wake in a temp folder; the Codex CLI is a stand-in
 * `run` (nothing is started). What regresses: a far wake for Codex (Qwen, T3, Antigravity) never sent, sent twice,
 * sent after it was taken back, its delivery never told to the thread's computer, written into this store, or a far
 * wake for a polling session handed by the wake too (twice with the poll); and these sessions left out of the list a
 * linked computer tags from.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { SWARM_WORDS } from "@plannotator/shared/inbox/swarm";
import type { AgentEnvironment, AgentRunResult } from "./inbox-agents";
import type { InboxCloudAgent, InboxCloudAgents } from "./inbox-cloud-agents";
import { createInboxCloudWake } from "./inbox-cloud-wake";
import { createClaudeCodeSessionWaker } from "./inbox-claude-cloud-session";
import { createInboxCodexWake } from "./inbox-codex-wake";
import { createInboxConductorWake } from "./inbox-conductor-wake";
import { inboxNoticeOf, SHIP_IT_REMINDER, SHIP_IT_STOP_LINE, SHIP_NOTE_WAKE_INSTRUCTION } from "@plannotator/core/inbox-pull-handoff";
import { shipItNoteOf } from "@plannotator/core/inbox-ship-it";
import { farWakeItem, farWakeStore } from "./inbox-far-host-wakes";
import { farAgentRows } from "./inbox-far-tags";
import { createInboxFarWakes, farWakeCommand, type FarWake } from "./inbox-far-wakes";
import { createInboxLiveSessions } from "./inbox-sessions";
import { createInboxTagsRoute, type InboxStartedAgent } from "./inbox-tags";
import { createInboxVibeWake } from "./inbox-vibe-wake";

const STUDIO = `ibx_01JZ${"0".repeat(20)}S1`;
const MSG = (n: number) => `msg_01JZ${"0".repeat(20)}${String(n).padStart(2, "0")}`;
const THREAD = "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a5b";
const CLOUD = "cloud.0123456789ab";

const roots: string[] = [];
const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function laptop() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-far-host-wakes-")));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(join(root, "bin"), { recursive: true });
  const cli = join(root, "bin", "codex");
  writeFileSync(cli, "");
  const runs: string[][] = [];
  const environment: AgentEnvironment = {
    platform: "linux",
    homeDir: root,
    env: { PLANNOTATOR_TEST_SANDBOX: "1", CODEX_HOME: join(root, "codex") },
    which: (command) => (command === "codex" ? cli : null),
    run: async (argv): Promise<AgentRunResult> => {
      runs.push([...argv]);
      return { exitCode: 0, timedOut: false, stdout: argv[1] === "--version" ? "codex-cli 0.160.0\n" : "", stderr: "" };
    },
  };
  const store = InboxStore.open(dataDir);
  const farWakes = createInboxFarWakes({ dataDir });
  const told: { wake: FarWake; session: string }[] = [];
  const far = farWakeStore(store, farWakes, (wake, session) => told.push({ wake, session }));
  let clock = Date.parse("2026-11-24T09:00:00.000Z");
  const codex = createInboxCodexWake({
    store: far.store,
    environment,
    commandOf: (item, session) => far.commandOf(item, session) ?? (() => { throw new Error(`no far wake for ${item.id}`); })(),
    extraClis: [],
    now: () => clock,
    log: () => {},
  });
  stops.push(() => codex.stop());
  const queued = () => runs.filter((argv) => argv[1] === "queue");
  const tag = (n: number, session = THREAD, host = "codex", more: Record<string, unknown> = {}) =>
    farWakes.receive(
      STUDIO,
      {
        reply_id: MSG(n),
        thread_id: MSG(1),
        session,
        host,
        command: { type: "reply", id: MSG(n), thread_id: MSG(1), reply_to: MSG(1), subject: "Retry queue", body: `Can you look at the retry order? (${n})`, url: "http://studio/", tagged: { owner: "Claude Code" } },
        ...more,
      },
      () => "http://laptop/#thread",
    );
  return { root, store, farWakes, far, codex, told, queued, tag, tick: (ms: number) => (clock += ms) };
}

const until = async (done: () => boolean, ms = 3_000) => {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

test("a session whose computer is no longer linked is tried here again, a T3 thread never; one on a linked computer is left to it", () => {
  const w = laptop();
  const T3 = "thread:project:5b1d2c3e-0f1a-4b2c-8d3e-4f5a6b7c8d9e:7c6d5e4f-3a2b-4c1d-9e0f-1a2b3c4d5e6f";
  const NEW_ID = `ibx_01JZ${"0".repeat(20)}S2`;
  const project = w.store.ensureProject({ name: "harbor", root: w.root });
  const asks = (host: string, session: string, machine: string) =>
    w.store.sendMessage({ project_id: project.id, author: { kind: "agent", host, session, name: host, machine }, body: "Shall I?", wakes: true }).message;
  for (const [host, session] of [["codex", THREAD], ["t3", T3]] as const) w.store.sendReply(asks(host, session, STUDIO).id, { words: "Yes.", idempotency_key: host });
  let linked = new Set([STUDIO]);
  const { store } = farWakeStore(w.store, w.farWakes, () => {}, undefined, (session) => w.store.sessionComputerGone(session, linked));
  const tried = () => [...store.pendingRepliesFor(new Set([THREAD, T3]), { tags: true }).keys()];
  expect(tried()).toEqual([]);
  linked = new Set();
  expect(tried()).toEqual([THREAD]);
  // Linked again under a new id, and heard from: that computer's again.
  linked = new Set([NEW_ID]);
  asks("codex", THREAD, NEW_ID);
  expect(tried()).toEqual([]);
});

test("a session this Inbox started that never polls it is handed the person's words; one the person started is not", async () => {
  const w = laptop();
  const [started, own] = ["ses_vibe_started", "ses_vibe_own"];
  const far = farWakeStore(w.store, w.farWakes, (wake, session) => w.told.push({ wake, session }), undefined, undefined, undefined, (session) => session === started);
  const went: string[] = [];
  const vibe = createInboxVibeWake({
    store: far.store,
    commandOf: (item, session) => far.commandOf(item, session)!,
    deliver: async (session, text) => {
      const turn = text();
      if (turn) went.push(`${session} ${turn.text}`);
      return "delivered";
    },
    launched: () => new Set([started]),
    log: () => {},
  });
  stops.push(() => vibe.stop());
  w.tag(2, started, "mistral-vibe");
  w.tag(3, own, "mistral-vibe");
  await until(() => w.told.length === 1);
  expect(went).toHaveLength(1);
  expect(went[0]).toStartWith(`${started} `);
  expect(went[0]).toContain("Can you look at the retry order? (2)");
  expect(w.told[0]!.wake.reply_id).toBe(MSG(2));
  expect(w.farWakes.pendingFor(own)).toHaveLength(1);
});

test("a swarm member's words from a linked computer neither wake nor start an agent this Inbox started; the person's own tag does both", async () => {
  const w = laptop();
  const session = "ses_boat";
  const far = farWakeStore(w.store, w.farWakes, (wake, to) => w.told.push({ wake, session: to }), undefined, undefined, undefined, (id) => id === session);
  const starts = () => (far.waiting(new Set([session])).get(session) ?? []).map((item) => item.id);
  const waits = () => (far.store.pendingRepliesFor(new Set([session]), { tags: true }).get(session) ?? []).map((item) => item.id);
  w.tag(2, session, "claude-code", { command: { type: "reply", id: MSG(2), thread_id: MSG(1), reply_to: MSG(1), subject: "Ghost thread · Retry queue", body: "Take the importer?", url: "http://studio/", moved: true, notice: SWARM_WORDS.wake("Codex") } });
  expect(w.farWakes.pendingFor(session)).toHaveLength(1);
  expect([starts(), waits()]).toEqual([[], []]);
  w.tag(3, session, "claude-code");
  expect([starts(), waits()]).toEqual([[MSG(3)], [MSG(3)]]);
});

test("the note that its questions moved, or that Ship it is off, from a linked computer waits for its next start and starts nothing; Ship it's reminder starts it", () => {
  const w = laptop();
  const session = "ses_boat";
  const far = farWakeStore(w.store, w.farWakes, () => {}, undefined, undefined, undefined, (id) => id === session);
  const starts = () => (far.waiting(new Set([session])).get(session) ?? []).map((item) => item.id);
  const waits = () => (far.store.pendingRepliesFor(new Set([session]), { tags: true }).get(session) ?? []).map((item) => item.id);
  const note = (n: number, body: string, message: Parameters<typeof inboxNoticeOf>[0]) =>
    w.tag(n, session, "claude-code", { command: { type: "reply", id: MSG(n), thread_id: MSG(1), reply_to: MSG(1), subject: "Retry queue", body, url: "http://studio/", ...inboxNoticeOf(message) } });
  note(2, "Your questions moved to another thread.", { moved_note: { thread_id: MSG(9) } });
  note(3, SHIP_IT_STOP_LINE, { ship_note: { ship: shipItNoteOf(MSG(1)), kind: "stop" } });
  expect([starts(), waits()]).toEqual([[], [MSG(2), MSG(3)]]);
  note(4, SHIP_IT_REMINDER, { ship_note: { ship: shipItNoteOf(MSG(1)), kind: "remind" } });
  expect([starts(), waits()]).toEqual([[MSG(4)], [MSG(2), MSG(3), MSG(4)]]);
});

test("a notice from a linked computer that says whose it is waits for an agent this Inbox started, and starts it by the kind it has there; an unknown one stays out", () => {
  const w = laptop();
  const session = "ses_boat";
  const far = farWakeStore(w.store, w.farWakes, () => {}, undefined, undefined, undefined, (id) => id === session);
  const starts = () => far.waiting(new Set([session])).get(session) ?? [];
  const waits = () => (far.store.pendingRepliesFor(new Set([session]), { tags: true }).get(session) ?? []).map((item) => item.id);
  const notice = (n: number, whose?: unknown, more: Record<string, unknown> = {}) =>
    w.tag(n, session, "claude-code", { command: { type: "reply", id: MSG(n), thread_id: MSG(1), reply_to: MSG(1), subject: "Retry queue", body: `Notice ${n}`, url: "http://studio/", moved: true, notice: "A notice." }, ...(whose ? { whose } : {}), ...more });
  notice(2, { by: "ship", kind: "watch" });
  notice(3, { by: "coordinator", kind: "tell" });
  notice(4, { by: "coordinator", kind: "assistant" });
  notice(5, { by: "person" });
  notice(6);
  notice(7, { by: "coordinator", kind: "other" });
  // The Done list's reminder keeps its kind, by which it starts no stopped agent (inbox-launch.ts `personPending`).
  notice(8, { by: "ship", kind: "done" });
  expect(waits()).toEqual([2, 3, 4, 5, 8].map(MSG));
  expect(starts().map((item) => [item.id, item.ship_note?.kind ?? item.coordinator_note?.kind ?? null])).toEqual([[MSG(2), "watch"], [MSG(3), "tell"], [MSG(4), "assistant"], [MSG(5), null], [MSG(8), "done"]]);
  // Kept from an older computer, taken back there, then its agent's after all, once that computer updated.
  w.farWakes.receive(STUDIO, { reply_id: MSG(6), thread_id: MSG(1), session, host: "claude-code", withdrawn: true, ask: true }, () => "");
  notice(6, { by: "coordinator", kind: "tell" }, { replaces: true, restores: true });
  expect(waits()).toContain(MSG(6));
});

test("a coordinator's switch on a linked computer names the agent it goes to, so it starts that one alone; with none it can read, it names nobody", () => {
  const w = laptop();
  const [former, next] = ["ses_former", "ses_next"];
  const far = farWakeStore(w.store, w.farWakes, () => {}, undefined, undefined, undefined, (id) => id === former || id === next);
  const wake = (n: number, session: string, to?: unknown) =>
    w.tag(n, session, "claude-code", { command: { type: "reply", id: MSG(n), thread_id: MSG(1), reply_to: MSG(1), subject: "Retry queue", body: "Catch up.", url: "http://studio/", moved: true, notice: "A notice." }, whose: { by: "coordinator", kind: "switch", ...(to === undefined ? {} : { to }) } });
  wake(2, former, next);
  wake(2, next, next);
  wake(3, next);
  wake(4, next, { session: next });
  // inbox-launch.ts `personPending` starts a session by a switch only when it is the one the note names.
  const named = (session: string) => (far.waiting(new Set([session])).get(session) ?? []).map((item) => [item.id, item.coordinator_note?.kind, item.to?.session]);
  expect(named(former)).toEqual([[MSG(2), "switch", next]]);
  expect(named(next)).toEqual([[MSG(2), "switch", next], [MSG(3), "switch", undefined], [MSG(4), "switch", undefined]]);
  // While it runs, the former agent still gets it.
  expect(far.store.pendingRepliesFor(new Set([former]), { tags: true }).get(former)?.map((item) => item.id)).toEqual([MSG(2)]);
});

test("a Conductor agent is handed a linked computer's words once, and told of there; words taken back before their turn begins never go in", async () => {
  const w = laptop();
  const session = "ses_conductor";
  const far = farWakeStore(w.store, w.farWakes, (wake, to) => w.told.push({ wake, session: to }), undefined, undefined, undefined, (id) => id === session);
  const went: string[] = [];
  let begin = () => {};
  let busy = new Promise<void>((go) => (begin = go));
  const conductor = createInboxConductorWake({
    store: far.store,
    deliver: async (_session, text) => {
      await busy;
      const turn = text();
      if (!turn) return "hold";
      went.push(turn.text);
      return "delivered";
    },
    launched: () => new Set([session]),
    log: () => {},
  });
  stops.push(() => conductor.stop());
  w.tag(2, session, "conductor");
  begin();
  await until(() => w.told.length === 1);
  busy = new Promise<void>((go) => (begin = go));
  w.tag(3, session, "conductor");
  await new Promise((resolve) => setTimeout(resolve, 50));
  w.farWakes.receive(STUDIO, { reply_id: MSG(3), thread_id: MSG(1), session, host: "conductor", withdrawn: true, ask: true }, () => "");
  w.tag(4, session, "conductor");
  begin();
  await until(() => w.told.length === 2);
  expect(went).toEqual([2, 4].map((n) => `Can you look at the retry order? (${n})`));
  expect(w.told.map(({ wake }) => wake.reply_id)).toEqual([MSG(2), MSG(4)]);
});

test("an agent this Inbox started that only calls it is offered to a linked computer, and a tag wakes it; one the person started is neither", () => {
  const w = laptop();
  const project = w.store.ensureProject({ name: "harbor", root: w.root });
  for (const session of ["ses_grok_started", "ses_grok_own"]) w.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "grok", session, name: "Harbor helper" }, body: "Done." });
  const started = (session: string) => session === "ses_grok_started";
  const live = createInboxLiveSessions({ store: w.store, serverSession: "srv", resolveRoot: async (path) => path, started });
  const route = createInboxTagsRoute({ store: w.store, serverSession: "srv", live, json: (body) => Response.json(body), started, wokenHere: started });
  expect(farAgentRows({ sessions: route.liveHere() }).map((row) => [row.session, row.host, row.name, row.taggable])).toEqual([["ses_grok_started", "grok", "Harbor helper", true]]);
  expect(live.tagTargets(["ses_grok_started", "ses_grok_own"].map((session) => ({ host: "grok", session }))).map((tag) => tag.wakes)).toEqual([true, false]);
});

test("New message offers what a message wakes: not one in Conductor's cloud or one whose start failed; a resting one goes to a linked computer marked, for its New message only", () => {
  const w = laptop();
  const project = w.store.ensureProject({ name: "harbor", root: w.root });
  const wrote = { ses_grok: "grok", ses_failed: "grok", ses_conductor: "conductor" };
  for (const [session, host] of Object.entries(wrote)) w.store.sendMessage({ project_id: project.id, author: { kind: "agent", host, session }, body: "Done." });
  const started = (session: string) => session in wrote;
  const agent = (session: string, host: string, more: Partial<InboxStartedAgent> = {}): InboxStartedAgent => ({ session, host, project_id: project.id, started_at: "2026-12-28T09:00:00.000Z", name: `Thread of ${session}`, busy: false, ended: false, resting: false, ...more });
  const live = createInboxLiveSessions({ store: w.store, serverSession: "srv", resolveRoot: async (path) => path, started });
  const route = createInboxTagsRoute({ store: w.store, serverSession: "srv", live, json: (body) => Response.json(body), started, wokenHere: started, startedAgents: () => [agent("ses_grok", "grok", { busy: true }), agent("ses_failed", "grok", { ended: true }), agent("ses_conductor", "conductor"), agent("ses_resting", "claude-code", { resting: true }), agent("ses_gone", "claude-code", { resting: true, ended: true }), agent("ses_old", "claude-code")] });
  expect(route.offered().map((row) => [row.session, row.label, row.busy])).toEqual([["ses_grok", "Thread of ses_grok", true], ["ses_resting", "Thread of ses_resting", false]]);
  expect(farAgentRows({ sessions: route.liveHere() }).filter((row) => row.resting).map((row) => row.session)).toEqual(["ses_resting"]);
  const thread = w.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "pi", session: "ses_pi" }, body: "Which?" }).message.id;
  expect(route.taggable(thread, true).sessions.map((row) => row.session)).not.toContain("ses_resting");
});

describe("a far tag for a session this Inbox wakes itself", () => {
  test("goes into the Codex thread through codex queue once, and its delivery is told to the thread's computer", async () => {
    const w = laptop();
    expect(w.tag(2).kept).toBe(true);
    await until(() => w.queued().length === 1);
    const [argv] = w.queued();
    expect(argv![2]).toBe(`--thread=${THREAD}`);
    expect(argv![3]).toStartWith("--message=");
    expect(argv![3]).toContain("Can you look at the retry order? (2)");
    // Queued is not delivered: nothing is told until the thread's next turn calls an Inbox tool.
    expect(w.told).toEqual([]);
    await w.codex.sweep();
    expect(w.queued()).toHaveLength(1);

    w.tick(1_000);
    w.codex.noteToolCall(THREAD, w.tick(0));
    expect(w.told.map((t) => [t.wake.reply_id, t.session])).toEqual([[MSG(2), THREAD]]);
    expect(w.farWakes.pendingFor(THREAD)).toEqual([]);
    await w.codex.sweep();
    expect(w.queued()).toHaveLength(1);
    // Nothing of the far thread is written here.
    expect(w.store.message(MSG(2))).toBeNull();
    expect(w.store.thread(MSG(1))).toBeNull();
  });

  test("a linked computer's later reply in the same thread counts as later here, and whether the session has it", async () => {
    const w = laptop();
    w.tag(2);
    await new Promise((resolve) => setTimeout(resolve, 5));
    w.tag(3);
    expect(w.far.store.laterFor(MSG(2), THREAD)).toEqual([{ id: MSG(3), had: false }]);
    w.farWakes.delivered(THREAD, MSG(3));
    expect(w.far.store.laterFor(MSG(2), THREAD)).toEqual([{ id: MSG(3), had: true }]);
    expect(w.far.store.laterFor(MSG(3), THREAD)).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    w.tag(4, THREAD, "codex", { thread_id: MSG(9), command: { type: "reply", id: MSG(4), thread_id: MSG(9), reply_to: MSG(9), subject: "Other", body: "Another thread.", url: "http://studio/" } });
    expect(w.farWakes.wakesOf(THREAD)).toHaveLength(3);
    expect(w.far.store.laterFor(MSG(3), THREAD)).toEqual([]);
  });

  test("older replies that come with the newest one go into Codex in order, all or none across a restart, and never after the newest was taken", async () => {
    const w = laptop();
    const { command } = ((n: number) => ({ command: { type: "reply", id: MSG(n), thread_id: MSG(1), reply_to: MSG(1), subject: "Retry queue", body: `Can you look at the retry order? (${n})`, url: "http://studio/" } }))(2);
    const earlier = [{ reply_id: MSG(2), command }];
    expect(() => w.tag(3, THREAD, "codex", { earlier: [...earlier, { reply_id: MSG(4), command: null }] })).toThrow();
    expect(w.farWakes.pendingFor(THREAD)).toEqual([]);
    w.tag(3, THREAD, "codex", { earlier });
    w.tag(3, THREAD, "codex", { earlier });
    await until(() => w.queued().length === 2);
    expect(w.queued().map((argv) => /order\? \((\d)\)/.exec(argv[3]!)?.[1])).toEqual(["2", "3"]);
    expect(createInboxFarWakes({ dataDir: join(w.root, "data") }).waiting().map((wake) => wake.reply_id)).toEqual([MSG(2), MSG(3)]);

    w.tag(6, "ses_polls", "pi");
    w.farWakes.delivered("ses_polls", MSG(6));
    w.tag(6, "ses_polls", "pi", { earlier: [{ reply_id: MSG(2), command }] });
    expect(w.farWakes.pendingFor("ses_polls")).toEqual([]);
  });

  test("one taken back on the thread's computer before it went is never sent", async () => {
    const w = laptop();
    w.tag(3);
    w.farWakes.receive(STUDIO, { reply_id: MSG(3), thread_id: MSG(1), session: THREAD, host: "codex", withdrawn: true }, () => "");
    await new Promise((resolve) => setTimeout(resolve, 50));
    await w.codex.sweep();
    expect(w.queued()).toEqual([]);
    expect(w.told).toEqual([]);
  });

  test("not delivered there, given up, then handed to its agent again, alone or with a newer one: that agent is given it", () => {
    for (const along of [false, true]) {
      const w = laptop();
      const session = "ses_polls";
      w.tag(7, session, "pi");
      const far = w.farWakes.pendingFor(session)[0]!;
      w.farWakes.recordStuck(far);
      w.farWakes.receive(STUDIO, { reply_id: MSG(7), thread_id: MSG(1), session, host: "pi", withdrawn: true, ask: true }, () => "");
      expect(w.farWakes.pendingFor(session)).toEqual([]);
      if (along) w.tag(8, session, "pi", { replaces: true, restores: true, earlier: [{ reply_id: MSG(7), command: far.command }] });
      else w.tag(7, session, "pi", { replaces: true, restores: true });
      expect(w.farWakes.pendingFor(session).map((one) => one.reply_id)).toEqual(along ? [MSG(7), MSG(8)] : [MSG(7)]);
    }
  });

  test("a far wake for a session that polls is left to its poll, never added to the self-waking hosts' items", () => {
    const w = laptop();
    w.tag(4, "ses_claude_here", "claude-code");
    expect(w.far.store.pendingRepliesFor(new Set(["ses_claude_here"]), { tags: true }).get("ses_claude_here")).toBeUndefined();
    expect(w.far.store.wakingSessionsOfHost("claude-code").has("ses_claude_here")).toBe(false);
    w.tag(5);
    expect(w.far.store.pendingRepliesFor(new Set([THREAD]), { tags: true }).get(THREAD)?.map((m) => m.id)).toEqual([MSG(5)]);
    expect(w.far.store.wakingSessionsOfHost("codex").has(THREAD)).toBe(true);
  });
});

describe("a far tag for a cloud agent paired here", () => {
  test("is posted to its webhook once with the far thread's words, and the started run is told to the thread's computer", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-far-cloud-")));
    roots.push(root);
    const dataDir = join(root, "data");
    const store = InboxStore.open(dataDir);
    const farWakes = createInboxFarWakes({ dataDir });
    const told: string[] = [];
    const far = farWakeStore(store, farWakes, (wake, session) => told.push(`${wake.reply_id} ${session}`));
    const agent = { session: CLOUD, name: "Nightly fixer", preset: "other", url: "https://hooks.example.test/wake", key: "k", project_id: null, created_at: "2026-11-24T09:00:00.000Z", key_set_at: null, key_rejected_at: null, device_id: null } as InboxCloudAgent;
    const agents = { list: () => [agent], agent: (s: string) => (s === CLOUD ? agent : null), homeRoot: () => null, markKeyRejected: () => {} } as unknown as InboxCloudAgents;
    const posts: Record<string, unknown>[] = [];
    const cloud = createInboxCloudWake({
      store: far.store,
      agents,
      pin: () => {},
      threadUrl: (threadId) => `http://laptop/#thread=${threadId}`,
      gapMs: 0,
      log: () => {},
      fetch: (async (_url: string, init: { body: string }) => {
        posts.push(JSON.parse(init.body) as Record<string, unknown>);
        return new Response("{}", { status: 202 });
      }) as unknown as typeof fetch,
    });
    stops.push(() => cloud.stop());
    farWakes.receive(
      STUDIO,
      { reply_id: MSG(6), thread_id: MSG(1), session: CLOUD, host: "cloud-other", command: { type: "reply", id: MSG(6), thread_id: MSG(1), reply_to: MSG(1), subject: "Retry queue", body: "Nightly fixer, can you rerun the flaky job?", url: "http://studio/", tagged: { owner: "Claude Code" } } },
      () => "http://laptop/#thread",
    );
    await until(() => told.length === 1);
    expect(posts).toHaveLength(1);
    expect(JSON.stringify(posts[0])).toContain("Nightly fixer, can you rerun the flaky job?");
    expect(posts[0]!.thread).toEqual(expect.objectContaining({ id: MSG(1), subject: "Retry queue" }));
    expect(told).toEqual([`${MSG(6)} ${CLOUD}`]);
    await cloud.sweep();
    expect(posts).toHaveLength(1);
    expect(store.message(MSG(6))).toBeNull();
  });
});

describe("a far tag for a Claude Code cloud session paired here", () => {
  test("is queued into the session once through claude --cloud, and the started run is told to the thread's computer", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-far-cloud-session-")));
    roots.push(root);
    const dataDir = join(root, "data");
    const store = InboxStore.open(dataDir);
    const farWakes = createInboxFarWakes({ dataDir });
    const told: string[] = [];
    const far = farWakeStore(store, farWakes, (wake, session) => told.push(`${wake.reply_id} ${session}`));
    const agent = { session: CLOUD, name: "acme/api · fix-login", preset: "claude-environment", url: null, key: null, project_id: null, created_at: "2026-11-24T09:00:00.000Z", key_set_at: null, key_rejected_at: null, parent: "cloud.aaaaaaaaaaaa", remote: { kind: "claude-code", id: "cse_01Alpha000001" }, repo: "acme/api", branch: "fix-login" } as InboxCloudAgent;
    const agents = { list: () => [agent], agent: (s: string) => (s === CLOUD ? agent : null), homeRoot: () => null, markEnded: () => {}, reopened: () => {}, markKeyRejected: () => {} } as unknown as InboxCloudAgents;
    const runs: { args: string[]; stdin: string }[] = [];
    const waker = createClaudeCodeSessionWaker({
      onPath: () => true,
      run: async (args, stdin) => {
        runs.push({ args, stdin });
        return { kind: "exited", code: 0, stdout: JSON.stringify({ ok: true }) };
      },
    });
    const cloud = createInboxCloudWake({ store: far.store, agents, pin: () => {}, threadUrl: (threadId) => `http://laptop/#thread=${threadId}`, gapMs: 0, log: () => {}, sessionWakers: { "claude-code": waker } });
    stops.push(() => cloud.stop());
    farWakes.receive(
      STUDIO,
      { reply_id: MSG(6), thread_id: MSG(1), session: CLOUD, host: "cloud-claude-session", command: { type: "reply", id: MSG(6), thread_id: MSG(1), reply_to: MSG(1), subject: "Login fix", body: "Can you rebase onto main?", url: "http://studio/", tagged: { owner: "Claude Code" } } },
      () => "http://laptop/#thread",
    );
    await until(() => told.length === 1);
    expect(runs.map((run) => run.args)).toEqual([["-p", "--cloud", "cse_01Alpha000001", "--output-format", "json"]]);
    expect(runs[0]!.stdin).toContain("Can you rebase onto main?");
    expect(told).toEqual([`${MSG(6)} ${CLOUD}`]);
    await cloud.sweep();
    expect(runs).toHaveLength(1);
    expect(store.message(MSG(6))).toBeNull();
  });
});

describe("a far tag for an environment that starts sessions", () => {
  test("starts one session in the checkout here of the far thread's repository; with none here it says so and starts nothing", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-far-cloud-start-")));
    roots.push(root);
    const store = InboxStore.open(join(root, "data"));
    const farWakes = createInboxFarWakes({ dataDir: join(root, "data") });
    const told: string[] = [];
    const far = farWakeStore(store, farWakes, (wake, session) => told.push(`${wake.reply_id} ${session}`));
    const parent = { session: CLOUD, name: "Claude Code (Cloud)", preset: "claude-environment", url: null, key: null, project_id: null, created_at: "2026-11-24T09:00:00.000Z", key_set_at: null, key_rejected_at: null } as InboxCloudAgent;
    const list = [parent];
    const agents = {
      list: () => list,
      agent: (s: string) => list.find((a) => a.session === s) ?? null,
      homeRoot: () => null,
      markEnded: () => {},
      startedOf: (session: string, thread: string) => list.find((a) => a.parent === session && a.launched_for === thread),
      startCarries: () => {},
      reserve: (_parent: InboxCloudAgent, thread: string, folder: string) => {
        const made = { ...parent, session: "cloud.bbbbbbbbbbbb", name: "Claude Code", parent: CLOUD, remote: { kind: "claude-code", id: "" }, launched_for: thread, launch_root: folder } as InboxCloudAgent;
        list.push(made);
        return made;
      },
      launched: (session: string, id: string) => Object.assign(list.find((a) => a.session === session)!, { remote: { kind: "claude-code", id } }),
    } as unknown as InboxCloudAgents;
    const runs: { args: string[]; stdin: string; cwd?: string }[] = [];
    const waker = createClaudeCodeSessionWaker({
      onPath: () => true,
      run: async (args, stdin, _timeoutMs, cwd) => {
        runs.push({ args, stdin, cwd });
        return { kind: "exited", code: 0, stdout: "Created cloud session: Login fix\r\nView: https://claude.ai/code/session_01Far00000001\r\n" };
      },
    });
    const cloud = createInboxCloudWake({
      store: far.store,
      agents,
      pin: () => {},
      threadUrl: (threadId) => `http://laptop/#thread=${threadId}`,
      gapMs: 0,
      log: () => {},
      sessionWakers: { "claude-code": waker },
      repositoryOf: (item, session) => far.commandOf(item, session)?.repository ?? null,
      checkoutOf: async (repository) => (repository === "github.com/acme/api" ? root : null),
    });
    stops.push(() => cloud.stop());
    const other = { type: "reply", id: MSG(7), thread_id: MSG(2), reply_to: MSG(2), subject: "Docs", body: "Fix the docs.", url: "http://studio/", repository: "github.com/acme/docs" };
    farWakes.receive(STUDIO, { reply_id: MSG(7), thread_id: MSG(2), session: CLOUD, host: "cloud-claude-session", command: other }, () => "http://laptop/#thread");
    await until(() => far.store.message(MSG(7))?.cloud_wake?.stopped === true);
    expect(far.store.message(MSG(7))!.cloud_wake!.words).toContain("github.com/acme/docs isn't a project");
    farWakes.receive(
      STUDIO,
      { reply_id: MSG(6), thread_id: MSG(1), session: CLOUD, host: "cloud-claude-session", command: { type: "reply", id: MSG(6), thread_id: MSG(1), reply_to: MSG(1), repository: "github.com/acme/api", subject: "Login fix", body: "Take the flaky test.", url: "http://studio/", tagged: { owner: "Claude Code" } } },
      () => "http://laptop/#thread",
    );
    await until(() => told.length === 1);
    expect(runs.map((run) => [run.args[0], run.cwd])).toEqual([["--cloud", root]]);
    expect(runs[0]!.args[1]).toContain("Take the flaky test.");
    await cloud.sweep();
    expect(runs).toHaveLength(1);
  });
});

describe("a Ship note to a session on a linked computer, with Swarm off", () => {
  const ship = { type: "reply", id: MSG(7), thread_id: MSG(1), reply_to: MSG(1), subject: "Retry queue", body: "PR #12: CI failed on lint.", url: "http://studio/", moved: true, notice: SHIP_NOTE_WAKE_INSTRUCTION };
  const wake = (command: Record<string, unknown>): FarWake =>
    ({ reply_id: MSG(7), thread_id: MSG(1), session: CLOUD, host: "cloud-other", machine: STUDIO, received_at: "2026-11-24T09:00:00.000Z", command: farWakeCommand(command, { reply_id: MSG(7), thread_id: MSG(1) }, "http://laptop/")! }) as FarWake;

  test("is handed as the notice the thread's computer worded, as a Ship note on that computer is", () => {
    expect(farWakeCommand(ship, { reply_id: MSG(7), thread_id: MSG(1) }, "http://laptop/")).toMatchObject({ moved: true, notice: SHIP_NOTE_WAKE_INSTRUCTION, body: "PR #12: CI failed on lint." });
    // The note that questions moved has no notice line: it goes as before, with no `moved`.
    const movedNote = farWakeCommand({ ...ship, notice: undefined }, { reply_id: MSG(7), thread_id: MSG(1) }, "http://laptop/")!;
    expect(movedNote.moved).toBeUndefined();
  });

  test("goes to a cloud agent with its body alone (as that computer's own cloud wake sends it); a ghost notice keeps its line", () => {
    expect(farWakeItem(wake(ship)).body).toBe("PR #12: CI failed on lint.");
    expect(farWakeItem(wake({ ...ship, notice: "Codex wrote in the swarm's ghost thread." })).body).toBe("Codex wrote in the swarm's ghost thread.\n\nPR #12: CI failed on lint.");
  });
});

describe("the list a linked computer tags from (taggable-agents)", () => {
  test("offers a Codex thread this Inbox wakes, with the polling sessions", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-far-host-list-")));
    roots.push(root);
    const store = InboxStore.open(join(root, "data"));
    const live = createInboxLiveSessions({ store, serverSession: "srv", resolveRoot: async (path) => path });
    await live.seenWakeOnly(THREAD, "codex", root);
    (await live.pollStarted("ses_claude_here", "claude-code", { project_path: root, tags: true }))();
    const route = createInboxTagsRoute({ store, serverSession: "srv", live, json: (body, status) => Response.json(body, { status: status ?? 200 }) });
    const rows = route.liveHere();
    expect(rows.map((row) => [row.session, row.host, row.taggable])).toEqual(expect.arrayContaining([[THREAD, "codex", true], ["ses_claude_here", "claude-code", expect.any(Boolean)]]));
    // A cloud agent paired here, listed while this Inbox has a wake for it.
    live.pinCloud(CLOUD, root, "Nightly fixer", "cloud-other");
    const withWake = createInboxTagsRoute({ store, serverSession: "srv", live, json: (body) => Response.json(body), wokenHere: (session) => session === CLOUD });
    expect(withWake.liveHere().map((row) => row.session)).toContain(CLOUD);
  });
});

describe("review: a far wake's queued copy in Codex", () => {
  function queuingLaptop() {
    const w = laptop();
    return w;
  }
  test("taken back on the thread's computer after it was queued: nothing is taken out of Codex's queue (no proof the thread has it)", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-far-unqueue-")));
    roots.push(root);
    const dataDir = join(root, "data");
    mkdirSync(join(root, "bin"), { recursive: true });
    const cli = join(root, "bin", "codex");
    writeFileSync(cli, "#!/bin/sh\necho \"$@\" >> \"$(dirname \"$0\")/calls\"\ncat > /dev/null\n", { mode: 0o755 });
    const runs: string[][] = [];
    const environment: AgentEnvironment = {
      platform: "linux",
      homeDir: root,
      env: { PLANNOTATOR_TEST_SANDBOX: "1", CODEX_HOME: join(root, "codex"), PATH: process.env.PATH ?? "" },
      which: (command) => (command === "codex" ? cli : null),
      run: async (argv): Promise<AgentRunResult> => {
        runs.push([...argv]);
        const out = argv[1] === "--version" ? "codex-cli 0.178.0\n" : argv[1] === "queue" ? `Queued message 019b0000-0000-7000-8000-00000000000${runs.length} for thread ${THREAD}.\n` : "";
        return { exitCode: 0, timedOut: false, stdout: out, stderr: "" };
      },
    };
    const store = InboxStore.open(dataDir);
    const farWakes = createInboxFarWakes({ dataDir });
    const told: { wake: FarWake; session: string }[] = [];
    const far = farWakeStore(store, farWakes, (wake, session) => told.push({ wake, session }));
    const logs: string[] = [];
    let clock = Date.parse("2026-11-24T09:00:00.000Z");
    const codex = createInboxCodexWake({ store: far.store, environment, commandOf: (item, session) => far.commandOf(item, session)!, extraClis: [], now: () => clock, log: (line) => logs.push(line) });
    stops.push(() => codex.stop());
    farWakes.receive(STUDIO, { reply_id: MSG(2), thread_id: MSG(1), session: THREAD, host: "codex", command: { type: "reply", id: MSG(2), thread_id: MSG(1), reply_to: MSG(1), subject: "Retry queue", body: "Look at the retry order.", url: "http://studio/", tagged: { owner: "Claude Code" } } }, () => "");
    await until(() => runs.filter((a) => a[1] === "queue").length === 1);
    await codex.sweep();
    // Taken back there: the claim here is done with, and Codex's copy is not touched (the thread never had it).
    farWakes.receive(STUDIO, { reply_id: MSG(2), thread_id: MSG(1), session: THREAD, host: "codex", withdrawn: true }, () => "");
    await codex.sweep();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(logs.filter((l) => l.includes("queued copy"))).toEqual([]);
    // Delivered by its own turn: nothing taken out either.
    farWakes.receive(STUDIO, { reply_id: MSG(3), thread_id: MSG(1), session: THREAD, host: "codex", command: { type: "reply", id: MSG(3), thread_id: MSG(1), reply_to: MSG(1), subject: "Retry queue", body: "Second.", url: "http://studio/", tagged: { owner: "Claude Code" } } }, () => "");
    await until(() => runs.filter((a) => a[1] === "queue").length === 2);
    clock += 1_000;
    codex.noteToolCall(THREAD, clock);
    await codex.sweep();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(told.map((t) => t.wake.reply_id)).toEqual([MSG(3)]);
    expect(logs.filter((l) => l.includes("queued copy"))).toEqual([]);
    void queuingLaptop;
  });

  test("read whole on the thread's computer from a thread the other computer holds, and recorded by Codex: the copy queued here is taken out", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-far-unqueue-")));
    roots.push(root);
    const runs: string[][] = [];
    writeFileSync(join(root, "codex-cli"), "#!/bin/sh\ncat > /dev/null\n", { mode: 0o755 });
    const environment: AgentEnvironment = {
      platform: "linux",
      homeDir: root,
      env: { PLANNOTATOR_TEST_SANDBOX: "1", CODEX_HOME: join(root, "codex"), PATH: process.env.PATH ?? "" },
      which: (command) => (command === "codex" ? join(root, "codex-cli") : null),
      run: async (argv): Promise<AgentRunResult> => {
        runs.push([...argv]);
        const out = argv[1] === "--version" ? "codex-cli 0.178.0\n" : argv[1] === "queue" ? `Queued message fq-far for thread ${THREAD}.\n` : argv[0] === "/bin/sh" ? `{"id":1,"result":{}}\n{"id":2,"result":{"deleted":true}}\n` : "";
        return { exitCode: 0, timedOut: false, stdout: out, stderr: "" };
      },
    };
    const store = InboxStore.open(join(root, "data"));
    const farWakes = createInboxFarWakes({ dataDir: join(root, "data") });
    const far = farWakeStore(store, farWakes, () => {});
    const logs: string[] = [];
    const clock = Date.parse("2026-11-24T09:00:00.000Z");
    const codex = createInboxCodexWake({ store: far.store, environment, commandOf: (item, session) => far.commandOf(item, session)!, extraClis: [], now: () => clock, log: (line) => logs.push(line) });
    stops.push(() => codex.stop());
    farWakes.receive(STUDIO, { reply_id: MSG(2), thread_id: MSG(1), session: THREAD, host: "codex", command: { type: "reply", id: MSG(2), thread_id: MSG(1), reply_to: MSG(1), subject: "Retry queue", body: "Look at the retry order.", url: "http://studio/", tagged: { owner: "Claude Code" } } }, () => "");
    await until(() => runs.filter((a) => a[1] === "queue").length === 1);
    await codex.sweep();
    // The read here of the other computer's thread: that computer said which messages it showed whole (inbox-far-read.ts).
    const answer = { content: [{ type: "text" as const, text: `[${MSG(2)} · you] Look at the retry order.` }] };
    // Codex wrote the thread's rollout when the thread started.
    const dir = join(root, "codex", "sessions", "2026", "12", "17");
    const rollout = join(dir, `rollout-2026-12-17T09-00-00-${THREAD}.jsonl`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(rollout, `${JSON.stringify({ type: "session_meta", payload: { id: THREAD } })}\n`);
    codex.noteWholeRead(THREAD, [MSG(2)], { threadId: THREAD, callId: "call_far" }, answer);
    await codex.sweep();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(runs.some((a) => a[0] === "/bin/sh")).toBe(false);
    appendFileSync(rollout, `${JSON.stringify({ type: "response_item", payload: { type: "function_call_output", call_id: "call_far", output: answer.content[0]!.text } })}\n`);
    await until(() => logs.some((l) => l.includes("taken out")), 6_000);
    expect(runs.filter((a) => a[0] === "/bin/sh").map((a) => a.slice(3))).toEqual([[join(root, "codex-cli"), expect.stringContaining("plannotator-codex-unqueue-")]]);
  }, 10_000);
});
