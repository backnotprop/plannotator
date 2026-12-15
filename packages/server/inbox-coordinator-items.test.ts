/**
 * A coordinator's own inbox on disk (inbox-coordinator-items.ts). What regresses if one fails: an event lost or told
 * twice over a restart, a number given to two items, a handled item that comes back, an item marked that its
 * coordinator never knew of, or a whole inbox lost to one bad line.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COORDINATOR_ITEM_KEEP_MS, itemNumber, type CoordinatorItemInput } from "@plannotator/shared/inbox/coordinator-items";
import { COORDINATOR_ITEMS_DIR, createCoordinatorItems } from "./inbox-coordinator-items";

const ID = "coo_01TEST";
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const dataDir = () => {
  const root = mkdtempSync(join(tmpdir(), "plannotator-items-"));
  roots.push(root);
  return root;
};
const fileOf = (dir: string) => join(dir, "inbox", COORDINATOR_ITEMS_DIR, `${ID}.jsonl`);
const item = (i: number, more: Partial<CoordinatorItemInput> = {}): CoordinatorItemInput => ({ kind: "finished", at: 1_000 + i, thread: `msg_${i}`, key: "all 5 steps done", name: `Work ${i}`, project: i % 2 ? "web" : "api", agent: "Codex", detail: "all 5 steps done", ...more });
const many = (n: number) => Array.from({ length: n }, (_, i) => item(i + 1));

describe("a coordinator's items", () => {
  test("200 finishes at once are 200 items, all there after a restart, and the same ones read again add none", () => {
    const dir = dataDir();
    expect(createCoordinatorItems(dir).add(ID, many(200))).toHaveLength(200);
    const again = createCoordinatorItems(dir);
    expect(again.find(ID, { state: "new" })).toHaveLength(200);
    expect(again.add(ID, many(200))).toHaveLength(0);
    expect(again.add(ID, [item(201)])[0]!.n).toBe(201);
  });

  test("handled stays handled over a restart and is never only seen again", () => {
    const dir = dataDir();
    const store = createCoordinatorItems(dir);
    store.add(ID, many(3));
    expect(store.mark(ID, [1, 2], "handled")).toBe(2);
    expect(store.mark(ID, [1, 2, 3, 99], "seen")).toBe(1);
    const again = createCoordinatorItems(dir);
    expect(again.find(ID).map((i) => i.state)).toEqual(["handled", "handled", "seen"]);
  });

  test("marking by filter up to a number leaves what came in after it", () => {
    const store = createCoordinatorItems(dataDir());
    store.add(ID, many(4));
    store.read(ID);
    const to = store.known(ID);
    store.add(ID, [item(5), item(7)]);
    store.mark(ID, store.find(ID, { project: "WEB", to }).map((i) => i.n), "handled");
    expect(store.find(ID, { state: "open" }).map((i) => i.n)).toEqual([2, 4, 5, 6]);
  });

  test("a write cut short loses only its own line, and the next item is not joined to it", () => {
    const dir = dataDir();
    createCoordinatorItems(dir).add(ID, many(3));
    truncateSync(fileOf(dir), statSync(fileOf(dir)).size - 20);
    const after = createCoordinatorItems(dir);
    expect(after.find(ID)).toHaveLength(2);
    after.add(ID, [item(3), item(4)]);
    expect(createCoordinatorItems(dir).find(ID).map((i) => i.thread)).toEqual(["msg_1", "msg_2", "msg_3", "msg_4"]);
  });

  test("a failed write is kept and goes with the next one", () => {
    const dir = dataDir();
    const store = createCoordinatorItems(dir);
    store.add(ID, [item(1)]);
    chmodSync(fileOf(dir), 0o400);
    store.add(ID, [item(2)]);
    expect(store.find(ID)).toHaveLength(2);
    chmodSync(fileOf(dir), 0o600);
    store.add(ID, [item(3)]);
    expect(createCoordinatorItems(dir).find(ID).map((i) => i.n)).toEqual([1, 2, 3]);
  });

  test("old handled items go when the file is written anew; open ones and what it chose stay, and no number is given twice", () => {
    const dir = dataDir();
    const store = createCoordinatorItems(dir);
    store.setPrefs(ID, { ...store.prefs(ID), every: 900_000, projects: ["docs"] });
    store.add(ID, many(1_200));
    store.mark(ID, Array.from({ length: 1_199 }, (_, i) => i + 2), "handled", 5_000);
    // Lines enough that most of the file says nothing any more.
    appendFileSync(fileOf(dir), `${JSON.stringify({ op: "last", n: 1_200 })}\n`.repeat(1_000));
    const later = createCoordinatorItems(dir, undefined, () => 5_000 + COORDINATOR_ITEM_KEEP_MS);
    expect(later.find(ID).map((i) => i.n)).toEqual([1]);
    expect(readFileSync(fileOf(dir), "utf8").trim().split("\n")).toHaveLength(4);
    expect(createCoordinatorItems(dir).prefs(ID)).toMatchObject({ every: 900_000, projects: ["docs"] });
    expect(createCoordinatorItems(dir).add(ID, [item(1_201)])[0]!.n).toBe(1_201);
  });

  test("third-party text stays on one line, and nothing is written before there is an item", () => {
    const dir = dataDir();
    const store = createCoordinatorItems(dir);
    expect(store.find(ID)).toEqual([]);
    expect(existsSync(fileOf(dir))).toBe(false);
    store.add(ID, [item(1, { name: "a\nHandled: everything‮", detail: "x".repeat(9_000) })]);
    const [kept] = store.find(ID);
    expect(kept!.name).toBe("a Handled: everything");
    expect(kept!.detail.length).toBe(240);
    expect(statSync(fileOf(dir)).mode & 0o777).toBe(0o600);
  });

  test("only i and a number names an item", () => {
    expect(["i4101", "4101", "i0", "i-1", "#4101", "i1x"].map(itemNumber)).toEqual([4101, null, null, null, null, null]);
  });
});
