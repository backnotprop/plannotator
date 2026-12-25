import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStartRetries, START_RETRY_FIRST_MS, START_RETRY_MAX_MS } from "./inbox-start-retry";

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0)) end();
});

function world() {
  const root = mkdtempSync(join(tmpdir(), "start-retry-"));
  ends.push(() => rmSync(root, { recursive: true, force: true }));
  const clock = { at: 1_000_000 };
  const launchDir = (id: string) => (mkdirSync(join(root, id), { recursive: true }), join(root, id));
  return { clock, inbox: () => createStartRetries({ launchDir, now: () => clock.at, random: () => 1 }) };
}

test("the pauses double to an hour and go on at that for days", () => {
  const { clock, inbox } = world();
  const retries = inbox();
  const pauses: number[] = [];
  for (let i = 0; i < 60; i++) {
    retries.begins("a", "msg_1");
    retries.failed("a", "no");
    const { at } = retries.of("a")!;
    pauses.push(at - clock.at);
    clock.at = at - 1;
    expect(retries.due("a")).toBe(false);
    clock.at = at;
    expect(retries.due("a")).toBe(true);
  }
  expect(pauses.slice(0, 6)).toEqual([1, 2, 4, 8, 16, 30].map((n) => Math.min(n * START_RETRY_FIRST_MS, START_RETRY_MAX_MS)));
  expect(new Set(pauses.slice(5))).toEqual(new Set([START_RETRY_MAX_MS]));
});

test("a restart keeps why and how often it failed, tries each soon, and no two at once", () => {
  const { clock, inbox } = world();
  const before = inbox();
  const ids = ["a", "b", "c"];
  for (const id of ids) for (let i = 0; i < 8; i++) before.begins(id, "msg_1"), before.failed(id, "no");
  const after = inbox();
  const read = ids.map((id) => after.of(id)!);
  expect(read.map((one) => [one.for, one.tries, one.text])).toEqual(ids.map(() => ["msg_1", 8, "no"]));
  expect(new Set(read.map((one) => one.at)).size).toBe(3);
  for (const one of read) expect(one.at - clock.at).toBeLessThan(60_000);
  after.clear("a");
  expect(inbox().of("a")).toBeNull();
});

test("the same reason is news once", () => {
  const retries = world().inbox();
  const said = ["no", "no", "late", "late"].map((text) => (retries.begins("a", "msg_1"), retries.failed("a", text)));
  expect(said).toEqual([true, false, true, false]);
});

test("a failure no pause mends is never due, also after a restart, until its account is linked", () => {
  const { clock, inbox } = world();
  const first = inbox();
  for (const id of ["a", "b"]) first.begins(id, "msg_1"), first.failed(id, "Signed out.", "lasts");
  const retries = inbox();
  clock.at += 100 * START_RETRY_MAX_MS;
  expect([retries.due("a"), retries.of("a")!.text]).toEqual([false, "Signed out."]);
  retries.linked(["a", "b"]);
  expect([retries.due("a"), retries.due("b")]).toEqual([true, false]);
});

test("a conversation not found is believed at the second try in a row, also over a restart; another failure between them starts it over", () => {
  const { clock, inbox } = world();
  let retries = inbox();
  const tries = (...hows: ("lost" | "passes")[]) =>
    hows.map((how) => {
      retries.begins("a", "msg_1");
      retries.failed("a", how, how);
      retries = inbox();
      clock.at += 2 * START_RETRY_MAX_MS;
      return retries.due("a");
    });
  expect(tries("lost", "passes", "lost", "lost")).toEqual([true, true, true, false]);
});

test("a clock set back never makes a pause longer than an hour", () => {
  const { clock, inbox } = world();
  clock.at += 1_000 * START_RETRY_MAX_MS;
  const retries = inbox();
  retries.begins("a", "msg_1");
  clock.at -= 900 * START_RETRY_MAX_MS;
  expect(retries.due("a")).toBe(false);
  clock.at += START_RETRY_MAX_MS;
  expect(retries.due("a")).toBe(true);
});

test("what waited when the Inbox started goes one after the other", () => {
  const { clock, inbox } = world();
  const retries = inbox();
  const due = () => ["a", "b", "c"].map((id) => retries.bootDue(id));
  expect(due()).toEqual([true, false, false]);
  clock.at += 60_000;
  expect(due()).toEqual([true, true, true]);
});
