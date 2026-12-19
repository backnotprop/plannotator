/**
 * A launched session's turn that ended in an error it wrote down (Claude Code's transcript; approval
 * "inbox-failed-turn-note"), on a real launch engine over a temp data dir with the engine's fake host. What each
 * test guards: the error becomes ONE note in the thread however often the sweep reads it, an Inbox restart
 * included; only a session this Inbox launched is ever read; the next good turn clears the run line and keeps the
 * note; a long, many-line error is one line of 300 characters at most, cut between words and never inside a link;
 * Try again sends the person's message to the session again (a plain reply a read had settled included), and the
 * old error never comes back after it. Claude Code's transcript reader: the last turn's error entry, every error
 * kind alike, a line cut short or a tool's result never mistaken for the turn's end, a capped, read-only read.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { codexResetReading } from "./inbox-limit-waits";
import { claudeLimitClock } from "./inbox-limit-clock";
import { createInboxLaunch } from "./inbox-launch";
import { CLAUDE_FOLDER_REAL_KEEP_MS, CLAUDE_TRANSCRIPT_TAIL_BYTES, claudeCallOpenOf, claudeFolderReals, claudeTranscriptOutput, claudeTranscriptPath, claudeTranscriptTurnError, claudeTurnErrorOf } from "./inbox-launch-claude";
import { launchTurnErrorNote, type LaunchTurnError } from "./inbox-launch-host";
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

async function until(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(5);
  expect(check()).toBe(true);
}

function world(agent = FAKE) {
  const root = mkdtempSync(join(tmpdir(), "plannotator-turn-error-"));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const folder = join(root, "project");
  for (const dir of [dataDir, home, folder]) mkdirSync(dir, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", "1");
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const clock = { now: Date.parse("2026-11-11T15:00:00.000Z") };
  const store = InboxStore.open(dataDir, { now: () => new Date(clock.now) });
  const project = store.ensureProject({ name: "project", root: folder });
  /** What the fake session's last turn ended in, by session; and every session the engine asked about. */
  const errors = new Map<string, LaunchTurnError | null>();
  const asked: string[] = [];
  const fake = fakeLaunchHost({ agent });
  fake.host.turnError = (_launch, session) => (asked.push(session), errors.get(session) ?? null);
  const engine = () => {
    const made = createInboxLaunch({
      store,
      live: { runStateOf: () => null },
      dataDir,
      serverSession: "srv",
      homeDir: home,
      platform: "darwin",
      loginEnv: async () => ({ HOME: home, PATH: "" }),
      ownEnv: () => ({ HOME: home, PATH: "" }),
      installDirs: [],
      displayFolder: (path) => path,
      readBody: async (req) => (await req.json()) as Record<string, unknown>,
      json: (body, status = 200) => Response.json(body, { status }),
      onChange: () => {},
      selfCommand: ["plannotator"],
      hosts: () => [fake.host],
      now: () => clock.now,
    });
    restore.push(() => made.stop());
    return made;
  };
  let launch = engine();
  const post = (id: string, action: string) =>
    launch.route(
      new Request(`http://127.0.0.1/api/inbox/launch/${id}/${action}`, { method: "POST", headers: { Origin: "http://127.0.0.1", Host: "127.0.0.1" }, body: JSON.stringify({ serverSession: "srv" }) }),
      `/api/inbox/launch/${id}/${action}`,
      "local",
    );
  /** A New message that started the fake agent, which took it and is idle. */
  const started = async (body = "Tidy the readme.") => {
    const target = launch.target({ launch: { agent, project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body, resolveProject: async () => project });
    const root = store.startPersonThread({ project_id: project.id, body, to: prepared.to, idempotency_key: `send-${body}`, thread_name: agent === FAKE ? "Tidy" : body, launch: prepared.launch }).message;
    launch.begin(root);
    await until(() => !!store.message(root.id)!.launch!.session_ref);
    const session = store.message(root.id)!.to!.session;
    fake.poll(session, true, clock.now);
    store.recordDelivery(root.id, { host: agent, session });
    fake.poll(session, false, clock.now);
    return { root: store.message(root.id)!, session, launchId: prepared.launch.id };
  };
  const notes = (root: InboxMessage) =>
    store
      .threadMessageIds(root.thread_id)
      .map((id) => store.message(id)!)
      .filter((m) => m.author.kind === "agent");
  return { store, clock, project, fake, errors, asked, started, notes, post, launch: () => launch, restart: () => (launch.stop(), (launch = engine())) };
}

