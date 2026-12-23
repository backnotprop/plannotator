/**
 * Key, archive and trash on artifacts. What can regress: emptying removes bytes another live record still uses (a
 * second message, a draft's or a waiting message's file, a trashed file that may come back), an agent trashing or
 * marking what is not its own, the timer emptying early (a restored store, a clock that jumps), a newer send losing
 * its file's marks, a deleted thread's marks outliving it, and the lines growing without bound.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxTrashClock, inboxTrashDue, INBOX_TRASH_KEEP_MS, INBOX_TRASH_START_GRACE_MS } from "@plannotator/core/inbox-artifact-marks";
import { inboxId, type InboxAttachment } from "@plannotator/core/inbox-types";
import { InboxArtifactMarkBook, inboxFileTrashState, inboxSentPathOf, onBlobsRemoved, type InboxRemovedBlob } from "./artifact-marks";
import { ARTIFACT_MARKS_FILE } from "./schema";
import { inboxBlobPath, recordInboxAttachments } from "./attachments";
import { InboxError } from "./schema";
import { InboxStore } from "./store";
import { receiveInboxUpload } from "./uploads";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const DAY = 86_400_000;
const agent = (session: string) => ({ kind: "agent" as const, host: "claude-code", session, name: "Claude Code" });
const person = { kind: "person" } as const;

function open(at = Date.parse("2026-12-18T10:00:00.000Z")) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-artifact-marks-"));
  roots.push(dir);
  const work = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-artifact-work-")));
  roots.push(work);
  const clock = { t: at };
  const now = () => new Date((clock.t += 1000));
  const store = InboxStore.open(dir, { now });
  const project = store.ensureProject({ name: "harbor", root: work });
  const book = new InboxArtifactMarkBook(store, { now });
  /** A file on the agent's disk and its sent blob. */
  const file = (name: string, text: string): InboxAttachment => {
    const path = join(work, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
    const sha = createHash("sha256").update(text).digest("hex");
    mkdirSync(join(store.dir, "blobs"), { recursive: true });
    writeFileSync(inboxBlobPath(store.dir, sha), text);
    const iso = new Date(clock.t).toISOString();
    return { id: inboxId("att"), path, named_path: null, name, kind: "markdown", sent_sha256: sha, size: text.length, sent_at: iso, sent_mtime: iso };
  };
  const send = (session: string, attachments: InboxAttachment[], reply_to?: string) => store.sendMessage({ project_id: project.id, author: agent(session), body: "Files", attachments, ...(reply_to ? { reply_to } : {}) }).message;
  const blob = (a: InboxAttachment) => existsSync(inboxBlobPath(store.dir, a.sent_sha256));
  return { dir, work, clock, store, project, book, file, send, blob };
}

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof InboxError) return error.code;
    throw error;
  }
  return "ok";
}

function heard(): { removed: InboxRemovedBlob[][]; stop: () => void } {
  const removed: InboxRemovedBlob[][] = [];
  return { removed, stop: onBlobsRemoved((list) => removed.push(list.map((b) => ({ ...b })))) };
}

