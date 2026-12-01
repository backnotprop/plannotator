/**
 * Multiple Inboxes: search over every Inbox's index (inbox-search-stores.ts), no Inbox running. What can regress: with
 * one Inbox, a search that is not the first index's own call and answer; with two, a thread moved into another Inbox
 * that search no longer finds (the window's ⌘K, the agents' `search`), or finds twice while it is caught mid-move.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import type { InboxSearchAnswer, InboxSearchQuery } from "@plannotator/core/inbox-search";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxSearchIndex } from "@plannotator/shared/inbox/search";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { boardStores } from "./inbox-board-stores";
import { createInboxSearchStores } from "./inbox-search-stores";

const roots: string[] = [];
const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const WORK = `box_01KWRP${"9".repeat(20)}`;
const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_find", name: null };

function seeded() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-search-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const first = stores.first;
  const fern = first.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  const tls = first.sendMessage({ project_id: fern.id, author: agent, body: "Charlie Dunn: the certificate renewal is due Friday.", subject: "TLS renewal" }).message;
  first.sendMessage({ project_id: fern.id, author: agent, body: "Renewal script attached; run it after the certificate check.", reply_to: tls.id });
  const docs = first.sendMessage({ project_id: fern.id, author: agent, body: "The docs build is green.", subject: "Docs" }).message;
  const index = new InboxSearchIndex(first);
  const reader = createInboxSearchStores(stores, index);
  disposers.push(() => reader.dispose(), () => index.dispose());
  return { stores, index, reader, tls: tls.id, docs: docs.id, project: fern.id };
}

/** An answer without its timing (two runs of one search differ only there). */
const shape = (answer: InboxSearchAnswer) => JSON.stringify({ ...answer, took_ms: 0 });
const threadIds = (answer: InboxSearchAnswer) => (answer.groups?.threads ?? []).map((row) => (row.type === "thread" ? row.id : null));
const messageThreads = (answer: InboxSearchAnswer) => (answer.groups?.messages ?? []).map((row) => (row.type === "message" ? row.thread_id : null));

const QUERIES: InboxSearchQuery[] = [{ q: "renewal" }, { q: "" }, { q: "certificate", group: "messages", offset: 0, limit: 5, scores: true }, { q: "renewal", sort: "newest" }];

test("with one Inbox every call is the first index's own, with the same arguments", async () => {
  const w = seeded();
  await w.reader.ensureBuilt();
  expect(w.reader.ready()).toBe(w.index.ready());
  expect(w.reader.threadCount()).toBe(w.index.threadCount());
  for (const query of QUERIES) expect(shape(w.reader.search(query, "agent"))).toBe(shape(w.index.search(query, "agent")));
  // The very call: what the first index answers is the answer.
  const calls: unknown[][] = [];
  const own = w.index.search.bind(w.index);
  const answer = own({ q: "docs" });
  w.index.search = (...args: Parameters<InboxSearchIndex["search"]>) => {
    calls.push(args);
    return answer;
  };
  expect(w.reader.search({ q: "docs", project: w.project }, "person")).toBe(answer);
  expect(calls).toEqual([[{ q: "docs", project: w.project }, "person"]]);
});

test("a thread moved into another Inbox is found there, once, by the window's search and the agents'", async () => {
  const w = seeded();
  await w.reader.ensureBuilt();
  const before = w.reader.search({ q: "renewal" });
  expect(threadIds(before)).toContain(w.tls);
  w.stores.moveThread(w.tls, WORK);
  expect(w.stores.first.isThreadRoot(w.tls)).toBe(false);
  await w.reader.ensureBuilt();
  const after = w.reader.search({ q: "renewal" });
  expect(threadIds(after).filter((id) => id === w.tls)).toHaveLength(1);
  expect(after.totals).toEqual(before.totals);
  // The agents' search: messages, one group, with ranks, by project.
  const agentQuery: InboxSearchQuery = { q: "certificate", project: w.project, group: "messages", offset: 0, limit: 10, scores: true };
  const found = w.reader.search(agentQuery, "agent");
  expect(messageThreads(found)).toEqual([w.tls, w.tls]);
  expect(found.scores?.messages).toHaveLength(2);
  expect(found.totals?.messages).toBe(2);
  // The empty search's recent threads and the project row: each once.
  const browse = w.reader.search({ q: "fern" });
  expect((browse.groups?.projects ?? []).length).toBe(1);
  // Moved back with a crash right after the copy: in both stores, found once.
  expect(() => w.stores.moveThread(w.tls, INBOX_FIRST_ID, { fault: (stage) => { if (stage === "copied") throw new Error("crash"); } })).toThrow("crash");
  await w.reader.ensureBuilt();
  expect(threadIds(w.reader.search({ q: "renewal" })).filter((id) => id === w.tls)).toHaveLength(1);
  expect(messageThreads(w.reader.search(agentQuery, "agent"))).toEqual([w.tls, w.tls]);
});

