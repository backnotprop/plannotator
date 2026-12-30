/**
 * Decision mode's merged read across linked computers (inbox-decisions-merged.ts), on stand-in lines: no Inbox starts
 * (inbox-decisions-linked.test.ts runs two real ones). What this catches: an older computer (no `decisions` mark)
 * asked, or its threads offering "Decide these N"; a computer away dropping the decisions a dialog on its thread draws
 * (they must stand as it last gave them); a computer that turned decision mode off still offering its threads; a far
 * decision of a thread this Inbox holds, or one listed twice; a malformed far entry passed on to the window.
 */
import { describe, expect, test } from "bun:test";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import type { InboxDecision } from "@plannotator/core/inbox-types";
import { DECISIONS_MARK, createFarDecisions, farDecisionsOf, mergeDecisions, personDecisions, type DecisionsPeer } from "./inbox-decisions-merged";
import { FAR_READ_MAX_BYTES } from "./inbox-far-read-cap";

const STUDIO = "ibx_01JZSTVD10000000000000000S";
const OLDER = "ibx_01JZ0LDER0000000000000000Q";
const id = (n: number) => `msg_01JZ${String(n).padStart(22, "0")}`;

function decision(message: number, thread: number, key = "q1", project = "prj_harbor"): InboxDecision {
  return {
    id: `${id(message)}/${key}`,
    question: { key, message_id: id(message), revision: 1, state: "open" } as unknown as InboxDecision["question"],
    message: { id: id(message), created_at: "2026-11-25T09:00:00.000Z", author: { kind: "agent" } as InboxDecision["message"]["author"], excerpt: null },
    pictures: { inline: [], attachments: [] },
    thread: { id: id(thread), subject: "Ship the harbor search index?", thread_name: null, project: { id: project, name: "harbor" }, section: "needs_you" as InboxDecision["thread"]["section"] },
    session: { key: "s:claude-code\u0000ses_1", host: "claude-code", session: "ses_1", name: "Claude Code", wakes: true },
  };
}

/** A stand-in line: `answer` is what its door gives `GET decisions`; `asked` counts the asks. */
function peer(idOf: string, marks: string[], answer: () => Response | Promise<Response>): DecisionsPeer & { asked: number } {
  const line = {
    id: idOf,
    state: "online",
    list: { marks },
    asked: 0,
    request: async (route: string) => {
      line.asked += 1;
      expect(route).toBe("decisions");
      return answer();
    },
  };
  return line;
}

describe("the merged read", () => {
  test("an older computer is never asked; one away keeps what it last gave; one with decision mode off offers none", async () => {
    let studioOff = false;
    const studio = peer(STUDIO, [DECISIONS_MARK], () => (studioOff ? Response.json({ error: "Not found", code: "not_found" }, { status: 404 }) : Response.json({ decisions: [decision(1, 1), decision(2, 1, "q2")] })));
    const older = peer(OLDER, ["star", "priority"], () => {
      throw new Error("an older computer must not be asked");
    });
    const far = createFarDecisions(() => [studio, older]);
    const first = await far.read();
    expect(first.map((list) => list.map((d) => [d.id, d.machine]))).toEqual([
      [
        [`${id(1)}/q1`, STUDIO],
        [`${id(2)}/q2`, STUDIO],
      ],
    ]);
    expect(older.asked).toBe(0);
    // Studio goes to sleep: a dialog on its thread keeps its cards, as Studio last gave them, and Studio is not asked.
    studio.state = "offline";
    const asleep = await far.read();
    expect(asleep[0]!.map((d) => d.id)).toEqual([`${id(1)}/q1`, `${id(2)}/q2`]);
    expect(studio.asked).toBe(1);
    // Back, it is read again (behind the answer, which is what it last gave). Then decision mode turned off on Studio:
    // none of its threads offers it, and nothing is kept for when it sleeps.
    studio.state = "online";
    studioOff = true;
    await far.read();
    await settle();
    expect(await far.read()).toEqual([[]]);
    studio.state = "offline";
    expect(await far.read()).toEqual([[]]);
  });

  test("a fresh read gives what a computer holds now, also with an older read of it still out", async () => {
    // Regression caught: Decide's Take back on a linked computer's thread opened on an empty end screen, its read
    // answered from before the answer was a draft again.
    let held = [decision(1, 1)];
    let gate: Promise<void> | null = null;
    const studio = peer(STUDIO, [DECISIONS_MARK], async () => {
      const now = held;
      await gate;
      return Response.json({ decisions: now });
    });
    const far = createFarDecisions(() => [studio]);
    await far.read();
    held = [];
    let open = () => {};
    gate = new Promise((done) => (open = done));
    await far.read();
    held = [decision(1, 1)];
    const fresh = far.readWorkers(new Set(), true);
    gate = null;
    open();
    expect((await fresh).lists[0]!.map((d) => d.id)).toEqual([`${id(1)}/q1`]);
  });

  test("a slow or broken door keeps the last answer", async () => {
    let broken = false;
    const studio = peer(STUDIO, [DECISIONS_MARK], () => {
      if (broken) throw new Error("timed out");
      return Response.json({ decisions: [decision(1, 1)] });
    });
    const far = createFarDecisions(() => [studio]);
    await far.read();
    broken = true;
    await far.read();
    await settle();
    expect((await far.read())[0]!.map((d) => d.id)).toEqual([`${id(1)}/q1`]);
    // A fresh read says so: the window reads only as a row's key moves, so it must ask again or the old card stands.
    expect((await far.readWorkers(new Set(), true)).behind).toBe(true);
    studio.state = "offline";
    expect((await far.readWorkers(new Set(), true)).behind).toBe(false);
    studio.state = "online";
    broken = false;
    expect((await far.readWorkers(new Set(), true)).behind).toBe(false);
  });

  test("an answer that decodes past the far-read cap is read as a failed read: nothing is taken from it", async () => {
    // Regression caught: the read took a far answer whole whatever it decoded to.
    const studio = peer(STUDIO, [DECISIONS_MARK], () => Response.json({ decisions: [decision(2, 2)], pad: "x".repeat(FAR_READ_MAX_BYTES) }));
    const far = createFarDecisions(() => [studio]);
    const started = Date.now();
    expect(await far.read()).toEqual([[]]);
    // It ended on the refusal, not on the wait for a slow computer.
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(studio.asked).toBe(1);
  });

  test("a door that stalls mid-body never holds a read: the first waits at most its limit, the next answers at once; reads share one ask", async () => {
    let stall = false;
    const studio: DecisionsPeer & { asked: number } = {
      id: STUDIO,
      state: "online",
      list: { marks: [DECISIONS_MARK] },
      asked: 0,
      request: async (_route, _search, init) => {
        studio.asked += 1;
        if (!stall) return Response.json({ decisions: [decision(1, 1)] });
        // Headers at once, then a body that never ends: only the read's signal ends it.
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"decisions":['));
            init.signal?.addEventListener("abort", () => controller.error(init.signal!.reason));
          },
        });
        return new Response(body, { status: 200, headers: { "Content-Type": "application/json" } });
      },
    };
    stall = true;
    const far = createFarDecisions(() => [studio], 60);
    let started = Date.now();
    expect(await far.read()).toEqual([[]]);
    expect(Date.now() - started).toBeLessThan(1_000);
    await new Promise((done) => setTimeout(done, 120));
    stall = false;
    await far.read();
    await settle();
    expect((await far.read())[0]!.map((d) => d.id)).toEqual([`${id(1)}/q1`]);
    // The read behind that answer ends first (its body is read in pieces, so not within the same tick).
    await settle();
    // It stalls again: what it last gave answers at once, and two windows' reads meanwhile ask it once.
    stall = true;
    const before = studio.asked;
    started = Date.now();
    const [one, two] = await Promise.all([far.read(), far.read()]);
    expect(Date.now() - started).toBeLessThan(40);
    expect([one[0]!.length, two[0]!.length, studio.asked - before]).toEqual([1, 1, 1]);
    await new Promise((done) => setTimeout(done, 120));
  });
});

