/**
 * Multiple Inboxes: the Reviews index of one Inbox's store keeps its build while another Inbox is written to.
 *
 * The failure this guards: every Inbox takes its seqs from one clock, so a write in a second Inbox moves the first
 * store's cursor too; an index keyed on the cursor would rebuild on every write anywhere (all the threads re-read).
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import type { InboxReviewRow } from "@plannotator/core/inbox-types";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxReviewIndex } from "./inbox-reviews";
import { createInboxReviewIndexes, inboxKeepsProject, reviewRowsIn } from "./inbox-reviews-stores";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const agent = { kind: "agent" as const, host: "claude-code", session: "ses_reviews", name: null };
const WORK = `box_01KWRK${"0".repeat(20)}`;

test("a write in another Inbox leaves the first Inbox's Reviews index built; a write in the first rebuilds it", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-reviews-stores-"));
  roots.push(dataDir);
  const stores = openInboxStores(dataDir);
  const fern = stores.first.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  const work = stores.of(WORK);
  const harbor = work.ensureProject({ name: "harbor", root: "/work/harbor" });
  const index = createInboxReviewIndex(stores.first);

  const built = index.threads();
  work.sendMessage({ project_id: harbor.id, author: agent, subject: "In Work", body: "A note in the second Inbox." });
  expect(stores.first.cursor()).toBe(stores.cursor());
  expect(index.threads()).toBe(built);

  stores.first.sendMessage({ project_id: fern.id, author: agent, subject: "In the first", body: "A note in the first Inbox." });
  expect(index.threads()).not.toBe(built);
});

/** A review card in a thread of `project` (a root, then the agent's review), in `store`: the thread's id. */
function reviewThread(store: ReturnType<typeof openInboxStores>["first"], projectId: string, subject: string): string {
  const root = store.sendMessage({ project_id: projectId, author: agent, subject, body: "Please look." }).message;
  const sha = "c".repeat(64);
  store.sendMessage({ project_id: projectId, author: agent, reply_to: root.id, body: "The review.", guide: { sha256: sha, input_sha256: sha, bytes: 1, title: subject, sections: 1, files: 1, additions: 1, deletions: 0, review: true, chapters: ["One"] } });
  return root.thread_id;
}

test("a moved thread's review is in Reviews once, under its Inbox; with no Inbox named, every Inbox's", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-reviews-stores-"));
  roots.push(dataDir);
  const stores = openInboxStores(dataDir);
  stores.of(WORK);
  const harbor = stores.first.ensureProject({ name: "harbor", root: "/work/harbor" });
  const ledger = stores.first.ensureProject({ name: "ledger", root: "/work/ledger" });
  const moved = reviewThread(stores.first, harbor.id, "Retry jitter");
  const stays = reviewThread(stores.first, ledger.id, "Export order");
  const reviews = createInboxReviewIndexes(stores);
  expect(new Set(reviews.threads().map((t) => t.thread_id))).toEqual(new Set([moved, stays]));

  stores.moveThread(moved, WORK);
  expect(reviews.threads().map((t) => t.thread_id).sort()).toEqual([moved, stays].sort());

  // Each row in its thread's Inbox; a PR no thread owns in each Inbox keeping a project on its repository.
  const live = new Set([INBOX_FIRST_ID, WORK]);
  const inboxOfThread = (id: string) => stores.boxOf(stores.forThread(id));
  const repos = new Map([["github.com/acme/harbor", [harbor.id]], ["github.com/acme/ledger", [ledger.id]]]);
  const keepsRepo = (inbox: string, key: string) => inboxKeepsProject(stores, inbox, repos.get(key) ?? [], live);
  const pr = (repo: string) => ({ id: repo, thread_id: null, stacks: [{ host: "github.com", repo }] }) as unknown as InboxReviewRow;
  const rows = [...reviews.threads().map((t) => ({ id: t.thread_id, thread_id: t.thread_id, stacks: [] }) as unknown as InboxReviewRow), pr("acme/harbor"), pr("acme/ledger")];
  const ids = (shown: string | null) => reviewRowsIn(rows, shown, inboxOfThread, keepsRepo).map((row) => row.id).sort();
  expect(ids(WORK)).toEqual([moved, "acme/harbor"].sort());
  expect(ids(INBOX_FIRST_ID)).toEqual([stays, "acme/harbor", "acme/ledger"].sort());
  expect(ids(null)).toEqual(rows.map((row) => row.id).sort());
});

test("a review caught mid-move is listed once, from the Inbox holding it", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-reviews-stores-"));
  roots.push(dataDir);
  const stores = openInboxStores(dataDir);
  stores.of(WORK);
  const harbor = stores.first.ensureProject({ name: "harbor", root: "/work/harbor" });
  const thread = reviewThread(stores.first, harbor.id, "Retry jitter");
  expect(() =>
    stores.moveThread(thread, WORK, {
      fault: (stage) => {
        if (stage === "copied") throw new Error("crash");
      },
    }),
  ).toThrow("crash");
  expect(stores.first.isThreadRoot(thread) && stores.of(WORK).isThreadRoot(thread)).toBe(true);
  expect(createInboxReviewIndexes(stores).threads().map((t) => t.thread_id)).toEqual([thread]);
});

test("with one Inbox the Reviews read is the first store's own index answer, and no row is filtered", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-reviews-stores-"));
  roots.push(dataDir);
  const stores = openInboxStores(dataDir);
  const harbor = stores.first.ensureProject({ name: "harbor", root: "/work/harbor" });
  reviewThread(stores.first, harbor.id, "Retry jitter");
  const reviews = createInboxReviewIndexes(stores);
  const read = reviews.threads();
  expect(read).toHaveLength(1);
  expect(reviews.threads()).toBe(read);
  const rows = read.map((t) => ({ id: t.thread_id, thread_id: t.thread_id, stacks: [] }) as unknown as InboxReviewRow);
  expect(reviewRowsIn(rows, null, () => INBOX_FIRST_ID, () => false)).toBe(rows);
});
