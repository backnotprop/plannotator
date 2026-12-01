/**
 * Multiple Inboxes: what goes with a moved thread (move.ts, store.ts `threadForMove` / `takeMovedSide`).
 *
 * The failures this guards: a moved thread losing its snooze, Priority, artifact pin or tags in its new Inbox (or
 * keeping them in the old one); a tag that does not exist there (by name, decision 1) not made, or made in the wrong
 * colour; its Board card left behind or a card that links other threads too still linking it across Inboxes
 * (decision 3); a routine posting to it whose next run would start a new thread in the old Inbox; and any of that
 * half done after a crash.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { inboxId } from "@plannotator/core/inbox-types";
import type { InboxMoveStage } from "./move";
import type { InboxStore } from "./store";
import { openInboxStores, type InboxStores } from "./stores";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_mover", name: null };
const person: InboxAuthor = { kind: "person" };
const WORK = `box_01KWRK${"0".repeat(20)}`;

function world() {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-move-with-"));
  roots.push(dataDir);
  const stores = openInboxStores(dataDir);
  stores.of(WORK);
  const first = stores.first;
  const fern = first.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  const thread = first.sendMessage({ project_id: fern.id, author: agent, body: "the plan", subject: "Auth" }).message.id;
  const other = first.sendMessage({ project_id: fern.id, author: agent, body: "other", subject: "Other" }).message.id;
  first.setSnooze(thread, new Date(Date.now() + 86_400_000).toISOString());
  first.setPriority(thread, true);
  const urgent = first.createInitiative({ name: "Urgent", by: person });
  first.setTagColour(urgent.id, "#123456", new Date().toISOString());
  first.setThreadTag(thread, urgent.id, true);
  const alone = first.createCard({ project_id: fern.id, by: agent, threads: [thread], title: "Auth card" }).card;
  first.setCardInitiative(alone.id, urgent.id, person);
  const shared = first.createCard({ project_id: fern.id, by: agent, threads: [thread, other], title: "Both" }).card;
  const at = new Date().toISOString();
  const routine = first.putScheduledThread({
    id: inboxId("sch"),
    name: "Morning triage",
    enabled: true,
    approved_at: at,
    prompt: "Triage.",
    schedule: { cron: "0 14 * * *", tz: "UTC" },
    if_missed: "run_once",
    runs_on: "this_computer",
    folder: { project_id: fern.id },
    agent: "codex",
    attachments: [],
    thread_id: thread,
    handled_through: at,
    created_at: at,
    updated_at: at,
  } as never);
  return { dataDir, stores, thread, other, alone: alone.id, shared: shared.id, routine: routine.id };
}

type World = ReturnType<typeof world>;

function tagNames(store: InboxStore, threadId: string): string[] {
  return store.threadTags(threadId).map((id) => store.initiatives().find((tag) => tag.id === id)!.name);
}

/** Everything that goes with the thread, as `store` holds it. */
function withThread(store: InboxStore, w: World) {
  const card = store.card(w.alone);
  const initiative = card?.initiative ? store.initiatives().find((tag) => tag.id === card.initiative) : undefined;
  return {
    snoozed: store.snoozes().some((s) => s.thread_id === w.thread),
    priority: store.priorities().threads.some((e) => e.thread_id === w.thread),
    tags: tagNames(store, w.thread),
    card: card ? { threads: card.threads, tag: initiative?.name ?? null } : null,
    routine: store.scheduledThread(w.routine)?.thread_id ?? null,
  };
}

const moved = (w: World) => ({ snoozed: true, priority: true, tags: ["Urgent"], card: { threads: [w.thread], tag: "Urgent" }, routine: w.thread });
const none = { snoozed: false, priority: false, tags: [], card: null, routine: null };

describe("what moves with a thread", () => {
  test("its snooze, Priority, tags by name, its own card and its routine go with it; a shared card lets go of it", () => {
    const w = world();
    w.stores.moveThread(w.thread, WORK);
    const work = w.stores.opened(WORK)!;
    expect(withThread(work, w)).toEqual(moved(w));
    expect(withThread(w.stores.first, w)).toEqual(none);
    // The tag was made in the new Inbox, in the source's colour.
    const urgent = work.initiatives().find((tag) => tag.name === "Urgent")!;
    expect(work.tagLook(urgent.id)?.colour).toBe("#123456");
    // The card linking another thread too stays, without the moved thread (no card links across Inboxes).
    expect(w.stores.first.card(w.shared)?.threads).toEqual([w.other]);
    expect(work.card(w.shared)).toBe(null);
    // A restart reads the same.
    const again = openInboxStores(w.dataDir);
    expect(withThread(again.opened(WORK)!, w)).toEqual(moved(w));
    expect(withThread(again.first, w)).toEqual(none);
  });

  test("moved back, it finds its tag by name in the first Inbox: no second tag is made", () => {
    const w = world();
    w.stores.moveThread(w.thread, WORK);
    w.stores.moveThread(w.thread, INBOX_FIRST_ID);
    expect(withThread(w.stores.first, w)).toEqual(moved(w));
    expect(w.stores.first.initiatives().filter((tag) => tag.name === "Urgent")).toHaveLength(1);
    expect(withThread(w.stores.opened(WORK)!, w)).toEqual(none);
  });

  const stages: [InboxMoveStage, string][] = [
    ["lines", INBOX_FIRST_ID],
    ["copied", WORK],
    ["evicted", WORK],
  ];
  for (const [stage, keeps] of stages) {
    test(`a crash after "${stage}": everything that goes with it is in exactly the Inbox that keeps it`, () => {
      const w = world();
      expect(() =>
        w.stores.moveThread(w.thread, WORK, {
          fault: (at) => {
            if (at === stage) throw new Error("crash");
          },
        }),
      ).toThrow("crash");
      const again = openInboxStores(w.dataDir);
      const lost = keeps === WORK ? again.first : again.opened(WORK)!;
      expect(withThread(again.opened(keeps)!, w)).toEqual(moved(w));
      expect(withThread(lost, w)).toEqual(none);
    });
  }
});

