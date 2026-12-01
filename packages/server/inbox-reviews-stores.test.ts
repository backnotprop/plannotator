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
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxReviewIndex } from "./inbox-reviews";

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
