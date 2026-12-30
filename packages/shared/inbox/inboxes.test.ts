/**
 * Where threads are, on disk. What can regress: a damaged, lost or old file putting threads in the first Inbox without
 * a word, a move sent twice or late undoing a later one, and a file written for someone with one Inbox.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID } from "./inbox-set";
import { InboxError } from "./schema";
import { InboxPlaces, INBOXES_FILE, THREAD_INBOXES_FILE } from "./inboxes";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inboxes-"));
  roots.push(dir);
  return dir;
};
const [WORK, HOME] = [`box_${"0".repeat(25)}1`, `box_${"0".repeat(25)}2`];
const open = (dir: string) => new InboxPlaces(dir, () => "ibx_a");
const inbox = (id: string, name: string) => ({ id, name, colour: "blue" as const, created_at: "2026-01-01T00:00:00.000Z" });
const threads = ["old", "t1", "t2"];

function two(dir: string) {
  const places = open(dir);
  places.create(inbox(WORK, "Work"), () => ["old"]);
  places.place("t1", WORK);
  places.place("t2", INBOX_FIRST_ID);
  return places;
}
const files = (name: string) => [name, name.replace(".json", ".copy.json")];
const code = (run: () => unknown) => {
  try {
    run();
  } catch (e) {
    return (e as InboxError).code;
  }
  return null;
};

describe("one Inbox", () => {
  test("nothing is written for its threads", () => {
    const dir = folder();
    const places = open(dir);
    places.place("t1", INBOX_FIRST_ID);
    places.forget(["t1"]);
    expect(places.lost(threads)).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("a file that is damaged, gone or old", () => {
  for (const name of [INBOXES_FILE, THREAD_INBOXES_FILE]) {
    for (const which of files(name)) {
      test(`${which} torn or gone changes nothing, and the next write makes it good`, () => {
        for (const harm of [(path: string) => writeFileSync(path, '{"v":'), (path: string) => rmSync(path)]) {
          const dir = folder();
          two(dir);
          harm(join(dir, which));
          const places = open(dir);
          expect(places.inboxOf("t1")).toBe(WORK);
          expect(places.lost(threads)).toEqual([]);
          places.change(WORK, { colour: "red" });
          places.place("t3", WORK);
          expect(readFileSync(join(dir, which), "utf8")).toBe(readFileSync(join(dir, files(name).find((one) => one !== which)!), "utf8"));
        }
      });
    }
  }

  for (const which of files(THREAD_INBOXES_FILE)) {
    test(`an older ${which} put back does not win`, () => {
      const dir = folder();
      const places = two(dir);
      copyFileSync(join(dir, which), join(dir, "kept"));
      places.move([{ id: "t2", inbox: WORK, after: null }], "m1");
      copyFileSync(join(dir, "kept"), join(dir, which));
      expect(open(dir).inboxOf("t2")).toBe(WORK);
    });
  }

  test("a stop between the two copies leaves the move made", () => {
    const dir = folder();
    const places = two(dir);
    const blocked = join(dir, `${files(THREAD_INBOXES_FILE)[1]}.${process.pid}.tmp`);
    mkdirSync(blocked);
    expect(places.move([{ id: "t2", inbox: WORK, after: null }], "m1").moved).toHaveLength(1);
    expect(open(dir).inboxOf("t2")).toBe(WORK);
  });

  test.skipIf(process.platform === "win32")("a move that cannot be written is not made", () => {
    const dir = folder();
    const places = two(dir);
    chmodSync(dir, 0o500);
    try {
      expect(() => places.move([{ id: "t2", inbox: WORK, after: null }], "m1")).toThrow();
    } finally {
      chmodSync(dir, 0o700);
    }
    expect(places.inboxOf("t2")).toBe(INBOX_FIRST_ID);
    expect(open(dir).inboxOf("t2")).toBe(INBOX_FIRST_ID);
  });

  test("both copies gone: every thread is named as lost, and still is after the next new thread", () => {
    const dir = folder();
    two(dir);
    for (const name of files(THREAD_INBOXES_FILE)) rmSync(join(dir, name));
    const places = open(dir);
    expect(places.lost(threads)).toEqual(threads);
    places.place("t3", WORK);
    expect(open(dir).lost([...threads, "t3"])).toEqual(threads);
  });

  test("both copies old: the threads started since are named", () => {
    const dir = folder();
    const places = two(dir);
    const old = files(THREAD_INBOXES_FILE).map((name) => readFileSync(join(dir, name), "utf8"));
    places.place("t3", WORK);
    files(THREAD_INBOXES_FILE).forEach((name, n) => writeFileSync(join(dir, name), old[n]!));
    expect(open(dir).lost([...threads, "t3"])).toEqual(["t3"]);
  });

  test("the Inboxes themselves gone: the threads that were in one are named", () => {
    const dir = folder();
    two(dir);
    for (const name of files(INBOXES_FILE)) rmSync(join(dir, name));
    expect(open(dir).lost(threads)).toEqual(["t1"]);
  });

  test("a stop before the second Inbox was written loses no thread started after", () => {
    const dir = folder();
    two(dir);
    for (const name of files(INBOXES_FILE)) rmSync(join(dir, name));
    for (const name of files(THREAD_INBOXES_FILE)) writeFileSync(join(dir, name), JSON.stringify({ v: 2, n: 1, items: { old: { inbox: INBOX_FIRST_ID } } }));
    const places = open(dir);
    expect(places.lost(["old", "new"])).toEqual([]);
    places.create(inbox(WORK, "Work"), () => ["old", "new"]);
    expect(open(dir).lost(["old", "new"])).toEqual([]);
  });

  for (const name of [INBOXES_FILE, THREAD_INBOXES_FILE]) {
    test.skipIf(process.platform === "win32")(`${name} that cannot be read at the start is not taken for an empty one, nor moved or written until it can be`, () => {
      const dir = folder();
      two(dir);
      const before = files(name).map((one) => readFileSync(join(dir, one), "utf8"));
      const allow = (mode: number) => files(name).forEach((one) => chmodSync(join(dir, one), mode));
      allow(0);
      const places = open(dir);
      expect(places.blocked()).toBe("unread");
      expect(places.lost(threads)).toEqual([]);
      const far = open(folder());
      far.create(inbox(HOME, "Home"), () => []);
      if (name === INBOXES_FILE) {
        expect(code(() => places.create(inbox(HOME, "Home"), () => threads))).toBe("inboxes_unread");
        expect(code(() => places.take(far.shared(), () => threads))).toBe("inboxes_unread");
      } else expect(code(() => places.move([{ id: "t2", inbox: WORK, after: null }], "m1"))).toBe("inboxes_unread");
      allow(0o600);
      expect(files(name).map((one) => readFileSync(join(dir, one), "utf8"))).toEqual(before);
      expect(places.take(far.shared(), () => threads)).toBe(true);
      expect([places.blocked(), places.inboxOf("t1"), open(dir).inboxOf("t1")]).toEqual([null, WORK, WORK]);
      expect(open(dir).list().map((one) => one.name).sort()).toEqual(["Home", "Inbox", "Work"]);
    });
  }

  test.skipIf(process.platform === "win32")("one copy that cannot be read may be the newer one: no move until it is read", () => {
    const dir = folder();
    two(dir);
    const second = join(dir, files(THREAD_INBOXES_FILE)[1]!);
    chmodSync(second, 0);
    const places = open(dir);
    expect(code(() => places.move([{ id: "t2", inbox: WORK, after: null }], "m1"))).toBe("inboxes_unread");
    chmodSync(second, 0o600);
    expect(places.move([{ id: "t2", inbox: WORK, after: null }], "m1").moved).toHaveLength(1);
  });

  test("a newer Plannotator's file is never written over", () => {
    const dir = folder();
    two(dir);
    const path = join(dir, THREAD_INBOXES_FILE);
    writeFileSync(path, '{"v":99}');
    const places = open(dir);
    expect(code(() => places.place("t3", WORK))).toBe("inboxes_newer");
    expect(readFileSync(path, "utf8")).toBe('{"v":99}');
    expect(places.lost(["t3"])).toEqual([]);
    writeFileSync(join(dir, "moved-tell.json"), '{"v":99}');
    expect(code(() => places.owe("m1", WORK, new Map([["t1", ["s1"]]])))).toBe("inboxes_newer");
  });
});

describe("a move", () => {
  test("sent again changes nothing and is answered as before", () => {
    const places = two(folder());
    const items = [{ id: "t1", inbox: INBOX_FIRST_ID, after: null }, { id: "t2", inbox: WORK, after: null }];
    const first = places.move(items, "m1");
    expect(first).toEqual({ moved: [{ id: "t1", from: WORK }, { id: "t2", from: INBOX_FIRST_ID }], skipped: [] });
    expect(places.move(items, "m1")).toEqual(first);
    expect([places.inboxOf("t1"), places.inboxOf("t2")]).toEqual([INBOX_FIRST_ID, WORK]);
  });

  test("late, or an Undo of it, leaves a thread moved again since", () => {
    const dir = folder();
    const places = two(dir);
    places.move([{ id: "t1", inbox: INBOX_FIRST_ID, after: null }, { id: "t2", inbox: WORK, after: null }], "m1");
    places.create(inbox(HOME, "Home"), () => []);
    places.move([{ id: "t2", inbox: HOME, after: "m1" }], "m2");
    expect(places.move([{ id: "t2", inbox: WORK, after: null }], "late").skipped).toEqual(["t2"]);
    const undone = places.move([{ id: "t1", inbox: WORK, after: "m1" }, { id: "t2", inbox: INBOX_FIRST_ID, after: "m1" }], "undo");
    expect(undone.skipped).toEqual(["t2"]);
    expect([open(dir).inboxOf("t1"), open(dir).inboxOf("t2")]).toEqual([WORK, HOME]);
  });

  test("to an Inbox not known here moves none of them", () => {
    const places = two(folder());
    expect(code(() => places.move([{ id: "t2", inbox: WORK, after: null }, { id: "t1", inbox: HOME, after: null }], "m1"))).toBe("inbox_not_found");
    expect(places.inboxOf("t2")).toBe(INBOX_FIRST_ID);
  });

  test("tells each agent once, and none of a move that was undone or never made", () => {
    const dir = folder();
    const places = two(dir);
    places.owe("m1", INBOX_FIRST_ID, new Map([["t1", ["s1", "s2"]], ["t2", ["s1"]]]));
    places.move([{ id: "t1", inbox: INBOX_FIRST_ID, after: null }], "m1");
    expect([places.takeTell("t1", ["s1"], true), open(dir).takeTell("t1", ["s1"], true), places.takeTell("t2", ["s1"], true)]).toEqual([INBOX_FIRST_ID, null, null]);
    places.move([{ id: "t1", inbox: WORK, after: "m1" }], "undo");
    expect(places.takeTell("t1", ["s2"], true)).toBeNull();
  });
});

test("an Inbox deleted and brought back has its threads again", () => {
  const dir = folder();
  const places = two(dir);
  places.change(WORK, { deleted: true });
  expect(places.inboxOf("t1")).toBe(INBOX_FIRST_ID);
  places.change(WORK, { deleted: false });
  expect(open(dir).inboxOf("t1")).toBe(WORK);
});

test("a second Inbox that comes from a linked computer gives this one's threads their places", () => {
  const [a, b] = [open(folder()), open(folder())];
  a.create(inbox(WORK, "Work"), () => []);
  expect(b.take(a.shared(), () => threads)).toBe(true);
  expect(b.lost(threads)).toEqual([]);
  expect(b.lost(["unplaced"])).toEqual(["unplaced"]);
  expect(b.take(a.shared(), () => threads)).toBe(false);
});
