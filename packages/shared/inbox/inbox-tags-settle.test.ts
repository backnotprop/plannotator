/**
 * Tags are each Inbox's own, and follow a thread that changes Inbox. What can regress: a thread that loses its tags on
 * the way, one that gets back a tag the person took off, a tag of one Inbox on another's thread, and leftovers of an Undo.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID as FIRST, type InboxBoxId } from "./inbox-set";
import { createInboxProjectTags } from "./project-tags";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const WORK: InboxBoxId = `box_${"0".repeat(25)}1`;
const HOME: InboxBoxId = `box_${"0".repeat(25)}2`;

function open() {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-inbox-tags-"));
  roots.push(dataDir);
  let store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "repo", root: "/work/repo" }).id;
  let n = 0;
  const inbox = (id: InboxBoxId, name: string) => store.inboxes.places.create({ id, name, colour: "blue", created_at: "2026-01-01T00:00:00.000Z" }, () => store.threadIds("all"));
  const thread = (body = "Go.") => store.startPersonThread({ project_id: project, body, to: { host: "claude-code", session: "ses_a" }, idempotency_key: `t${n++}` }).message.id;
  const say = (id: string, words: string) => store.sendReply(id, { words, questions: [], idempotency_key: `r${n++}` });
  const move = (id: string, to: InboxBoxId, name = `m${n++}`) => store.inboxes.places.move([{ id, inbox: to, after: store.inboxes.places.lastMove(id) }], name);
  const named = (ids: readonly string[]) => ids.map((id) => store.initiative(id)!.name).sort();
  const tags = (id: string) => named(store.threadTags(id));
  const live = (scope: InboxBoxId) => store.initiatives(scope).filter((tag) => tag.deleted_at === null).map((tag) => tag.name).sort();
  const reopen = () => {
    store = InboxStore.open(dataDir);
    return store;
  };
  return { dir: join(dataDir, "inbox"), project, inbox, thread, say, move, tags, named, live, reopen, get store() { return store; } };
}

test("a tag is one Inbox's: the same name twice, each thread in its own, and none put on a thread elsewhere", () => {
  const w = open();
  w.inbox(WORK, "Work");
  const [here, there] = [w.thread(), w.thread()];
  w.move(there, WORK);
  const first = w.store.createInitiative({ name: "Bug", by: { kind: "person" } });
  const work = w.store.createInitiative({ name: "bug", by: { kind: "person" }, inbox: WORK });
  expect(() => w.store.createInitiative({ name: "BUG", by: { kind: "person" }, inbox: WORK })).toThrow("already a tag");
  for (const id of [here, there]) w.say(id, "This is a #bug");
  expect([w.store.threadTags(here), w.store.threadTags(there)]).toEqual([[first.id], [work.id]]);
  expect([...w.store.allThreadTags()].sort()).toEqual([[here, [first.id]], [there, [work.id]]].sort() as [string, string[]][]);
  expect(w.store.setThreadTag(here, work.id, true)).toEqual([first.id]);
  w.store.renameInitiative(work.id, "Defect");
  expect(() => w.store.setThreadTag(here, work.id, true)).toThrow("initiative");
  expect([w.tags(here), w.tags(there)]).toEqual([["Bug"], ["Defect"]]);
  expect(w.store.threadTagMarkList().map((mark) => mark.thread_id)).toEqual([there]);
});

describe("a moved thread", () => {
  test("is in the tags it showed, made where missing with their colour, and not in one it typed and lost", () => {
    const w = open();
    w.inbox(WORK, "Work");
    const id = w.thread();
    const [bug, later] = ["Bug", "Later"].map((name) => w.store.createInitiative({ name, by: { kind: "person" } }).id) as [string, string];
    w.store.setTagColour(bug, "#123456", undefined);
    w.store.createInitiative({ name: "Later", by: { kind: "person" }, inbox: WORK });
    w.say(id, "#later maybe");
    w.store.setThreadTag(id, later, false);
    w.store.setThreadTag(id, bug, true);
    w.move(id, WORK);
    expect(w.tags(id)).toEqual(["Bug"]);
    expect(w.live(WORK)).toEqual(["Bug", "Later"]);
    expect(w.store.tagLook(w.store.threadTags(id)[0]!)?.colour).toBe("#123456");
    expect(w.reopen().threadTags(id)).toHaveLength(1);
  });

  test("loses a tag, and gets it back, by the id a window has from before the move", () => {
    const w = open();
    w.inbox(WORK, "Work");
    const id = w.thread();
    w.move(id, WORK);
    const bug = w.store.setThreadTagNamed(id, "Bug", true)[0]!;
    w.move(id, FIRST);
    expect(w.tags(id)).toEqual(["Bug"]);
    expect(w.store.setThreadTag(id, bug, false)).toEqual([]);
    w.store.setThreadTag(id, bug, true);
    expect(w.tags(id)).toEqual(["Bug"]);
  });

  test("goes back by Undo with what it has now, and leaves no tag behind", () => {
    const w = open();
    w.inbox(WORK, "Work");
    const id = w.thread();
    const bug = w.store.createInitiative({ name: "Bug", by: { kind: "person" } }).id;
    w.store.setThreadTag(id, bug, true);
    w.move(id, WORK, "m-one");
    w.move(id, WORK, "m-one");
    expect(w.live(WORK)).toEqual(["Bug"]);
    w.move(id, FIRST);
    expect([w.store.threadTags(id), w.live(WORK), w.live(FIRST)]).toEqual([[bug], [], ["Bug"]]);
    w.move(id, WORK);
    w.store.setThreadTag(id, w.store.threadTags(id)[0]!, false);
    w.move(id, FIRST);
    expect([w.tags(id), w.live(FIRST)]).toEqual([[], ["Bug"]]);
  });

  test("leaves a tag that came with it when another thread, a card, a project or a new name uses it", () => {
    const w = open();
    w.inbox(WORK, "Work");
    const id = w.thread();
    const other = w.thread();
    w.move(other, WORK);
    for (const name of ["One", "Two", "Three", "Four"]) w.store.setThreadTagNamed(id, name, true);
    w.move(id, WORK);
    const of = (name: string) => w.store.initiatives(WORK).find((tag) => tag.name === name)!.id;
    w.store.setThreadTag(other, of("One"), true);
    createInboxProjectTags(w.store).set(w.project, of("Two"), true);
    w.store.renameInitiative(of("Three"), "Third");
    w.move(id, FIRST);
    expect(w.live(WORK)).toEqual(["One", "Third", "Two"]);
  });

  test("does not move when its tags cannot be written", () => {
    const w = open();
    w.inbox(WORK, "Work");
    const id = w.thread();
    w.store.setThreadTagNamed(id, "Bug", true);
    writeFileSync(join(w.dir, "tags.json"), JSON.stringify({ v: 99 }));
    expect(() => w.move(id, WORK)).toThrow();
    expect(w.store.inboxes.inboxOf(id)).toBe(FIRST);
  });
});

describe("a deleted Inbox", () => {
  test("gives its threads' tags to the first, and Undo puts everything back", () => {
    const w = open();
    w.inbox(WORK, "Work");
    const id = w.thread();
    w.move(id, WORK);
    w.store.setThreadTagNamed(id, "Bug", true);
    w.store.inboxes.places.change(WORK, { deleted: true });
    expect([w.tags(id), w.live(FIRST), w.store.shownTags().length]).toEqual([["Bug"], ["Bug"], 1]);
    w.store.setThreadTagNamed(id, "Soon", true);
    w.store.inboxes.places.change(WORK, { deleted: false });
    expect([w.tags(id), w.live(FIRST), w.live(WORK)]).toEqual([["Bug", "Soon"], ["Soon"], ["Bug", "Soon"]]);
  });

  test("a thread moved into it, or out of it, takes the tags it shows in the first", () => {
    const w = open();
    w.inbox(WORK, "Work");
    w.inbox(HOME, "Home");
    const [into, out] = [w.thread(), w.thread()];
    w.move(into, HOME);
    w.move(out, WORK);
    w.store.setThreadTagNamed(into, "Bug", true);
    w.store.setThreadTagNamed(out, "Old", true);
    w.store.inboxes.places.change(WORK, { deleted: true });
    w.move(into, WORK);
    expect([w.store.inboxes.inboxOf(into), w.tags(into)]).toEqual([FIRST, ["Bug"]]);
    w.store.setThreadTagNamed(into, "Soon", true);
    w.store.setThreadTagNamed(out, "Old", false);
    w.store.setThreadTagNamed(out, "New", true);
    w.move(out, HOME);
    w.store.inboxes.places.change(WORK, { deleted: false });
    expect([w.tags(into), w.tags(out)]).toEqual([["Bug", "Soon"], ["New"]]);
  });

  test("the list of Inboxes lost and back: a thread there keeps its tags", () => {
    const w = open();
    w.inbox(WORK, "Work");
    const id = w.thread();
    w.move(id, WORK);
    w.store.setThreadTagNamed(id, "Bug", true);
    const set = structuredClone(w.store.inboxes.places.shared());
    for (const name of ["inboxes.json", "inboxes.copy.json"]) rmSync(join(w.dir, name));
    w.reopen().inboxes.start();
    expect([w.tags(id), w.live(FIRST)]).toEqual([[], []]);
    w.store.inboxes.places.take(set, () => w.store.threadIds("all"));
    expect([w.tags(id), w.live(FIRST)]).toEqual([["Bug"], []]);
  });

  test("a stop before the tags followed is finished at the next start, once", () => {
    const w = open();
    w.inbox(WORK, "Work");
    const id = w.thread();
    w.move(id, WORK);
    w.store.setThreadTagNamed(id, "Bug", true);
    const tagsFile = join(w.dir, "tags.json");
    const kept = readFileSync(tagsFile, "utf8");
    writeFileSync(tagsFile, JSON.stringify({ v: 99 }));
    w.store.inboxes.places.change(WORK, { deleted: true });
    writeFileSync(tagsFile, kept);
    w.reopen().inboxes.start();
    expect(w.tags(id)).toEqual(["Bug"]);
    w.store.renameInitiative(w.store.threadTags(id)[0]!, "Defect");
    w.reopen().inboxes.start();
    expect([w.tags(id), w.live(FIRST)]).toEqual([["Defect"], ["Defect"]]);
  });

  test("two of one name are joined with their tags, and a project keeps its own", () => {
    const w = open();
    w.inbox(WORK, "Work");
    w.inbox(HOME, "Home");
    const id = w.thread();
    w.move(id, HOME);
    w.store.setThreadTagNamed(id, "Client", true);
    const projects = createInboxProjectTags(w.store);
    projects.setNamed(w.project, "Client", true, HOME);
    const far = structuredClone(w.store.inboxes.places.shared());
    far.inboxes[HOME]!.name = { value: "Work", rev: 9, by: "ibx_far" };
    expect(w.store.inboxes.places.take(far, () => w.store.threadIds("all"))).toBe(true);
    expect([w.store.inboxes.inboxOf(id), w.tags(id), w.live(WORK)]).toEqual([WORK, ["Client"], ["Client"]]);
    expect(projects.tagsOf(w.project)).toEqual(w.store.threadTags(id));
    expect(projects.set(w.project, w.store.threadTags(id)[0], false)).toEqual([]);
  });
});

test("one Inbox: a tag's record has nothing new", () => {
  const w = open();
  expect(Object.keys(w.store.createInitiative({ name: "Bug", by: { kind: "person" } }))).toEqual(["id", "name", "created_at", "created_by", "updated_at", "deleted_at"]);
});
