/** This computer's load (inbox-computer-load.ts). What regresses: an unreadable figure shown as 0 or as plenty of room. */
import { expect, test } from "bun:test";
import { linuxMemoryFreeOf, linuxSwapOf, macMemoryOf, macSwapOf, macSysctl, readComputerLoad } from "./inbox-computer-load";

test("a Mac's percent free and pressure; anything unreadable is null", () => {
  expect(macMemoryOf("82\n1\n")).toEqual({ memory_free_percent: 82, memory_pressure: "normal" });
  expect(macMemoryOf("6\n4\n")).toEqual({ memory_free_percent: 6, memory_pressure: "critical" });
  expect(macSwapOf("total = 20480.00M  used = 19709.44M  free = 770.56M  (encrypted)")).toBe(19.2);
  expect(macSwapOf(undefined)).toBeNull();
  expect(macMemoryOf("")).toEqual({ memory_free_percent: null, memory_pressure: null });
});

test("Linux: what is available, not what is untouched", () => {
  expect(linuxMemoryFreeOf("MemTotal:       16000000 kB\nMemFree:          200000 kB\nMemAvailable:    8000000 kB\n")).toBe(50);
  expect(linuxMemoryFreeOf("")).toBeNull();
  expect(linuxSwapOf("SwapTotal:       4194304 kB\nSwapFree:        1048576 kB\n")).toBe(3);
  expect(linuxSwapOf("")).toBeNull();
});

test("this computer answers", async () => {
  const load = await readComputerLoad();
  expect(load.memory_free_percent).toBeGreaterThanOrEqual(0);
  expect(load.memory_free_percent).toBeLessThanOrEqual(100);
});

test.skipIf(process.platform !== "darwin")("a Mac's memory level reads with a PATH that has no /usr/sbin (the Inbox's pressure sweep reads it so)", async () => {
  const path = process.env.PATH;
  process.env.PATH = "/usr/bin:/bin";
  try {
    expect(macMemoryOf(await macSysctl(["kern.memorystatus_level"])).memory_free_percent).toBeGreaterThan(0);
  } finally {
    process.env.PATH = path;
  }
});
