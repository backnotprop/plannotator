/**
 * Linked computers' coordinators (inbox-coordinators-far.ts), on stand-in lines: no Inbox starts
 * (inbox-decisions-linked.test.ts runs two real ones). What this catches: an older computer (no `coordinators` mark)
 * asked; a computer away dropping its coordinators (they must stand as it last gave them, so its workers stay folded);
 * one whose switch is off (404) still folding rows here, or every read here waiting on it; a far coordinator naming one
 * of this Inbox's threads (folded away here); a change read there not telling the windows, or a read that
 * brings nothing new telling them (a loop of rereads); an ended or malformed far entry passed to the window; a far
 * coordinator whose chat this Inbox holds, or one listed twice.
 */
import { describe, expect, test } from "bun:test";
import { pickedTot } from "@plannotator/shared/inbox/coordinator-tot";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { COORDINATORS_MARK, createFarCoordinators, farCoordinatorsOf, mergeCoordinators, type CoordinatorsPeer } from "./inbox-coordinators-far";

const STUDIO = "ibx_01JZSTVD10000000000000000S";
const OLDER = "ibx_01JZ0LDER0000000000000000Q";
const cooId = (n: number) => `coo_01KBZ${String(n).padStart(21, "0")}`;
const msgId = (n: number) => `msg_01JZ${String(n).padStart(22, "0")}`;

function coordinator(n: number, workers: number[] = [], extra: Partial<InboxCoordinator> = {}): InboxCoordinator {
  return { id: cooId(n), thread_id: msgId(n), name: null, managed: workers.map((w) => ({ thread_id: msgId(w), started_at: "2026-12-14T09:00:00.000Z" }) as InboxCoordinator["managed"][number]), created_at: "2026-12-14T09:00:00.000Z", ...extra };
}

function peer(idOf: string, marks: string[], answer: () => Response | Promise<Response>): CoordinatorsPeer & { asked: number } {
  const line = {
    id: idOf,
    state: "online",
    list: { marks },
    asked: 0,
    request: async (route: string) => {
      line.asked += 1;
      expect(route).toBe("coordinators");
      return answer();
    },
  };
  return line;
}

const settle = () => new Promise((done) => setTimeout(done, 20));

