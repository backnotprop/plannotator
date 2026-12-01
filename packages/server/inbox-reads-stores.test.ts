/**
 * Multiple Inboxes: the decisions list and Settings → Activity over every Inbox store (inbox-reads-stores.ts), no Inbox
 * running. What can regress: with one Inbox, an answer that is not the first store's own; with two, a thread moved into
 * another Inbox missing from the decisions list or from Activity, or said twice while it is caught mid-move.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { activityEverywhere, openDecisionsEverywhere, snoozedEverywhere } from "./inbox-reads-stores";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const WORK = `box_01KWRN${"8".repeat(20)}`;
const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_reads", name: null };
const ASK = (q: string) => [":::question", q, "", "- [ ] Yes", "- [ ] No", ":::"].join("\n");
const DAY = { fromMs: Date.now() - 86_400_000, toMs: Date.now() + 3_600_000, projectId: null };

function seeded() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-reads-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const first = stores.first;
  const fern = first.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  const auth = first.sendMessage({ project_id: fern.id, author: agent, body: ASK("Charlie Dunn: retry a 409?"), subject: "Auth" }).message;
  const docs = first.sendMessage({ project_id: fern.id, author: { ...agent, session: "ses_other" }, body: ASK("Publish the docs?"), subject: "Docs" }).message;
  first.setSnooze(docs.id, new Date(Date.now() + 3_600_000).toISOString());
  return { stores, auth: auth.id, docs: docs.id, project: fern.id };
}

test("with one Inbox the decisions, the snoozed set and Activity are the first store's own answers", () => {
  const w = seeded();
  const first = w.stores.first;
  expect(JSON.stringify(openDecisionsEverywhere(w.stores, { projectId: null }))).toBe(JSON.stringify(first.openDecisions({ projectId: null })));
  expect(JSON.stringify(openDecisionsEverywhere(w.stores, { projectId: w.project }))).toBe(JSON.stringify(first.openDecisions({ projectId: w.project })));
  expect([...snoozedEverywhere(w.stores)]).toEqual([...first.snoozedThreads()]);
  expect(JSON.stringify(activityEverywhere(w.stores, DAY))).toBe(JSON.stringify(first.activity(DAY)));
  expect(JSON.stringify(activityEverywhere(w.stores, { ...DAY, projectId: w.project }))).toBe(JSON.stringify(first.activity({ ...DAY, projectId: w.project })));
});

test("a thread moved into another Inbox keeps its decisions in the queue's order and its Activity, said once mid-move too", () => {
  const w = seeded();
  const before = openDecisionsEverywhere(w.stores, { projectId: null }).map((decision) => decision.id);
  const activityBefore = JSON.stringify(activityEverywhere(w.stores, DAY));
  const projectBefore = JSON.stringify(activityEverywhere(w.stores, { ...DAY, projectId: w.project }));
  w.stores.moveThread(w.auth, WORK);
  expect(w.stores.first.isThreadRoot(w.auth)).toBe(false);
  // The same queue, the same order: the moved thread's decision kept its place.
  expect(openDecisionsEverywhere(w.stores, { projectId: null }).map((decision) => decision.id)).toEqual(before);
  expect(openDecisionsEverywhere(w.stores, { projectId: w.project }).map((decision) => decision.id)).toEqual(before);
  expect(JSON.stringify(activityEverywhere(w.stores, DAY))).toBe(activityBefore);
  expect(JSON.stringify(activityEverywhere(w.stores, { ...DAY, projectId: w.project }))).toBe(projectBefore);
  // Moved back with a crash right after the copy: in both stores, said once.
  expect(() => w.stores.moveThread(w.auth, INBOX_FIRST_ID, { fault: (stage) => { if (stage === "copied") throw new Error("crash"); } })).toThrow("crash");
  expect(w.stores.first.isThreadRoot(w.auth) && w.stores.opened(WORK)!.isThreadRoot(w.auth)).toBe(true);
  expect(openDecisionsEverywhere(w.stores, { projectId: null }).map((decision) => decision.id)).toEqual(before);
  expect(JSON.stringify(activityEverywhere(w.stores, DAY))).toBe(activityBefore);
});
