/**
 * Compaction loses nothing a read sees: a generated Inbox compacted reads exactly as the same Inbox never compacted,
 * after a restart, after more writes and a second compaction, at every cursor an agent, window, phone or linked
 * machine may resume from, after a stop at any step of the swap, with lines appended while the copy was made, and
 * not at all when a deletion came in between; and the running store's record directory follows every swap. The failures this guards: a dropped line that a fact read from the
 * order of lines needed (an archive, a name, a Send before a take-back, a PR event), a lost latest line, a lost
 * append, a deleted thread brought back, or a store left unreadable by a stop.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { InboxStore } from "../store";
import { compactProject } from "./compact";
import { PRE_COMPACT_SUFFIX } from "./jsonl-log";
import { keptAgainstToday } from "./kept-check";
import { everyRead, everyReadDigest } from "./reads";
import { writeInboxWorld } from "./world";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const SESSIONS = ["ses_world_a", "ses_world_b", "ses_world_c"];
const ALL = { share: 0, bytes: 0 };

function temp(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `plannotator-compact-${name}-`));
  roots.push(dir);
  return dir;
}

function world(seed: number, steps = 400) {
  const dataDir = temp("world");
  const written = writeInboxWorld({ dataDir, seed, steps });
  return { dataDir, now: written.now, store: written.store };
}

function copyOf(dataDir: string): string {
  const copy = temp("copy");
  cpSync(dataDir, copy, { recursive: true });
  return copy;
}

const reads = (store: InboxStore) => everyRead(store, { sessions: SESSIONS, bytes: false });

/** Every record line of the data dir's project files, counted. */
function lineCount(dataDir: string): number {
  const projects = join(dataDir, "inbox", "projects");
  let lines = 0;
  for (const key of readdirSync(projects)) for (const name of readdirSync(join(projects, key))) if (name.endsWith(".jsonl")) lines += readFileSync(join(projects, key, name), "utf8").split("\n").filter(Boolean).length;
  return lines;
}

/** Snapshot, copy and check every project as the Inbox's child does, then swap through the store's own log. */
function compactAll(store: InboxStore, now: () => Date, step?: () => void): number {
  const compaction = store.logCompaction()!;
  let swapped = 0;
  for (const project of store.allProjects()) {
    const snapshot = compaction.snapshot(project);
    if (!snapshot) continue;
    const result = compactProject({ snapshot, now: now().toISOString(), pid: process.pid, worth: ALL });
    expect(result.same === null || result.same === true).toBe(true);
    if (result.compacted.length > 0 && compaction.swap(snapshot, result.compacted, step)) swapped += result.compacted.length;
  }
  expectPlacesRight(store);
  return swapped;
}

/** The running store's record directory still points every record at its latest line, in the files as they are now. */
function expectPlacesRight(store: InboxStore): void {
  const { kept, today } = keptAgainstToday(store);
  expect(kept).toEqual(today);
}

function leftovers(dataDir: string): string[] {
  const projects = join(dataDir, "inbox", "projects");
  return readdirSync(projects).flatMap((key) => readdirSync(join(projects, key)).filter((name) => /pre-compact|compact-\d+\.tmp/.test(name)));
}

