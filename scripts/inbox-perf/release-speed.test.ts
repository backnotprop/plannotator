import { expect, test } from "bun:test";
import { LIMITS, slower, type Measured, type Pair } from "./release-speed";

const at = (times: number, change: Partial<Measured> = {}) => ({ ...Object.fromEntries(Object.keys(LIMITS).map((key) => [key, 1000 * times])), ...change }) as Measured;
const pairs = (...times: number[]): Pair[] => times.map((t) => ({ base: at(1), now: at(t) }));

test("a slower Inbox turns the check red; the same speed, a faster one or one noisy pair does not", () => {
  expect(slower(pairs(3, 3, 3))).toEqual(Object.keys(LIMITS) as (keyof Measured)[]);
  expect(slower(pairs(1.05, 0.97, 1.02))).toEqual([]);
  expect(slower(pairs(0.5, 0.5, 0.5))).toEqual([]);
  expect(slower(pairs(1, 5, 1))).toEqual([]);
});

test("a measurement that is missing is an error, never a pass", () => {
  expect(() => slower([{ base: at(1), now: at(1, { listP50: undefined }) }])).toThrow("listP50");
  expect(() => slower([])).toThrow();
});