describe("emptying the trash", () => {
  test("removes a blob only no live record uses, and says which with its attachment ids", () => {
    const w = open();
    const shared = w.file("shared.md", "the same bytes");
    const alone = w.file("alone.md", "only here");
    const root = w.send("ses_a", [shared, alone]);
    // The same bytes sent again in another thread: another live record.
    const again = { ...w.file("elsewhere/shared.md", "the same bytes"), id: inboxId("att") };
    w.send("ses_b", [again]);
    w.book.set(root.thread_id, shared.id, { trashed: true }, person);
    w.book.set(root.thread_id, alone.id, { trashed: true }, person);
    const hook = heard();
    const done = w.book.empty(null);
    hook.stop();
    expect(done.artifacts).toBe(2);
    expect(hook.removed).toEqual([[{ sha256: alone.sent_sha256, attachment_ids: [alone.id] }]]);
    expect(w.blob(shared)).toBe(true);
    expect(w.blob(alone)).toBe(false);
    // The agent's own file on its disk is never touched.
    expect(readFileSync(alone.path, "utf8")).toBe("only here");
    expect(w.book.get(alone.id)?.removed).toBeDefined();
    // Running it again is harmless: nothing is said twice.
    const twice = heard();
    expect(w.book.empty(null).blobs).toEqual([]);
    twice.stop();
    expect(twice.removed).toEqual([]);
  });

  test("keeps a blob a draft's or a waiting message's file holds, and one a trashed file that is not emptied uses", async () => {
    const w = open();
    const held = w.file("held.md", "held by a draft");
    const other = w.file("other.md", "trashed but kept");
    const root = w.send("ses_a", [held]);
    const twin = { ...w.file("twin.md", "trashed but kept"), id: inboxId("att") };
    const second = w.send("ses_a", [other, twin], root.id);
    // A file the person added to a draft (or to Send later, or the outbox) is a pending record naming its blob, at any age.
    await receiveInboxUpload(w.store.dir, "held.md", new Response("held by a draft").body, { at: new Date(0).toISOString() });
    w.book.set(root.thread_id, held.id, { trashed: true }, person);
    w.book.set(second.thread_id, other.id, { trashed: true }, person);
    w.book.set(second.thread_id, twin.id, { trashed: true }, person);
    w.book.empty([held.id, other.id]);
    expect(w.blob(held)).toBe(true);
    // `twin` is still in the trash and may be restored: the bytes it shares stay.
    expect(w.blob(other)).toBe(true);
    expect(w.book.get(twin.id)?.trashed).toBeDefined();
  });

  test("keeps a blob a message of another project uses, and one a send that reuses the bytes is writing now", async () => {
    const w = open();
    const mine = w.file("mine.md", "used in two projects");
    const root = w.send("ses_a", [mine]);
    const other = w.store.ensureProject({ name: "fern-api", root: join(w.work, "fern") });
    const theirs = { ...w.file("fern/copy.md", "used in two projects"), id: inboxId("att") };
    w.store.sendMessage({ project_id: other.id, author: agent("ses_b"), body: "Copy", attachments: [theirs] });
    const busy = w.file("busy.md", "sent again right now");
    w.send("ses_a", [busy], root.id);
    w.book.set(root.thread_id, mine.id, { trashed: true }, person);
    w.book.set(root.thread_id, busy.id, { trashed: true }, person);
    // A send of the same bytes has taken the blob and not yet written its message.
    await recordInboxAttachments(w.store.dir, [busy.path], { base: w.work, at: new Date().toISOString() });
    w.book.empty(null);
    expect(w.blob(mine)).toBe(true);
    expect(w.blob(busy)).toBe(true);
  });

  test("a file sent a moment ago and emptied goes at once: the send's hold ends with its message", async () => {
    const w = open();
    writeFileSync(join(w.work, "fresh.md"), "sent a moment ago");
    const files = await recordInboxAttachments(w.store.dir, ["fresh.md"], { base: w.work, at: new Date().toISOString() });
    const root = w.send("ses_a", files);
    w.book.set(root.thread_id, files[0]!.id, { trashed: true }, person);
    w.book.empty(null);
    expect(w.blob(files[0]!)).toBe(false);
  });

  test("a file emptied seconds after it was sent loses its bytes at once, the same bytes sent again elsewhere stay, and a removed file stays removed", async () => {
    const w = open();
    const put = (name: string, text: string) => writeFileSync(join(w.work, name), text);
    const sent = async (names: string[], reply_to?: string) => {
      const files = await recordInboxAttachments(w.store.dir, names, { base: w.work, at: new Date().toISOString() });
      return { files, root: w.send("ses_a", files, reply_to) };
    };
    put("plan.md", "plan");
    put("board-before.png", "before");
    put("replay-1.log", "replay");
    put("probe.ts", "probe");
    const a = await sent(["plan.md", "board-before.png", "replay-1.log", "probe.ts"]);
    const [, beforeA, replayA] = a.files;
    w.book.set(a.root.thread_id, beforeA!.id, { trashed: true }, person);
    w.book.set(a.root.thread_id, replayA!.id, { trashed: true }, person);
    expect(w.book.empty([replayA!.id])).toMatchObject({ artifacts: 1, held: 0 });
    expect(w.blob(replayA!)).toBe(false);
    put("board-after.png", "after A");
    const afterA = (await sent(["board-after.png"], a.root.id)).files[0]!;
    w.book.set(a.root.thread_id, afterA.id, { trashed: true }, person);
    expect(w.book.empty([afterA.id]).blobs.length).toBe(1);
    expect(w.book.removedFile(a.root.thread_id, afterA.id)).toBe(true);
    // The same four files in a new thread, a new picture in reply, three trashed and two emptied at once.
    const b = await sent(["plan.md", "board-before.png", "replay-1.log", "probe.ts"]);
    const [, beforeB, replayB] = b.files;
    expect(w.blob(replayB!)).toBe(true);
    expect(w.book.removedFile(b.root.thread_id, replayB!.id)).toBe(false);
    put("board-after.png", "after B");
    const afterB = (await sent(["board-after.png"], b.root.id)).files[0]!;
    for (const f of [beforeB!, replayB!, afterB]) w.book.set(b.root.thread_id, f.id, { trashed: true }, person);
    expect(w.book.empty([replayB!.id, afterB.id])).toMatchObject({ artifacts: 2, held: 0 });
    expect(w.blob(replayB!) || w.blob(afterB)).toBe(false);
    // Trashed, not emptied: restorable, bytes kept, not removed.
    expect(w.blob(beforeB!)).toBe(true);
    expect(w.book.removedFile(b.root.thread_id, beforeB!.id)).toBe(false);
    expect(w.book.removedFile(a.root.thread_id, replayA!.id)).toBe(true);
    // A send taking removed bytes again, its message not yet written: held (not removed under it); once written they are its.
    put("again.log", "after B");
    const again = await recordInboxAttachments(w.store.dir, ["again.log"], { base: w.work, at: new Date().toISOString() });
    expect(w.book.empty([afterB.id])).toMatchObject({ blobs: [], held: 1 });
    w.send("ses_a", again, b.root.id);
    expect(w.blob(again[0]!)).toBe(true);
  });

  test("a stop between the removed line and the unlink is finished by the next timer run", () => {
    const w = open();
    const gone = w.file("gone.md", "cut off by a stop");
    const root = w.send("ses_a", [gone]);
    w.book.set(root.thread_id, gone.id, { trashed: true }, person);
    // The line says removed; the process stopped before the blob went.
    w.store.writeArtifactMark({ id: `${root.thread_id}:${gone.id}`, project_id: w.project.id, key: gone.id, thread_id: root.thread_id, removed: { at: new Date(w.clock.t).toISOString(), bytes: 17 } });
    const again = new InboxArtifactMarkBook(w.store, {});
    expect(again.get(gone.id)?.removed).toBeDefined();
    expect(w.blob(gone)).toBe(true);
    again.emptyDue({ nowMs: w.clock.t, upMs: INBOX_TRASH_START_GRACE_MS + 1 });
    expect(w.blob(gone)).toBe(false);
  });

  test("restore brings back every version, and a newer send keeps the family's marks", () => {
    const w = open();
    const v1 = w.file("design/plan.md", "version 1");
    const root = w.send("ses_a", [v1]);
    w.book.agentMarks(root.thread_id, "ses_a", { key: [v1.path] });
    writeFileSync(v1.path, "version 2");
    const v2 = { ...w.file("design/plan.md", "version 2"), id: inboxId("att") };
    w.send("ses_a", [v2], root.id);
    // One artifact under its first key, still key after the newer send.
    expect(w.book.get(v1.id)?.key_set).toBeDefined();
    w.book.set(root.thread_id, v2.id, { trashed: true }, person);
    expect(w.book.get(v1.id)?.trashed).toBeDefined();
    w.book.set(root.thread_id, v1.id, { trashed: false }, person);
    expect(w.book.empty(null)).toEqual({ artifacts: 0, blobs: [], held: 0 });
    expect(w.blob(v1) && w.blob(v2)).toBe(true);
  });
});

