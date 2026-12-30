/**
 * The set of Inboxes across linked computers. What can regress: two computers that saw the same changes in another
 * order ending with different Inboxes (each would then show a thread somewhere else), and an Inbox made while apart
 * hidden by another computer's order.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { compareStamps, INBOX_FIRST_ID, inboxOf, inboxRecord, mergeInboxes, nextStamp, orderedInboxes, readInboxSet, type InboxSet } from "@plannotator/core/inbox-inboxes";

const box = (n: number) => `box_${String(n).padStart(26, "0")}`;
const [WORK, HOME, PLAY] = [box(1), box(2), box(3)];
const COMPUTERS = ["ibx_a", "ibx_b", "ibx_c"];
const NAMES = ["Work", "work", "Home", "Inbox", "Play"];

const make = (set: InboxSet, id: string, name: string, by: string): InboxSet =>
  inboxRecord(set, id) ? set : { ...set, inboxes: { ...set.inboxes, [id]: { created_at: "2026-01-01T00:00:00.000Z", name: nextStamp(name, undefined, by), colour: nextStamp("blue" as const, undefined, by) } } };
const rename = (set: InboxSet, id: string, name: string, by: string): InboxSet => {
  const record = inboxRecord(set, id);
  return record ? { ...set, inboxes: { ...set.inboxes, [id]: { ...record, name: nextStamp(name, record.name, by) } } } : set;
};
const remove = (set: InboxSet, id: string, deleted: boolean, by: string): InboxSet => {
  const record = inboxRecord(set, id);
  return record && id !== INBOX_FIRST_ID ? { ...set, inboxes: { ...set.inboxes, [id]: { ...record, deleted: nextStamp(deleted, record.deleted, by) } } } : set;
};
const reorder = (set: InboxSet, ids: string[], by: string): InboxSet => ({ ...set, order: nextStamp(ids, set.order, by) });

const settle = (set: InboxSet) => mergeInboxes(set, set);
const ids = fc.constantFrom(INBOX_FIRST_ID, WORK, HOME, PLAY, box(4));
const computer = fc.nat({ max: 2 });
const step = fc.oneof(
  fc.record({ kind: fc.constant("make" as const), at: computer, id: ids, name: fc.constantFrom(...NAMES) }),
  fc.record({ kind: fc.constant("rename" as const), at: computer, id: ids, name: fc.constantFrom(...NAMES) }),
  fc.record({ kind: fc.constant("remove" as const), at: computer, id: ids, deleted: fc.boolean() }),
  fc.record({ kind: fc.constant("reorder" as const), at: computer, ids: fc.uniqueArray(ids) }),
  fc.record({ kind: fc.constant("send" as const), at: computer, to: computer }),
);

describe("linked computers' Inboxes", () => {
  test("end the same whatever was changed apart, sent in any order, late or twice", () => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 40 }), fc.array(fc.tuple(computer, computer), { maxLength: 12 }), (steps, late) => {
        const sets: InboxSet[] = COMPUTERS.map(() => ({ inboxes: {} }));
        const sent: InboxSet[] = [];
        for (const one of steps) {
          const [set, by] = [sets[one.at]!, COMPUTERS[one.at]!];
          if (one.kind === "send") {
            sent.push(set);
            sets[one.to] = mergeInboxes(sets[one.to]!, set);
          } else {
            const next = one.kind === "make" ? make(set, one.id, one.name, by) : one.kind === "rename" ? rename(set, one.id, one.name, by) : one.kind === "remove" ? remove(set, one.id, one.deleted, by) : reorder(set, one.ids, by);
            sets[one.at] = settle(next);
          }
        }
        for (const [which, to] of late) if (sent[which]) sets[to] = mergeInboxes(sets[to]!, sent[which]!);
        for (let round = 0; round < 3; round++) for (const from of [0, 1, 2]) for (const to of [2, 1, 0]) sets[to] = mergeInboxes(sets[to]!, sets[from]!);
        expect(sets[1]).toEqual(sets[0]!);
        expect(sets[2]).toEqual(sets[0]!);

        const live = orderedInboxes(sets[0]!);
        expect(new Set(live.map((one) => one.name.toLowerCase())).size).toBe(live.length);
        for (const id of [INBOX_FIRST_ID, WORK, HOME, PLAY, box(4), box(9)]) expect(live.map((one) => one.id)).toContain(inboxOf(sets[0]!, id));
      }),
      { numRuns: 2000 },
    );
  });

  test("two changes with one count still have one winner, a restored computer's reused count too", () => {
    const [a, b] = [{ value: "Ops", rev: 3, by: "ibx_a" }, { value: "Work", rev: 3, by: "ibx_a" }];
    expect(Math.sign(compareStamps(a, b))).toBe(-Math.sign(compareStamps(b, a)));
    expect(compareStamps(a, b)).not.toBe(0);
  });

  test("an Inbox made while another computer reordered is listed, last", () => {
    const both = make(make({ inboxes: {} }, WORK, "Work", "ibx_a"), HOME, "Home", "ibx_a");
    const merged = mergeInboxes(make(both, PLAY, "Play", "ibx_a"), reorder(both, [HOME, INBOX_FIRST_ID, WORK], "ibx_b"));
    expect(orderedInboxes(merged).map((one) => one.name)).toEqual(["Home", "Inbox", "Work", "Play"]);
  });

  test("Inboxes of one name on three computers are one, and it deleted sends all three's threads to the first", () => {
    const three = [HOME, WORK, PLAY].map((id, n) => make({ inboxes: {} }, id, "Work", COMPUTERS[n]!));
    const merged = three.reduce(mergeInboxes);
    expect([WORK, HOME, PLAY].map((id) => inboxOf(merged, id))).toEqual([WORK, WORK, WORK]);
    const gone = remove(merged, WORK, true, "ibx_a");
    expect([WORK, HOME, PLAY].map((id) => inboxOf(gone, id))).toEqual([INBOX_FIRST_ID, INBOX_FIRST_ID, INBOX_FIRST_ID]);
  });

  test("a set that would never end is not read: a join to a larger id, a first Inbox deleted", () => {
    const record = (more: object) => ({ created_at: "2026-01-01T00:00:00.000Z", name: { value: "A", rev: 1, by: "ibx_a" }, colour: { value: "blue", rev: 1, by: "ibx_a" }, ...more });
    const set = readInboxSet({ inboxes: { [WORK]: record({ joined: HOME }), [HOME]: record({ joined: WORK }), [INBOX_FIRST_ID]: record({ deleted: { value: true, rev: 1, by: "ibx_a" } }) } });
    expect(inboxOf(set, HOME)).toBe(WORK);
    expect(set.inboxes[INBOX_FIRST_ID]!.deleted).toBeUndefined();
    expect(orderedInboxes(set).map((one) => one.id)).toEqual([INBOX_FIRST_ID, WORK]);
  });
});