describe("a turn waiting for plan capacity", () => {
  for (const agent of ["codex", "claude-code"] as const) {
    test(agent + ": two full windows, a restart, a deliberate stop, then only one delivery per remaining session", async () => {
      const w = world(agent);
      const own = [await w.started("One"), await w.started("Two"), await w.started("Stop me")];
      for (const { root, session } of own) w.errors.set(session, { key: session, limit: true, text: "You've hit your session limit", item: root.id, at: w.clock.now });
      const later = new Date(w.clock.now + 600000).toISOString();
      const sweep = () => w.launch().sweep(false);
      const room = () => w.launch().observeLimits(agent, { at: w.clock.now, windows: [{ used: 5, window: "five_hour", end: null }, { used: 88, window: "week", end: later }] });
      const pending = () => own.map(t => w.store.pendingReplies(t.session).map(m => m.body));
      sweep();
      w.launch().observeLimits(agent, { at: w.clock.now, windows: [{ used: 100, window: "five_hour", end: new Date(w.clock.now + 10000).toISOString() }, { used: 100, window: "week", end: later }] });
      sweep();
      for (const { root } of own) expect(await w.launch().runOf(root.id)).toMatchObject({ state: "waiting_limit", limit_wait: { resets_at: later } });
      w.restart();
      sweep();
      expect(pending()).toEqual([[],[],[]]);
      await w.post(own[2]!.launchId, "stop");
      w.clock.now += 2000;
      room();
      sweep();
      room();
      sweep();
      expect(pending()).toEqual([["One"], [], []]);
      w.clock.now += 2000;
      sweep();
      expect(pending()).toEqual([["One"], ["Two"], []]);
      for (const { root, session } of own.slice(0, 2)) w.store.recordDelivery(root.id, { host: agent, session });
      sweep();
      w.restart();
      room();
      sweep();
      const waves = own.map(t => w.store.message(t.root.id)?.launch?.limit_resumed?.wave);
      expect(waves[0]).toBeTruthy();
      expect(waves).toEqual([waves[0],waves[0],undefined]);
      expect(pending()).toEqual([[],[],[]]);
      expect(w.launch().limitCount(agent)).toBe(0);
    });
  }

  test("an immediate second refusal stays waiting without a false recovery or a failure note", async () => {
    const w = world("claude-code");
    const { root, session } = await w.started();
    const sweep = () => w.launch().sweep(false);
    const refused = (key: string) => {
      w.errors.set(session, { key, limit: true, text: "You've hit your session limit", item: root.id, at: w.clock.now });
      sweep();
    };
    refused("first");
    w.clock.now += 2000;
    w.launch().observeLimits("claude-code", { at: w.clock.now, windows: [{ used: 0, window: "five_hour", end: null }] });
    sweep();
    expect(w.store.pendingReplies(session).map(m => m.id)).toEqual([root.id]);
    w.store.recordDelivery(root.id, { host: "claude-code", session });
    w.clock.now += 100;
    refused("second");
    expect(await w.launch().runOf(root.id)).toMatchObject({ state: "waiting_limit" });
    expect(w.store.message(root.id)?.launch?.limit_resumed).toBeUndefined();
    expect(w.notes(root)).toHaveLength(0);
    w.restart();
    w.clock.now += 10000;
    sweep();
    expect(w.store.pendingReplies(session)).toHaveLength(0);
    expect(w.launch().limitCount("claude-code")).toBe(1);
  });

  test("thirteen agents, a simultaneous reset and clock tick, then a second tick in every second", async () => {
    const w = world("codex");
    const jobs = [];
    for (let i = 0; i < 13; i++) jobs.push(await w.started("Review file " + i));
    for (const { root, session } of jobs) {
      w.errors.set(session, { key: session, limit: true, text: "Usage limit reached", item: root.id, at: w.clock.now });
    }
    const sweep = () => w.launch().sweep(false);
    const end = new Date(w.clock.now + 60_000).toISOString();
    sweep();
    w.launch().observeLimits("codex", { at: w.clock.now, windows: [{ used: 100, end, window: "five_hour" }] });
    sweep();
    expect(w.launch().limitCount("codex")).toBe(13);
    w.clock.now += 60_000;
    const times = new Set<number>();
    const sent: string[] = [];
    for (let i = 0; i < 60; i++) {
      if (i === 11) w.restart();
      w.launch().observeLimits("codex", { reset: true, at: w.clock.now, windows: [{ used: 0, window: "five_hour", end: null }] });
      sweep();
      sweep();
      for (const { root, session } of jobs) {
        for (const item of w.store.pendingReplies(session)) {
          expect(item.id).toBe(root.id);
          times.add(Math.floor(w.clock.now / 1000));
          sent.push(item.id);
          w.store.recordDelivery(item.id, { host: "codex", session });
        }
      }
      sweep();
      w.clock.now += 500;
    }
    expect(times.size).toBe(13);
    expect(sent.sort()).toEqual(jobs.map(t => t.root.id).sort());
    const resumed = jobs.map(t => w.store.message(t.root.id)?.launch?.limit_resumed);
    expect(new Set(resumed.map(t => t?.wave)).size).toBe(1);
    expect(resumed.every(t => t?.by === "reset")).toBe(true);
  });

  test("a coordinator tell is delivered again, never an older person message or a watch notice", async () => {
    const w = world("codex");
    const { root, session } = await w.started();
    const follow = w.store.tellAsCoordinator(root.id, {
      body: "Check the changelog.", to: { host: "codex", session },
      coordinator_note: { coordinator: "crd_1", name: "Release week", host: "claude-code", kind: "tell" }
    })!;
    w.store.recordDelivery(follow.id, { host: "codex", session });
    w.errors.set(session, { key: "limit", limit: true, text: "Limit", item: follow.id, at: w.clock.now });
    w.launch().sweep(false);
    expect(w.launch().limitCount("codex")).toBe(1);
    w.clock.now += 2000;
    w.launch().observeLimits("codex", { at: w.clock.now, windows: [{ used: 20, end: null, window: "week" }] });
    w.launch().sweep(false);
    expect(w.store.pendingReplies(session).map(r => r.id)).toEqual([follow.id]);
    w.store.recordDelivery(follow.id, { host: "codex", session });
    w.launch().sweep(false);
    const watch = w.store.tellAsCoordinator(root.id, {
      body: "One check passed.", to: { host: "codex", session },
      coordinator_note: { coordinator: "crd_1", name: "Release week", host: "claude-code", kind: "watch" }
    })!;
    w.store.recordDelivery(watch.id, { host: "codex", session });
    w.errors.set(session, { key: "internal", limit: true, text: "Limit", item: watch.id, at: w.clock.now });
    w.launch().sweep(false);
    expect(w.launch().limitCount("codex")).toBe(0);
    expect(w.store.pendingReplies(session)).toEqual([]);
  });

  test("the saved return time wakes a Claude delivery without an open window or a new reading", async () => {
    const w = world("claude-code");
    const { root, session } = await w.started();
    w.errors.set(session, { key: "first", limit: true, text: "You've hit your session limit", item: root.id, at: w.clock.now });
    w.launch().sweep(false);
    const end = new Date(w.clock.now + 60000).toISOString();
    w.launch().observeLimits("claude-code", { at: w.clock.now, windows: [{ used: 100, end, window: "five_hour" }] });
    w.launch().sweep(false);
    w.restart();
    w.clock.now += 59999;
    w.launch().sweep(false);
    expect(w.store.pendingReplies(session)).toHaveLength(0);
    w.clock.now++;
    w.launch().sweep(false);
    expect(w.store.pendingReplies(session).map(r => r.id)).toEqual([root.id]);
    w.store.recordDelivery(root.id, { host: "claude-code", session });
    w.launch().sweep(false);
    expect(w.store.message(root.id)?.launch?.limit_resumed?.by).toBe("time");
  });

  test("a missing window time, stale reading or different Claude login never releases a waiting agent", async () => {
    const w = world("claude-code");
    const { root, session } = await w.started();
    w.errors.set(session, { key: "first", limit: true, text: "You've hit your Opus limit", item: root.id, at: w.clock.now });
    w.launch().sweep(false);
    const read = (login: string, used: number, age = 0) => {
      w.launch().observeLimits("claude-code", { at: w.clock.now - age, login, windows: [{ used, end: null, model: "opus", window: "week" }] });
      w.launch().sweep(false);
    };
    read("own", 0, 60000);
    expect(w.store.pendingReplies(session)).toHaveLength(0);
    read("own", 100);
    w.clock.now += 600000;
    read("other", 0);
    expect(w.store.pendingReplies(session)).toHaveLength(0);
    read("own", 3);
    expect(w.store.pendingReplies(session).map(r => r.id)).toEqual([root.id]);
  });

  test("Claude ties a plan refusal after a tool call to its own Inbox prompt, never quoted text or an earlier prompt", () => {
    const id = "msg_01M9XFS17Q26XYTC6Z28WN9HZ6";
    const text = "Plannotator Inbox: Task (" + id + ")\nWork";
    const prompt = (content: unknown) => JSON.stringify({ type: "user", message: { content } });
    const end = JSON.stringify({ type: "assistant", uuid: "fail", isApiErrorMessage: true, message: {content: "You've hit your weekly limit"} });
    const result = prompt([{ type: "tool_result", content: "done" }]);
    expect(claudeTurnErrorOf([prompt(text), result, end].join("\n"))?.item).toBe(id);
    expect(claudeTurnErrorOf([prompt(text), prompt("Quoted:\n" + text), end].join("\n"))?.item).toBeUndefined();
    expect(claudeTurnErrorOf([result, end].join("\n"))?.item).toBeUndefined();
    expect(claudeTurnErrorOf([result, end].join("\n"), true)?.promptOutsideTail).toBe(true);
    expect(claudeTurnErrorOf([prompt("A terminal prompt"), result, end].join("\n"), true)?.promptOutsideTail).toBeUndefined();
  });
});