describe("a file sent again after the trash", () => {
  const resend = async (w: ReturnType<typeof open>, text: string, reply_to?: string) => {
    writeFileSync(join(w.work, "plan.md"), text);
    const [file] = await recordInboxAttachments(w.store.dir, ["plan.md"], { base: w.work, at: new Date().toISOString() });
    return { file: file!, message: w.send("ses_a", [file!], reply_to) };
  };
  const state = (w: ReturnType<typeof open>, thread: string, id: string) => inboxFileTrashState(w.store, thread, id);

  test("after Empty, the same bytes and changed bytes from the same path are a new live file; the old one stays removed", async () => {
    const w = open();
    const first = await resend(w, "plan v1");
    const thread = first.message.thread_id;
    w.book.set(thread, first.file.id, { trashed: true }, person);
    w.book.empty(null);
    expect(w.blob(first.file)).toBe(false);
    const same = await resend(w, "plan v1", first.message.id);
    const changed = await resend(w, "plan v2", first.message.id);
    for (const sent of [same, changed]) expect(state(w, thread, sent.file.id)).toBeNull();
    expect(state(w, thread, first.file.id)).toBe("removed");
    // The timer's next run keeps the new sends' bytes, the same bytes the removed file had included.
    w.book.emptyDue({ nowMs: w.clock.t, upMs: INBOX_TRASH_START_GRACE_MS + 1 });
    expect(w.blob(same.file) && w.blob(changed.file)).toBe(true);
    const marks = w.book.threadMarks(thread, w.clock.t);
    expect(marks.find((m) => m.key === first.file.id)).toMatchObject({ ids: [first.file.id], cut: true });
    expect(marks.find((m) => m.key === same.file.id)).toMatchObject({ ids: [same.file.id, changed.file.id] });
    expect(marks.find((m) => m.key === same.file.id)?.removed_at).toBeUndefined();
    // The agent's `key` names the path: the newest file, not the removed one.
    w.book.agentMarks(thread, "ses_a", { key: ["plan.md"] });
    expect(w.book.get(same.file.id)?.key_set).toBeDefined();
  });

  test("while in the trash, a new send is live and the old stays in the trash; Restore brings the old back as its own file", async () => {
    const w = open();
    const first = await resend(w, "plan v1");
    const thread = first.message.thread_id;
    w.book.set(thread, first.file.id, { trashed: true }, person);
    const again = await resend(w, "plan v2", first.message.id);
    expect(state(w, thread, again.file.id)).toBeNull();
    expect(state(w, thread, first.file.id)).toBe("trashed");
    expect(w.store.threadArtifactRefs(thread).map((ref) => ref.key)).toEqual([first.file.id, again.file.id]);
    w.book.set(thread, first.file.id, { trashed: false }, person);
    expect(state(w, thread, first.file.id)).toBeNull();
    expect(w.store.threadArtifactRefs(thread).map((ref) => ref.key)).toEqual([first.file.id, again.file.id]);
    // Restored with nothing sent after it: the next send is its newer version again.
    const lone = w.file("notes.md", "notes v1");
    const lonely = w.send("ses_a", [lone], first.message.id);
    w.book.set(thread, lone.id, { trashed: true }, person);
    w.book.set(thread, lone.id, { trashed: false }, person);
    const notes2 = { ...w.file("notes.md", "notes v2"), id: inboxId("att") };
    w.send("ses_a", [notes2], lonely.id);
    expect(w.store.threadArtifactRefs(thread).find((ref) => ref.key === lone.id)?.revisionKeys).toEqual([lone.id, notes2.id]);
  });
});

