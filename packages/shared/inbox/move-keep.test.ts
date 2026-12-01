/**
 * Multiple Inboxes: what a move leaves behind in the Inbox it came from, and markups shared across Inboxes.
 *
 * The failures this guards: an agent that read a moved file's old absolute path just before the move finding it gone
 * (the source keeps its copies for a day), those copies kept forever (each Inbox's sweep removes them after the day),
 * an empty project row left in an Inbox after its last thread moved out (or in the destination after a move that was
 * undone), a project removed while something still works in it, a markup named only by another Inbox's comment
 * removed by a delete, and a markup kept forever because the comment naming it was in another Inbox.
 */
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import { inboxId, type InboxAuthor } from "@plannotator/core/inbox-types";
import { inboxBlobPath, recordInboxAttachments } from "./attachments";
import { inboxMarkupsDir, writeInboxMarkup } from "./markups";
import { INBOX_MOVED_FILES_FILE } from "./move-keep";
import { inboxUploadAttachments, receiveInboxUpload } from "./uploads";
import { openInboxStores } from "./stores";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_keep", name: null };
const WORK = `box_01KWRK${"1".repeat(20)}`;
const DAY = 24 * 60 * 60 * 1000;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const comment = (id: string, path: string) => ({ id, blockId: "block-0", startOffset: 0, endOffset: 4, type: "COMMENT", text: "Look.", originalText: "file", createdA: 1, images: [{ path, name: "drawing" }] });

function world() {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-move-keep-"));
  roots.push(dataDir);
  const clock = { now: Date.parse("2026-12-01T10:00:00.000Z") };
  const open = () => openInboxStores(dataDir, { now: () => new Date(clock.now) });
  const stores = open();
  stores.of(WORK);
  return { dataDir, clock, open, stores };
}

async function sentThread(stores: ReturnType<typeof openInboxStores>, name: string) {
  const first = stores.first;
  const project = first.ensureProject({ name: "repo", root: "/work/repo" });
  const upload = await receiveInboxUpload(first.dir, name, new Blob([`the ${name}`]).stream(), { at: new Date().toISOString() });
  const attachments = await inboxUploadAttachments(first.dir, [upload.upload_id], new Date().toISOString());
  const { message } = first.startPersonThread({ project_id: project.id, body: "files", to: { host: "pi", session: "s" }, idempotency_key: name, attachments });
  return { message, project, path: attachments[0]!.path, blob: inboxBlobPath(first.dir, upload.sha256) };
}

test("the source keeps a moved thread's sent files for a day; its sweep at the next start after that removes them", async () => {
  const w = world();
  const sent = await sentThread(w.stores, "notes.txt");
  w.stores.moveThread(sent.message.thread_id, WORK);
  // An agent that kept the old path still opens it.
  expect(existsSync(sent.path)).toBe(true);
  expect(existsSync(sent.blob)).toBe(true);
  // A delete in the first Inbox (a re-read and its sweep) within the day keeps them.
  const elsewhere = w.stores.first.ensureProject({ name: "elsewhere", root: "/work/elsewhere" });
  w.stores.first.sendMessage({ project_id: elsewhere.id, author: agent, body: "stays" });
  const other = w.stores.first.sendMessage({ project_id: elsewhere.id, author: agent, body: "other" }).message;
  w.stores.first.deleteThread(other.thread_id);
  expect(existsSync(sent.path)).toBe(true);
  // A start within the day keeps them.
  w.clock.now += DAY - 60_000;
  w.open();
  expect(existsSync(sent.path)).toBe(true);
  // A start after the day removes them; the moved thread reads its own copy.
  w.clock.now += 120_000;
  const later = w.open();
  expect(existsSync(sent.path)).toBe(false);
  const work = later.opened(WORK)!;
  expect(existsSync(work.messageWire(sent.message.id)!.attachments![0]!.path)).toBe(true);
});

