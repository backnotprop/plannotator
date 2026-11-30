/**
 * Fallen behind across linked computers (inbox-behind-merged.ts), in process: Studio's and Laptop's own Fallen behind
 * (the real createInboxBehind each, over stand-in stores), with Laptop's door as Studio's stand-in line. No Inbox
 * starts, nothing is bound.
 *
 * What this catches: a linked computer's threads missing from the list or the pill's count; a far row not named by its
 * computer (its press would go to the wrong Inbox); a far nudge carried out here instead of there, or not checked again
 * there (a session that ended since must never be restarted by a Nudge press); an older computer (no `behind` mark)
 * asked or listed; a computer away still listed, or a slow one dropping what it gave; a far row of a thread this Inbox
 * holds, or a malformed one, passed on; a bare call from another machine nudging there.
 */
import { describe, expect, test } from "bun:test";
import type { InboxListRow, InboxMessage, InboxSteps } from "@plannotator/core/inbox-types";
import { BEHIND_MARK, createFarBehind, farBehindOf, mergeBehind, type BehindPeer } from "./inbox-behind-merged";
import { createInboxBehind } from "./inbox-behind";
import { doorRefusesBare, doorWriteKind, forwardsNow } from "./inbox-outbox";

const NOW = Date.parse("2026-11-30T12:00:00Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const id = (n: number) => `msg_01JZ${String(n).padStart(22, "0")}`;
const LAPTOP = "ibx_01JZLAPT0P0000000000000000";
const OLDER = "ibx_01JZ0LDER0000000000000000Q";

const row = (n: number, name: string): InboxListRow =>
  ({ thread_id: id(n), subject: name, thread_name: null, created_at: ago(200), last_at: ago(30), last_agent_at: ago(30), resolved_at: null, questions: { open: 0, picked: 0, stopped: 0, holds_up: [], prompt: null }, section: "quiet" }) as unknown as InboxListRow;
const steps = (thread: string, done: number, total: number): InboxSteps =>
  ({ id: "stp_x", project_id: "prj_x", thread_id: thread, agent: { kind: "agent", host: "pi", session: `s-${thread}` }, updated_at: ago(30), steps: Array.from({ length: total }, (_, i) => ({ step: `Step ${i}`, status: i < done ? "done" : "todo", note: null, at: ago(30) })) }) as unknown as InboxSteps;

/** One computer's own Fallen behind: each row a checklist at 2 of 5, its agent quiet 30 hours. `ended`: sessions that ended. */
function computer(rows: InboxListRow[], ended = new Set<string>(), linked: Pick<Parameters<typeof createInboxBehind>[0], "far" | "holds"> = {}) {
  const notes: InboxMessage[] = [];
  const behind = createInboxBehind({
    store: {
      allSteps: () => rows.map((r) => steps(r.thread_id, 2, 5)),
      allThreadPulls: () => [],
      tidyNotes: () => notes,
      threadOwner: (thread) => ({ host: "pi", session: `s-${thread}` }),
      sendTidy: (input) => {
        const note = { id: `msg_note${notes.length}`, thread_id: input.threadIds[0]!, body: input.body, to: input.to, idempotency_key: input.idempotency_key, created_at: new Date(NOW).toISOString(), tidy: { id: input.run, wake: true } } as unknown as InboxMessage;
        notes.push(note);
        return { notes: [note], replayed: false };
      },
    },
    rows: () => rows,
    stepsWaiting: () => false,
    stepsOn: () => true,
    pullLive: () => undefined,
    isSessionLive: () => true,
    busy: () => false,
    idleSince: () => null,
    reachFor: () => (session) => (ended.has(session) ? null : "wakes"),
    resumes: () => false,
    serverSession: "srv",
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    now: () => NOW,
    ...linked,
  });
  return { behind, notes, ended };
}

/** Laptop's door as Studio's line sees it: `GET behind` answered by Laptop's own route, as the door hands it on. */
function line(laptop: ReturnType<typeof computer>, over: Partial<BehindPeer> = {}): BehindPeer & { asked: number } {
  const peer = {
    id: LAPTOP,
    state: "online",
    list: { marks: [BEHIND_MARK] },
    asked: 0,
    request: async (route: string, search: string) => {
      peer.asked += 1;
      expect(route).toBe("behind");
      expect(search).toBe("");
      return (await laptop.behind.route(new Request("http://door/api/inbox/behind"), new URL("http://door/api/inbox/behind")))!;
    },
    ...over,
  };
  return peer;
}

/** A press that came to Laptop's door from Studio's window (the forward checked the window and marked it). */
const pressThere = async (laptop: ReturnType<typeof computer>, threads: string[], key: string) => {
  const body = { threads, idempotency_key: key };
  expect(doorRefusesBare({ window: true }, "behind/nudge", body)).toBe(false);
  const req = new Request("http://door/api/inbox/behind/nudge", { method: "POST", body: JSON.stringify(body) });
  return (await (await laptop.behind.route(req, new URL(req.url)))!.json()) as { nudged: string[]; skipped: string[]; count: number };
};

const studioMerged = async (studio: ReturnType<typeof computer>, peers: BehindPeer[], holds: (id: string) => boolean = () => false) => {
  const far = createFarBehind(() => peers, () => "Laptop");
  return mergeBehind(studio.behind.answer().rows, await far.read(), holds);
};

describe("the merged list", () => {
  test("lists and counts Laptop's threads with Studio's, each far row named by its computer", async () => {
    const studio = computer([row(1, "Deploy window")]);
    const laptop = computer([row(2, "Broken anchor links"), row(3, "Health check endpoint")]);
    const merged = await studioMerged(studio, [line(laptop)]);
    expect(merged.count).toBe(3);
    expect(merged.rows.map((r) => [r.name, r.machine ?? null, r.machine_name ?? null])).toEqual([
      ["Deploy window", null, null],
      ["Broken anchor links", LAPTOP, "Laptop"],
      ["Health check endpoint", LAPTOP, "Laptop"],
    ]);
    // Laptop's reason is Laptop's rule's: its own words for its own checklist.
    expect(merged.rows[1]!.reason).toBe("its checklist is at 2 of 5");
  });

  test("the route merges only on the window's machines=1; a linked computer's door asks without it", async () => {
    const laptop = computer([row(2, "Broken anchor links")]);
    const peer = line(laptop);
    const far = createFarBehind(() => [peer], () => "Laptop");
    const studio = computer([row(1, "Deploy window")], new Set(), { far: () => far.read(), holds: () => false });
    const route = async (search: string) => {
      const url = new URL(`http://127.0.0.1/api/inbox/behind${search ? `?${search}` : ""}`);
      return (await (await studio.behind.route(new Request(url), url))!.json()) as { count: number; rows: { machine?: string }[] };
    };
    const merged = await route("machines=1");
    expect([merged.count, merged.rows.map((r) => r.machine ?? null)]).toEqual([2, [null, LAPTOP]]);
    const asked = peer.asked;
    expect((await route("")).rows).toHaveLength(1);
    expect(peer.asked).toBe(asked);
  });

  test("a far row of a thread this Inbox holds, an id listed twice and a malformed row are passed over", async () => {
    const studio = computer([row(1, "Deploy window")]);
    const good = farBehindOf(LAPTOP, "Laptop", { rows: [(await computer([row(2, "Broken anchor links")]).behind.answer()).rows[0]] });
    expect(good).toHaveLength(1);
    expect(farBehindOf(LAPTOP, "Laptop", { rows: [{ id: "not-a-thread", name: "x" }, { ...good[0], action: "explode" }, null] })).toEqual([]);
    expect(farBehindOf(LAPTOP, "Laptop", { error: "Not found" })).toEqual([]);
    const own = studio.behind.answer().rows;
    const merged = mergeBehind(own, [[...good, ...good], farBehindOf(LAPTOP, "Laptop", { rows: own })], (thread) => thread === id(1));
    expect(merged.rows.map((r) => r.id)).toEqual([id(1), id(2)]);
  });
});

describe("a press on a linked computer's row", () => {
  test("Nudge is carried out by that computer, which checks the thread again: a session that ended since is skipped there, never restarted", async () => {
    const studio = computer([row(1, "Deploy window")]);
    const laptop = computer([row(2, "Broken anchor links"), row(3, "Health check endpoint")]);
    // The forward sends it now from a press in the window, or not at all (rule 8 `now`); a bare call is refused there.
    expect(doorWriteKind("behind/nudge")).toBe("now");
    expect(forwardsNow("behind/nudge", {})).toBe(true);
    expect(doorRefusesBare({ window: false }, "behind/nudge", {})).toBe(true);
    // The list was read; then Laptop's session for thread 3 ended.
    laptop.ended.add(`s-${id(3)}`);
    const answer = await pressThere(laptop, [id(2), id(3)], "behind-all-1");
    expect(answer.nudged).toEqual([id(2)]);
    expect(answer.skipped).toEqual([id(3)]);
    expect(laptop.notes.map((n) => [n.thread_id, n.to])).toEqual([[id(2), { host: "pi", session: `s-${id(2)}` }]]);
    expect(laptop.notes[0]!.body).toContain("its checklist is at 2 of 5");
    expect(studio.notes).toEqual([]);
  });

  test("Nudge all across two computers: each sends its own threads' notes, and the merged list then shows every row nudged and counts none", async () => {
    const studio = computer([row(1, "Deploy window")]);
    const laptop = computer([row(2, "Broken anchor links"), row(3, "Health check endpoint")]);
    const before = await studioMerged(studio, [line(laptop)]);
    expect(before.rows.filter((r) => r.action === "nudge")).toHaveLength(3);
    // The window sends Studio's ids to Studio and Laptop's to Laptop through the forward, under one press's key.
    const here = studio.behind.nudge({ threads: [id(1)], idempotency_key: "behind-all-2" });
    const there = await pressThere(laptop, [id(2), id(3)], "behind-all-2");
    expect([here.nudged, there.nudged]).toEqual([[id(1)], [id(2), id(3)]]);
    expect(studio.notes.map((n) => n.thread_id)).toEqual([id(1)]);
    expect(laptop.notes.map((n) => n.thread_id)).toEqual([id(2), id(3)]);
    const after = await studioMerged(studio, [line(laptop)]);
    expect(after.rows.map((r) => r.action)).toEqual(["nudged", "nudged", "nudged"]);
    expect(after.count).toBe(0);
    // The same press again (a retry) writes nothing new there.
    await pressThere(laptop, [id(2), id(3)], "behind-all-2");
    expect(laptop.notes).toHaveLength(2);
  });

  test("one reader, as the server keeps it, across read, press and read again: the read after the press shows it, even with a read from before the press still in flight", async () => {
    const studio = computer([row(1, "Deploy window")]);
    const laptop = computer([row(2, "Broken anchor links")]);
    const peer = line(laptop);
    const far = createFarBehind(() => [peer], () => "Laptop");
    const read = async () => mergeBehind(studio.behind.answer().rows, await far.read(), () => false);
    const laptopRow = (list: Awaited<ReturnType<typeof read>>) => list.rows.find((r) => r.id === id(2))?.action;
    const before = await read();
    expect([laptopRow(before), before.count]).toEqual(["nudge", 2]);
    // A window's read just before the press: answered from what Laptop last gave, with a new read started behind it
    // that is slow and carries Laptop's rows from before the press.
    const real = peer.request;
    const stale = await real("behind", "", { method: "GET", headers: {} });
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    peer.request = async () => {
      await gate;
      return stale.clone();
    };
    expect(laptopRow(await read())).toBe("nudge");
    peer.request = real;
    expect((await pressThere(laptop, [id(2)], "behind-one-1")).nudged).toEqual([id(2)]);
    // What the forward does when the forwarded behind/nudge answers OK (inbox-machines.ts).
    far.forget(LAPTOP);
    release();
    const after = await read();
    expect([laptopRow(after), after.count]).toEqual(["nudged", 1]);
    // The read from before the press has landed since: it kept nothing.
    await Bun.sleep(0);
    const later = await read();
    expect([laptopRow(later), later.count]).toEqual(["nudged", 1]);
  });
});

describe("a linked computer that cannot take part", () => {
  test("an older Inbox (no mark) is never asked and its threads are not listed", async () => {
    const studio = computer([row(1, "Deploy window")]);
    const older = line(computer([row(2, "Broken anchor links")]), {
      id: OLDER,
      list: { marks: ["star", "decisions"] },
      request: async () => {
        throw new Error("an older Inbox must not be asked");
      },
    });
    const merged = await studioMerged(studio, [older]);
    expect(merged.rows.map((r) => r.id)).toEqual([id(1)]);
    expect(merged.count).toBe(1);
  });

  test("a computer away lists nothing and is not asked; one online but failing keeps what it last gave; a 404 there drops it", async () => {
    const studio = computer([row(1, "Deploy window")]);
    const laptop = computer([row(2, "Broken anchor links")]);
    let fail: "no" | "throw" | "404" = "no";
    const peer = line(laptop);
    const real = peer.request;
    peer.request = async (route, search, init) => {
      if (fail === "throw") throw new Error("connection reset");
      if (fail === "404") return Response.json({ error: "Not found" }, { status: 404 });
      return real(route, search, init);
    };
    const far = createFarBehind(() => [peer], () => "Laptop");
    const read = async () => mergeBehind(studio.behind.answer().rows, await far.read(), () => false);
    expect((await read()).rows).toHaveLength(2);
    peer.state = "offline";
    const asked = peer.asked;
    const away = await read();
    expect(away.rows.map((r) => r.id)).toEqual([id(1)]);
    expect(away.count).toBe(1);
    expect(peer.asked).toBe(asked);
    peer.state = "online";
    fail = "throw";
    expect((await read()).rows).toHaveLength(2);
    fail = "404";
    await read();
    expect((await read()).rows.map((r) => r.id)).toEqual([id(1)]);
  });
});