describe("who may mark", () => {
  test("an agent never trashes or restores, and marks only its own session's files", () => {
    const w = open();
    const mine = w.file("mine.md", "mine");
    const theirs = w.file("theirs.md", "theirs");
    const root = w.send("ses_a", [mine]);
    w.send("ses_b", [theirs], root.id);
    const upload = w.file("person.md", "the person's file");
    w.store.sendMessage({ project_id: w.project.id, author: person, body: "Mine", attachments: [upload], reply_to: root.id });
    expect(code(() => w.book.set(root.thread_id, mine.id, { trashed: true }, { kind: "agent", session: "ses_a" }))).toBe("not_allowed");
    expect(code(() => w.book.set(root.thread_id, mine.id, { trashed: false }, { kind: "agent", session: "ses_a" }))).toBe("not_allowed");
    expect(code(() => w.book.set(root.thread_id, upload.id, { archived: true }, { kind: "agent", session: "ses_a" }))).toBe("artifact_not_yours");
    expect(code(() => w.book.set(root.thread_id, theirs.id, { key_set: true }, { kind: "agent", session: "ses_a" }))).toBe("artifact_not_yours");
    const done = w.book.agentMarks(root.thread_id, "ses_a", { archive: [upload.path, theirs.id, join(w.work, "never-sent.md")] });
    expect(done.not_yours).toEqual([upload.path, theirs.id]);
    expect(done.not_found).toEqual([join(w.work, "never-sent.md")]);
    expect(w.book.all()).toEqual([]);
  });

  test("a resend or `key` clears archived; key wins over archive in one send; a sent path matches after the file is gone, through a symlink too", () => {
    const w = open();
    const log = w.file("tmp/replay.log", "log");
    const plan = w.file("plan.md", "plan");
    const root = w.send("ses_a", [log, plan]);
    w.book.agentMarks(root.thread_id, "ses_a", { archive: [log.path] });
    expect(w.book.get(log.id)?.archived).toBeDefined();
    const again = { ...w.file("tmp/replay.log", "log 2"), id: inboxId("att") };
    w.send("ses_a", [again], root.id);
    w.book.agentMarks(root.thread_id, "ses_a", { sent: [again.id] });
    expect(w.book.get(log.id)?.archived).toBeUndefined();
    const both = w.book.agentMarks(root.thread_id, "ses_a", { key: [plan.id], archive: [plan.id] });
    expect(both.kept_key).toEqual([plan.id]);
    expect(w.book.get(plan.id)).toMatchObject({ key_set: expect.anything() });
    expect(w.book.get(plan.id)?.archived).toBeUndefined();
    // Gone from disk, named through a symlinked folder: still the file that was sent.
    const link = join(mkdtempSync(join(tmpdir(), "plannotator-artifact-link-")), "work");
    roots.push(join(link, ".."));
    symlinkSync(w.work, link);
    rmSync(plan.path);
    const archived = w.book.agentMarks(root.thread_id, "ses_a", { key: [], archive: [inboxSentPathOf(join(link, "plan.md"), null)] });
    expect(archived.archived).toEqual([plan.id]);
  });
});