test("a tag picked in search (the id the window shows for its name) finds the threads another Inbox tagged with its own tag of that name, and only those", async () => {
  const w = seeded();
  const person = { kind: "person" } as const;
  const shown = w.stores.first.createInitiative({ name: "Payments", by: person });
  w.stores.moveThread(w.tls, WORK);
  const work = w.stores.opened(WORK)!;
  work.setThreadTag(w.tls, work.createInitiative({ name: "payments", by: person }).id, true);
  await w.reader.ensureBuilt();
  expect(threadIds(w.reader.search({ q: "", tags: [shown.id] }))).toEqual([w.tls]);
  // An Inbox with no tag of that name still filters: the first's untagged thread is not found.
  expect(threadIds(w.reader.search({ q: "docs", tags: [shown.id] }))).toEqual([]);
});

test("the window's search with an Inbox shown finds that Inbox's threads only (its tag by the shown id too); with none named, and for agents, every Inbox's", async () => {
  const w = seeded();
  const person = { kind: "person" } as const;
  const shownTag = w.stores.first.createInitiative({ name: "Payments", by: person });
  w.stores.first.inboxes.create("Work", "green", WORK);
  // An Inbox nothing was ever written to: defined, with no store yet.
  const EMPTY = `box_01KWRP${"7".repeat(20)}`;
  w.stores.first.inboxes.create("Studio", "teal", EMPTY);
  w.stores.moveThread(w.tls, WORK);
  const work = w.stores.opened(WORK)!;
  work.setThreadTag(w.tls, work.createInitiative({ name: "payments", by: person }).id, true);
  await w.reader.ensureBuilt();
  // The view as the route builds it (inbox.ts): the stores of the Inbox shown.
  const live = w.stores.first.inboxes.live();
  const viewOf = (inbox: string) => boardStores(w.stores, inbox, live);
  expect(threadIds(w.reader.search({ q: "renewal" }, "person", viewOf(WORK)))).toEqual([w.tls]);
  expect(threadIds(w.reader.search({ q: "docs" }, "person", viewOf(WORK)))).toEqual([]);
  expect(threadIds(w.reader.search({ q: "", tags: [shownTag.id] }, "person", viewOf(WORK)))).toEqual([w.tls]);
  const groupRead: InboxSearchQuery = { q: "certificate", group: "messages", offset: 0, limit: 10 };
  expect(messageThreads(w.reader.search(groupRead, "person", viewOf(WORK)))).toEqual([w.tls, w.tls]);
  expect(w.reader.search(groupRead, "person", viewOf(INBOX_FIRST_ID)).totals?.messages).toBe(0);
  expect(threadIds(w.reader.search({ q: "renewal" }, "person", viewOf(INBOX_FIRST_ID)))).toEqual([]);
  expect(threadIds(w.reader.search({ q: "docs" }, "person", viewOf(INBOX_FIRST_ID)))).toEqual([w.docs]);
  // The recent threads (no words): each Inbox's own.
  expect((w.reader.search({ q: "" }, "person", viewOf(WORK)).recent ?? []).map((row) => row.id)).not.toContain(w.docs);
  // An Inbox with no store yet finds nothing, and says so in the answer's shape.
  expect(viewOf(EMPTY)).toEqual([]);
  const none = w.reader.search({ q: "renewal" }, "person", viewOf(EMPTY));
  expect([none.threads, threadIds(none), Object.values(none.totals ?? {}).every((n) => n === 0)]).toEqual([0, [], true]);
  // None named (the phone, a linked computer, the switch off) and the agents' search: every Inbox's.
  expect(threadIds(w.reader.search({ q: "renewal" })).filter((id) => id === w.tls)).toHaveLength(1);
  expect(messageThreads(w.reader.search({ ...groupRead, scores: true }, "agent"))).toEqual([w.tls, w.tls]);
  // Caught mid-move (a crash right after the copy): found once across the two Inboxes' searches.
  expect(() => w.stores.moveThread(w.tls, INBOX_FIRST_ID, { fault: (stage) => { if (stage === "copied") throw new Error("crash"); } })).toThrow("crash");
  await w.reader.ensureBuilt();
  const found = [...threadIds(w.reader.search({ q: "renewal" }, "person", viewOf(WORK))), ...threadIds(w.reader.search({ q: "renewal" }, "person", viewOf(INBOX_FIRST_ID)))];
  expect(found.filter((id) => id === w.tls)).toHaveLength(1);
});
