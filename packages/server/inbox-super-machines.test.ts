/**
 * Super threads across linked computers, without an Inbox (inbox-super-machines.ts, inbox-super-door.ts): the merged
 * read of each linked computer's super threads, and what the door opens to a phone and a linked computer.
 *
 * What this catches: a far computer's super threads not named as its, or dropped while it is away instead of kept as it
 * last said; an older computer (no mark) asked; one switched off there listing rows; a held turn, edit or delete not laid
 * on its rows; the door missing a route the window uses, opening the Composio key, a disconnect, GitHub's Sign in or an
 * agent's verdict, or answering while the switch is off; a write through the forward taken from a bare call.
 */
import { describe, expect, test } from "bun:test";
import { doorRouteOf, doorRouteTable } from "./inbox-devices";
import { startsAgentThere } from "./inbox-machines";
import { doorWriteKind } from "./inbox-outbox";
import { createFarSupers, withHeldSupers } from "./inbox-super-machines";
import type { RoutinesPeer } from "./inbox-scheduled-machines";

const FERN = "sch_01M9SUPERLINK000000000FE";
const row = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, enabled: true, triggers: [{ kind: "github" }], ...extra });

function peer(id: string, answer: () => Response | Promise<Response>, marks = ["super"]): RoutinesPeer & { asked: string[] } {
  const asked: string[] = [];
  return {
    id,
    state: "online",
    list: { marks },
    asked,
    request: async (route) => {
      asked.push(route);
      return answer();
    },
  };
}

describe("the merged read of linked computers' super threads", () => {
  test("each row named as its computer's; away, the last it said; off there, none; an older computer never asked", async () => {
    let up = true;
    const studio = peer("ibx_studio", () => {
      if (!up) throw new Error("gone");
      return Response.json({ super: [row(FERN, "fern-api PRs"), { id: "not-an-id", name: "x" }], counts: { [FERN]: { today: 2 } }, modes: ["every", "needs_me"], sources: { github: { state: "ok" }, composio: { saved: true, last4: "abcd" } } });
    });
    const off = peer("ibx_laptop", () => Response.json({ error: "Not a phone route.", code: "device_route_not_found" }, { status: 404 }));
    const older = peer("ibx_older", () => Response.json({ super: [row("sch_older", "older")] }), ["routines"]);
    const far = createFarSupers(() => [studio, off, older], () => [], () => new Date("2026-12-15T14:10:00Z"));

    const first = await far.read();
    expect(first.map((one) => [one.machine, one.on, one.away, one.rows.map((r) => [r.id, r.machine])])).toEqual([
      ["ibx_studio", true, false, [[FERN, "ibx_studio"]]],
      ["ibx_laptop", false, false, []],
    ]);
    expect(first[0]!.counts).toEqual({ [FERN]: { today: 2 } });
    expect(first[0]!.github).toEqual({ state: "ok" });
    // The merged read carries GitHub's line and the modes alone, whatever the far answer held (the door itself gives
    // no key's last four: inbox-super-door-answers.test.ts).
    expect(JSON.stringify(first)).not.toContain("abcd");
    expect(older.asked).toEqual([]);

    up = false;
    const asleep = await far.read();
    expect(asleep[0]).toMatchObject({ machine: "ibx_studio", away: true, read_at: "2026-12-15T14:10:00.000Z" });
    expect(asleep[0]!.rows.map((r) => r.id)).toEqual([FERN]);
  });

  test("the person's held writes are laid on that computer's rows, in order, until it takes them", () => {
    const rows = [row(FERN, "fern-api PRs"), row("sch_01M9SUPERLINK000000000HA", "harbor PRs")];
    const at = "2026-12-15T14:00:00Z";
    const shown = withHeldSupers(rows, [
      { route: `super/${FERN}/off`, body: {}, queued_at: at },
      { route: `super/${FERN}`, body: { name: "fern-api reviews", idempotency_key: "k" }, queued_at: at },
      { route: "super/sch_01M9SUPERLINK000000000HA/delete", body: {}, queued_at: at },
    ]);
    expect(shown.map((r) => [r.id, r.name, r.enabled])).toEqual([[FERN, "fern-api reviews", false]]);
    expect("idempotency_key" in shown[0]!).toBe(false);
    // A delete and its Undo, both waiting: the row stays, where it was.
    const undone = withHeldSupers(rows, [
      { route: `super/${FERN}/delete`, body: {}, queued_at: at },
      { route: `super/${FERN}/restore`, body: {}, queued_at: at },
    ]);
    expect(undone.map((r) => r.id)).toEqual([FERN, "sch_01M9SUPERLINK000000000HA"]);
  });
});

