/**
 * Multiple Inboxes: a thread in another Inbox keeps its reply draft and its comment drafts in that Inbox, through the
 * window's draft routes (inbox-reply-drafts.ts, inbox-comment-drafts.ts), with no Inbox running. What can regress:
 * a draft route that reads the first Inbox only, so the reply box of such a thread is refused as "No thread".
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readInboxCommentDraft } from "@plannotator/shared/inbox/comment-drafts";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxCommentDrafts } from "./inbox-comment-drafts";
import { createInboxReplyDrafts } from "./inbox-reply-drafts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const SESSION = "srv_test";
const json = (body: unknown, status = 200) => Response.json(body, { status });
const readBody = async (req: Request) => (await req.json()) as Record<string, unknown>;
const post = (path: string, body: Record<string, unknown>) => new Request(`http://127.0.0.1${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: SESSION, ...body }) });

function world() {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-inbox-drafts-stores-"));
  roots.push(dataDir);
  const stores = openInboxStores(dataDir);
  const box = stores.of("box_01M8PV5Z31XYPWTBAVWNMJYG2W");
  const project = box.ensureProject({ name: "harbor", root: "/work/harbor" });
  const thread = box.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: null }, body: "The TLS renewal is due." }).message;
  return { stores, box, threadId: thread.thread_id };
}

describe("drafts of a thread in a second Inbox", () => {
  test("the reply draft is saved and read in that Inbox", async () => {
    const w = world();
    const drafts = createInboxReplyDrafts({ store: w.stores.first, stores: w.stores, serverSession: SESSION, readBody, json, onChange: () => {} });
    const path = `/api/inbox/threads/${w.threadId}/draft`;
    const saved = await drafts.route(post(path, { body: "Renew it today." }), new URL(`http://127.0.0.1${path}`));
    expect(saved!.status).toBe(200);
    expect(w.box.replyDraft(w.threadId)?.body).toBe("Renew it today.");
    const read = await drafts.route(new Request(`http://127.0.0.1${path}`), new URL(`http://127.0.0.1${path}`));
    expect(((await read!.json()) as { draft: { body: string } }).draft.body).toBe("Renew it today.");
  });

  test("a comment draft is kept in that Inbox's folder", async () => {
    const w = world();
    const drafts = createInboxCommentDrafts({ store: w.stores.first, stores: w.stores, serverSession: SESSION, readBody, json });
    const path = `/api/inbox/threads/${w.threadId}/comment-draft`;
    const saved = await drafts.route(post(path, { key: "decision-reason:q1", text: "Renewing avoids the outage." }), new URL(`http://127.0.0.1${path}`));
    expect(saved!.status).toBe(200);
    expect(readInboxCommentDraft(w.box.dir, w.threadId, "decision-reason:q1")?.text).toBe("Renewing avoids the outage.");
  });
});