const CREDIT = "Credit balance too low · Add funds: https://platform.claude.com/settings/billing";

describe("a launched session's turn that ended in an error", () => {
  test("one note from the session in the shared sentence, however often it is read, an Inbox restart included", async () => {
    const w = world();
    const { root, session } = await w.started();
    w.errors.set(session, { key: "e-1", text: CREDIT, at: w.clock.now });
    for (let i = 0; i < 3; i++) w.launch().sweep(i % 2 === 0);
    expect(w.notes(root).map((m) => m.body)).toEqual([launchTurnErrorNote("Fake Agent", CREDIT)]);
    expect(w.notes(root)[0]!.body).toBe(`Fake Agent's turn ended with an error: ${CREDIT}`);
    expect(w.notes(root)[0]!.author).toMatchObject({ kind: "agent", host: FAKE, session, name: "Fake Agent" });
    // Marked for the window's notification: one note, so one notice (the window notifies on its first line only).
    expect(w.notes(root)[0]!.turn_error).toBe(true);
    expect(await w.launch().runOf(root.id)).toMatchObject({ state: "failed", turn_error: true });

    // The Inbox starts again with the transcript unchanged: the line is back, the note is not written twice.
    w.restart();
    w.launch().sweep(false);
    expect(w.notes(root)).toHaveLength(1);
    expect(await w.launch().runOf(root.id)).toMatchObject({ state: "failed", turn_error: true });
  });

  test("only a session this Inbox launched is read: never another session, nor the one a moved root went to", async () => {
    const w = world();
    const { session } = await w.started();
    // The same agent's session the person started themselves, writing in its own thread.
    w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: FAKE, session: "theirs", name: "Fake Agent" }, body: "Hi.", idempotency_key: "theirs" });
    w.errors.set("theirs", { key: "e-x", text: "nope", at: w.clock.now });
    w.launch().sweep(true);
    expect(new Set(w.asked)).toEqual(new Set([session]));
  });

  test("the next good turn clears the line and keeps the note", async () => {
    const w = world();
    const { root, session } = await w.started();
    w.errors.set(session, { key: "e-1", text: "Rate limited.", at: w.clock.now });
    w.launch().sweep(false);
    expect((await w.launch().runOf(root.id))?.turn_error).toBe(true);
    // The person writes again; the session takes it and works: the line says it works.
    const reply = w.store.sendReply(w.notes(root)[0]!.id, { words: "Try now.", idempotency_key: "r1" }).reply;
    w.fake.poll(session, true, w.clock.now);
    w.store.recordDelivery(reply.id, { host: FAKE, session });
    w.launch().sweep(false);
    expect((await w.launch().runOf(root.id))?.state).toBe("working");
    // It ends well: no line; the note is still there.
    w.errors.set(session, null);
    w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: FAKE, session, name: "Fake Agent" }, body: "Done.", reply_to: reply.id, idempotency_key: "done" });
    w.fake.poll(session, false, w.clock.now);
    w.launch().sweep(false);
    expect(await w.launch().runOf(root.id)).toBeNull();
    expect(w.notes(root).map((m) => m.body)).toEqual(["Fake Agent's turn ended with an error: Rate limited.", "Done."]);
  });

  test("Try again sends the person's message to the session again, and the old error never comes back", async () => {
    const w = world();
    const { root, session, launchId } = await w.started();
    // A plain reply the session took (a read settled it), whose turn ended in the error.
    const answer = w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: FAKE, session, name: "Fake Agent" }, body: "Which file?", reply_to: root.id, idempotency_key: "a1" }).message;
    const reply = w.store.sendReply(answer.id, { words: "The readme.", idempotency_key: "r1" }).reply;
    w.store.recordDelivery(reply.id, { host: FAKE, session });
    expect(w.store.pendingReplies(session)).toEqual([]);
    w.errors.set(session, { key: "e-1", text: "Overloaded.", at: w.clock.now });
    w.launch().sweep(false);

    const answered = (await (await w.post(launchId, "retry"))!.json()) as { run: { state: string } | null };
    expect(answered.run?.state).not.toBe("failed");
    expect(w.store.pendingReplies(session).map((m) => m.id)).toEqual([reply.id]);
    expect(w.store.message(reply.id)!.delivery).toBeUndefined();
    // The transcript still ends in that error until the message goes in: it stands for nothing now.
    w.launch().sweep(false);
    expect((await w.launch().runOf(root.id))?.turn_error).toBeUndefined();
    // It goes in once, and a new error is a new note.
    w.store.recordDelivery(reply.id, { host: FAKE, session });
    expect(w.store.pendingReplies(session)).toEqual([]);
    w.errors.set(session, { key: "e-2", text: "Overloaded again.", at: w.clock.now });
    w.launch().sweep(false);
    expect(w.notes(root).map((m) => m.body).filter((b) => b.includes("turn ended"))).toHaveLength(2);
    expect((await w.launch().runOf(root.id))?.turn_error).toBe(true);
  });
});

