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
  test("Clear keeps out what an agent ranked, its Undo puts exactly that back, and an older window's Add lets agents rank again; no mark is written", () => {
    let clock = Date.parse("2026-11-12T10:00:00.000Z");
    const { dir, store, project } = open(() => new Date((clock += 60_000)));
    const a = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "Ship the rate-limit change?" }).message;
    const reply = store.sendMessage({ project_id: project.id, author: agent("ses_a"), body: "Again", reply_to: a.id }).message;
    let told = 0;
    store.onPriorityChange(() => told++);
    const cursor = store.cursor();
    const none = { at: null, off_at: null };

    // Nothing ranked: neither act writes anything.
    expect([store.setPriority(a.thread_id, true), store.setPriority(a.thread_id, false), told]).toEqual([none, none, 0]);
    expect(existsSync(file(dir))).toBe(false);

    store.rankPriority(a.thread_id, { why: "w" });
    expect(store.setPriority(a.thread_id, false)).toEqual(none);
    expect([cleared(store), store.ranked(a.thread_id)]).toEqual([[a.thread_id], false]);
    expect(code(() => store.rankPriority(a.thread_id, { why: "w" }))).toBe("priority_taken_out");
    expect(statSync(file(dir)).mode & 0o777).toBe(0o600);
    const off = store.restorePriority(a.thread_id, none);
    expect(store.ranked(a.thread_id)).toBe(true);
    store.restorePriority(a.thread_id, off);
    expect(InboxStore.open(dir).ranked(a.thread_id)).toBe(false);
    expect(store.setPriority(a.thread_id, true)).toEqual(off);
    expect([store.ranked(a.thread_id), store.priorities().threads]).toEqual([true, []]);
    // None of it is a store line.
    expect(store.cursor()).toBe(cursor);

    // A reply is not a thread; an unknown id, an archived thread and a bad restore are refused.
    expect(code(() => store.setPriority(reply.id, true))).toBe("thread_not_found");
    expect(code(() => store.setPriority("msg_01K70000000000000000000099", true))).toBe("thread_not_found");
    for (const bad of [null, "x", { at: "soon", off_at: null }, { at: null }, [off.off_at, null]]) expect(code(() => store.restorePriority(a.thread_id, bad))).toBe("validation_error");
    store.resolveThread(a.id, true, "person");
    expect(code(() => store.setPriority(a.thread_id, true))).toBe("thread_resolved");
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
