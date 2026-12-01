/**
 * Multiple Inboxes: the Board reads the stores of the Inbox shown, or every Inbox's when none is named
 * (inbox-board-stores.ts, read by the server's `GET /api/inbox/cards`).
 *
 * The failures this guards: a card that moved with its thread vanishing from the Board (the Board read only the first
 * store), or showing in the Inbox it left; its tag (made by name in the new Inbox) not resolving there; a card or a
 * tagged thread caught mid-move listed twice; and, with one Inbox, any change to the first store's own answers.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { boardCards, boardCardWires, boardStores, boardTags, boardTagThreads } from "./inbox-board-stores";
import { tagsEverywhere, threadTagsEverywhere } from "./inbox-list-stores";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_board", name: null };
const person: InboxAuthor = { kind: "person" };
const WORK = `box_01KWRK${"0".repeat(20)}`;
const live = new Set([INBOX_FIRST_ID, WORK]);

function world(withWork = true) {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-board-stores-"));
  roots.push(dataDir);
  const stores = openInboxStores(dataDir);
  if (withWork) stores.of(WORK);
  const first = stores.first;
  const fern = first.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  const moving = first.sendMessage({ project_id: fern.id, author: agent, subject: "Auth", body: "the plan" }).message.thread_id;
  const staying = first.sendMessage({ project_id: fern.id, author: agent, subject: "Docs", body: "the docs" }).message.thread_id;
  const urgent = first.createInitiative({ name: "Urgent", by: person });
  first.setThreadTag(moving, urgent.id, true);
  // The person's hashtag lists the thread under the tag on the Board (`initiative_threads`).
  first.sendMessage({ project_id: fern.id, author: person, reply_to: moving, body: "#Urgent please" });
  const goes = first.createCard({ project_id: fern.id, by: agent, threads: [moving], title: "Auth card" }).card;
  first.setCardInitiative(goes.id, urgent.id, person);
  const keeps = first.createCard({ project_id: fern.id, by: agent, threads: [staying], title: "Docs card" }).card;
  return { stores, first, moving, goes, keeps };
}

const cardIds = (w: ReturnType<typeof world>, shown: string | null) => boardCards(w.stores, boardStores(w.stores, shown, live), {}).map(({ card }) => card.id);

test("a card that moved with its thread is on its new Inbox's Board, not the old one's; no Inbox named: both, once", () => {
  const w = world();
  w.stores.moveThread(w.moving, WORK);
  expect(cardIds(w, WORK)).toEqual([w.goes.id]);
  expect(cardIds(w, INBOX_FIRST_ID)).toEqual([w.keeps.id]);
  expect(cardIds(w, null).sort()).toEqual([w.goes.id, w.keeps.id].sort());
  // Its tag was made by name in Work: Work's Board names it, and the card reads in it there.
  const view = boardStores(w.stores, WORK, live);
  const [moved] = boardCards(w.stores, view, {});
  const tag = boardTags(view).find((one) => one.name === "Urgent");
  expect(tag).toBeDefined();
  expect(moved!.store.cardWire(moved!.card).initiative).toBe(tag!.id);
  // The moved thread is listed under Work's tag, and under no tag of the first Inbox's Board.
  expect(boardTagThreads(w.stores, view, {})[tag!.id]?.threads).toEqual([w.moving]);
  expect(Object.values(boardTagThreads(w.stores, boardStores(w.stores, INBOX_FIRST_ID, live), {})).flatMap((read) => read.threads)).not.toContain(w.moving);
});

test("a card and a tagged thread caught mid-move are on the Board once", () => {
  const w = world();
  expect(() =>
    w.stores.moveThread(w.moving, WORK, {
      fault: (stage) => {
        if (stage === "copied") throw new Error("crash");
      },
    }),
  ).toThrow("crash");
  expect(w.first.card(w.goes.id) && w.stores.of(WORK).card(w.goes.id)).toBeTruthy();
  const all = boardCards(w.stores, boardStores(w.stores, null, live), {});
  expect(all.map(({ card }) => card.id).sort()).toEqual([w.goes.id, w.keeps.id].sort());
  // Kept from the Inbox holding its thread.
  expect(all.find(({ card }) => card.id === w.goes.id)!.store).toBe(w.stores.of(WORK));
  const tagged = Object.values(boardTagThreads(w.stores, boardStores(w.stores, null, live), {})).flatMap((read) => read.threads);
  expect(tagged.filter((id) => id === w.moving)).toHaveLength(1);
});

test("no Inbox named: a tag both Inboxes keep by one name is one tag on the Board and in the list, its cards and threads under it", () => {
  const w = world();
  w.stores.moveThread(w.moving, WORK);
  const work = w.stores.of(WORK);
  const mine = w.first.initiatives().find((tag) => tag.name === "Urgent")!;
  const theirs = work.initiatives().find((tag) => tag.name === "Urgent")!;
  expect(theirs.id).not.toBe(mine.id);
  // The person coloured Work's: today's look rule picks it for the one tag.
  work.setTagColour(theirs.id, "#336699", "2026-12-01T10:00:00.000Z");
  const all = boardStores(w.stores, null, live);
  expect(boardTags(all).filter((tag) => tag.name === "Urgent").map((tag) => tag.id)).toEqual([mine.id]);
  expect(boardCardWires(w.stores, all, {}).find((card) => card.id === w.goes.id)!.initiative).toBe(mine.id);
  expect(boardTagThreads(w.stores, all, {})[mine.id]?.threads).toEqual([w.moving]);
  expect(boardTagThreads(w.stores, all, {})[theirs.id]).toBeUndefined();
  const listed = tagsEverywhere(w.stores).filter(({ tag }) => tag.name === "Urgent");
  expect(listed.map(({ tag }) => tag.id)).toEqual([mine.id]);
  expect(listed[0]!.look?.colour).toBe("#336699");
  expect(threadTagsEverywhere(w.stores).get(w.moving)).toEqual([mine.id]);
  // An Inbox shown reads its own tag, as before.
  expect(boardTags(boardStores(w.stores, WORK, live)).map((tag) => tag.id)).toEqual([theirs.id]);
});

test("with one Inbox every Board read is the first store's own answer", () => {
  const w = world(false);
  const view = boardStores(w.stores, null, live);
  expect(view).toEqual([w.first]);
  expect(boardCards(w.stores, view, {}).map(({ card }) => card)).toEqual(w.first.listCards({}));
  expect(boardTags(view)).toEqual(w.first.initiatives());
  expect(boardTagThreads(w.stores, view, { limit: 3 })).toEqual(w.first.initiativeThreads({ limit: 3 }));
});