// #2788: the sweep runs every second, window or not, and Claude Code's read of a turn error is file calls in the
// person's folder and Claude's (a slow disk holds the whole Inbox on each). `asked` counts the host's reads.
describe("the sweep reads an idle session's turn error only when there is a reason", () => {
  test("an idle session with nothing new is read once, then at growing gaps of at most 10 s", async () => {
    const w = world();
    const { session } = await w.started();
    w.asked.length = 0;
    for (let i = 0; i < 50; i++) w.launch().sweep(false);
    expect(w.asked).toHaveLength(1);

    // A minute idle, a sweep a second: about one read in seven, never more than 10 s apart.
    const at: number[] = [];
    const start = w.clock.now;
    for (let i = 0; i < 60; i++) {
      w.clock.now += 1_000;
      const before = w.asked.length;
      w.launch().sweep(false);
      if (w.asked.length > before) at.push(w.clock.now - start);
    }
    expect(at.length).toBeLessThanOrEqual(10);
    expect(Math.max(...at.map((t, i) => t - (at[i - 1] ?? 0)))).toBeLessThanOrEqual(10_000);
    expect(new Set(w.asked)).toEqual(new Set([session]));
  });

  // The Claude Code mod looks at its own state once a second and says only a change: a turn shorter than that (a
  // credit or sign-in error returns at once) is never said busy, and its idle spell never moves.
  test("a turn too short to be said busy: noted by the next sweep after the session takes the message, as before", async () => {
    const w = world();
    const { root, session } = await w.started();
    // A while idle first: the reads are 10 s apart by now.
    for (let i = 0; i < 30; i++) {
      w.clock.now += 1_000;
      w.launch().sweep(false);
    }
    // A reply goes in and fails at once, between two sweeps.
    const reply = w.store.sendReply(root.id, { words: "Go on.", idempotency_key: "r-1" }).reply;
    w.store.recordDelivery(reply.id, { host: FAKE, session });
    w.errors.set(session, { key: "e-1", text: "Credit balance too low.", at: w.clock.now });
    w.clock.now += 1_000;
    w.launch().sweep(false);
    expect(w.notes(root)).toHaveLength(1);

    // A tag in another thread goes in (nothing in this thread moves) and fails just after the sweep that saw it.
    for (let i = 0; i < 30; i++) {
      w.clock.now += 1_000;
      w.launch().sweep(false);
    }
    w.fake.took(session);
    w.clock.now += 1_000;
    w.launch().sweep(false);
    w.errors.set(session, { key: "e-2", text: "Overloaded.", at: w.clock.now + 500 });
    let waited = 0;
    while (w.notes(root).length < 2 && waited < 30) {
      w.clock.now += 1_000;
      waited += 1;
      w.launch().sweep(false);
    }
    expect(waited).toBeLessThanOrEqual(1);
  });

  test("a turn too short to be said busy that ends well clears the line by the next sweep", async () => {
    const w = world();
    const { root, session } = await w.started();
    w.errors.set(session, { key: "e-1", text: "Rate limited.", at: w.clock.now });
    w.launch().sweep(false);
    expect((await w.launch().runOf(root.id))?.turn_error).toBe(true);
    for (let i = 0; i < 30; i++) {
      w.clock.now += 1_000;
      w.launch().sweep(false);
    }
    // The person replies; it goes in, answers and ends well at once, never said busy.
    const reply = w.store.sendReply(w.notes(root)[0]!.id, { words: "Try now.", idempotency_key: "r-1" }).reply;
    w.store.recordDelivery(reply.id, { host: FAKE, session });
    w.fake.took(session);
    w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: FAKE, session, name: "Fake Agent" }, body: "Done.", reply_to: reply.id, idempotency_key: "done" });
    w.errors.set(session, null);
    w.clock.now += 1_000;
    w.launch().sweep(false);
    expect((await w.launch().runOf(root.id))?.turn_error).toBeUndefined();
  });

  test("Try again, read long after the error, fails again at once: noted by the next sweep", async () => {
    const w = world();
    const { root, session, launchId } = await w.started();
    w.errors.set(session, { key: "e-1", text: "Credit balance too low.", at: w.clock.now });
    w.launch().sweep(false);
    for (let i = 0; i < 30; i++) {
      w.clock.now += 1_000;
      w.launch().sweep(false);
    }
    expect((await w.post(launchId, "retry"))!.status).toBe(200);
    w.launch().sweep(false);
    expect((await w.launch().runOf(root.id))?.turn_error).toBeUndefined();
    // It goes in (the mod's `delivered`) and fails again at once.
    const again = w.store.pendingReplies(session).map((m) => m.id);
    expect(again).toHaveLength(1);
    w.store.recordDelivery(again[0]!, { host: FAKE, session });
    w.fake.took(session);
    w.errors.set(session, { key: "e-2", text: "Credit balance too low.", at: w.clock.now });
    w.clock.now += 1_000;
    w.launch().sweep(false);
    expect((await w.launch().runOf(root.id))?.turn_error).toBe(true);
  });

  test("Try again on a turn said busy, then idle: the new error is a new note", async () => {
    const w = world();
    const { root, session, launchId } = await w.started();
    w.errors.set(session, { key: "e-1", text: "Overloaded.", at: w.clock.now });
    w.launch().sweep(false);
    await w.post(launchId, "retry");
    w.launch().sweep(false);
    w.clock.now += 1_000;
    w.fake.poll(session, true, w.clock.now);
    w.errors.set(session, { key: "e-2", text: "Overloaded again.", at: w.clock.now });
    w.clock.now += 1_000;
    w.fake.poll(session, false, w.clock.now);
    w.launch().sweep(false);
    expect(w.notes(root).map((m) => m.body).filter((b) => b.includes("turn ended"))).toHaveLength(2);
  });

  test("a turn that ends is read on that sweep; an error written with no turn seen, within 10 s", async () => {
    const w = world();
    const { root, session } = await w.started();
    for (let i = 0; i < 30; i++) {
      w.clock.now += 1_000;
      w.launch().sweep(false);
    }
    // A whole turn between two sweeps (the session said busy, then idle): the next sweep reads it.
    w.clock.now += 300;
    w.fake.poll(session, true, w.clock.now);
    w.errors.set(session, { key: "e-1", text: "Rate limited.", at: w.clock.now });
    w.clock.now += 300;
    w.fake.poll(session, false, w.clock.now);
    w.launch().sweep(false);
    expect(w.notes(root)).toHaveLength(1);

    // The transcript changes while the Inbox saw no turn at all (a connection that never says busy).
    for (let i = 0; i < 30; i++) {
      w.clock.now += 1_000;
      w.launch().sweep(false);
    }
    w.errors.set(session, { key: "e-2", text: "Overloaded.", at: w.clock.now });
    let waited = 0;
    while (w.notes(root).length < 2 && waited < 60) {
      w.clock.now += 1_000;
      waited += 1;
      w.launch().sweep(false);
    }
    expect(w.notes(root)).toHaveLength(2);
    expect(waited).toBeLessThanOrEqual(10);
  });

  test("a session that went away and came back is read at once", async () => {
    const w = world();
    const { root, session } = await w.started();
    w.launch().sweep(false);
    w.fake.ended(session);
    w.launch().sweep(false);
    // Back (a respawn), idle, the same instant: no wait from before applies.
    w.errors.set(session, { key: "e-1", text: "Credit balance too low.", at: w.clock.now });
    w.fake.poll(session, false, w.clock.now);
    w.launch().sweep(false);
    expect(w.notes(root)).toHaveLength(1);
  });
});

