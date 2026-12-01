/**
 * Multiple Inboxes: the window's file routes (inbox-attachments.ts) read a thread, a file and a comment in the Inbox
 * that holds it, with no Inbox running. What can regress: a file sent in another Inbox's thread that the window cannot
 * list or open ("No attachment"), a comment saved in the wrong Inbox, a Delete that misses the thread.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordInboxAttachments } from "@plannotator/shared/inbox/attachments";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxAttachmentRoutes } from "./inbox-attachments";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const SESSION = "srv_test";

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-attachments-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const box = stores.of("box_01M8PV5Z31XYPWTBAVWNMJYG2W");
  const work = join(root, "harbor");
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "notes.md"), "# Notes\n\nRenew the certificate.\n");
  const project = box.ensureProject({ name: "harbor", root: work });
  const [notes] = await recordInboxAttachments(box.dir, ["notes.md"], { base: work, at: new Date().toISOString() });
  const message = box.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: null }, body: "The notes.", attachments: [notes!] }).message;
  const routes = createInboxAttachmentRoutes({ store: stores.first, stores, serverSession: SESSION, readBody: async (req) => (await req.json()) as Record<string, unknown> });
  const get = (path: string) => routes(new Request(`http://127.0.0.1${path}`), new URL(`http://127.0.0.1${path}`));
  const post = (path: string, body: Record<string, unknown>) =>
    routes(new Request(`http://127.0.0.1${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: SESSION, ...body }) }), new URL(`http://127.0.0.1${path}`));
  return { stores, box, message, attachmentId: notes!.id, get, post };
}

describe("files of a thread in a second Inbox, from the window", () => {
  test("the thread's files are listed, a file opens, and Delete removes the thread there", async () => {
    const w = await world();
    const listed = (await (await w.get(`/api/inbox/threads/${w.message.thread_id}/attachments`))!.json()) as { attachments: { id: string }[] };
    expect(listed.attachments.map((file) => file.id)).toEqual([w.attachmentId]);
    const view = (await (await w.get(`/api/inbox/attachments/${w.attachmentId}/view`))!.json()) as { text: string };
    expect(view.text).toBe("# Notes\n\nRenew the certificate.\n");
    expect((await w.post(`/api/inbox/threads/${w.message.thread_id}/delete`, {}))!.status).toBe(200);
    expect(w.box.thread(w.message.thread_id)).toBeNull();
  });
});
