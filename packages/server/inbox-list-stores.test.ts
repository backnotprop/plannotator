/**
 * Multiple Inboxes: the window's list read over every Inbox store (inbox-list-stores.ts), no Inbox running. What can
 * regress: with one Inbox, a list that is not the first store's own answer byte for byte (a row, an order, a field);
 * with two, a thread moved into another Inbox missing from that Inbox's list, its counts, its folder, its star, its
 * tag or its Priority (it lives in that Inbox's store), before and after a restart.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID, inboxWaitsOf } from "@plannotator/core/inbox-inboxes";
import { parseInboxThreadPullRef, type InboxAuthor } from "@plannotator/core/inbox-types";
import { inboxListSections } from "@plannotator/shared/inbox/list";
import { openInboxStores, type InboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxInboxes } from "./inbox-inboxes";
import { allProjectsEverywhere, listRowsEverywhere, pinsEverywhere, priorityThreadsEverywhere, projectsEverywhere, stepsEverywhere, tagsEverywhere, threadPullsEverywhere, threadTagsEverywhere } from "./inbox-list-stores";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const WORK = `box_01KWRM${"7".repeat(20)}`;
const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_list", name: null };

/** A first Inbox with three threads: one starred, in Priority, tagged, with a checklist and a PR; one read; one archived. */
function seeded(dataDir: string) {
  const stores = openInboxStores(dataDir);
  const first = stores.first;
  const fern = first.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  const auth = first.sendMessage({ project_id: fern.id, author: agent, body: "Charlie Dunn: the auth plan", subject: "Auth", thread: "auth" }).message;
  const docs = first.sendMessage({ project_id: fern.id, author: agent, body: "Docs are out", subject: "Docs" }).message;
  const old = first.sendMessage({ project_id: fern.id, author: agent, body: "Old one", subject: "Old" }).message;
  first.markRead(docs.id, true);
  first.resolveThread(old.id, true, "person");
  first.setPinned(auth.id, true);
  first.setPriority(auth.id, true);
  const tag = first.createInitiative({ name: "Q3", by: { kind: "person" } });
  first.setThreadTag(auth.id, tag.id, true);
  first.setThreadSteps({ thread_id: auth.id, agent, steps: [{ step: "Ship it", status: "doing" }] });
  first.changeThreadPulls({ thread_id: auth.id, add: [parseInboxThreadPullRef("acme/notes#12") as never], by: { kind: "person" } });
  return { stores, auth: auth.id, docs: docs.id, old: old.id, tag: tag.id, project: fern.id };
}

const tempData = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-list-stores-")));
  roots.push(root);
  return join(root, "data");
};

test("with one Inbox every list read is the first store's own answer, byte for byte", () => {
  const w = seeded(tempData());
  const first = w.stores.first;
  expect(w.stores.everywhere("switcher")).toHaveLength(1);
  expect(JSON.stringify(listRowsEverywhere(w.stores))).toBe(JSON.stringify(first.listRows()));
  expect(JSON.stringify(listRowsEverywhere(w.stores))).toBe(JSON.stringify(first.rowsIn({ inbox: "all" })));
  // The same objects, not copies: nothing re-ordered, nothing re-built.
  expect(pinsEverywhere(w.stores)).toBe(first.pins());
  expect(priorityThreadsEverywhere(w.stores)).toBe(first.priorities().threads);
  expect(JSON.stringify(stepsEverywhere(w.stores))).toBe(JSON.stringify(first.allSteps()));
  expect(JSON.stringify(threadPullsEverywhere(w.stores))).toBe(JSON.stringify(first.allThreadPulls()));
  expect(JSON.stringify([...threadTagsEverywhere(w.stores)])).toBe(JSON.stringify([...first.allThreadTags()]));
  expect(JSON.stringify(tagsEverywhere(w.stores).map(({ tag }) => tag))).toBe(JSON.stringify(first.initiatives()));
  expect(JSON.stringify(projectsEverywhere(w.stores).map(({ project }) => project))).toBe(JSON.stringify(first.listProjects()));
  expect(projectsEverywhere(w.stores).every(({ store }) => store === first)).toBe(true);
});