describe("a launch folder's real path (the turn-error read)", () => {
  test("looked up once a minute, a folder not on disk too; one that appears is seen after that", () => {
    const calls: string[] = [];
    let clock = 0;
    const onDisk = new Set(["/work/here"]);
    const real = claudeFolderReals({
      realpath: (path) => {
        calls.push(path);
        if (!onDisk.has(path)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        return `/real${path}`;
      },
      now: () => clock,
    });
    for (let i = 0; i < 20; i++) {
      expect(real("/work/here")).toBe("/real/work/here");
      expect(real("/home/dev/elsewhere")).toBe("/home/dev/elsewhere");
      clock += 2_000;
    }
    expect(calls).toEqual(["/work/here", "/home/dev/elsewhere"]);
    onDisk.add("/home/dev/elsewhere");
    clock = CLAUDE_FOLDER_REAL_KEEP_MS;
    expect(real("/home/dev/elsewhere")).toBe("/real/home/dev/elsewhere");
    expect(calls).toHaveLength(3);
  });
});

describe("the note's words", () => {
  test("a long error of many lines is one line of 300 characters at most, cut between words, never inside a link", () => {
    const words = `${"The request could not be completed\nbecause ".repeat(6)}see https://platform.claude.com/settings/billing?from=inbox for more`;
    const note = launchTurnErrorNote("Claude Code", words);
    const shown = note.slice("Claude Code's turn ended with an error: ".length);
    expect(note).not.toContain("\n");
    expect([...shown].length).toBeLessThanOrEqual(300);
    expect(shown.endsWith("…")).toBe(true);
    expect(shown).not.toContain("https://platform.claude.com/settings/bil");
    expect(shown.slice(0, -1).trimEnd().endsWith("see")).toBe(true);
    // Through a word only when that word fills most of the room.
    expect(launchTurnErrorNote("Pi", "x".repeat(400)).endsWith(`${"x".repeat(299)}…`)).toBe(true);
  });
});

describe("a working turn gone silent, by the host's transcript read (Claude Code's)", () => {
  test("no transcript found can't tell: no output time, never silent; one found counts from its last write, unless a call is open", async () => {
    const w = world();
    const { root, session } = await w.started();
    let output: { at: number; callOpen: boolean } | null = null;
    w.fake.host.output = () => output;
    w.fake.poll(session, true, w.clock.now);
    w.clock.now += 12 * 60_000;
    const quiet = await w.launch().runOf(root.id);
    expect(quiet?.state).toBe("working");
    expect(quiet?.last_output_at).toBeUndefined();
    expect(quiet?.silent).toBeUndefined();
    const signature = w.launch().signature();
    // A tool call written 11 min ago and not answered (a Plannotator review waiting on the person): not silent.
    output = { at: w.clock.now - 11 * 60_000, callOpen: true };
    expect((await w.launch().runOf(root.id))?.silent).toBeUndefined();
    expect(w.launch().signature()).toBe(signature);
    // Nothing open: silent, and the windows' signature changes with it.
    output = { at: w.clock.now - 11 * 60_000, callOpen: false };
    expect(await w.launch().runOf(root.id)).toMatchObject({ state: "working", last_output_at: new Date(output.at).toISOString(), silent: true });
    expect(w.launch().signature()).not.toBe(signature);
    // It writes again: not silent, and the signature is back.
    output = { at: w.clock.now - 60_000, callOpen: false };
    expect((await w.launch().runOf(root.id))?.silent).toBeUndefined();
    expect(w.launch().signature()).toBe(signature);
  });
});

describe("Claude Code's transcript", () => {
  const entry = (record: Record<string, unknown>) => JSON.stringify(record);
  const prompt = (text: string) => entry({ type: "user", uuid: "u-1", message: { role: "user", content: text } });
  const failed = (error: string, text: string, uuid = "a-err") =>
    entry({ type: "assistant", uuid, timestamp: "2026-11-11T15:00:00.000Z", isApiErrorMessage: true, error, message: { model: "<synthetic>", role: "assistant", content: [{ type: "text", text }] } });
  const good = entry({ type: "assistant", uuid: "a-ok", message: { role: "assistant", content: [{ type: "text", text: "Done." }] } });

  test("the last turn's error entry, every error kind alike, with the entry's own words", () => {
    for (const kind of ["billing_error", "rate_limit", "authentication_failed", "overloaded", "server_error", "a_kind_added_later"]) {
      const found = claudeTurnErrorOf([prompt("hi"), failed(kind, `words for ${kind}`), entry({ type: "system", subtype: "turn_duration" }), ""].join("\n"));
      expect(found).toEqual({ key: "a-err", text: `words for ${kind}`, at: Date.parse("2026-11-11T15:00:00.000Z") });
    }
  });

  test("a turn that ended well, or a prompt after the error, is no error; a tool's result goes on with the turn", () => {
    expect(claudeTurnErrorOf([prompt("hi"), failed("rate_limit", "x"), prompt("again"), good].join("\n"))).toBeNull();
    // A limit of the person's plan, which a banked reset helps; not a server slowdown or a spend limit, all `rate_limit`.
    const limited = (words: string) => claudeTurnErrorOf([prompt("hi"), failed("rate_limit", words)].join("\n"))?.limit === true;
    expect(["You've hit your session limit · resets 7:27pm", "You've hit your weekly limit · resets Dec 19", "You've hit your Opus limit", "You've reached your Fable limit for this week."].map(limited)).toEqual([true, true, true, true]);
    expect(["Server is temporarily limiting requests (not your usage limit)", "Request rejected (429)", "You've hit your monthly spend limit · /usage-credits to raise it", "You've hit your org's monthly usage limit", "You've hit your fast limit"].map(limited)).toEqual([false, false, false, false, false]);
    expect(claudeTurnErrorOf([failed("rate_limit", "x"), prompt("again")].join("\n"))).toBeNull();
    const toolResult = entry({ type: "user", uuid: "u-2", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }] } });
    expect(claudeTurnErrorOf([prompt("hi"), failed("server_error", "API Error: 500"), toolResult].join("\n"))?.text).toBe("API Error: 500");
  });

  test("output: missing can't tell; a tool_use with no result after it is an open call, until its result or the next prompt", () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-transcript-open-"));
    restore.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "s.jsonl");
    expect(claudeTranscriptOutput(path)).toBeNull();
    const use = (id: string) => entry({ type: "assistant", uuid: `a-${id}`, message: { role: "assistant", content: [{ type: "tool_use", id, name: "ExitPlanMode", input: {} }] } });
    const result = (id: string) => entry({ type: "user", uuid: `r-${id}`, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
    writeFileSync(path, `${[prompt("plan it"), use("t1"), result("t1"), use("t2")].join("\n")}\n`);
    expect(claudeTranscriptOutput(path)).toMatchObject({ callOpen: true });
    appendFileSync(path, `${result("t2")}\n${good}\n`);
    expect(claudeTranscriptOutput(path)).toMatchObject({ callOpen: false });
    // A turn cut short with its call never answered: the next prompt begins a new turn.
    appendFileSync(path, `${use("t3")}\n${prompt("next")}\n`);
    expect(claudeTranscriptOutput(path)).toMatchObject({ callOpen: false });
    expect(claudeCallOpenOf([use("t4"), result("t4")].join("\n"), true)).toBe(true);
  });

  test("output: a user entry with a tool result and text is results, not the prompt: a parallel call still unanswered is open", () => {
    const both = entry({ type: "assistant", uuid: "a-ab", message: { role: "assistant", content: [{ type: "tool_use", id: "A", name: "Bash", input: {} }, { type: "tool_use", id: "B", name: "ExitPlanMode", input: {} }] } });
    const mixed = entry({ type: "user", uuid: "r-A", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "A", content: "ok" }, { type: "text", text: "also note this" }] } });
    expect(claudeCallOpenOf([prompt("plan it"), both, mixed].join("\n"), false)).toBe(true);
  });

  test("a line still being written, or one cut by the read, is not read", () => {
    const half = failed("rate_limit", "later").slice(0, 40);
    expect(claudeTurnErrorOf([failed("billing_error", "first"), half].join("\n"))?.text).toBe("first");
    expect(claudeTurnErrorOf(`${good.slice(10)}\n`)).toBeNull();
  });

  test("a growing 250 MiB conversation costs the same reads as a small one", () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-transcript-cost-"));
    restore.push(() => rmSync(dir, { recursive: true, force: true }));
    const measure = (size: number) => {
      const path = join(dir, size + ".jsonl");
      writeFileSync(path, "");
      truncateSync(path, size); // sparse history, with the same live turn at its end
      appendFileSync(path, `\n${prompt("plan it")}\n${good}\n`);
      const read = spyOn(fs, "readSync");
      try {
        expect(claudeTranscriptOutput(path)?.callOpen).toBeFalse();
        expect(claudeTranscriptTurnError(path)).toBeNull();
        appendFileSync(path, `${failed("billing_error", CREDIT, "new")}\n`);
        expect(claudeTranscriptTurnError(path)?.key).toBe("new");
        expect(claudeTranscriptOutput(path)?.callOpen).toBeFalse();
        return read.mock.calls.reduce((bytes, args) => bytes + Number(args[3]), 0);
      } finally {
        read.mockRestore();
      }
    };
    const small = measure(80 * 1024);
    expect(small).toBeGreaterThan(0);
    expect(small).toBeLessThanOrEqual(128 * 1024); // at most 64 KiB per change, shared across readers
    expect(measure(250 * 1024 * 1024)).toBeLessThanOrEqual(small);
  });

  test("the file: missing is nothing; only its end is read; a write after it is seen", () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-transcript-"));
    restore.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = claudeTranscriptPath(join(dir, ".claude"), "/Users/me/my project", "1234abcd-0000-4000-8000-000000000000")!;
    expect(path).toBe(join(dir, ".claude", "projects", "-Users-me-my-project", "1234abcd-0000-4000-8000-000000000000.jsonl"));
    expect(claudeTranscriptPath(dir, "/x", "../etc/passwd")).toBeNull();
    expect(claudeTranscriptTurnError(path)).toBeNull();
    mkdirSync(join(dir, ".claude", "projects", "-Users-me-my-project"), { recursive: true });
    // An error far back, then more than the read's room of good turns: only the end counts.
    writeFileSync(path, `${failed("rate_limit", "old")}\n${`${good}\n`.repeat(Math.ceil((CLAUDE_TRANSCRIPT_TAIL_BYTES * 2) / good.length))}`);
    expect(claudeTranscriptTurnError(path)).toBeNull();
    appendFileSync(path, `${prompt("hi")}\n${failed("billing_error", CREDIT, "a-new")}\n`);
    expect(claudeTranscriptTurnError(path)).toMatchObject({ key: "a-new", text: CREDIT });
  });
});