test("with one Inbox the kept-files list is never read: a delete's sweep takes what only that list would keep", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-move-keep-one-"));
  roots.push(dataDir);
  const stores = openInboxStores(dataDir);
  const project = stores.first.ensureProject({ name: "repo", root: "/work/repo" });
  stores.first.sendMessage({ project_id: project.id, author: agent, body: "stays" });
  const gone = stores.first.sendMessage({ project_id: project.id, author: agent, body: "goes" }).message;
  // A file no message names, and a list no move of this Inbox wrote (there is no other Inbox) keeping it.
  const sha = "d".repeat(64);
  const blob = inboxBlobPath(stores.first.dir, sha);
  mkdirSync(dirname(blob), { recursive: true });
  writeFileSync(blob, "orphan");
  writeFileSync(join(stores.first.dir, INBOX_MOVED_FILES_FILE), `${JSON.stringify({ v: 1, thread: gone.thread_id, until: new Date(Date.now() + DAY).toISOString(), blobs: [sha], uploads: [] })}\n`);
  // A delete's re-read sweeps unnamed files: the list is not read, so it keeps nothing.
  stores.first.deleteThread(gone.thread_id);
  expect(existsSync(blob)).toBe(false);
  expect(existsSync(join(dataDir, "inboxes"))).toBe(false);
});

test("a server up for days: the hourly sweep takes what a move left once its day is up, with no move and no start", async () => {
  const w = world();
  const sent = await sentThread(w.stores, "report.txt");
  w.stores.moveThread(sent.message.thread_id, WORK);
  w.clock.now += DAY - 60_000;
  w.stores.sweepMovedFiles();
  expect(existsSync(sent.path)).toBe(true);
  w.clock.now += 120_000;
  // Nothing but time passed: the files stay until the sweep.
  expect(existsSync(sent.path)).toBe(true);
  w.stores.sweepMovedFiles();
  expect(existsSync(sent.path)).toBe(false);
  expect(existsSync(w.stores.opened(WORK)!.messageWire(sent.message.id)!.attachments![0]!.path)).toBe(true);
});

test("with one Inbox the hourly sweep reads and writes nothing of a move's kept files", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-move-keep-hour-"));
  roots.push(dataDir);
  const stores = openInboxStores(dataDir);
  // A list whose day is long up: a sweep that read it would rewrite it without the line.
  const file = join(stores.first.dir, INBOX_MOVED_FILES_FILE);
  const text = `${JSON.stringify({ v: 1, thread: "thr_gone", until: new Date(Date.now() - DAY).toISOString(), blobs: [], uploads: [] })}\n`;
  writeFileSync(file, text);
  stores.sweepMovedFiles();
  expect(readFileSync(file, "utf8")).toBe(text);
  expect(existsSync(join(dataDir, "inboxes"))).toBe(false);
});

test("a later move sweeps what an earlier move left a day ago, and a file a message still names stays", async () => {
  const w = world();
  const a = await sentThread(w.stores, "a.txt");
  const b = await sentThread(w.stores, "b.txt");
  w.stores.moveThread(a.message.thread_id, WORK);
  w.clock.now += DAY + 1;
  w.stores.moveThread(b.message.thread_id, WORK);
  expect(existsSync(a.path)).toBe(false);
  // b's copy is kept for its own day.
  expect(existsSync(b.path)).toBe(true);
  // Moved back, a is named here again: the sweep never takes a file a message names.
  w.stores.moveThread(a.message.thread_id, INBOX_FIRST_ID);
  w.clock.now += DAY + 1;
  w.open();
  expect(existsSync(w.stores.first.messageWire(a.message.id)!.attachments![0]!.path)).toBe(true);
});

