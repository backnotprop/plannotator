/**
 * The `coordinator` switch's file (inbox-coordinators.ts): `inbox/coordinators.json` under a temp data dir. What
 * regresses if one fails: the record readable by other users (mode), lost on a restart, an Inbox that will not start
 * or a record written over because a file could not be read, a file written while nothing was made, a second
 * coordinator on one thread, or a window not told of a change.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { COORDINATOR_PASS_STALE_MS, coordinatorPassState, passOf } from "@plannotator/shared/inbox/coordinator-fields";
import { COORDINATOR_CLEARED_MAX, summaryLinesShown } from "@plannotator/shared/inbox/coordinator-cleared";
import { coordinatorOwners, createInboxCoordinators, INBOX_ASK_DETAILS_FILE, INBOX_COORDINATORS_FILE } from "./inbox-coordinators";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function dataDir(): string {
  const root = mkdtempSync(join(tmpdir(), "plannotator-coordinators-"));
  roots.push(root);
  return root;
}
const fileOf = (dir: string) => join(dir, "inbox", INBOX_COORDINATORS_FILE);
const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error instanceof InboxError ? error.code : String(error);
  }
  return null;
};

describe("the file", () => {
  test("reading a pre-upgrade history preserves the release after a re-adoption", () => {
    const dir = dataDir();
    const c = createInboxCoordinators(dir).make({ thread_id: "msg_chat", name: null });
    const entry = { thread_id: "msg_work", how: "adopted", added_at: c.created_at, from_message_id: null };
    const managed = [{ ...entry, done_at: c.created_at }, { ...entry, released_at: c.created_at }];
    writeFileSync(fileOf(dir), JSON.stringify({ v: 1, coordinators: [{ ...c, managed }] }));
    const store = createInboxCoordinators(dir);
    expect(store.get(c.id)!.managed.filter((m) => !m.released_at)).toEqual([]);
    expect(store.setQuiet(c.id, entry.thread_id, true)).toBeNull();
  });

  test("asks' details are a file of their own, 0600: the record never holds them, and one that cannot be read is moved aside without the record", () => {
    const dir = dataDir();
    const store = createInboxCoordinators(dir);
    const c = store.make({ thread_id: "msg_chat", name: null });
    const details = join(dir, "inbox", INBOX_ASK_DETAILS_FILE);
    store.setAsk(c.id, { key: "mac", state: "open", message_id: "msg_chat", name: "Clean Mac" });
    expect(existsSync(details)).toBe(false);
    store.setAsk(c.id, { key: "mac", state: "open", message_id: "msg_chat", name: "Clean Mac" }, "Wants: a clean Mac.");
    expect(statSync(details).mode & 0o777).toBe(0o600);
    expect(readFileSync(fileOf(dir), "utf8")).not.toContain("a clean Mac.");
    expect(JSON.stringify(store.list())).not.toContain("a clean Mac.");
    writeFileSync(details, "{ not json");
    const next = createInboxCoordinators(dir);
    expect(next.get(c.id)!.asks).toEqual([{ key: "mac", state: "open", message_id: "msg_chat", name: "Clean Mac" }]);
    expect(readdirSync(join(dir, "inbox")).some((name) => name.startsWith(`${INBOX_ASK_DETAILS_FILE}.unreadable-`))).toBe(true);
  });

  test("nothing is written until a coordinator is made; then 0600, and a new store reads it back", () => {
    const dir = dataDir();
    const first = createInboxCoordinators(dir);
    expect(first.list()).toEqual([]);
    expect(first.get("coo_00000000000000000000000000")).toBeNull();
    expect(existsSync(fileOf(dir))).toBe(false);

    const made = first.make({ thread_id: "msg_chat", name: "Release" }, new Date("2026-12-03T10:00:00.000Z"));
    expect(made).toMatchObject({ thread_id: "msg_chat", name: "Release", managed: [], created_at: "2026-12-03T10:00:00.000Z" });
    expect(made.id).toMatch(/^coo_[0-9A-HJKMNP-TV-Z]{26}$/);
    first.add(made.id, { thread_id: "msg_work", how: "started", from_message_id: "msg_say" });
    // A thread it sent to an agent already running is kept across a restart too (it counts toward its caps).
    first.add(made.id, { thread_id: "msg_sent", how: "sent", from_message_id: null });
    expect(statSync(fileOf(dir)).mode & 0o777).toBe(0o600);
    // No temp file is left behind.
    expect(readdirSync(join(dir, "inbox")).filter((name) => name.endsWith(".tmp"))).toEqual([]);

    const again = createInboxCoordinators(dir);
    expect(again.list()).toEqual(first.list());
    expect(again.get(made.id)?.managed).toEqual([expect.objectContaining({ thread_id: "msg_work", how: "started", from_message_id: "msg_say" }), expect.objectContaining({ thread_id: "msg_sent", how: "sent" })]);
    // The rules hold across the restart too.
    expect(codeOf(() => again.make({ thread_id: "msg_chat", name: null }))).toBe("already_coordinator");
  });

  test("a file that cannot be read is empty, without a throw, and is moved aside, never written over", () => {
    for (const text of ["{ not json", JSON.stringify({ v: 2, coordinators: [] }), JSON.stringify({ v: 1, coordinators: "x" }), "null"]) {
      const dir = dataDir();
      mkdirSync(join(dir, "inbox"), { recursive: true });
      writeFileSync(fileOf(dir), text);
      const store = createInboxCoordinators(dir);
      expect(store.list()).toEqual([]);
      const aside = readdirSync(join(dir, "inbox")).filter((name) => name.startsWith(`${INBOX_COORDINATORS_FILE}.unreadable-`));
      expect(aside.length).toBe(1);
      expect(readFileSync(join(dir, "inbox", aside[0]!), "utf8")).toBe(text);
      // It still works.
      store.make({ thread_id: "msg_chat", name: null });
      expect(createInboxCoordinators(dir).list().length).toBe(1);
    }
  });

  test("an entry that is not well formed is dropped; the rest are kept", () => {
    const dir = dataDir();
    mkdirSync(join(dir, "inbox"), { recursive: true });
    const good = { id: "coo_1", thread_id: "msg_chat", name: null, managed: [{ thread_id: "msg_w", how: "adopted", from_message_id: null, added_at: "2026-12-03T10:00:00.000Z" }, { thread_id: "msg_bad", how: "stolen", added_at: "x" }], created_at: "2026-12-03T10:00:00.000Z" };
    writeFileSync(fileOf(dir), JSON.stringify({ v: 1, coordinators: [good, { id: 5 }, null] }));
    const list = createInboxCoordinators(dir).list();
    expect(list.map((c) => c.id)).toEqual(["coo_1"]);
    expect(list[0]!.managed.map((m) => m.thread_id)).toEqual(["msg_w"]);
  });

  test("fields this build does not know are kept on write, a retired setting (before_start, max_open) is dropped; a field that is wrong reads as absent or its default", () => {
    const dir = dataDir();
    mkdirSync(join(dir, "inbox"), { recursive: true });
    const at = "2026-12-03T10:00:00.000Z";
    const entry = { thread_id: "msg_w", how: "adopted", from_message_id: null, added_at: at, later_field: { x: 1 }, status_line: { text: 7, at } };
    const c = { id: "coo_1", thread_id: "msg_chat", name: null, managed: [entry], created_at: at, newer: "kept", settings: { max_open: 4, before_start: "proposes", extra: true }, summary: { text: "  ", at }, activity: [{ kind: "nope", text: "x", at }, { kind: "woke", text: "Woke.", at }], pointed: { thread_id: 3 } };
    writeFileSync(fileOf(dir), JSON.stringify({ v: 1, coordinators: [c] }));
    const store = createInboxCoordinators(dir);
    const read = store.list()[0]!;
    expect(read.settings).toEqual({ extra: true, starts_with: null, looks_after: "all", opens: [] } as never);
    expect([read.summary, read.pointed, read.managed[0]!.status_line]).toEqual([undefined, undefined, undefined]);
    expect(read.activity?.map((a) => a.kind)).toEqual(["woke"]);
    store.setSummary("coo_1", "Shipped the guide links.");
    const written = JSON.parse(readFileSync(fileOf(dir), "utf8")).coordinators[0];
    expect(written.newer).toBe("kept");
    expect(written.settings).toEqual({ extra: true, starts_with: null, looks_after: "all", opens: [] });
    expect(written.managed[0].later_field).toEqual({ x: 1 });
    expect(written.summary.text).toBe("Shipped the guide links.");
  });
});

test("compose follows the launched session through a redirect and keeps an active coordinator visible", () => {
  const dir = dataDir();
  const store = InboxStore.open(dir);
  const project_id = store.ensureProject({ name: "ledger", root: dir }).id;
  const coordinators = createInboxCoordinators(dir);
  const chat = coordinators.make({ thread_id: "msg_chat", name: null });
  const start = (session: string, how: "started" | "adopted" | "sent") => {
    const launch = { id: "lch_" + session, agent: "codex" as const, folder: dir, scratch: false, session_ref: session, session, started_at: new Date().toISOString() };
    const to = { host: "codex", session };
    const coordinator_note = how === "started" ? { kind: "start" as const, coordinator: chat.id, name: "Release", host: "codex" } : undefined;
    const root = store.startPersonThread({ project_id, body: "Check " + session, to, launch, coordinator_note, idempotency_key: session }).message;
    coordinators.add(chat.id, { thread_id: root.id, how, from_message_id: null });
    return root.id;
  };
  const work = start("ses_worker", "started");
  start("ses_adopted", "adopted");
  start("ses_sent", "sent");
  store.readdressMessage(work, { host: "codex", session: "ses_person" });
  coordinators.done(chat.id, work);
  expect(coordinators.workerSessions(store)).toEqual(new Set(["ses_worker"]));

  coordinators.add(chat.id, { thread_id: work, how: "adopted", from_message_id: null });
  const next = start("ses_lead", "started");
  coordinators.release(chat.id, next);
  coordinators.make({ thread_id: next, name: "Lead" });
  expect(createInboxCoordinators(dir).workerSessions(InboxStore.open(dir))).toEqual(new Set(["ses_worker"]));
});

describe("make, add, release, done, end", () => {
  test("one coordinator per thread; ending one lets go of what it held", () => {
    const dir = dataDir();
    const store = createInboxCoordinators(dir);
    const a = store.make({ thread_id: "msg_a", name: null });
    const b = store.make({ thread_id: "msg_b", name: null });
    expect(codeOf(() => store.make({ thread_id: "msg_a", name: null }))).toBe("already_coordinator");
    store.add(a.id, { thread_id: "msg_w", how: "started", from_message_id: null });
    // Again: nothing changes.
    store.add(a.id, { thread_id: "msg_w", how: "adopted", from_message_id: "msg_x" });
    expect(store.get(a.id)!.managed.length).toBe(1);
    expect(codeOf(() => store.add(b.id, { thread_id: "msg_w", how: "adopted", from_message_id: null }))).toBe("thread_held");
    expect(codeOf(() => store.add(b.id, { thread_id: "msg_a", how: "adopted", from_message_id: null }))).toBe("already_coordinator");
    expect(codeOf(() => store.make({ thread_id: "msg_w", name: null }))).toBe("thread_held");

    const ended = store.end(a.id, new Date("2026-12-03T11:00:00.000Z"))!;
    expect(ended.ended_at).toBe("2026-12-03T11:00:00.000Z");
    expect(ended.managed[0]!.released_at).toBe("2026-12-03T11:00:00.000Z");
    // Ending it again changes nothing; an unknown one is null.
    expect(store.end(a.id, new Date("2026-12-03T12:00:00.000Z"))!.ended_at).toBe("2026-12-03T11:00:00.000Z");
    expect(store.end("coo_nope")).toBeNull();
    // Freed: another coordinator may hold it, and the chat may have a new coordinator.
    store.add(b.id, { thread_id: "msg_w", how: "adopted", from_message_id: null });
    expect(store.make({ thread_id: "msg_a", name: null }).id).not.toBe(a.id);
    expect(codeOf(() => store.add(a.id, { thread_id: "msg_z", how: "adopted", from_message_id: null }))).toBe("coordinator_ended");
  });

  test("release and done let go once; a thread released can be held again", () => {
    const store = createInboxCoordinators(dataDir());
    const c = store.make({ thread_id: "msg_a", name: null });
    store.add(c.id, { thread_id: "msg_w", how: "started", from_message_id: null });
    expect(store.release(c.id, "msg_w")?.released_at).toEqual(expect.any(String));
    expect(store.release(c.id, "msg_w")).toBeNull();
    store.add(c.id, { thread_id: "msg_w", how: "adopted", from_message_id: null });
    expect(store.done(c.id, "msg_w")?.done_at).toEqual(expect.any(String));
    expect(store.done(c.id, "msg_other")).toBeNull();
    expect(store.get(c.id)!.managed.map((m) => [m.how, !!m.released_at, !!m.done_at])).toEqual([
      ["started", true, false],
      ["adopted", false, true],
    ]);
  });

  test("a long-running coordinator keeps finished work through churn and reload, without reviving a re-released thread", () => {
    const dir = dataDir();
    const store = createInboxCoordinators(dir);
    const { id } = store.make({ thread_id: "msg_chat", name: null });
    const add = (thread_id: string) => store.add(id, { thread_id, how: "adopted", from_message_id: null });
    for (let i = 0; i < 102; i++) {
      add("msg_" + i);
      store.done(id, "msg_" + i);
    }
    add("msg_1");
    store.release(id, "msg_1");
    const rows = createInboxCoordinators(dir).get(id)!.managed.filter((row) => !row.released_at);
    expect(rows).toHaveLength(101);
    expect(rows[0]?.thread_id).toBe("msg_0");
    expect(rows.some((row) => row.thread_id === "msg_1")).toBe(false);
  });

  test("quiet is a reversible coordinator choice, including after completion and restart", () => {
    const dir = dataDir();
    const store = createInboxCoordinators(dir);
    const { id } = store.make({ thread_id: "msg_chat", name: null });
    store.add(id, { thread_id: "msg_worker", how: "started", from_message_id: null });
    const first = store.setQuiet(id, "msg_worker", true)!.quiet_at;
    expect(first).toBeTruthy();
    expect(store.setQuiet(id, "msg_worker", true, new Date(0))!.quiet_at).toBe(first);
    store.done(id, "msg_worker");
    const next = createInboxCoordinators(dir);
    expect(next.get(id)!.managed[0]?.quiet_at).toBe(first);
    expect(next.setQuiet(id, "msg_worker", false)!.done_at).toBeTruthy();
    expect(createInboxCoordinators(dir).get(id)!.managed[0]?.quiet_at).toBeUndefined();
  });

  test("listeners hear each change and nothing else; a copy handed out changes nothing kept", () => {
    const store = createInboxCoordinators(dataDir());
    let heard = 0;
    const stop = store.subscribe(() => heard++);
    const c = store.make({ thread_id: "msg_a", name: null });
    store.add(c.id, { thread_id: "msg_w", how: "started", from_message_id: null });
    store.add(c.id, { thread_id: "msg_w", how: "started", from_message_id: null });
    store.release(c.id, "msg_nope");
    expect(heard).toBe(2);
    c.managed.push({ thread_id: "msg_fake", how: "adopted", from_message_id: null, added_at: "x" });
    store.list()[0]!.name = "changed";
    expect(store.get(c.id)!.managed.length).toBe(1);
    expect(store.get(c.id)!.name).toBeNull();
    stop();
    store.end(c.id);
    expect(heard).toBe(2);
  });
});

describe("its pass", () => {
  test("a pass is checking only while it runs and is fresh; ended, it is up to date from its end; kept across a new store", () => {
    const dir = dataDir();
    const store = createInboxCoordinators(dir);
    const c = store.make({ thread_id: "msg_chat", name: null });
    // An hour ago, to the second: a pass read back must not lie ahead of this clock.
    const t0 = new Date(Math.floor(Date.now() / 1000) * 1000 - 60 * 60_000);
    // Ending a pass never begun changes nothing and writes nothing new.
    let heard = 0;
    store.subscribe(() => heard++);
    expect(store.setPass(c.id, false).pass).toBeUndefined();
    expect(heard).toBe(0);

    const running = store.setPass(c.id, { threads: 13 }, t0).pass!;
    expect(coordinatorPassState(running, t0.getTime() + 60_000)).toEqual({ kind: "checking", threads: 13 });
    // A pass that never ended stops reading as checking: no arc turns for a pass that died.
    expect(coordinatorPassState(running, t0.getTime() + COORDINATOR_PASS_STALE_MS)).toBeNull();

    const end = new Date(t0.getTime() + 90_000);
    const ended = store.setPass(c.id, false, end).pass!;
    expect(coordinatorPassState(ended, end.getTime() + 4 * 60_000)).toEqual({ kind: "checked", at: end.getTime() });
    expect(createInboxCoordinators(dir).get(c.id)!.pass).toEqual({ started_at: t0.toISOString(), threads: 13, ended_at: end.toISOString() });

    // A new pass reads as checking again; a pass on the file that is not one reads as none.
    expect(coordinatorPassState(store.setPass(c.id, { threads: 2 }, end).pass, end.getTime() + 1000)).toEqual({ kind: "checking", threads: 2 });
    // It keeps when the last one ended: never ended, once stale it reads as that last look, never as checking.
    const again = createInboxCoordinators(dir).get(c.id)!.pass!;
    expect(again.last_ended_at).toBe(end.toISOString());
    expect(coordinatorPassState(again, end.getTime() + COORDINATOR_PASS_STALE_MS + 60_000)).toEqual({ kind: "checked", at: end.getTime() });
    // A last end after this pass began is not believed.
    expect(passOf({ ...again, last_ended_at: new Date(end.getTime() + 1000).toISOString() }, end.getTime())).toEqual({ started_at: again.started_at, threads: 2, ended_at: null });
    expect(coordinatorPassState(null, end.getTime())).toBeNull();
    writeFileSync(fileOf(dir), JSON.stringify({ v: 1, coordinators: [{ ...store.get(c.id)!, pass: { started_at: "soon", threads: 3 } }] }));
    expect(createInboxCoordinators(dir).get(c.id)!.pass).toBeUndefined();
    // A pass that begins more than a minute ahead of this clock (it would say "checking" for as long), or that ended
    // before it began, is no pass; a start a few seconds ahead (another clock's skew) still is.
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    const passes = [
      { started_at: at(5 * 60_000), threads: 3, ended_at: null },
      { started_at: at(-60_000), threads: 3, ended_at: at(-120_000) },
      { started_at: at(20_000), threads: 3, ended_at: null },
    ];
    writeFileSync(fileOf(dir), JSON.stringify({ v: 1, coordinators: passes.map((pass, i) => ({ ...store.get(c.id)!, id: `${c.id.slice(0, -1)}${i}`, thread_id: `msg_chat${i}`, pass })) }));
    expect(createInboxCoordinators(dir).list().map((k) => k.pass ?? null)).toEqual([null, null, passes[2]!]);
    // The window reads a pass from the wire as the file does: no state for either.
    expect(passes.map((pass) => coordinatorPassState(pass, Date.now())?.kind ?? null)).toEqual([null, null, "checking"]);
  });
});

// The coordinator's own parts, as its commands' route writes them (inbox-coordinator-agent.ts); once the window's temporary dev route's.
describe("the coordinator's parts", () => {
  test("cleaned and cut at their caps; a thread it does not hold is refused; an ended coordinator takes no writes", () => {
    const store = createInboxCoordinators(dataDir());
    const id = store.make({ thread_id: "msg_chat", name: null }).id;
    store.add(id, { thread_id: "msg_a", how: "started", from_message_id: null });
    store.add(id, { thread_id: "msg_b", how: "adopted", from_message_id: null });
    expect(store.setStatusLine(id, "msg_a", `tests red\nsince 08:50\u0000 ${"x".repeat(200)}`)?.status_line?.text.startsWith("tests red since 08:50 x")).toBe(true);
    expect(Array.from(store.get(id)!.managed[0]!.status_line!.text).length).toBe(120);
    expect(store.setSummary(id, Array.from({ length: 12 }, (_, i) => `Line ${i}`).join("\n")).summary!.text.split("\n")).toHaveLength(8);
    for (let i = 0; i < 105; i++) store.log(id, { kind: "status", thread_id: "msg_a", text: `Rewrote ${i}` });
    expect(store.get(id)!.activity).toHaveLength(100);
    expect(store.get(id)!.activity![0]!.text).toBe("Rewrote 5");
    expect(store.point(id, "msg_b")?.pointed).toEqual({ thread_id: "msg_b", at: expect.any(String) });
    expect(store.setStatusLine(id, "msg_z", "x")).toBeNull();
    expect(store.point(id, "msg_z")).toBeNull();
    expect(codeOf(() => store.log(id, { kind: "hack" as "note", thread_id: null, text: "x" }))).toBe("validation_error");
    store.end(id);
    expect(codeOf(() => store.setSummary(id, "x"))).toBe("coordinator_ended");
  });

  test("an older build's flags load as passed-up questions: one still waiting on the person becomes one, a decided one goes, and flagged is never written back", () => {
    const dir = dataDir();
    mkdirSync(join(dir, "inbox"), { recursive: true });
    const at = "2026-12-03T10:00:00.000Z";
    const flag = (question_id: string, decision: string | null) => ({ question_id, why: "The run moved to Studio.", question: "Which Node version?", from_message_id: "msg_say", at, decision });
    const entry = {
      thread_id: "msg_w", how: "adopted", from_message_id: null, added_at: at,
      passed_up: [{ id: "msg_q/q-1", kind: "question", why: "Theirs.", prompt: "Round half up?", at }],
      flagged: [flag("msg_q/q-1", null), flag("msg_q/q-2", null), flag("msg_q/q-3", "dismissed"), flag("msg_q/q-4", "kept"), { question_id: "q", at }],
    };
    writeFileSync(fileOf(dir), JSON.stringify({ v: 1, coordinators: [{ id: "coo_1", thread_id: "msg_chat", name: null, managed: [entry], created_at: at }] }));
    const store = createInboxCoordinators(dir);
    expect(store.get("coo_1")!.managed[0]!.passed_up).toEqual([
      { id: "msg_q/q-1", kind: "question", why: "Theirs.", prompt: "Round half up?", from_message_id: null, at },
      { id: "msg_q/q-2", kind: "question", why: "The run moved to Studio.", prompt: "Which Node version?", from_message_id: "msg_say", at },
    ]);
    store.setSummary("coo_1", "Shipped.");
    const written = JSON.parse(readFileSync(fileOf(dir), "utf8")).coordinators[0].managed[0];
    expect(written.flagged).toBeUndefined();
    expect(written.passed_up.map((p: { id: string }) => p.id)).toEqual(["msg_q/q-1", "msg_q/q-2"]);
  });
});

describe("the summary lines the person cleared", () => {
  const SUMMARY = "Merged: harbor docs links, #212\nStuck: ledger rounding, tests red\nWaiting on you: fern-api schema question";
  const shown = (store: ReturnType<typeof createInboxCoordinators>, id: string) => {
    const c = store.get(id)!;
    return summaryLinesShown(c.summary, c.cleared);
  };

  test("clear one: that line is not drawn, the others are; kept across a new store, with when", () => {
    const dir = dataDir();
    const store = createInboxCoordinators(dir);
    const id = store.make({ thread_id: "msg_chat", name: null }).id;
    store.setSummary(id, SUMMARY);
    const at = new Date("2026-12-03T09:00:00Z");
    store.clearLines(id, ["Stuck: ledger rounding, tests red"], at);
    expect(shown(store, id)).toEqual(["Merged: harbor docs links, #212", "Waiting on you: fern-api schema question"]);
    expect(createInboxCoordinators(dir).get(id)!.cleared).toEqual([{ text: "Stuck: ledger rounding, tests red", at: at.toISOString() }]);
    // The summary itself is the coordinator's: clearing never rewrites it.
    expect(store.get(id)!.summary!.text).toBe(SUMMARY);
  });

  test("clear all: every line it shows; then nothing is drawn", () => {
    const store = createInboxCoordinators(dataDir());
    const id = store.make({ thread_id: "msg_chat", name: null }).id;
    store.setSummary(id, SUMMARY);
    store.clearLines(id, SUMMARY.split("\n"));
    expect(shown(store, id)).toEqual([]);
    expect(store.get(id)!.cleared).toHaveLength(3);
  });

  test("stays cleared across rewrites that keep the line (case, spacing and Unicode form aside); different words show", () => {
    const store = createInboxCoordinators(dataDir());
    const id = store.make({ thread_id: "msg_chat", name: null }).id;
    store.setSummary(id, `${SUMMARY}\nCafé menu: draft ready`);
    store.clearLines(id, ["Stuck: ledger rounding, tests red", "Café menu: draft ready"]);
    store.setSummary(id, "stuck:   Ledger rounding,\ttests RED\nStuck: ledger rounding, tests red since 08:50\nMerged: harbor docs links, #212\nCafé menu: draft ready");
    expect(shown(store, id)).toEqual(["Stuck: ledger rounding, tests red since 08:50", "Merged: harbor docs links, #212"]);
    store.setSummary(id, "Stuck: ledger rounding, tests red\nMerged: harbor docs links, #212");
    expect(shown(store, id)).toEqual(["Merged: harbor docs links, #212"]);
    expect(store.get(id)!.cleared!.map((c) => c.text)).toEqual(["Stuck: ledger rounding, tests red"]);
  });

  test("a clear goes with its line: dropped from the summary, the same words written later show; no summary, no clears", () => {
    const dir = dataDir();
    const store = createInboxCoordinators(dir);
    const id = store.make({ thread_id: "msg_chat", name: null }).id;
    store.setSummary(id, SUMMARY);
    store.clearLines(id, ["Stuck: ledger rounding, tests red", "Merged: harbor docs links, #212"]);
    // The coordinator drops the stuck line, then writes it again (something new happened): it shows.
    store.setSummary(id, "Merged: harbor docs links, #212");
    expect(store.get(id)!.cleared!.map((c) => c.text)).toEqual(["Merged: harbor docs links, #212"]);
    store.setSummary(id, "Merged: harbor docs links, #212\nStuck: ledger rounding, tests red");
    expect(shown(store, id)).toEqual(["Stuck: ledger rounding, tests red"]);
    // The summary removed: every clear goes, in the file too.
    store.setSummary(id, null);
    expect(store.get(id)!.cleared).toBeUndefined();
    expect(JSON.parse(readFileSync(fileOf(dir), "utf8")).coordinators[0].cleared).toBeUndefined();
    store.setSummary(id, "Merged: harbor docs links, #212");
    expect(shown(store, id)).toEqual(["Merged: harbor docs links, #212"]);
  });

  test("an ended coordinator takes no clears; the same line cleared twice is kept once, with the later time", () => {
    const store = createInboxCoordinators(dataDir());
    const id = store.make({ thread_id: "msg_chat", name: null }).id;
    store.setSummary(id, SUMMARY);
    store.clearLines(id, ["Stuck: ledger rounding, tests red"], new Date("2026-12-03T09:00:00Z"));
    store.clearLines(id, ["STUCK: ledger rounding, tests red"], new Date("2026-12-03T10:00:00Z"));
    expect(store.get(id)!.cleared).toEqual([{ text: "STUCK: ledger rounding, tests red", at: "2026-12-03T10:00:00.000Z" }]);
    store.end(id);
    expect(codeOf(() => store.clearLines(id, ["Merged: harbor docs links, #212"]))).toBe("coordinator_ended");
  });

  test("bounded at 40: the oldest whose line is gone from the summary fall off first, never one hiding a line shown now; the file too", () => {
    const dir = dataDir();
    const store = createInboxCoordinators(dir);
    const id = store.make({ thread_id: "msg_chat", name: null }).id;
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    // The first two cleared lines are in the summary now; 43 more were cleared after, from summaries long gone.
    store.setSummary(id, "Line 0\nLine 1");
    store.clearLines(id, ["Line 0", "Line 1"], new Date(t0));
    for (let i = 2; i < 45; i++) store.clearLines(id, [`Line ${i}`], new Date(t0 + i * 60_000));
    const texts = store.get(id)!.cleared!.map((c) => c.text);
    expect(texts).toHaveLength(COORDINATOR_CLEARED_MAX);
    expect(texts.slice(0, 2)).toEqual(["Line 0", "Line 1"]);
    expect(texts.slice(2)).toEqual(Array.from({ length: 38 }, (_, i) => `Line ${i + 7}`));
    expect(shown(store, id)).toEqual([]);
    // A file edited past the cap by hand reads back bounded the same way.
    const file = JSON.parse(readFileSync(fileOf(dir), "utf8"));
    file.coordinators[0].cleared = Array.from({ length: 60 }, (_, i) => ({ text: `Old ${i}`, at: new Date(t0 + i).toISOString() })).concat([{ text: 5, at: "x" } as never]);
    writeFileSync(fileOf(dir), JSON.stringify(file));
    const again = createInboxCoordinators(dir).get(id)!.cleared!.map((c) => c.text);
    expect(again).toEqual(Array.from({ length: 40 }, (_, i) => `Old ${i + 20}`));
  });
});

test("the list rechecks only changed owners and follows release and adoption", () => {
  const c = createInboxCoordinators(dataDir());
  const chat = c.make({ thread_id: "msg_chat", name: null });
  const worker = { thread_id: "msg_worker", how: "adopted" as const, from_message_id: null };
  c.add(chat.id, worker);
  let workerSession = "old";
  const reads: string[] = [];
  const read = coordinatorOwners(c, {
    threadVersion: id => id === worker.thread_id ? workerSession : "chat",
    threadOwner: id => {
      reads.push(id);
      return { host: "pi", session: id === worker.thread_id ? workerSession : "chat" };
    },
  });
  expect(read().sessions).toEqual(new Set(["chat", "old"]));
  workerSession = "new";
  expect(read().sessions).toEqual(new Set(["chat", "new"]));
  expect(reads).toEqual(["msg_chat", "msg_worker", "msg_worker"]);
  c.release(chat.id, worker.thread_id);
  expect(read().sessions).toEqual(new Set(["chat"]));
  c.add(chat.id, worker);
  expect(read().sessions).toEqual(new Set(["chat", "new"]));
  c.done(chat.id, worker.thread_id);
  expect(read().threads.has(worker.thread_id)).toBe(true);
});