describe("Super threads on the door", () => {
  const on = () => true;
  const offHere = () => false;
  test("a phone and a linked computer reach the window's routes; never the key, a disconnect, Sign in or an agent's calls", () => {
    for (const machine of [false, true]) {
      for (const [method, route, windowPath] of [
        ["GET", "super", "/api/inbox/super"],
        ["GET", `super/${FERN}`, `/api/inbox/super/${FERN}`],
        ["GET", `super/${FERN}/quiet`, `/api/inbox/super/${FERN}/quiet`],
        ["GET", "super/sources/github/status", "/api/inbox/super/sources/github/status"],
        ["GET", "super/sources/composio/toolkits", "/api/inbox/super/sources/composio/toolkits"],
        ["GET", "super/sources/composio/toolkits/linear/triggers", "/api/inbox/super/sources/composio/toolkits/linear/triggers"],
        ["GET", "super/sources/composio/toolkits/linear/logo", "/api/inbox/super/sources/composio/toolkits/linear/logo"],
        ["POST", "super", "/api/inbox/super"],
        ["POST", "super/try", "/api/inbox/super/try"],
        ["POST", `super/${FERN}`, `/api/inbox/super/${FERN}`],
        ["POST", `super/${FERN}/off`, `/api/inbox/super/${FERN}/off`],
        ["POST", `super/${FERN}/delete`, `/api/inbox/super/${FERN}/delete`],
        ["POST", `super/${FERN}/test`, `/api/inbox/super/${FERN}/test`],
        ["POST", `super/${FERN}/read-now`, `/api/inbox/super/${FERN}/read-now`],
        ["POST", `super/${FERN}/quiet/sq_1/bring`, `/api/inbox/super/${FERN}/quiet/sq_1/bring`],
        ["POST", "super/sources/composio/connect/linear", "/api/inbox/super/sources/composio/connect/linear"],
      ] as const) {
        expect([method, route, doorRouteOf(method, route, machine, on)?.windowPath]).toEqual([method, route, windowPath]);
        // Switched off here, not there at all: hidden stays hidden.
        expect(doorRouteOf(method, route, machine, offHere)).toBeNull();
      }
      for (const route of ["super/sources/composio/key", "super/sources/composio/disconnect/linear", "super/sources/github/sign-in", "super/verdict", "super/watch/composio"]) {
        expect([route, doorRouteOf("POST", route, machine, on)]).toEqual([route, null]);
      }
    }
    expect(doorRouteTable().filter((r) => r.route.startsWith("super")).every((r) => r.grant === "phone")).toBe(true);
  });

  test("through the forward: a turn, an edit and a delete wait for an away computer; the rest go at the press; none from a bare call", () => {
    expect([`super/${FERN}`, `super/${FERN}/on`, `super/${FERN}/off`, `super/${FERN}/delete`].map(doorWriteKind)).toEqual(["set", "set", "set", "set"]);
    expect(["super", "super/try", `super/${FERN}/test`, `super/${FERN}/read-now`, `super/${FERN}/poll`, `super/${FERN}/quiet/sq_1/bring`, "super/sources/composio/connect/linear"].map(doorWriteKind)).toEqual(["now", "now", "now", "now", "now", "now", "now"]);
    // The key is never forwarded: no forwarded write has its route.
    expect(doorWriteKind("super/sources/composio/key")).toBeNull();
    expect(["super", `super/${FERN}`, `super/${FERN}/on`, `super/${FERN}/delete`].map((route) => startsAgentThere(route, {}))).toEqual([true, true, true, true]);
  });
});