describe("compaction", () => {
  test(
    "a compacted Inbox reads as the same Inbox never compacted, at every cursor, after more writes and again",
    () => {
      fc.assert(
        fc.property(fc.integer({ min: 1, max: 2 ** 31 - 1 }), (seed) => {
          const { dataDir, now } = world(seed);
          const copy = copyOf(dataDir);
          const linesBefore = lineCount(copy);
          expect(compactAll(InboxStore.open(copy, { now }), now)).toBeGreaterThan(0);
          expect(lineCount(copy)).toBeLessThan(linesBefore);

          const original = InboxStore.open(dataDir, { now });
          const compacted = InboxStore.open(copy, { now });
          expect(reads(compacted)).toEqual(reads(original));
          // An agent, a window, a phone or a linked machine resuming from any cursor, a dropped line's seq included,
          // gets the latest of every record changed after it, as before.
          for (let cursor = 0; cursor <= original.cursor(); cursor++) expect(compacted.changesSince(cursor)).toEqual(original.changesSince(cursor));

          // More writes on the compacted store, a restart, a second compaction, a restart.
          const thread = compacted.threadIds()[0]!;
          compacted.markSeen(thread);
          compacted.resolveThread(thread, true, "person");
          const project = compacted.allProjects()[0]!;
          compacted.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_world_a", name: "Claude Code" }, body: "after\n\n:::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::", subject: "after", reply_to: thread });
          const live = reads(compacted);
          expect(reads(InboxStore.open(copy, { now }))).toEqual(live);
          compactAll(InboxStore.open(copy, { now }), now);
          expect(reads(InboxStore.open(copy, { now }))).toEqual(live);
        }),
        { numRuns: 4 },
      );
    },
    240_000,
  );

  test("typed notes go; the first line, picks, Sends and the latest line stay", () => {
    const { dataDir, now } = world(11, 600);
    const copy = copyOf(dataDir);
    compactAll(InboxStore.open(copy, { now }), now);
    const projects = join(copy, "inbox", "projects");
    for (const key of readdirSync(projects)) {
      const before = readFileSync(join(dataDir, "inbox", "projects", key, "questions.jsonl"), "utf8").split("\n").filter(Boolean);
      const after = new Set(readFileSync(join(projects, key, "questions.jsonl"), "utf8").split("\n").filter(Boolean));
      const previous = new Map<string, Record<string, unknown>>();
      const lastOf = new Map<string, string>();
      for (const raw of before) lastOf.set(JSON.parse(raw).id, raw);
      for (const raw of before) {
        const line = JSON.parse(raw);
        const prev = previous.get(line.id);
        previous.set(line.id, line.record);
        // Every kept line is one of the file's own lines, byte for byte (checked by the Set); every dropped one only
        // changed the typed answer, its revision or the set-aside, and was not its record's first or latest.
        if (after.has(raw)) continue;
        expect(prev).toBeDefined();
        expect(lastOf.get(line.id)).not.toBe(raw);
        const changed = Object.keys({ ...prev, ...line.record }).filter((k) => JSON.stringify(prev![k]) !== JSON.stringify(line.record[k]));
        expect(changed.every((k) => ["answer", "revision", "set_aside"].includes(k))).toBe(true);
      }
      for (const raw of after) expect(before).toContain(raw);
    }
  }, 60_000);

  test("a stop at any step of the swap leaves a store that reads the same, and the next start's clean-up removes what it left", () => {
    const { dataDir, now } = world(23, 220);
    const expected = reads(InboxStore.open(dataDir, { now }));
    let steps = 0;
    compactAll(InboxStore.open(copyOf(dataDir), { now }), now, () => void steps++);
    expect(steps).toBeGreaterThan(4);
    for (let stop = 0; stop < steps; stop++) {
      const copy = copyOf(dataDir);
      let at = 0;
      const store = InboxStore.open(copy, { now });
      expect(() =>
        compactAll(store, now, () => {
          if (at++ === stop) throw new Error("stopped");
        }),
      ).toThrow("stopped");
      expect(reads(InboxStore.open(copy, { now }))).toEqual(expected);
      InboxStore.open(copy, { now }).logCompaction()!.dropKept();
      expect(leftovers(copy)).toEqual([]);
      expect(reads(InboxStore.open(copy, { now }))).toEqual(expected);
    }
  }, 120_000);

  test("lines appended while the copy was made are kept; a deletion meanwhile stops the swap", () => {
    const { dataDir, now } = world(31);
    const store = InboxStore.open(dataDir, { now });
    const compaction = store.logCompaction()!;
    const project = store.allProjects().find((p) => store.listRows({ projectId: p.id }).length > 2)!;
    const snapshot = compaction.snapshot(project)!;
    const result = compactProject({ snapshot, now: now().toISOString(), pid: process.pid, worth: ALL });
    expect(result.compacted.length).toBeGreaterThan(0);
    // The Inbox keeps writing while its child compacts: a message, picks and a look, all in this project.
    const thread = store.listRows({ projectId: project.id })[0]!.thread_id;
    const sent = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "codex", session: "ses_world_b", name: null }, body: "meanwhile\n\n:::question\nNow?\n\n- [ ] Yes\n- [ ] No\n:::", subject: null, reply_to: thread });
    const q = store.questionsOf(sent.message.id)[0]!;
    store.savePicks(sent.message.id, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["Yes"] } }]);
    store.markSeen(thread);
    expect(compaction.swap(snapshot, result.compacted)).toBe(true);
    expectPlacesRight(store);
    const live = reads(store);
    expect(reads(InboxStore.open(dataDir, { now }))).toEqual(live);

    // A deletion between the copy and the swap: nothing is swapped, the copies go, the files stay as they are.
    const again = compaction.snapshot(project)!;
    store.markSeen(thread);
    const second = compactProject({ snapshot: again, now: now().toISOString(), pid: process.pid, worth: ALL });
    store.deleteThread(store.listRows({ projectId: project.id }).at(-1)!.thread_id);
    const files = again.compact.map((path) => readFileSync(path, "utf8"));
    expect(compaction.swap(again, second.compacted)).toBe(false);
    expect(again.compact.map((path) => readFileSync(path, "utf8"))).toEqual(files);
    for (const file of second.compacted) expect(existsSync(file.temp)).toBe(false);
    // The deletion removed the kept originals too: the deleted thread's lines are nowhere on disk.
    expect(leftovers(dataDir).filter((name) => name.endsWith(PRE_COMPACT_SUFFIX))).toEqual([]);
    expect(reads(InboxStore.open(dataDir, { now }))).toEqual(reads(store));
  }, 60_000);

  test("a copy lost to a power cut after the swap: its original is never removed, and the next start puts it back with the lines written since", () => {
    const { dataDir, now } = world(41);
    const store = InboxStore.open(dataDir, { now });
    const compaction = store.logCompaction()!;
    const project = store.allProjects().find((p) => store.listRows({ projectId: p.id }).length > 2)!;
    const snapshot = compaction.snapshot(project)!;
    const result = compactProject({ snapshot, now: now().toISOString(), pid: process.pid, worth: ALL });
    expect(compaction.swap(snapshot, result.compacted)).toBe(true);
    const swappedAt = new Map(result.compacted.map((file) => [file.path, statSync(file.path).size]));
    const thread = store.listRows({ projectId: project.id })[0]!.thread_id;
    store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "codex", session: "ses_world_b", name: null }, body: "after the swap\n\n:::question\nNow?\n\n- [ ] Yes\n- [ ] No\n:::", subject: null, reply_to: thread });
    store.markSeen(thread);
    const expected = reads(store);

    // The cut: the copies' own bytes never reached the disk. A file written since reads as NULs before its new lines;
    // one not written since reads as nothing.
    let nulled = 0;
    for (const [path, bytes] of swappedAt) {
      const buf = readFileSync(path);
      if (buf.length === bytes) {
        writeFileSync(path, "");
        continue;
      }
      buf.fill(0, 0, bytes - 1);
      writeFileSync(path, buf);
      nulled++;
    }
    expect(nulled).toBeGreaterThan(0);
    const swapped = [...swappedAt.keys()].sort();
    expect(compaction.dropKept().held.map((kept) => kept.slice(0, -PRE_COMPACT_SUFFIX.length)).sort()).toEqual(swapped);
    for (const path of swapped) expect(existsSync(`${path}${PRE_COMPACT_SUFFIX}`)).toBe(true);

    const restarted = InboxStore.open(dataDir, { now });
    expect(reads(restarted)).toEqual(expected);
    expect(restarted.logCompaction()!.dropKept().restored.sort()).toEqual(swapped);
    expect(leftovers(dataDir)).toEqual([]);
    for (const path of swapped) expect(readFileSync(path).includes(0)).toBe(false);
    expect(reads(InboxStore.open(dataDir, { now }))).toEqual(expected);
  }, 60_000);

  test("a file changed under the copy, or one with a torn last line, is not swapped", () => {
    const { dataDir, now } = world(37);
    const store = InboxStore.open(dataDir, { now });
    const compaction = store.logCompaction()!;
    const project = store.allProjects()[0]!;
    const snapshot = compaction.snapshot(project)!;
    const result = compactProject({ snapshot, now: now().toISOString(), pid: process.pid, worth: ALL });
    const target = result.compacted[0]!;
    // Something other than this Inbox rewrote the file (same length, other bytes): the swap must not follow it.
    const text = readFileSync(target.path, "utf8");
    writeFileSync(target.path, `${text.slice(0, -2)} \n`);
    expect(compaction.swap(snapshot, result.compacted)).toBe(false);
    writeFileSync(target.path, text.slice(0, -1));
    expect(statSync(target.path).size).toBe(Buffer.byteLength(text) - 1);
    const torn = compactProject({ snapshot: compaction.snapshot(project)!, now: now().toISOString(), pid: process.pid, worth: ALL });
    expect(torn.compacted.map((file) => file.path)).not.toContain(target.path);
    expect(torn.skipped.find((file) => file.path === target.path)?.why).toBe("its last line is torn");
  }, 60_000);

  test("the check catches a line a fact needed: dropping an archive line changes the digest", () => {
    const { dataDir, now } = world(5, 600);
    const copy = copyOf(dataDir);
    const projects = join(copy, "inbox", "projects");
    let removed = false;
    for (const key of readdirSync(projects)) {
      const path = join(projects, key, "messages.jsonl");
      const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
      const seen = new Map<string, { resolved: unknown; count: number }>();
      const total = new Map<string, number>();
      for (const raw of lines) total.set(JSON.parse(raw).id, (total.get(JSON.parse(raw).id) ?? 0) + 1);
      const index = lines.findIndex((raw) => {
        const line = JSON.parse(raw);
        const had = seen.get(line.id);
        seen.set(line.id, { resolved: line.record.resolved_at, count: (had?.count ?? 0) + 1 });
        return !!had && had.resolved !== line.record.resolved_at && had.count + 1 < total.get(line.id)!;
      });
      if (index === -1) continue;
      lines.splice(index, 1);
      writeFileSync(path, `${lines.join("\n")}\n`);
      removed = true;
      break;
    }
    expect(removed).toBe(true);
    const digest = (dir: string) => everyReadDigest(InboxStore.open(dir, { now }), { sessions: SESSIONS, bytes: false });
    expect(digest(copy)).not.toBe(digest(dataDir));
    expect(digest(copyOf(dataDir))).toBe(digest(dataDir));
  }, 60_000);

  test("the digest tells two Inboxes apart exactly where their reads differ", () => {
    const { dataDir, now } = world(31, 200);
    const read = (dir: string) => {
      const store = InboxStore.open(dir, { now });
      return { whole: everyRead(store, { sessions: SESSIONS, bytes: false }), digest: everyReadDigest(store, { sessions: SESSIONS, bytes: false }) };
    };
    const all = read(dataDir);
    const copy = copyOf(dataDir);
    let same = 0;
    let differ = 0;
    const projects = join(copy, "inbox", "projects");
    for (const file of readdirSync(projects).map((key) => join(projects, key, "messages.jsonl")).filter((path) => existsSync(path))) {
      const text = readFileSync(file, "utf8");
      const lines = text.trimEnd().split("\n");
      for (let at = 0; at < lines.length; at += Math.ceil(lines.length / 12)) {
        writeFileSync(file, `${lines.filter((_, i) => i !== at).join("\n")}\n`);
        const without = read(copy);
        const equal = Bun.deepEquals(without.whole, all.whole);
        expect(without.digest === all.digest).toBe(equal);
        if (equal) same++;
        else differ++;
      }
      writeFileSync(file, text);
    }
    expect(same).toBeGreaterThan(0);
    expect(differ).toBeGreaterThan(0);
  }, 60_000);

  // Every session's whole read of a long thread held at once took gigabytes (#6398).
  test("the digest is done with one session's read of a thread before it makes the next", () => {
    const { store } = world(5, 60);
    const steps: string[] = [];
    const agentThread = store.agentThread.bind(store);
    store.agentThread = (id, session) => {
      const thread = agentThread(id, session);
      steps.push("made");
      return thread && { ...thread, get messages() {
        steps.push("read");
        return thread.messages;
      } };
    };
    const thread = store.threadIds().find((id) => store.thread(id))!;
    everyReadDigest(store, { sessions: [], threadSessions: (id) => (id === thread ? SESSIONS : []), bytes: false });
    expect(steps).toEqual(SESSIONS.flatMap(() => ["made", "read"]));
  });
});
