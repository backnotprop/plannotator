/**
 * The Priority ranking in the store: a file outside the event log. What can
 * regress: a Clear or its Undo writing a store line or moving a row's section,
 * an Undo not writing back what was there, the file outliving a deleted thread across a restart, and a
 * newer or unreadable file being written over. The property runs a store with
 * Priority beside a twin that never uses it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import fc from "fast-check";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxError } from "./schema";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function open(now?: () => Date) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-store-priority-"));
  roots.push(dir);
  const store = InboxStore.open(dir, now ? { now } : {});
  const project = store.ensureProject({ name: "repo", root: "/work/repo" });
  return { dir, store, project };
}

/** A store whose every look at the clock is a minute on, so no two writes share a time. */
function ticking() {
  let clock = Date.parse("2026-12-20T10:00:00.000Z");
  const opened = open(() => new Date((clock += 60_000)));
  const row = (id: string) => opened.store.priorityRanking().find((r) => r.thread_id === id);
  return { ...opened, row, by: { host: "claude-code", session: "ses_a" } as never };
}

const agent = (session: string) => ({ kind: "agent" as const, host: "claude-code", session, name: "Claude Code" });
const ASK = ":::question\nWhich index?\n\n- [ ] Pagefind\n- [ ] Orama\n:::";
const file = (dir: string) => join(dir, "inbox", "priority.json");
const cleared = (store: InboxStore) => store.priorities().off.map((e) => e.thread_id);

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof InboxError) return error.code;
    throw error;
  }
  return "ok";
}