const settle = () => new Promise((done) => setTimeout(done, 5));

describe("merging", () => {
  test("this Inbox's first, a far one of a thread held here or listed twice passed over, a project filter kept", () => {
    const own = [decision(10, 10)];
    const far = farDecisionsOf(STUDIO, { decisions: [decision(1, 1), decision(10, 10), decision(3, 3, "q1", "prj_fern"), decision(4, 4)] });
    const holds = (thread: string) => thread === id(4);
    expect(mergeDecisions(own, [far], holds, null).map((d) => [d.id, d.machine ?? "here"])).toEqual([
      [`${id(10)}/q1`, "here"],
      [`${id(1)}/q1`, STUDIO],
      [`${id(3)}/q1`, STUDIO],
    ]);
    expect(mergeDecisions(own, [far], holds, "prj_fern").map((d) => d.id)).toEqual([`${id(10)}/q1`, `${id(3)}/q1`]);
  });

  test("a far entry that does not read as a decision is dropped, and an answer of another shape gives none", () => {
    const good = decision(1, 1);
    const entries = [good, { ...good, id: "not-a-decision" }, { ...good, thread: null }, { ...good, pictures: { inline: "x" } }, null, 7];
    expect(farDecisionsOf(STUDIO, { decisions: entries }).map((d) => d.id)).toEqual([good.id]);
    expect(farDecisionsOf(STUDIO, { error: "Not found" })).toEqual([]);
    expect(farDecisionsOf(STUDIO, null)).toEqual([]);
  });
});

test("the queue keeps only the exact question brought up, plus permission prompts, chat and ordinary decisions", () => {
  const at = "2026-11-25T09:00:00.000Z";
  const worker = decision(1, 1);
  const sibling = decision(1, 1, "q2");
  const permission = decision(2, 1);
  permission.session.session = "perm:local";
  const chat = decision(3, 3);
  const ordinary = decision(4, 4);
  const all = [worker, sibling, permission, chat, ordinary];
  const entry = {
    thread_id: worker.thread.id, how: "adopted" as const, added_at: at, from_message_id: null,
    passed_up: [{ id: sibling.id, kind: "question" as const, prompt: "When?", at }],
  };
  const c: InboxCoordinator = { id: "coo_desk", thread_id: chat.thread.id, name: "Desk", created_at: at, managed: [entry] };
  const queue = (...coordinators: InboxCoordinator[]) => personDecisions(all, coordinators).map((d) => d.id);
  expect(queue(c)).toEqual([sibling.id, permission.id, chat.id, ordinary.id]);
  expect(queue({ ...c, ended_at: at })).toEqual(all.map((d) => d.id));
  expect(queue({ ...c, managed: [{ ...entry, released_at: at }] })).toEqual(all.map((d) => d.id));
  // Re-adopted by another coordinator who hasn't brought anything up.
  const done = { ...c, managed: [{ ...entry, done_at: at }] };
  const next = { ...c, id: "coo_next", managed: [{ ...entry, passed_up: [] }] };
  expect(queue(next, done)).toEqual([permission.id, chat.id, ordinary.id]);
  expect(queue(done, next)).toEqual(queue(next, done));
});
