/** This computer's load (inbox-computer-load.ts). What regresses: an unreadable figure shown as 0 or as plenty of room. */
import { expect, test } from "bun:test";
import { linuxMemoryFreeOf, macMemoryOf, readComputerLoad } from "./inbox-computer-load";

test("a Mac's percent free and pressure; anything unreadable is null", () => {
  expect(macMemoryOf("82\n1\n")).toEqual({ memory_free_percent: 82, memory_pressure: "normal" });
  expect(macMemoryOf("6\n4\n")).toEqual({ memory_free_percent: 6, memory_pressure: "critical" });
  expect(macMemoryOf("")).toEqual({ memory_free_percent: null, memory_pressure: null });
});

test("Linux: what is available, not what is untouched", () => {
  expect(linuxMemoryFreeOf("MemTotal:       16000000 kB\nMemFree:          200000 kB\nMemAvailable:    8000000 kB\n")).toBe(50);
  expect(linuxMemoryFreeOf("")).toBeNull();
});

test("this computer answers", async () => {
  const load = await readComputerLoad();
  expect(load.memory_free_percent).toBeGreaterThanOrEqual(0);
  expect(load.memory_free_percent).toBeLessThanOrEqual(100);
});