describe("the timer", () => {
  test("never in the first minutes after a start, never before 30 days by the trash record's own time", () => {
    const now = Date.parse("2026-12-18T10:00:00.000Z");
    const old = new Date(now - 40 * DAY).toISOString();
    expect(inboxTrashDue(old, now, INBOX_TRASH_START_GRACE_MS - 1)).toBe(false);
    expect(inboxTrashDue(old, now, INBOX_TRASH_START_GRACE_MS)).toBe(true);
    expect(inboxTrashDue(new Date(now - INBOX_TRASH_KEEP_MS + 60_000).toISOString(), now, DAY)).toBe(false);
    expect(inboxTrashDue(new Date(now + DAY).toISOString(), now, DAY)).toBe(false);
  });

  test("a wall clock that jumps forward while running brings no removal closer", () => {
    let wall = Date.parse("2026-12-18T10:00:00.000Z");
    let mono = 0;
    const clock = inboxTrashClock(() => wall, () => mono);
    const trashed = new Date(wall - 2 * DAY).toISOString();
    wall += 3_600_000;
    mono += 3_600_000;
    expect(inboxTrashDue(trashed, clock.read().nowMs, mono)).toBe(false);
    wall += 365 * DAY; // the clock jumps a year
    mono += 3_600_000;
    const read = clock.read();
    expect(read.nowMs - Date.parse(trashed)).toBeLessThan(3 * DAY);
    expect(inboxTrashDue(trashed, read.nowMs, read.upMs)).toBe(false);
  });

  test("a clock that started 40 days ahead and is put right keeps what is trashed after for its full 30 days", () => {
    const real = Date.parse("2026-12-18T10:00:00.000Z");
    let wall = real + 40 * DAY;
    let mono = 0;
    const clock = inboxTrashClock(() => wall, () => mono);
    wall += 3_600_000;
    mono += 3_600_000;
    clock.read();
    wall = real + 2 * 3_600_000; // set right
    mono += 3_600_000;
    const trashed = new Date(wall).toISOString();
    wall += 3_600_000;
    mono += 3_600_000;
    const read = clock.read();
    expect(inboxTrashDue(trashed, read.nowMs, read.upMs)).toBe(false);
    // A file trashed while the clock was ahead says it was trashed in the future: kept until then and 30 days more.
    expect(inboxTrashDue(new Date(real + 40 * DAY).toISOString(), read.nowMs, read.upMs)).toBe(false);
  });

  test("a store put back from a backup: nothing goes at start; only what was trashed 30 days ago by its record goes after", () => {
    const w = open();
    const old = w.file("old.md", "old");
    const fresh = w.file("fresh.md", "fresh");
    const root = w.send("ses_a", [old, fresh]);
    w.book.set(root.thread_id, old.id, { trashed: true }, person);
    w.book.set(root.thread_id, fresh.id, { trashed: true }, person);
    // The backup's lines, with their trash times far in the past.
    const file = join(w.store.dir, "projects", w.project.key, ARTIFACT_MARKS_FILE);
    const now = w.clock.t;
    const back = (days: number) => new Date(now - days * DAY).toISOString();
    const lines = readFileSync(file, "utf8").trim().split("\n").map((raw) => JSON.parse(raw));
    for (const line of lines) line.record.trashed.at = back(line.record.key === old.id ? 45 : 29);
    writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
    const store = InboxStore.open(w.dir);
    const book = new InboxArtifactMarkBook(store);
    expect(book.emptyDue({ nowMs: now, upMs: 60_000 }).artifacts).toBe(0);
    expect(w.blob(old)).toBe(true);
    expect(book.emptyDue({ nowMs: now, upMs: INBOX_TRASH_START_GRACE_MS }).artifacts).toBe(1);
    expect(w.blob(old)).toBe(false);
    expect(w.blob(fresh)).toBe(true);
  });
});