describe("when an automatic retry must stand down", () => {
  const lim = (w: ReturnType<typeof world>, session: string, key: string, item: string, text = "You've hit your session limit") => w.errors.set(session, { key, limit: true, text, item, at: w.clock.now });
  const room = (w: ReturnType<typeof world>, agent: "codex" | "claude-code", used = 5) => w.launch().observeLimits(agent, { at: w.clock.now, windows: [{ used, window: "five_hour", end: null }] });

  for (const agent of ["codex", "claude-code"] as const)
    test(agent + ": the session went on by itself (the person typed in its terminal, or Claude Code continued), and finished well", async () => {
      const w = world(agent);
      const { root, session } = await w.started("Do the work");
      lim(w, session, "k1", root.id);
      w.launch().sweep(false);
      expect(w.launch().limitCount(agent)).toBe(1);
      w.clock.now += 60_000;
      w.errors.delete(session);
      w.fake.poll(session, true, w.clock.now);
      w.launch().sweep(false);
      w.clock.now += 60_000;
      w.fake.poll(session, false, w.clock.now);
      w.launch().sweep(false);
      w.clock.now += 5_000;
      room(w, agent);
      w.launch().sweep(false);
      expect(w.store.pendingReplies(session).map((m) => m.body)).toEqual([]);
    });

  test("a refused retry without a return time is not repeated on each new reading", async () => {
    const w = world("codex");
    const { root, session } = await w.started("Do the work");
    lim(w, session, "k0", root.id);
    let sent = 0;
    for (let i = 0; i < 1800; i++) {
      w.clock.now += 2_000;
      if (i % 60 === 0) room(w, "codex", 40);
      w.launch().sweep(false);
      if (w.store.pendingReplies(session).length) {
        sent++;
        w.store.recordDelivery(root.id, { host: "codex", session });
        w.launch().sweep(false);
        lim(w, session, "k" + sent, root.id);
      }
    }
    expect(sent).toBe(1);
  });

  test("Stop pressed after it was put in line and before the agent took it", async () => {
    const w = world("codex");
    const { root, session, launchId } = await w.started("Do the work");
    lim(w, session, "k1", root.id);
    w.launch().sweep(false);
    w.clock.now += 2_000;
    room(w, "codex");
    w.launch().sweep(false);
    expect(w.store.pendingReplies(session)).toHaveLength(1);
    await w.post(launchId, "stop");
    const before = w.fake.calls.length;
    for (let i = 0; i < 20; i++) { w.clock.now += 5_000; w.launch().sweep(true); await Bun.sleep(5); }
    expect(w.fake.calls).toHaveLength(before);
    expect((await w.launch().runOf(root.id))?.state).toBe("stopped");
  });

  test("an unsupported model window with no return time cannot wait beyond a week", async () => {
    const w = world("claude-code");
    const { root, session } = await w.started("Do the work");
    lim(w, session, "k1", root.id, "You've reached your Fable limit for this week.");
    w.launch().sweep(false);
    for (let i = 0; i < 14; i++) { w.clock.now += 12 * 3600_000; room(w, "claude-code", 3); w.launch().sweep(false); }
    expect(w.store.pendingReplies(session)).toHaveLength(0);
    expect((await w.launch().runOf(root.id))?.state).not.toBe("waiting_limit");
  });
});