describe("the Priority file in the store", () => {
  test("the person's add is an item of its own: in at once, kept through a restart, an answer and an agent's off; out by Remove or an archive", () => {
    const { dir, store, project } = open();
    const a = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: ASK }).message;
    const reply = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "More", reply_to: a.thread_id }).message;
    const by = { host: "claude-code", session: "ses_a" } as never;
    const cursor = store.cursor();
    const none = { at: null, off_at: null };
    const row = (of = store) => of.priorityRanking().find((r) => r.thread_id === a.thread_id);

    expect(store.setPriority(a.thread_id, false)).toEqual(none);
    expect(existsSync(file(dir))).toBe(false);
    expect(store.setPriority(a.thread_id, true)).toEqual(none);
    const at = store.priorities().added[0]!.at;
    expect(row()).toMatchObject({ why: null, urgency: null, since: at, added: at });
    expect(statSync(file(dir)).mode & 0o777).toBe(0o600);
    expect(row(InboxStore.open(dir))?.added).toBe(at);

    // An agent ranks it: its reason shows, the add stays under it, and the agent's off takes back only its own.
    store.rankPriority(a.thread_id, { why: "w", urgency: "high" }, by);
    expect(row()).toMatchObject({ why: "w", urgency: "high", added: at });
    expect(store.unrankPriority(a.thread_id, by)).toEqual({ had: true, added: true });
    expect(row()).toMatchObject({ why: null, urgency: null, added: at });

    // Answered: the agent's item leaves, the person's add does not. With nothing waiting an agent can still rank it.
    store.rankPriority(a.thread_id, { why: "w" }, by);
    const q = store.questionsOf(a.thread_id)[0]!;
    const saved = store.savePicks(a.thread_id, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: ["Orama"] } }]);
    store.sendReply(a.thread_id, { idempotency_key: "r", questions: [{ key: q.key, revision: saved[0]!.revision }] });
    expect(row()).toMatchObject({ why: null, added: at });

    // Remove takes out the add and holds out the agents' ranking; its Undo writes both back.
    store.rankPriority(a.thread_id, { why: "again" }, by);
    expect(row()).toMatchObject({ why: "again", added: at });
    const before = store.setPriority(a.thread_id, false);
    expect([before, row(), store.ranked(a.thread_id)]).toEqual([{ at, off_at: null }, undefined, false]);
    expect(code(() => store.rankPriority(a.thread_id, { why: "w" }))).toBe("priority_nothing_waits");
    store.restorePriority(a.thread_id, before);
    expect(row()).toMatchObject({ why: "again", added: at });
    expect(store.cursor()).toBeGreaterThanOrEqual(cursor);

    // Archived: out, and in again by an Unarchive.
    store.resolveThread(a.id, true, "person");
    expect([row(), store.ranked(a.thread_id)]).toEqual([undefined, false]);
    expect(code(() => store.setPriority(a.thread_id, true))).toBe("thread_resolved");
    store.resolveThread(a.id, false, "person");
    expect(row()?.added).toBe(at);

    expect(code(() => store.setPriority(reply.id, true))).toBe("thread_not_found");
    for (const bad of [null, "x", { at: "soon", off_at: null }, { at: null }, ["2026-11-12T09:00:00.000Z", null]]) expect(code(() => store.restorePriority(a.thread_id, bad))).toBe("validation_error");
  });

  test("Undo of a Remove brings back an agent's reason after another agent ranked elsewhere; an archive lets it go from the file", () => {
    const { store, project, by, row } = ticking();
    const [a, b] = ["ses_a", "ses_b"].map((s) => store.sendMessage({ project_id: project.id, author: agent(s), body: "Working." }).message.thread_id) as [string, string];
    store.setPriority(a, true);
    store.rankPriority(a, { why: "the release waits", urgency: "urgent" }, by);
    const before = store.setPriority(a, false);
    store.rankPriority(b, { why: "x" }, by);
    expect(store.unrankPriority(a, { host: "codex", session: "ses_b" } as never)).toEqual({ had: false });
    store.restorePriority(a, before);
    expect(row(a)).toMatchObject({ why: "the release waits", urgency: "urgent", added: before.at });

    store.resolveThread(a, true, "person");
    store.rankPriority(b, { why: "y" }, by);
    expect(store.priorities().items.map((e) => e.thread_id)).toEqual([b]);
  });

  test("after the person's Remove of their own add no agent puts the thread back until something new waits", () => {
    const { store, project, by, row } = ticking();
    const a = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: ASK }).message.thread_id;
    store.setPriority(a, true);
    store.setPriority(a, false);
    expect(code(() => store.rankPriority(a, { why: "w" }, by))).toBe("priority_taken_out");
    store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: ASK, reply_to: a });
    store.rankPriority(a, { why: "new" }, by);
    expect(row(a)?.why).toBe("new");
  });

  test("Add after a Remove counts from the new Add; an agent's old reason returns only while what it ranked still waits", () => {
    const { store, project, by, row } = ticking();
    const [asks, quiet] = [ASK, "Working."].map((body) => store.sendMessage({ project_id: project.id, author: agent("ses_a"), body }).message.thread_id) as [string, string];
    store.setPriority(quiet, true);
    for (const id of [asks, quiet]) {
      store.rankPriority(id, { why: "old", urgency: "low" }, by);
      store.setPriority(id, false);
      store.setPriority(id, true);
      expect(row(id)?.since).toBe(row(id)!.added!);
    }
    expect([row(asks)?.why, row(quiet)?.why]).toEqual(["old", null]);
    store.rankPriority(quiet, { why: "again" }, by);
    expect(row(quiet)).toMatchObject({ why: "again", since: row(quiet)!.added });
  });

  test("an agent's item from before the person's Add can be ranked again and stands with it", () => {
    const { store, project, by, row } = ticking();
    const a = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "Look at the draft." }).message.thread_id;
    store.rankPriority(a, { why: "first" }, by);
    store.setPriority(a, true);
    store.rankPriority(a, { why: "second" }, by);
    expect(row(a)?.why).toBe("second");
  });

  test("what an older version wrote never comes back: a mark in `threads` is no item, whatever is added or removed after", () => {
    const { dir, store, project } = open();
    const [old, other] = ["ses_a", "ses_b"].map((session) => store.sendMessage({ project_id: project.id, author: agent(session), body: ASK }).message.thread_id) as [string, string];
    writeFileSync(file(dir), JSON.stringify({ v: 1, threads: [{ thread_id: old, at: "2026-11-01T00:00:00.000Z", by_person: true }], off: [] }));
    const again = InboxStore.open(dir);
    const ids = (of: InboxStore) => of.priorityRanking().map((r) => r.thread_id);
    expect([ids(again), again.ranked(old)]).toEqual([[], false]);
    again.setPriority(other, true);
    expect(ids(again)).toEqual([other]);
    again.setPriority(other, false);
    again.restorePriority(old, again.priorityBefore(old));
    expect([ids(again), ids(InboxStore.open(dir))]).toEqual([[], []]);
  });

  test("a deleted thread's entry is pruned at the next load (a restart included), and the listeners hear it", () => {
    const { dir, store, project } = open();
    const a = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "One" }).message;
    const b = store.sendMessage({ project_id: project.id, author: agent("ses_b"), body: "Two" }).message;
    for (const m of [a, b]) {
      store.rankPriority(m.thread_id, { why: "w" });
      store.setPriority(m.thread_id, false);
    }
    let told = 0;
    store.onPriorityChange(() => told++);
    store.deleteThread(a.thread_id);
    expect(cleared(store)).toEqual([b.thread_id]);
    expect(told).toBe(1);

    // An entry for a thread this store never had (a file from an older run) goes at open, and the file is written back.
    const raw = JSON.parse(readFileSync(file(dir), "utf8"));
    raw.off.push({ thread_id: "msg_01K70000000000000000000099", at: "2026-11-01T00:00:00.000Z" });
    writeFileSync(file(dir), JSON.stringify(raw));
    const again = InboxStore.open(dir);
    expect(cleared(again)).toEqual([b.thread_id]);
    expect(JSON.parse(readFileSync(file(dir), "utf8")).off.map((e: { thread_id: string }) => e.thread_id)).toEqual([b.thread_id]);
  });

  test("a newer priority.json is refused and kept; an unreadable one is moved aside, never wiped", () => {
    const { dir, store, project } = open();
    const a = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "One" }).message;
    const newer = JSON.stringify({ v: 2, threads: [{ thread: "x" }] });
    writeFileSync(file(dir), newer);
    expect(code(() => store.rankPriority(a.thread_id, { why: "w" }))).toBe("priority_newer");
    expect(readFileSync(file(dir), "utf8")).toBe(newer);

    const bytes = '{"v":1,"threads":[';
    writeFileSync(file(dir), bytes);
    store.rankPriority(a.thread_id, { why: "w" });
    const aside = readdirSync(join(dir, "inbox")).filter((n) => n.startsWith("priority.json.unreadable-"));
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(dir, "inbox", aside[0]!), "utf8")).toBe(bytes);
    expect(store.ranked(a.thread_id)).toBe(true);
  });

  test("property: Priority never changes a row, a section, a question, a read or the cursor", () => {
    type Op =
      | { kind: "send"; session: number; ask: boolean; name: number | null }
      | { kind: "rank"; thread: number }
      | { kind: "add"; thread: number }
      | { kind: "remove"; thread: number }
      | { kind: "undo"; thread: number }
      | { kind: "read"; thread: number }
      | { kind: "resolve"; thread: number };
    const op: fc.Arbitrary<Op> = fc.oneof(
      fc.record({ kind: fc.constant("send" as const), session: fc.nat(3), ask: fc.boolean(), name: fc.option(fc.nat(2), { nil: null }) }),
      fc.record({ kind: fc.constant("rank" as const), thread: fc.nat(12) }),
      fc.record({ kind: fc.constant("add" as const), thread: fc.nat(12) }),
      fc.record({ kind: fc.constant("remove" as const), thread: fc.nat(12) }),
      fc.record({ kind: fc.constant("undo" as const), thread: fc.nat(12) }),
      fc.record({ kind: fc.constant("read" as const), thread: fc.nat(12) }),
      fc.record({ kind: fc.constant("resolve" as const), thread: fc.nat(12) }),
    );
    fc.assert(
      fc.property(fc.array(op, { minLength: 1, maxLength: 40 }), (ops) => {
        const withPriority = open();
        const twin = open();
        const threads: [string[], string[]] = [[], []];
        const lastBefore = new Map<string, { at: string | null; off_at: string | null }>();
        const view = (store: InboxStore, ids: string[]) =>
          store
            .listRows()
            .map((row) =>
              JSON.stringify({ i: ids.indexOf(row.thread_id), section: row.section, unread: row.unread, unseen: row.unseen, questions: row.questions, read: (row.read_at ?? null) !== null, resolved: row.resolved_at !== null, priority: "priority" in row }),
            )
            .sort();
        for (const step of ops) {
          const cursorBefore = withPriority.store.cursor();
          if (step.kind === "send") {
            const landed: number[] = [];
            for (const [k, w] of [withPriority, twin].entries()) {
              const result = w.store.sendMessage({ project_id: w.project.id, author: agent(`ses_${step.session}`), body: step.ask ? ASK : "News", ...(step.name !== null ? { thread: `lane-${step.name}` } : {}) }).message;
              if (!threads[k]!.includes(result.thread_id)) threads[k]!.push(result.thread_id);
              landed.push(threads[k]!.indexOf(result.thread_id));
            }
            expect(landed[0]).toBe(landed[1]);
            continue;
          }
          if (step.kind === "read" || step.kind === "resolve") {
            for (const [k, w] of [withPriority, twin].entries()) {
              const id = threads[k]![step.thread];
              if (!id) continue;
              if (step.kind === "read") code(() => w.store.markRead(id, true));
              else w.store.resolveThread(id, true, "person");
            }
            continue;
          }
          // Priority runs on one store only.
          const id = threads[0]![step.thread];
          if (!id) continue;
          if (step.kind === "rank") code(() => withPriority.store.rankPriority(id, { why: "w" }));
          if (step.kind === "add") code(() => lastBefore.set(id, withPriority.store.setPriority(id, true)));
          if (step.kind === "remove") lastBefore.set(id, withPriority.store.setPriority(id, false));
          if (step.kind === "undo" && lastBefore.has(id)) withPriority.store.restorePriority(id, lastBefore.get(id));
          expect(withPriority.store.cursor()).toBe(cursorBefore);
          expect(view(withPriority.store, threads[0]!)).toEqual(view(twin.store, threads[1]!));
          const ids = cleared(withPriority.store);
          expect(new Set(ids).size).toBe(ids.length);
        }
        expect(view(withPriority.store, threads[0]!)).toEqual(view(twin.store, threads[1]!));
        expect(withPriority.store.cursor()).toBe(twin.store.cursor());
      }),
      { numRuns: 60 },
    );
  });
});
