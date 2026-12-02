/**
 * `plannotator usage --show` (usage-command.ts). Guards: it prints yesterday's
 * report as a check would send it, says when usage totals are off, sends
 * nothing (no fetch is ever given), and anything but `--show` prints the usage.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countUsage, flushUsage, noteUsageGroup } from "@plannotator/shared/usage-report";
import { runUsageCommand } from "./usage-command";

const NOW = Date.parse("2026-11-30T15:00:00Z");
const SANDBOX = { PLANNOTATOR_TEST_SANDBOX: "1", PLANNOTATOR_TELEMETRY_URL: "http://127.0.0.1:9" } as NodeJS.ProcessEnv;

describe("plannotator usage --show", () => {
  test("prints yesterday's report; says when off; anything else prints the usage", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "usage-cmd-"));
    noteUsageGroup("review", { version: "0.29.0", env: SANDBOX, config: () => ({}), dataDir, now: NOW });
    countUsage("review.comment", 3, { version: "0.29.0", env: SANDBOX, config: () => ({}), dataDir, now: NOW });
    await flushUsage(dataDir);
    let text = "";
    const out = (t: string) => void (text += t);
    expect(await runUsageCommand(["--show"], { version: "0.29.0", env: SANDBOX, dataDir, now: NOW + 86_400_000, out })).toBe(0);
    // In this sandbox the setting is read from the test's data dir (on); the report is the one a check sends.
    const json = JSON.parse(text.replace(/^#.*\n/m, ""));
    expect(json.day).toBe("2026-11-30");
    expect(json.review.comment).toBe("2-5");
    text = "";
    await runUsageCommand(["--show"], { version: "0.29.0", env: { ...SANDBOX, DO_NOT_TRACK: "1" }, dataDir, now: NOW + 86_400_000, out });
    expect(text.split("\n")[0]).toBe("# Usage totals are off (DO_NOT_TRACK): this is not sent.");
    text = "";
    expect(await runUsageCommand([], { version: "0.29.0", out })).toBe(2);
    expect(text).toContain("plannotator usage --show");
  });
});