test("the person closed the agent in its own terminal while it waited", async () => {
  for (const agent of ["codex", "claude-code"] as const) {
    const w = world(agent);
    const { root, session } = await w.started("Do the work");
    w.errors.set(session, { key: "k1", limit: true, text: "You've hit your session limit", item: root.id, at: w.clock.now });
    w.launch().sweep(false);
    w.fake.ended(session);
    const before = w.fake.calls.length;
    w.launch().sweep(false);
    for (let i = 0; i < 12; i++) {
      w.clock.now += 5_000;
      w.launch().sweep(false);
    }
    const state1 = (await w.launch().runOf(root.id))?.state;
    w.launch().observeLimits(agent, { at: w.clock.now, windows: [{ used: 5, window: "five_hour", end: null }] });
    for (let i = 0; i < 10; i++) { w.clock.now += 2_000; w.launch().sweep(true); await Bun.sleep(5); }
    expect(state1).toBe("stopped");
    expect((await w.launch().runOf(root.id))?.state).toBe("stopped");
    expect(w.store.pendingReplies(session)).toHaveLength(0);
    expect(w.fake.calls).toHaveLength(before);
  }
});
test("the person can retry manually while it waits and no return time is known", async () => {
  const w = world("claude-code");
  const { root, session } = await w.started("Do the work");
  w.errors.set(session, { key: "k1", limit: true, text: "You've reached your Fable limit for this week.", item: root.id, at: w.clock.now });
  w.launch().sweep(false);
  for (let i = 0; i < 2; i++) expect((await w.post(root.launch!.id, "retry"))?.status).toBe(200);
  expect(w.store.pendingReplies(session).map(m => m.id)).toEqual([root.id]);
});

test("a new person message replaces a wait, even with a simultaneous reset", async () => {
  const w = world("codex");
  const { root, session } = await w.started();
  w.errors.set(session, { key: "first", limit: true, text: "Plan limit", item: root.id, at: w.clock.now });
  w.launch().sweep(false);
  w.clock.now += 2000;
  const reply = w.store.sendReply(root.id, { words: "Start something else", idempotency_key: "next" }).reply;
  w.launch().observeLimits("codex", { at: w.clock.now, reset: true, windows: [{ used: 0, window: "week", end: null }] });
  w.launch().sweep(false);
  expect(w.launch().limitCount("codex")).toBe(0);
  expect(w.store.pendingReplies(session).map(m => m.id)).toEqual([reply.id]);
});

test("a second refusal after a known return falls back to Try again, even across a restart", async () => {
  const w = world("codex");
  const { root, session } = await w.started();
  const sweep = () => w.launch().sweep(false);
  const refused = (key: string) => {
    w.errors.set(session, { key, limit: true, text: "Plan limit", item: root.id, at: w.clock.now });
    sweep();
  };
  refused("one");
  const reading = (used: number, end: string | null) => {
    w.launch().observeLimits("codex", { at: w.clock.now, windows: [{ used, window: "five_hour", end }] });
    sweep();
  };
  w.clock.now += 2000;
  reading(0, null);
  w.store.recordDelivery(root.id, { host: "codex", session });
  sweep();
  w.clock.now += 2000;
  refused("two");
  const back = w.clock.now + 60000;
  reading(100, new Date(back).toISOString());
  w.clock.now += 5000;
  reading(3, null);
  expect(w.store.pendingReplies(session)).toHaveLength(0);
  w.restart();
  w.clock.now = back;
  sweep();
  expect(w.store.pendingReplies(session).map(m => m.id)).toEqual([root.id]);
  w.store.recordDelivery(root.id, { host: "codex", session });
  w.clock.now += 500;
  refused("three");
  expect(await w.launch().runOf(root.id)).toMatchObject({ state: "failed", turn_error: true });
  w.restart();
  w.clock.now += 5000;
  reading(0, null);
  expect(w.store.pendingReplies(session)).toHaveLength(0);
  expect((await w.launch().runOf(root.id))?.state).toBe("failed");
});

test("interactive Claude in Rex keeps its own wait and the Inbox never replays the prompt", async () => {
  const w = world("claude-code");
  const { root, session } = await w.started();
  w.store.settleLaunch(root.id, { error: null, rex: { block: "block:x", session: "session:x", line: "Rex" } });
  w.errors.set(session, { key: "limit", limit: true, text: "You've hit your session limit · resets 3:01pm (UTC)", item: root.id, at: w.clock.now });
  w.launch().sweep(false);
  expect((await w.launch().runOf(root.id))?.limit_wait?.resets_at).toBe("2026-11-11T15:01:00.000Z");
  w.clock.now += 120000;
  w.launch().sweep(false);
  expect(w.store.pendingReplies(session)).toHaveLength(0);
  w.fake.poll(session, true, w.clock.now);
  w.launch().sweep(false);
  expect(w.launch().limitCount("claude-code")).toBe(0);
});

test("Claude's time belongs to the provider's calendar, including midnight and a clock change", () => {
  const now = Date.parse("2026-10-31T15:00:00Z");
  expect(claudeLimitClock("resets Nov 1, 3pm (America/New_York)", now)).toBe("2026-11-01T20:00:00.000Z");
  expect(claudeLimitClock("resets 12am (UTC)", now)).toBe("2026-11-01T00:00:00.000Z");
  expect(claudeLimitClock("resets Dec 19", now)).toBeNull();
  expect(claudeLimitClock("resets 12am (Unknown/City)", now)).toBeNull();
});

test("a model clock still wakes Claude when the plan only reports the general window", async () => {
  const w = world("claude-code");
  const { root, session } = await w.started();
  w.errors.set(session, { key: "unsupported", limit: true, text: "You've hit your Fable limit · resets 3:01pm (UTC)", item: root.id, at: w.clock.now });
  w.launch().sweep(false);
  for (const elapsed of [59000, 1000]) {
    w.clock.now += elapsed;
    w.launch().observeLimits("claude-code", { at: w.clock.now, windows: [{ window: "five_hour", used: 8, end: null }] });
    w.launch().sweep(false);
    expect(w.store.pendingReplies(session).map(m => m.id)).toEqual(elapsed === 59000 ? [] : [root.id]);
  }
});

