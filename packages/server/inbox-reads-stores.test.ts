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
import { openInboxStores, type InboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxInboxes } from "./inbox-inboxes";
import { activityEverywhere, archivedRowsEverywhere, openDecisionsEverywhere, snoozedEverywhere, snoozesEverywhere } from "./inbox-reads-stores";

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

test("every Inbox's snoozes by thread (the rows', the badge's): a moved thread's is kept, and mid-move it is its holder's", () => {
  const w = seeded();
  const later = new Date(Date.now() + 5 * 3_600_000).toISOString();
  w.stores.moveThread(w.docs, WORK);
  expect(snoozesEverywhere(w.stores).get(w.docs)?.thread_id).toBe(w.docs);
  // Moved back with a crash right after the copy: the first Inbox holds it; a change of snooze there is the one read.
  expect(() => w.stores.moveThread(w.docs, INBOX_FIRST_ID, { fault: (stage) => { if (stage === "copied") throw new Error("crash"); } })).toThrow("crash");
  expect(w.stores.forThread(w.docs)).toBe(w.stores.first);
  w.stores.first.setSnooze(w.docs, later);
  expect([...snoozesEverywhere(w.stores)].map(([id, snooze]) => [id, snooze.until])).toEqual([[w.docs, later]]);
  w.stores.first.clearSnooze(w.docs);
  expect(snoozesEverywhere(w.stores).size).toBe(0);
});

/** The Inbox module as the server wires it (switch on, Work defined): its `inShown` is the list's own rule. */
function wired(stores: InboxStores) {
  stores.first.inboxes.create("Work", "green", WORK);
  return createInboxInboxes({
    on: () => true,
    store: stores.first,
    moveThread: (threadId, to, placed) => stores.moveThread(threadId, to, placed ? { placed: true } : {}),
    placeThreads: (threadIds, to) => stores.moveThreads(threadIds, to, { placed: true }).refused,
    holderOf: (threadId) => stores.forThread(threadId),
    heldIn: (threadId) => {
      const held = stores.ofThread(threadId);
      return held ? stores.boxOf(held) : null;
    },
    serverSession: "srv",
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
  });
}

test("with an Inbox shown, Archived, the decisions and Activity are that Inbox's threads only; none named: every Inbox's", () => {
  const w = seeded();
  const first = w.stores.first;
  const fern = first.project(w.project)!;
  // Archived: one stays in the first Inbox, one goes to Work with the auth thread.
  const old = first.sendMessage({ project_id: fern.id, author: agent, body: "Old notes", subject: "Old" }).message.id;
  const gone = first.sendMessage({ project_id: fern.id, author: agent, body: "Bob Tully: shipped", subject: "Shipped" }).message.id;
  first.resolveThread(old, true, "person");
  first.resolveThread(gone, true, "person");
  const inboxes = wired(w.stores);
  w.stores.moveThread(w.auth, WORK);
  w.stores.moveThread(gone, WORK);
  const read = (shown: string | null) => {
    const keep = inboxes.inShown(shown);
    return {
      decisions: openDecisionsEverywhere(w.stores, { projectId: null }, keep).map((decision) => decision.thread.id),
      projectDecisions: openDecisionsEverywhere(w.stores, { projectId: w.project }, keep).map((decision) => decision.thread.id),
      activity: activityEverywhere(w.stores, DAY, keep).threads.map((row) => row.thread_id).sort(),
      archived: archivedRowsEverywhere(w.stores, keep).map((row) => row.thread_id),
    };
  };
  const work = read(WORK);
  expect(work.decisions).toEqual([w.auth]);
  expect(work.projectDecisions).toEqual([w.auth]);
  expect(work.activity).toEqual([w.auth, gone].sort());
  expect(work.archived).toEqual([gone]);
  const home = read(INBOX_FIRST_ID);
  expect(home.decisions).toEqual([w.docs]);
  expect(home.activity).toEqual([w.docs, old].sort());
  expect(home.archived).toEqual([old]);
  // None named (the phone, a linked computer, the switch off): every Inbox's, each once.
  const all = read(null);
  expect(inboxes.inShown(null)).toBeNull();
  expect([...all.decisions].sort()).toEqual([w.auth, w.docs].sort());
  expect(all.activity).toEqual([w.auth, w.docs, old, gone].sort());
  expect([...all.archived].sort()).toEqual([old, gone].sort());
  // A linked computer's threads read as the first Inbox's: asked for the first Inbox and for none named only.
  expect([inboxes.readsFar(null), inboxes.readsFar(INBOX_FIRST_ID), inboxes.readsFar(WORK)]).toEqual([true, true, false]);
});
