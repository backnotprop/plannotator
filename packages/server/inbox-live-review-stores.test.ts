/**
 * Multiple Inboxes: a live code review's thread held in an Inbox other than the first is opened, its comments taken
 * back and marked resolved there, through the review-thread routes' own handler (no Inbox running). What can regress:
 * "No live review" or "No message" for a review the person can see, because the routes read the first Inbox alone.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxLiveReview } from "./inbox-live-review";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BOX = "box_01M8PV9Z31XYPWTBAVWNMJYG2W";
const ANCHOR = { file: "src/retry.ts", side: "new" as const, line_start: 3, line_end: 3, code: ["retry();"] };

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-live-review-stores-")));
  roots.push(root);
  const repo = join(root, "ledger");
  mkdirSync(repo, { recursive: true });
  const stores = openInboxStores(join(root, "data"));
  const box = stores.of(BOX);
  const project = box.ensureProject({ name: "ledger", root: repo });
  const lead = box.startPersonThread({
    project_id: project.id,
    body: "2 comments on the code.",
    to: { host: "claude-code", session: "ses_a" },
    idempotency_key: "k:root",
    review_live: { key: "branch:main", title: "main" },
    review_batch: { id: "rb_k", lead: true },
  }).message;
  const member = box.sendReply(lead.id, { words: "Retry once.", idempotency_key: "k:1", review_anchor: ANCHOR, review_batch: { id: "rb_k", lead: false } }).reply;
  const review = createInboxLiveReview({
    store: stores.first,
    stores,
    serverSession: "srv",
    live: {} as never,
    resolveProject: async () => {
      throw new Error("not reached");
    },
    findProjects: async () => ({ projects: [] }),
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
  });
  const post = (path: string, body: Record<string, unknown> = {}) => {
    const url = new URL(`http://127.0.0.1${path}`);
    return review.route(new Request(url, { method: "POST", body: JSON.stringify({ serverSession: "srv", ...body }) }), url);
  };
  return { box, lead, member, post };
}

test("a live review whose thread moved to another Inbox is found there, and the next comments go into it", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-live-review-moved-")));
  roots.push(root);
  const repo = join(root, "ledger");
  mkdirSync(repo, { recursive: true });
  const stores = openInboxStores(join(root, "data"));
  const project = stores.first.ensureProject({ name: "ledger", root: repo });
  const lead = stores.first.startPersonThread({
    project_id: project.id,
    body: "Retry once.",
    to: { host: "claude-code", session: "ses_a" },
    idempotency_key: "k:root",
    review_live: { key: "branch:main", title: "main" },
    review_anchor: ANCHOR,
  }).message;
  stores.moveThread(lead.thread_id, BOX);
  const box = stores.of(BOX);
  const review = createInboxLiveReview({
    store: stores.first,
    stores,
    serverSession: "srv",
    live: {} as never,
    resolveProject: async () => project,
    findProjects: async () => ({ projects: [project] }),
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
  });
  const url = new URL(`http://127.0.0.1/api/inbox/review-threads?project_path=${encodeURIComponent(repo)}&key=branch%3Amain&serverSession=srv`);
  const read = (await (await review.route(new Request(url), url))!.json()) as { thread: { id: string } | null; messages: unknown[] };
  expect(read.thread?.id).toBe(lead.thread_id);
  expect(read.messages).toHaveLength(1);
  const sendUrl = new URL("http://127.0.0.1/api/inbox/review-threads/send");
  const body = { serverSession: "srv", idempotency_key: "k2", project_path: repo, review: { key: "branch:main", title: "main" }, comments: [{ anchor: ANCHOR, words: "And log it." }] };
  const sent = (await (await review.route(new Request(sendUrl, { method: "POST", body: JSON.stringify(body) }), sendUrl))!.json()) as { sent: string[]; thread: { id: string } };
  expect(sent.thread.id).toBe(lead.thread_id);
  expect(box.message(sent.sent[0]!)?.thread_id).toBe(lead.thread_id);
  // No second review thread in the first Inbox.
  expect(stores.first.listRows()).toEqual([]);
});

test("a comment in a second Inbox's review is marked resolved there", async () => {
  const w = world();
  const response = await w.post(`/api/inbox/review-threads/comments/${w.member.id}/resolve`, { resolved: true });
  expect(response?.status).toBe(200);
  expect(w.box.message(w.member.id)?.review_resolved).toBeTruthy();
});

test("a comment in a second Inbox's review is taken back there", async () => {
  const w = world();
  const later = w.box.sendReply(w.lead.id, { words: "And log it.", idempotency_key: "k:2", review_anchor: ANCHOR }).reply;
  const response = await w.post(`/api/inbox/review-threads/comments/${later.id}/take-back`);
  expect(((await response!.json()) as { taken: string[] }).taken).toEqual([later.id]);
  expect(w.box.message(later.id)?.taken_back_at).toBeTruthy();
});

test("opening a second Inbox's review finds it (and its folder) there", async () => {
  const w = world();
  // No review command in this world: the refusal after the thread and its folder were found.
  await expect(w.post(`/api/inbox/review-threads/${w.lead.id}/open`)).rejects.toMatchObject({ code: "review_unavailable" });
});
