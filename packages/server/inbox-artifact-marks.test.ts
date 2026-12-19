/**
 * The marks' routes decide who is calling: a command naming an agent never trashes, restores or empties, nor does a
 * bare call that is no window's press, and an agent's key and archive reach only its own files. What can regress: the route taking an agent's word as the person's.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxId } from "@plannotator/core/inbox-types";
import { InboxArtifactMarkBook } from "@plannotator/shared/inbox/artifact-marks";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxArtifactMarks } from "./inbox-artifact-marks";
import { createInboxAttachmentRoutes } from "./inbox-attachments";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-artifact-marks-route-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const at = new Date().toISOString();
  const file = { id: inboxId("att"), path: "/work/harbor/plan.md", named_path: null, name: "plan.md", kind: "markdown" as const, sent_sha256: "a".repeat(64), size: 1, sent_at: at, sent_mtime: at };
  const root = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" }, body: "Plan", attachments: [file] }).message;
  const book = new InboxArtifactMarkBook(store);
  const linked = new WeakSet<Request>();
  let cleared: string | null = null;
  const marks = createInboxArtifactMarks({ book, serverSession: "s", readBody: async (req) => (await req.json()) as Record<string, unknown>, json: (body, status = 200) => Response.json(body, { status }), fromLinkedWindow: (req) => linked.has(req) });
  // `window`: the Inbox page's own press; `bare`: a script's or an agent's call with no page; `linked`: a linked computer's window.
  const post = async (path: string, body: Record<string, unknown>, from: "window" | "bare" | "linked" = "window") => {
    try {
      const headers: Record<string, string> = from === "window" ? { origin: "http://127.0.0.1:4100", host: "127.0.0.1:4100" } : {};
      const req = new Request(`http://127.0.0.1${path}`, { method: "POST", headers, body: JSON.stringify({ serverSession: "s", ...body }) });
      if (from === "linked") linked.add(req);
      const res = await marks.route(req, new URL(`http://127.0.0.1${path}`));
      cleared = res!.headers.get("clear-site-data");
      return res!.status === 200 ? "ok" : String(res!.status);
    } catch (error) {
      if (error instanceof InboxError) return error.code;
      throw error;
    }
  };
  return { book, post, thread: root.thread_id, key: file.id, cleared: () => cleared };
}

test("a command naming an agent never trashes, restores or empties; the window and a terminal do; a bare call does not", async () => {
  const w = world();
  const agent = { host: "claude-code", session: "ses_a" };
  expect(await w.post("/api/inbox/artifact-marks", { thread_id: w.thread, key: w.key, trashed: true, by: agent })).toBe("not_allowed");
  expect(await w.post("/api/inbox/artifact-marks", { thread_id: w.thread, key: w.key, archived: true, by: agent })).toBe("ok");
  expect(await w.post("/api/inbox/artifact-marks", { thread_id: w.thread, key: w.key, archived: true, by: { host: "codex", session: "ses_other" } })).toBe("artifact_not_yours");
  expect(await w.post("/api/inbox/artifact-marks", { thread_id: w.thread, key: w.key, trashed: true, by: { terminal: true } })).toBe("ok");
  expect(await w.post("/api/inbox/artifact-marks", { thread_id: w.thread, key: w.key, trashed: false, by: agent })).toBe("not_allowed");
  expect(w.book.get(w.key)?.trashed).toBeDefined();
  expect(await w.post("/api/inbox/trash/empty", { by: agent })).toBe("not_allowed");
  expect(await w.post("/api/inbox/trash/empty", { by: { terminal: true } })).toBe("not_allowed");
  expect(w.book.get(w.key)?.removed).toBeUndefined();
  expect(await w.post("/api/inbox/artifact-marks", { thread_id: w.thread, key: w.key, trashed: false }, "bare")).toBe("403");
  expect(await w.post("/api/inbox/trash/empty", {}, "bare")).toBe("403");
  expect(w.book.get(w.key)?.removed).toBeUndefined();
  expect(await w.post("/api/inbox/trash/empty", {}, "linked")).toBe("ok");
  expect(w.book.get(w.key)?.removed).toBeDefined();
  // Pictures are kept for good by their hash: Empty drops this browser's copies, its cache only (never storage or sign-in).
  expect(w.cleared()).toBe('"cache"');
});

test("a removed file is never served, even while its bytes are still on disk; a trashed one still is, so Restore loses nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-artifact-removed-route-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const at = new Date().toISOString();
  const sha = "b".repeat(64);
  mkdirSync(join(store.dir, "blobs"), { recursive: true });
  writeFileSync(join(store.dir, "blobs", sha), "shared bytes");
  const file = (name: string) => ({ id: inboxId("att"), path: `/work/harbor/${name}`, named_path: null, name, kind: "markdown" as const, sent_sha256: sha, size: 12, sent_at: at, sent_mtime: at });
  const [gone, kept] = [file("gone.md"), file("kept.md")];
  const root = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" }, body: "Two", attachments: [gone, kept] }).message;
  const book = new InboxArtifactMarkBook(store);
  const routes = createInboxAttachmentRoutes({ store, serverSession: "s", readBody: async () => ({}), removedFile: (thread, id) => book.removedFile(thread, id) });
  const read = async (id: string) => {
    const url = `http://127.0.0.1/api/inbox/attachments/${id}?version=sent`;
    try {
      return String((await routes(new Request(url), new URL(url)))!.status);
    } catch (error) {
      return error instanceof InboxError ? error.code : String(error);
    }
  };
  const person = { kind: "person" } as const;
  book.set(root.thread_id, gone.id, { trashed: true }, person);
  book.set(root.thread_id, kept.id, { trashed: true }, person);
  expect(await read(gone.id)).toBe("200");
  // Emptied at once; its bytes stay for the other trashed file that shares them.
  expect(book.empty([gone.id])).toMatchObject({ artifacts: 1, blobs: [] });
  expect(await read(gone.id)).toBe("attachment_removed");
  expect(await read(kept.id)).toBe("200");
});
