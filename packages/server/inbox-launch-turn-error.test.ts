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
import { createInboxLaunch } from "./inbox-launch";
import { CLAUDE_FOLDER_REAL_KEEP_MS, CLAUDE_TRANSCRIPT_TAIL_BYTES, claudeCallOpenOf, claudeFolderReals, claudeTranscriptOutput, claudeTranscriptPath, claudeTranscriptTurnError, claudeTurnErrorOf } from "./inbox-launch-claude";
import { launchTurnErrorNote, type LaunchTurnError } from "./inbox-launch-host";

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

function world() {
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
  const fake = fakeLaunchHost();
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
    const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body, resolveProject: async () => project });
    const root = store.startPersonThread({ project_id: project.id, body, to: prepared.to, idempotency_key: `send-${body}`, thread_name: "Tidy", launch: prepared.launch }).message;
    launch.begin(root);
    await until(() => !!store.message(root.id)!.launch!.session_ref);
    const session = store.message(root.id)!.to!.session;
    fake.poll(session, true, clock.now);
    store.recordDelivery(root.id, { host: FAKE, session });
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