/** The Inbox module as the server wires it, with Work defined (switch on). */
function wired(stores: InboxStores) {
  if (!stores.first.inboxes.list().some((def) => def.id === WORK)) stores.first.inboxes.create("Work", "green", WORK);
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

/** What the list model shows for Inbox `inbox`: its rows (inbox-inboxes.ts `scope` over every Inbox's rows). */
const listOf = (stores: InboxStores, inboxes: ReturnType<typeof wired>, inbox: string) => inboxes.scope(listRowsEverywhere(stores), inbox).map((row) => row.thread_id);

test("a thread moved into another Inbox is listed there, with its star, Priority, tag, checklist, PR and folder, also after a restart", () => {
  const dataDir = tempData();
  const w = seeded(dataDir);
  const inboxes = wired(w.stores);
  w.stores.moveThread(w.auth, WORK);
  const box = w.stores.opened(WORK)!;
  expect(box.isThreadRoot(w.auth)).toBe(true);
  expect(w.stores.first.isThreadRoot(w.auth)).toBe(false);
  for (const stores of [w.stores, openInboxStores(dataDir)]) {
    const shown = wired(stores);
    expect(listOf(stores, shown, WORK)).toEqual([w.auth]);
    expect(listOf(stores, shown, INBOX_FIRST_ID)).not.toContain(w.auth);
    expect(listOf(stores, shown, INBOX_FIRST_ID).sort()).toEqual([w.docs, w.old].sort());
    // Said once over every Inbox (the switcher's and the badge's rows).
    expect(listRowsEverywhere(stores).filter((row) => row.thread_id === w.auth)).toHaveLength(1);
    expect(pinsEverywhere(stores).map((pin) => pin.thread_id)).toEqual([w.auth]);
    expect(priorityThreadsEverywhere(stores).map((entry) => entry.thread_id)).toEqual([w.auth]);
    expect(stepsEverywhere(stores).map((list) => list.thread_id)).toEqual([w.auth]);
    expect(threadPullsEverywhere(stores).map((pull) => pull.thread_id)).toEqual([w.auth]);
    // Its tag is Work's own (made there by name), and the list's tags name it.
    const tagIds = threadTagsEverywhere(stores).get(w.auth)!;
    expect(tagIds).toHaveLength(1);
    expect(tagsEverywhere(stores).find(({ tag }) => tag.id === tagIds[0])?.tag.name).toBe("Q3");
    // Its project is a folder in Work's list, counted there.
    const project = projectsEverywhere(stores).find(({ project }) => project.id === w.project);
    expect(project).toBeDefined();
    // The switcher's waits for Work count it: what Work's own rows wait on, not nothing.
    const rows = listRowsEverywhere(stores);
    const waits = shown.wire(rows, WORK, (list) => inboxListSections(list)).list.find((def) => def.id === WORK)!;
    expect(waits).toMatchObject(inboxWaitsOf(inboxListSections(rows.filter((row) => row.thread_id === w.auth))));
    expect(waits.waiting + waits.new).toBeGreaterThan(0);
  }
  void inboxes;
});

test("a new thread placed in another Inbox (side file) stays in that Inbox's list after the start-up fold moves it there", () => {
  const dataDir = tempData();
  const w = seeded(dataDir);
  w.stores.first.inboxes.create("Work", "green", WORK);
  // Placed in Work while the first store holds it (a session bound to Work started it).
  w.stores.first.inboxes.setThread(w.docs, WORK);
  const before = wired(w.stores);
  expect(listOf(w.stores, before, WORK)).toEqual([w.docs]);
  // The next start: the fold moves it into Work's store.
  const restarted = openInboxStores(dataDir);
  const after = wired(restarted);
  expect(restarted.opened(WORK)?.isThreadRoot(w.docs)).toBe(true);
  expect(listOf(restarted, after, WORK)).toEqual([w.docs]);
  expect(listOf(restarted, after, INBOX_FIRST_ID)).not.toContain(w.docs);
});

test("every project folder (Reviews' repository list) names a project only another Inbox keeps, each folder once", () => {
  const w = seeded(tempData());
  const first = w.stores.first;
  // One Inbox: the first store's own list, in its order.
  expect(JSON.stringify(allProjectsEverywhere(w.stores).map(({ project }) => project))).toBe(JSON.stringify(first.allProjects()));
  wired(w.stores);
  w.stores.moveThread(w.auth, WORK);
  const work = w.stores.opened(WORK)!;
  const ledger = work.ensureProject({ name: "ledger", root: "/work/ledger" });
  expect(first.allProjects().some((project) => project.id === ledger.id)).toBe(false);
  const all = allProjectsEverywhere(w.stores);
  expect(all.map(({ project }) => project.id).sort()).toEqual([w.project, ledger.id].sort());
  expect(all.find(({ project }) => project.id === ledger.id)?.store).toBe(work);
  expect(all.find(({ project }) => project.id === w.project)?.store).toBe(first);
});

test("a thread caught in two stores mid-move is listed once, by its holder", () => {
  const w = seeded(tempData());
  wired(w.stores);
  // A crash right after the copy: the thread's lines are in both stores; the router's pin says Work holds it.
  expect(() => w.stores.moveThread(w.auth, WORK, { fault: (stage) => { if (stage === "copied") throw new Error("crash"); } })).toThrow("crash");
  expect([w.stores.first, w.stores.opened(WORK)!].filter((store) => store.isThreadRoot(w.auth))).toHaveLength(2);
  expect(listRowsEverywhere(w.stores).filter((row) => row.thread_id === w.auth)).toHaveLength(1);
  expect(pinsEverywhere(w.stores).filter((pin) => pin.thread_id === w.auth)).toHaveLength(1);
  expect(threadPullsEverywhere(w.stores).filter((pull) => pull.thread_id === w.auth)).toHaveLength(1);
});