describe("linked computers' coordinators", () => {
  test("an ask's details are read on its own computer: only what was asked, cleaned; none known there asks no one, and away says so", async () => {
    const routes: string[] = [];
    let answer: () => Response = () => Response.json({ details: { mac: { text: "Wants: a clean\u0007 Mac.", at: "2026-12-14T09:00:00.000Z" }, other: { text: "Not asked for.", at: "x" }, bad: 3 } });
    const studio = { id: STUDIO, state: "online", list: { marks: [COORDINATORS_MARK] }, request: async (route: string, search: string) => {
      routes.push(`${route}${search}`);
      return route === "coordinators" ? Response.json({ coordinators: [coordinator(1)] }) : answer();
    } };
    const far = createFarCoordinators(() => [studio]);
    await far.read();
    expect(await far.askDetails(cooId(1), ["mac", "bad"])).toEqual({ mac: { text: "Wants: a clean Mac.", at: "2026-12-14T09:00:00.000Z" } });
    expect(routes.at(-1)).toBe(`coordinators/${cooId(1)}/asks?keys=mac,bad`);
    const asked = routes.length;
    expect(await far.askDetails(cooId(9), ["mac"])).toEqual({});
    expect(routes.length).toBe(asked);
    answer = () => Response.json({ error: "Not found" }, { status: 404 });
    await expect(far.askDetails(cooId(1), ["mac"])).rejects.toMatchObject({ code: "machine_offline" });
    studio.state = "offline";
    await expect(far.askDetails(cooId(1), ["mac"])).rejects.toMatchObject({ code: "machine_offline" });
  });

  test("an older computer is never asked; one away keeps what it gave; its switch off gives none; a change tells the windows once", async () => {
    let body: unknown = { coordinators: [coordinator(1, [2, 3])] };
    let off = false;
    const studio = peer(STUDIO, [COORDINATORS_MARK], () => (off ? Response.json({ error: "Not found", code: "not_found" }, { status: 404 }) : Response.json(body)));
    const older = peer(OLDER, ["star", "decisions"], () => {
      throw new Error("an older computer must not be asked");
    });
    let told = 0;
    const far = createFarCoordinators(() => [studio, older], () => (told += 1));
    const first = await far.read();
    expect(first.map((list) => list.map((c) => [c.id, c.machine, c.managed.map((m) => m.thread_id)]))).toEqual([[[cooId(1), STUDIO, [msgId(2), msgId(3)]]]]);
    expect(older.asked).toBe(0);
    expect(told).toBe(1);
    // Read again with nothing new: the windows are not told (no loop of rereads).
    await far.read();
    await settle();
    expect(told).toBe(1);
    // Away: what it last gave stands, and it is not asked.
    studio.state = "offline";
    const asked = studio.asked;
    expect((await far.read())[0]!.map((c) => c.id)).toEqual([cooId(1)]);
    expect(studio.asked).toBe(asked);
    expect(older.asked).toBe(0);
    // Back, it said its coordinators changed: read at once, and the windows are told.
    studio.state = "online";
    body = { coordinators: [coordinator(1, [2, 3, 4])] };
    await far.reread(studio);
    expect(told).toBe(2);
    expect((await far.read())[0]![0]!.managed.map((m) => m.thread_id)).toEqual([msgId(2), msgId(3), msgId(4)]);
    // Its switch turned off: none, kept as none while it sleeps, and the windows are told.
    off = true;
    await far.reread(studio);
    expect(told).toBe(3);
    studio.state = "offline";
    expect(await far.read()).toEqual([[]]);
    // An older computer is not read again unasked either.
    await far.reread(older);
    expect(older.asked).toBe(0);
  });

  test("an unfamiliar Tot from a newer owner leaves its coordinator and workers here, with the automatic face", () => {
    const linked = farCoordinatorsOf(STUDIO, {
      coordinators: [{ ...coordinator(1, [2]), tot: "future-tot" }, coordinator(3, [], { tot: "artist" }), coordinator(4)],
    });
    expect(linked[0]?.managed[0]?.thread_id).toBe(msgId(2));
    expect(linked.map(pickedTot)).toEqual([null, "artist", null]);
  });

  test("only live, well-formed coordinators are taken, each named as its computer's", () => {
    const got = farCoordinatorsOf(STUDIO, {
      coordinators: [coordinator(1, [2]), coordinator(5, [], { ended_at: "2026-12-14T10:00:00.000Z" }), { ...coordinator(6), id: "coo_bad" }, { ...coordinator(7), managed: [{ thread_id: "../x" }] }, null],
    });
    expect(got.map((c) => [c.id, c.machine])).toEqual([[cooId(1), STUDIO]]);
    expect(farCoordinatorsOf(STUDIO, { coordinators: "no" })).toEqual([]);
  });

  test("the merge keeps this Inbox's first, and passes over a far one already listed or whose chat this Inbox holds", () => {
    const own = [coordinator(1)];
    const far = [[{ ...coordinator(1), machine: STUDIO }, { ...coordinator(8, [10, 11]), machine: STUDIO }, { ...coordinator(9), machine: STUDIO }]];
    // This Inbox holds msg 9 (a far chat) and msg 11 (named as a far worker): neither is folded away for that computer.
    const holds = (thread: string) => thread === msgId(9) || thread === msgId(11);
    expect(mergeCoordinators(own, far, holds).map((c) => [c.id, c.machine ?? null, c.managed.map((m) => m.thread_id)])).toEqual([
      [cooId(1), null, []],
      [cooId(8), STUDIO, [msgId(10)]],
    ]);
  });

  test("a computer whose switch is off is known to have none: later reads answer at once, and it is asked again behind", async () => {
    let hang = false;
    const studio = peer(STUDIO, [COORDINATORS_MARK], () => (hang ? new Promise<Response>(() => {}) : Response.json({ error: "Not found", code: "not_found" }, { status: 404 })));
    const far = createFarCoordinators(() => [studio], () => {}, 1_000);
    expect(await far.read()).toEqual([[]]);
    hang = true;
    const started = Date.now();
    expect(await far.read()).toEqual([[]]);
    expect(Date.now() - started).toBeLessThan(500);
    expect(studio.asked).toBe(2);
  });
});
