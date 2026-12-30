/**
 * Which Inbox threads and agents are in, over the real store. What can regress: a read that shows another Inbox's
 * threads, a message held back or sent twice because its
 * thread had no place, and anything at all written or read otherwise by someone with one Inbox.
 * Moves, agents and where a new thread starts are in inbox-cases.json.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID as FIRST, type InboxBoxId } from "./inbox-set";
import { InboxStore } from "./store";
import { inboxSavedIndex } from "./store-log/saved-index-bun";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const WORK: InboxBoxId = `box_${"0".repeat(25)}1`;
const HOME: InboxBoxId = `box_${"0".repeat(25)}2`;
const agent = (session: string) => ({ kind: "agent" as const, host: "claude-code", session, name: "Claude Code" });
const ASK = ":::question\nWhich index?\n\n- [ ] Pagefind\n- [ ] Orama\n:::";

function open(dataDir = mkdtempSync(join(tmpdir(), "plannotator-placement-"))) {
  roots.push(dataDir);
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "repo", root: "/work/repo" }).id;
  const send = (session: string, body = "Hello", more: object = {}) => store.sendMessage({ project_id: project, author: agent(session), body, ...more }).message;
  const write = (session: string, key: string, more: object = {}) => store.startPersonThread({ project_id: project, body: "Go.", to: { host: "claude-code", session }, idempotency_key: key, ...more }).message;
  const inbox = (id: InboxBoxId, name: string) => store.inboxes.places.create({ id, name, colour: "blue", created_at: "2026-01-01T00:00:00.000Z" }, () => store.threadIds("all"));
  const move = (id: string, to: InboxBoxId) => store.inboxes.places.move([{ id, inbox: to, after: store.inboxes.places.lastMove(id) }], `move-${Math.random()}`);
  return { dataDir, dir: join(dataDir, "inbox"), store, project, send, write, inbox, move, of: (id: string) => store.inboxes.inboxOf(id) };
}

test("one Inbox: no file of the Inboxes is written by sends, replies, tags or deletes", () => {
  const { store, dir, send, write, of } = open();
  const root = send("ses_a", ASK);
  send("ses_b", "Me too", { reply_to: root.id });
  store.sendReply(root.id, { words: "Yes.", questions: [], idempotency_key: "r1" });
  const other = write("ses_c", "w1");
  store.deleteThread(other.id);
  expect(readdirSync(dir).filter((name) => /inboxes|moved-tell/.test(name))).toEqual([]);
  expect([of(root.id), store.threadIds(FIRST)]).toEqual([FIRST, [root.id]]);
});

test("an agent that is still starting is kept in no Inbox by its placeholder", () => {
  const { dir, inbox, write } = open();
  inbox(WORK, "Work");
  write("ses_work", "w1", { inbox: WORK });
  write("launch:lch_1", "w2", { coordinator_note: { coordinator: "ses_work", name: "Work", host: "claude-code", kind: "start", agent: true } });
  expect(readFileSync(join(dir, "agent-inboxes.json"), "utf8")).not.toContain("launch:");
});

test("an agent the person wrote to last on another computer: its new threads go with that thread, and back with its Undo", () => {
  const { store, inbox, send, of } = open();
  const old = send("ses_a");
  inbox(WORK, "Work");
  inbox(HOME, "Home");
  const far = "msg_far";
  store.inboxes.followed({ joins: { ses_a: [WORK] } });
  store.inboxes.followed({ joins: { ses_a: [WORK] }, by_person: far });
  const next = () => {
    const { id } = send("ses_a", "Next");
    const inbox = of(id);
    store.deleteThread(id);
    return inbox;
  };
  expect([of(old.id), next()]).toEqual([FIRST, WORK]);
  store.inboxes.followed({ move: "m1", inbox: HOME, joins: { ses_a: [HOME] }, tell: { msg_other: ["ses_a"] } });
  expect(next()).toBe(WORK);
  store.inboxes.followed({ move: "m2", inbox: HOME, joins: { ses_a: [HOME] }, tell: { [far]: ["ses_a"] } });
  expect(next()).toBe(HOME);
  store.inboxes.followed({ undo: "m2", move: "m3" });
  expect(next()).toBe(WORK);
});

describe("an agent", () => {
  test("is the same one when its conversation is continued, after the start of the Inbox too", () => {
    const { dataDir, inbox, send, store } = open();
    inbox(WORK, "Work");
    send("first");
    store.inboxes.agents.join("first", WORK);
    store.inboxes.agents.leave("first", FIRST);
    store.setDeliveryPresence({ connection: () => null, askerLive: () => true, standsInFor: (session: string) => (session === "resumed" ? ["first"] : []) } as never);
    const thread = send("resumed");
    expect(store.inboxes.inboxOf(thread.id)).toBe(WORK);
    const again = InboxStore.open(dataDir);
    expect(again.inboxes.agents.of("resumed")).toEqual([WORK]);
    again.inboxes.agents.join("resumed", FIRST);
    expect(again.inboxes.agents.of("first")).toEqual([WORK, FIRST]);
  });

  test("whose file is lost is in its threads' Inboxes", () => {
    const { dataDir, dir, inbox, send, move } = open();
    inbox(WORK, "Work");
    const thread = send("ses_a");
    move(thread.id, WORK);
    for (const name of ["agent-inboxes.json", "agent-inboxes.copy.json"]) rmSync(join(dir, name));
    expect(InboxStore.open(dataDir).inboxes.agents.of("ses_a")).toEqual([WORK]);
  });
});

test("a thread's later changes neither place it again nor bring back an agent taken out", () => {
  const { inbox, send, move, of, store } = open();
  inbox(WORK, "Work");
  const root = send("ses_a");
  move(root.id, WORK);
  store.inboxes.agents.join("ses_a", WORK);
  store.inboxes.agents.leave("ses_a", WORK);
  store.resolveThread(root.id, true, "person");
  expect([of(root.id), store.inboxes.agents.of("ses_a")]).toEqual([WORK, [FIRST]]);
});

test("a permission prompt's thread starts where its agent is", () => {
  const { inbox, send, of, store, project } = open();
  inbox(WORK, "Work");
  send("ses_a");
  store.inboxes.agents.join("ses_a", WORK);
  store.inboxes.agents.leave("ses_a", FIRST);
  const prompt = store.sendMessage({ project_id: project, author: agent("perm:ses_a"), body: ASK, permission: true }).message;
  expect(of(prompt.id)).toBe(WORK);
});

test("a retried send answers the thread it made, in the Inbox it was moved to", () => {
  const { inbox, send, move, of, store } = open();
  inbox(WORK, "Work");
  const sent = send("ses_a", "Once", { idempotency_key: "k1", thread: "auth" });
  move(sent.id, WORK);
  expect(send("ses_a", "Once", { idempotency_key: "k1", thread: "auth" }).id).toBe(sent.id);
  expect(send("ses_a", "More", { thread: "auth" }).thread_id).toBe(sent.id);
  expect([of(sent.id), store.threadIds("all")]).toEqual([WORK, [sent.id]]);
});

test("a place that cannot be written holds no message back, and its thread is named as lost", () => {
  const { dir, inbox, send, store } = open();
  inbox(WORK, "Work");
  const placed = send("ses_a");
  const blocked = join(dir, `thread-inboxes.json.${process.pid}.tmp`);
  mkdirSync(blocked);
  const landed = send("ses_a", "Still sent");
  expect(store.threadIds("all")).toEqual([placed.id, landed.id]);
  expect(store.inboxes.places.lost(store.threadIds("all"))).toEqual([landed.id]);
});

test("a deleted thread's place goes with it", () => {
  const { dir, inbox, send, store } = open();
  inbox(WORK, "Work");
  const [kept, gone] = [send("ses_a"), send("ses_a")];
  store.deleteThread(gone.id);
  expect(Object.keys(JSON.parse(readFileSync(join(dir, "thread-inboxes.json"), "utf8")).items)).toEqual([kept.id]);
});

test("a start from the saved index reads the places as they are, not as they were when it was saved", () => {
  const { dataDir, inbox, send, move } = open();
  inbox(WORK, "Work");
  const thread = send("ses_a");
  expect(InboxStore.saveIndexFromFiles(dataDir, inboxSavedIndex).written).toBe(true);
  move(thread.id, WORK);
  const again = InboxStore.open(dataDir, { savedIndex: inboxSavedIndex });
  expect(again.indexStatus().restored).toBe(true);
  expect(again.threadIds(WORK)).toEqual([thread.id]);
});

test("every read of many threads gives one Inbox's alone", () => {
  const { inbox, send, move, store, project } = open();
  const [here, there] = [send("ses_a", ASK), send("ses_a", ASK)];
  for (const one of [here, there]) store.saveReplyDraft(one.id, { body: "Half a reply", base: null });
  inbox(WORK, "Work");
  inbox(HOME, "Home");
  move(there.id, WORK);
  const ghost = store.ghostThreadFor(there.id);
  const span = { fromMs: 0, toMs: Date.now() + 60_000, projectId: null };
  const reads: Record<string, (scope: InboxBoxId | "all") => string[]> = {
    threadIds: (scope) => store.threadIds(scope),
    listRows: (scope) => store.listRows({ inbox: scope }).map((row) => row.thread_id),
    "listRows of a project": (scope) => store.listRows({ inbox: scope, projectId: project }).map((row) => row.thread_id),
    "listRows of a session": (scope) => store.listRows({ inbox: scope, session: "ses_a" }).map((row) => row.thread_id),
    listSections: (scope) => store.listSections(null, scope).flatMap((section) => section.threads.map((row) => row.thread_id)),
    openDecisions: (scope) => store.openDecisions({ inbox: scope }).map((one) => one.thread.id),
    unsentRows: (scope) => store.unsentRows({ inbox: scope }).map((row) => row.thread_id),
    threadsOf: (scope) => store.threadsOf(project, scope).map((one) => one.thread_id),
    streamMessages: (scope) => [...store.streamMessages(scope)].map((one) => one.thread_id),
    activity: (scope) => JSON.stringify(store.activity({ ...span, inbox: scope })).match(/msg_[0-9A-Z]{26}/g) ?? [],
  };
  const threads = (ids: string[]) => [...new Set(ids)].filter((id) => id !== ghost.id).sort();
  for (const [name, read] of Object.entries(reads)) {
    expect({ name, all: threads(read("all")), first: threads(read(FIRST)), work: threads(read(WORK)), home: read(HOME) }).toEqual({ name, all: [here.id, there.id].sort(), first: [here.id], work: [there.id], home: [] });
  }
  expect([...store.streamMessages(FIRST)].some((one) => one.thread_id === ghost.id)).toBe(false);
  expect(store.inboxes.places.lost([ghost.id])).toEqual([ghost.id]);
});
