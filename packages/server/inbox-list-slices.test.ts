/**
 * The list read in slices (inbox-list-slices.ts): what regresses is a read holding the loop for the whole build again,
 * or the sliced build answering differently from the whole one.
 */
import { expect, test } from "bun:test";
import { inboxListSliced, inboxListWhole } from "./inbox-list-slices";

function* build(out: string[]) {
  const rows: number[] = [];
  for (let i = 0; i < 4; i++) {
    out.push(`slice ${i}`);
    rows.push(i);
    yield;
  }
  return rows;
}

test("the loop runs between slices, and the answer is the whole build's", async () => {
  const order: string[] = [];
  const waiting = new Promise<void>((resolve) => setImmediate(() => (order.push("other work"), resolve())));
  const rows = await inboxListSliced(build(order));
  await waiting;
  expect(order.indexOf("other work")).toBeGreaterThan(0);
  expect(order.indexOf("other work")).toBeLessThan(order.length - 1);
  expect(rows).toEqual(inboxListWhole(build([])));
});