test("the project an Inbox's last thread moved out of goes; one with a thread, a card or a routine left stays", () => {
  const w = world();
  const first = w.stores.first;
  const lone = first.ensureProject({ name: "lone", root: "/work/lone" });
  const busy = first.ensureProject({ name: "busy", root: "/work/busy" });
  const planned = first.ensureProject({ name: "planned", root: "/work/planned" });
  const t1 = first.sendMessage({ project_id: lone.id, author: agent, body: "only thread" }).message;
  const t2 = first.sendMessage({ project_id: busy.id, author: agent, body: "goes" }).message;
  first.sendMessage({ project_id: busy.id, author: agent, body: "stays" });
  const t3 = first.sendMessage({ project_id: planned.id, author: agent, body: "goes" }).message;
  const at = new Date(w.clock.now).toISOString();
  first.putScheduledThread({ id: inboxId("sch"), name: "Nightly", enabled: false, approved_at: null, prompt: "Run.", schedule: null, if_missed: "skip", runs_on: "this_computer", folder: { project_id: planned.id }, agent: "claude-code", attachments: [], thread_id: null, handled_through: null, created_at: at, updated_at: at } as never);
  for (const thread of [t1, t2, t3]) w.stores.moveThread(thread.thread_id, WORK);
  // The first Inbox keeps every project (one folder keeps one id and its settings here).
  expect(first.project(lone.id)).not.toBeNull();
  // The moved threads' projects are in the other Inbox.
  const work = w.stores.opened(WORK)!;
  expect(work.project(lone.id)?.root).toBe("/work/lone");
  // Moved back, the other Inbox's emptied instance goes; one with a thread or a routine left stays.
  first.sendMessage({ project_id: busy.id, author: agent, body: "another" });
  work.putScheduledThread({ id: inboxId("sch"), name: "Nightly", enabled: false, approved_at: null, prompt: "Run.", schedule: null, if_missed: "skip", runs_on: "this_computer", folder: { project_id: planned.id }, agent: "claude-code", attachments: [], thread_id: null, handled_through: null, created_at: at, updated_at: at } as never);
  for (const thread of [t1, t3]) w.stores.moveThread(thread.thread_id, INBOX_FIRST_ID);
  expect(work.project(lone.id)).toBeNull();
  expect(work.project(busy.id)).not.toBeNull();
  expect(work.project(planned.id)).not.toBeNull();
  // A restart agrees.
  expect(w.open().opened(WORK)!.project(lone.id)).toBeNull();
});

test("a move undone before the copy settled leaves no empty project in the Inbox it was going to", () => {
  const w = world();
  const first = w.stores.first;
  const project = first.ensureProject({ name: "repo", root: "/work/repo" });
  const thread = first.sendMessage({ project_id: project.id, author: agent, body: "stays" }).message;
  expect(() =>
    w.stores.moveThread(thread.thread_id, WORK, {
      fault: (stage) => {
        if (stage === "lines") throw new Error("crash");
      },
    }),
  ).toThrow("crash");
  const reopened = w.open();
  expect(reopened.first.isThreadRoot(thread.thread_id)).toBe(true);
  expect(reopened.opened(WORK)!.project(project.id)).toBeNull();
});

test("a markup another Inbox's comment names survives a delete; one only a deleted comment in another Inbox named goes", async () => {
  const w = world();
  const first = w.stores.first;
  const work = w.stores.opened(WORK)!;
  const shared = writeInboxMarkup(first.dir, PNG);
  const own = writeInboxMarkup(first.dir, Buffer.concat([PNG, Buffer.from([1])]));
  const base = mkdtempSync(join(tmpdir(), "plannotator-move-keep-files-"));
  roots.push(base);
  writeFileSync(join(base, "plan.md"), "# The plan\n\nfile words\n");
  /** A thread whose message carries plan.md, and a comment on that file drawing `markup`. */
  const commented = async (store: typeof first, root: string, id: string, markup: string) => {
    const project = store.ensureProject({ name: "repo", root });
    const attachments = await recordInboxAttachments(store.dir, ["plan.md"], { base, at: new Date().toISOString() });
    const message = store.sendMessage({ project_id: project.id, author: agent, body: "file", attachments }).message;
    store.saveAnnotation({ attachment_id: message.attachments![0]!.id, version: "current", annotation: comment(id, markup) });
    return message;
  };
  const here = await commented(first, "/work/repo", "c-here", shared.path);
  await commented(work, "/work/other", "c-there", shared.path);
  const alone = await commented(work, "/work/other", "c-alone", own.path);
  // Deleting the first Inbox's thread keeps the markup the other Inbox's comment names.
  first.deleteThread(here.thread_id);
  expect(existsSync(join(inboxMarkupsDir(first.dir), shared.name))).toBe(true);
  // Deleting the other Inbox's thread removes the markup only it named (markups are in the first Inbox's folder).
  work.deleteThread(alone.thread_id);
  expect(existsSync(join(inboxMarkupsDir(first.dir), own.name))).toBe(false);
  expect(existsSync(join(inboxMarkupsDir(first.dir), shared.name))).toBe(true);
});