describe("a plan wait across sleep, resets and long turns", () => {
  const start = async (agent: "codex" | "claude-code") => {
    const w = world(agent);
    const { root, session, launchId } = await w.started("Do the work");
    const sweep = () => w.launch().sweep(false);
    const refuse = (key: string) => { w.errors.set(session, { key, limit: true, text: agent === "codex" ? "Plan limit" : "You've hit your session limit", item: root.id, at: w.clock.now }); sweep(); };
    const read = (used: number, end: string | null, reset = false) => { w.launch().observeLimits(agent, { at: w.clock.now, ...(reset ? { reset } : {}), windows: [{ used, window: "five_hour", end }] }); sweep(); };
    const pending = () => w.store.pendingReplies(session).length;
    return { w, root, session, launchId, sweep, refuse, read, pending };
  };

  for (const agent of ["codex", "claude-code"] as const)
    test(agent + ": the computer slept while it waited; the same session is heard again after it wakes", async () => {
      const t = await start(agent);
      t.refuse("k1");
      const back = t.w.clock.now + 3 * 3600_000;
      t.read(100, new Date(back).toISOString());
      t.w.fake.ended(t.session);
      t.w.clock.now = back + 60_000;
      t.sweep();
      expect(t.pending()).toBe(0);
      t.w.fake.poll(t.session, false, t.w.clock.now);
      t.sweep();
      t.w.clock.now += 5_000;
      t.read(2, null);
      t.sweep();
      expect(t.pending()).toBe(1);
    });

  for (const delay of [3000, 3600000]) test("a confirmed reset overrides the retry delay after " + delay + " ms", async () => {
    const t = await start("codex");
    t.refuse("k1");
    t.w.clock.now += 2_000;
    t.read(0, null);
    t.w.store.recordDelivery(t.root.id, { host: "codex", session: t.session });
    t.sweep();
    t.w.clock.now += delay;
    t.refuse("k2");
    t.w.clock.now += 2_000;
    t.read(100, new Date(t.w.clock.now + 3 * 3600_000).toISOString());
    expect(t.w.launch().limitCount("codex")).toBe(1);
    t.w.clock.now += 2_000;
    t.read(0, null, true);
    t.w.clock.now += 2_000;
    t.sweep();
    expect(t.pending()).toBe(1);
  });

  for (const outcome of ["reset", "already_used"] as const) test(outcome + ": a confirmed press releases a refused retry when the usage read fails", async () => {
    const t = await start("codex");
    t.refuse("initial");
    t.w.clock.now += 2000;
    t.read(0, null);
    t.w.store.recordDelivery(t.root.id, { host: "codex", session: t.session });
    t.sweep();
    t.w.clock.now += 3000;
    t.refuse("retry");
    t.read(100, new Date(t.w.clock.now + 3600000).toISOString());
    t.w.clock.now += 2000;
    const receipt = (outcome: "reset" | "already_used" | "not_sure") => {
      t.w.launch().observeLimits("codex", codexResetReading({ outcome, account: null }, t.w.clock.now));
      t.sweep();
    };
    receipt("not_sure");
    expect(t.pending()).toBe(0);
    receipt(outcome);
    expect(t.w.store.pendingReplies(t.session).map(m => m.id)).toEqual([t.root.id]);
    t.w.store.recordDelivery(t.root.id, { host: "codex", session: t.session });
    t.sweep();
    receipt(outcome);
    expect(t.pending()).toBe(0);
    expect(t.w.store.message(t.root.id)?.launch?.limit_resumed?.by).toBe("reset");
  });

  test("a long job that worked for hours each time, across three limits", async () => {
    const t = await start("codex");
    for (let i = 0; i < 3; i++) {
      t.refuse("w" + i);
      const back = t.w.clock.now + 3600_000;
      t.w.clock.now += 1_000;
      t.read(100, new Date(back).toISOString());
      t.w.clock.now = back + 1_000;
      t.sweep();
      expect(t.pending()).toBe(1);
      t.w.store.recordDelivery(t.root.id, { host: "codex", session: t.session });
      t.w.errors.delete(t.session);
      t.w.fake.poll(t.session, true, t.w.clock.now);
      t.sweep();
      t.w.clock.now += 4 * 3600_000;
      t.w.fake.poll(t.session, false, t.w.clock.now);
    }
  });
});

test("weekly Claude in Rex accepts an explicit retry only after its return time", async () => {
  const w = world("claude-code");
  const { root, session, launchId } = await w.started();
  w.store.settleLaunch(root.id, { error: null, rex: { block: "block:x", session: "session:x", line: "Rex" } });
  w.errors.set(session, { key: "limit", limit: true, text: "You've hit your weekly limit · resets Nov 14, 3pm (UTC)", item: root.id, at: w.clock.now });
  w.launch().sweep(false);
  await w.post(launchId, "retry");
  expect(w.store.pendingReplies(session)).toHaveLength(0);
  w.clock.now += 3 * 86400000;
  w.launch().sweep(false);
  expect(w.store.pendingReplies(session)).toHaveLength(0);
  await w.post(launchId, "retry");
  await w.post(launchId, "retry");
  expect(w.store.pendingReplies(session).map(m => m.id)).toEqual([root.id]);
});

describe("REVIEW4", () => {
  for (const agent of ["codex", "claude-code"] as const) for (const silent of [20, 200])
    test(`${agent} J: it went on by itself and finished while not heard from for ${silent} s`, async () => {
      const w = world(agent);
      const { root, session } = await w.started("Do the work");
      w.errors.set(session, { key: "k1", limit: true, text: "You've hit your session limit", item: root.id, at: w.clock.now });
      const sweep = () => w.launch().sweep(false);
      sweep();
      w.fake.ended(session);
      if (silent < 60) for (let i = 0; i < silent; i++) { w.clock.now += 1_000; sweep(); }
      else { w.clock.now += silent * 1_000; sweep(); }
      w.errors.delete(session);
      w.fake.poll(session, false, w.clock.now);
      sweep();
      w.clock.now += 5_000;
      w.launch().observeLimits(agent, { at: w.clock.now, windows: [{ used: 5, window: "five_hour", end: null }] });
      sweep();
      expect(w.store.pendingReplies(session).map((m) => m.body)).toEqual([]);
    });

  test("K: gone for good while the computer is awake, and the Stop during a silent spell", async () => {
    const w = world("claude-code");
    const { root, session, launchId } = await w.started("Do the work");
    w.errors.set(session, { key: "k1", limit: true, text: "You've hit your session limit", item: root.id, at: w.clock.now });
    w.launch().sweep(false);
    w.fake.ended(session);
    for (let i = 0; i < 10; i++) { w.clock.now += 1_000; w.launch().sweep(false); }
    await w.post(launchId, "stop");
    w.fake.poll(session, false, w.clock.now);
    for (let i = 0; i < 10; i++) { w.clock.now += 1_000; w.launch().observeLimits("claude-code", { at: w.clock.now, windows: [{ used: 5, window: "five_hour", end: null }] }); w.launch().sweep(false); }
    expect(w.store.pendingReplies(session)).toEqual([]);
  });
});
