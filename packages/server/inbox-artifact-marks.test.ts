/**
 * The marks' routes decide who is calling: a command naming an agent never trashes, restores or empties, nor does a
 * bare call that is no window's press, and an agent's key and archive reach only its own files. What can regress: the route taking an agent's word as the person's.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxId } from "@plannotator/core/inbox-types";
import { InboxArtifactMarkBook } from "@plannotator/shared/inbox/artifact-marks";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxArtifactMarks } from "./inbox-artifact-marks";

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
  const marks = createInboxArtifactMarks({ book, serverSession: "s", readBody: async (req) => (await req.json()) as Record<string, unknown>, json: (body, status = 200) => Response.json(body, { status }), fromLinkedWindow: (req) => linked.has(req) });
  // `window`: the Inbox page's own press; `bare`: a script's or an agent's call with no page; `linked`: a linked computer's window.
  const post = async (path: string, body: Record<string, unknown>, from: "window" | "bare" | "linked" = "window") => {
    try {
      const headers: Record<string, string> = from === "window" ? { origin: "http://127.0.0.1:4100", host: "127.0.0.1:4100" } : {};
      const req = new Request(`http://127.0.0.1${path}`, { method: "POST", headers, body: JSON.stringify({ serverSession: "s", ...body }) });
      if (from === "linked") linked.add(req);
      const res = await marks.route(req, new URL(`http://127.0.0.1${path}`));
      return res!.status === 200 ? "ok" : String(res!.status);
    } catch (error) {
      if (error instanceof InboxError) return error.code;
      throw error;
    }
  };
  return { book, post, thread: root.thread_id, key: file.id };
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
});