describe("a move undone leaves no tag it made", () => {
  const crashAfterLines = (w: World) =>
    expect(() =>
      w.stores.moveThread(w.thread, WORK, {
        fault: (at) => {
          if (at === "lines") throw new Error("crash");
        },
      }),
    ).toThrow("crash");
  const urgentIn = (store: InboxStore) => store.initiatives().filter((tag) => tag.name === "Urgent");

  test("a crash after its lines, then a start: the tag it made in the new Inbox is gone, colour and all", () => {
    const w = world();
    crashAfterLines(w);
    expect(urgentIn(w.stores.opened(WORK)!)).toHaveLength(1);
    const made = urgentIn(w.stores.opened(WORK)!)[0]!.id;
    const again = openInboxStores(w.dataDir);
    const work = again.opened(WORK)!;
    expect(urgentIn(work)).toEqual([]);
    expect(work.tagLook(made)?.colour ?? null).toBeNull();
    expect(withThread(again.first, w)).toEqual(moved(w));
    // Gone from its file too: another start reads none.
    expect(urgentIn(openInboxStores(w.dataDir).opened(WORK)!)).toEqual([]);
  });

  test("a stage that throws after its lines landed (not a crash): undone at once, the tag it made gone", () => {
    const w = world();
    const work = w.stores.of(WORK);
    const real = work.takeMovedThreads.bind(work);
    // The copy lands whole (lines, tags), then the stage fails (a full disk): the move is undone in place.
    work.takeMovedThreads = (...args: Parameters<typeof real>) => {
      real(...args);
      throw new Error("disk full");
    };
    expect(() => w.stores.moveThread(w.thread, WORK)).toThrow("disk full");
    work.takeMovedThreads = real;
    expect(urgentIn(work)).toEqual([]);
    expect(withThread(w.stores.first, w)).toEqual(moved(w));
    expect(withThread(work, w)).toEqual(none);
  });

  test("a tag the new Inbox had before, or one something there took meanwhile, stays", () => {
    const had = world();
    const before = had.stores.of(WORK).createInitiative({ name: "Urgent", by: person });
    crashAfterLines(had);
    expect(urgentIn(openInboxStores(had.dataDir).opened(WORK)!).map((tag) => tag.id)).toEqual([before.id]);

    const taken = world();
    crashAfterLines(taken);
    const work = taken.stores.opened(WORK)!;
    const harbor = work.ensureProject({ name: "harbor", root: "/work/harbor" });
    const mine = work.sendMessage({ project_id: harbor.id, author: agent, body: "mine", subject: "Mine" }).message.id;
    work.setThreadTag(mine, urgentIn(work)[0]!.id, true);
    const again = openInboxStores(taken.dataDir).opened(WORK)!;
    expect(urgentIn(again)).toHaveLength(1);
    expect(again.threadTags(mine)).toEqual([urgentIn(again)[0]!.id]);
  });

  // The new Inbox had no tags.json before the move: undone, it has none again (no empty file left behind).
  test("undone after a crash, or at once after a stage that threw: the new Inbox has no tags.json, as before the move", () => {
    const crashed = world();
    const tagsFile = (w: World) => join(w.stores.opened(WORK)!.dir, "tags.json");
    expect(existsSync(tagsFile(crashed))).toBe(false);
    crashAfterLines(crashed);
    expect(existsSync(tagsFile(crashed))).toBe(true);
    openInboxStores(crashed.dataDir);
    expect(existsSync(tagsFile(crashed))).toBe(false);

    const threw = world();
    const work = threw.stores.of(WORK);
    const real = work.takeMovedThreads.bind(work);
    work.takeMovedThreads = (...args: Parameters<typeof real>) => {
      real(...args);
      throw new Error("disk full");
    };
    expect(() => threw.stores.moveThread(threw.thread, WORK)).toThrow("disk full");
    work.takeMovedThreads = real;
    expect(existsSync(tagsFile(threw))).toBe(false);
  });
});

/** The router a routine's clock reads (inbox-scheduled.ts `homeOf`): the Inbox whose routines list it. */
function routineHome(stores: InboxStores, id: string): string | null {
  return stores.boxes().find((box) => stores.opened(box)!.scheduledThread(id)) ?? null;
}

test("the routine's next run finds its thread: the Inbox that holds the routine holds the thread", () => {
  const w = world();
  w.stores.moveThread(w.thread, WORK);
  const home = routineHome(w.stores, w.routine)!;
  expect(home).toBe(WORK);
  expect(w.stores.opened(home)!.message(w.thread)?.thread_id).toBe(w.thread);
});