describe("the lines", () => {
  test("one appended line per change, read back at start; a deleted thread's lines go with it; compacted past twice the live ones", () => {
    const w = open();
    const a = w.file("a.md", "a");
    const b = w.file("b.md", "b");
    const one = w.send("ses_a", [a]);
    const two = w.send("ses_a", [b]);
    const file = join(w.store.dir, "projects", w.project.key, ARTIFACT_MARKS_FILE);
    const count = () => readFileSync(file, "utf8").trim().split("\n").length;
    w.book.set(one.thread_id, a.id, { archived: true }, person);
    w.book.set(two.thread_id, b.id, { archived: true }, person);
    expect(count()).toBe(2);
    expect(new InboxArtifactMarkBook(InboxStore.open(w.dir)).all().map((m) => m.key).sort()).toEqual([a.id, b.id].sort());
    w.store.deleteThread(one.thread_id);
    expect(w.book.all().map((m) => m.key)).toEqual([b.id]);
    expect(count()).toBe(1);
    for (let i = 0; i < 70; i++) w.book.set(two.thread_id, b.id, { key_set: i % 2 === 0 }, person);
    expect(count()).toBeLessThan(70);
    const reread = new InboxArtifactMarkBook(InboxStore.open(w.dir)).get(b.id);
    expect(reread?.archived).toBeDefined();
    expect(!!reread?.key_set).toBe(false);
  });
});
