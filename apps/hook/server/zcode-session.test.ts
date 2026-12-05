import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_REMINDER_TEXT_NO_WAKE } from "@plannotator/shared/inbox/connection";
import {
  readZcodeRecentMessages,
  recordZcodeStopMessage,
  zcodeSessionStartOutput,
} from "./zcode-session";

const roots: string[] = [];

function scratch(): { dataDir: string; cwd: string } {
  const root = mkdtempSync(join(tmpdir(), "plannotator-zcode-last-"));
  roots.push(root);
  return { dataDir: join(root, "data"), cwd: join(root, "project") };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function stop(s: { cwd: string }, text: string, sessionId = "s1", now = Date.now()): boolean {
  return recordZcodeStopMessage({
    hook_event_name: "Stop",
    session_id: sessionId,
    last_assistant_message: text,
    cwd: s.cwd,
  }, { dataDir: s.dataDir, now });
}

describe("ZCode Stop cache", () => {
  test("keeps the replies newest first and skips a repeated one", () => {
    const s = scratch();
    expect(stop(s, "First reply.", "s1", Date.parse("2026-12-01T10:00:00Z"))).toBe(true);
    expect(stop(s, "Second reply.", "s1", Date.parse("2026-12-01T10:01:00Z"))).toBe(true);
    expect(stop(s, "Second reply.", "s1", Date.parse("2026-12-01T10:02:00Z"))).toBe(false);

    expect(readZcodeRecentMessages({ dataDir: s.dataDir, cwd: s.cwd })).toEqual([
      expect.objectContaining({ text: "Second reply." }),
      expect.objectContaining({ text: "First reply." }),
    ]);
  });

  test("ignores an empty or missing reply", () => {
    const s = scratch();
    expect(recordZcodeStopMessage({ last_assistant_message: "   " }, { dataDir: s.dataDir })).toBe(false);
    expect(recordZcodeStopMessage({}, { dataDir: s.dataDir })).toBe(false);
    expect(readZcodeRecentMessages({ dataDir: s.dataDir, cwd: s.cwd })).toEqual([]);
  });

  test("a known session never borrows another session's reply", () => {
    const s = scratch();
    stop(s, "Session A.", "a", Date.parse("2026-12-01T10:00:00Z"));
    stop(s, "Session B.", "b", Date.parse("2026-12-01T10:01:00Z"));

    expect(readZcodeRecentMessages({ dataDir: s.dataDir, cwd: s.cwd, sessionId: "a" })).toEqual([
      expect.objectContaining({ text: "Session A." }),
    ]);
    expect(readZcodeRecentMessages({ dataDir: s.dataDir, cwd: s.cwd, sessionId: "missing" })).toEqual([]);
    expect(readZcodeRecentMessages({ dataDir: s.dataDir, cwd: s.cwd })[0]).toEqual(
      expect.objectContaining({ text: "Session B." }),
    );
  });

  test("matches the project and its subfolders, never another project", () => {
    const s = scratch();
    stop(s, "Root reply.", "s1", Date.parse("2026-12-01T10:00:00Z"));
    recordZcodeStopMessage({
      session_id: "s1",
      last_assistant_message: "Subfolder reply.",
      cwd: join(s.cwd, "src"),
    }, { dataDir: s.dataDir, now: Date.parse("2026-12-01T10:01:00Z") });
    recordZcodeStopMessage({
      session_id: "s1",
      last_assistant_message: "Other project.",
      cwd: join(s.cwd, "..", "other"),
    }, { dataDir: s.dataDir, now: Date.parse("2026-12-01T10:02:00Z") });

    const texts = readZcodeRecentMessages({ dataDir: s.dataDir, cwd: join(s.cwd, "src", "app") }).map((m) => m.text);
    expect(texts).toEqual(["Subfolder reply.", "Root reply."]);
  });

  test("rotation keeps the newest records and drops the ones older than 14 days", () => {
    const s = scratch();
    const old = Date.parse("2026-01-01T00:00:00Z");
    const now = Date.parse("2026-12-01T00:00:00Z");
    const filler = "x".repeat(2048);
    for (let index = 0; index < 180; index += 1) {
      stop(s, `${index}:${filler}`, "s1", old + index);
    }
    stop(s, "Fresh reply.", "s1", now);

    const messages = readZcodeRecentMessages({ dataDir: s.dataDir, cwd: s.cwd, limit: 300 });
    expect(messages.map((message) => message.text)).toEqual(["Fresh reply."]);
  });

  test("rotation also bounds the file by bytes, so a long reply cannot grow it without limit", () => {
    const s = scratch();
    const now = Date.parse("2026-12-01T00:00:00Z");
    const huge = "y".repeat(40 * 1024);
    for (let index = 0; index < 10; index += 1) {
      stop(s, `${index}:${huge}`, "s1", now + index);
    }
    const file = join(s.dataDir, "zcode-last", "messages.jsonl");
    expect(statSync(file).size).toBeLessThanOrEqual(300 * 1024);
  });

  test("a record with an unparseable timestamp is skipped, never reordering the picker", () => {
    const s = scratch();
    mkdirSync(join(s.dataDir, "zcode-last"), { recursive: true });
    writeFileSync(join(s.dataDir, "zcode-last", "messages.jsonl"), [
      JSON.stringify({ sessionId: "s1", cwd: s.cwd, timestamp: "not-a-date", text: "Broken." }),
      JSON.stringify({ sessionId: "s1", cwd: s.cwd, timestamp: "2026-12-01T10:00:00.000Z", text: "Good." }),
    ].join("\n") + "\n");

    expect(readZcodeRecentMessages({ dataDir: s.dataDir, cwd: s.cwd })).toEqual([
      expect.objectContaining({ text: "Good." }),
    ]);
  });

  test("the SessionStart reminder is emitted while the Inbox is on", () => {
    // The off state (and the scratch-data-dir test exception) is the Inbox's
    // own gate, tested in turned-on.test.ts; here the reminder's shape matters.
    const s = scratch();
    mkdirSync(join(s.dataDir, "inbox"), { recursive: true });
    writeFileSync(join(s.dataDir, "inbox", "turned-on"), JSON.stringify({ on: true, by: "command" }) + "\n");
    const output = JSON.parse(zcodeSessionStartOutput(s.dataDir, {})!) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    expect(output.hookSpecificOutput.hookEventName).toBe("SessionStart");
    // ZCode has no wake: the shared no-wake line, not a ZCode-only sentence.
    expect(output.hookSpecificOutput.additionalContext).toBe(INBOX_REMINDER_TEXT_NO_WAKE);
  });

  test("the SessionStart reminder follows the inboxReminder switch and custom text", () => {
    const s = scratch();
    mkdirSync(join(s.dataDir, "inbox"), { recursive: true });
    writeFileSync(join(s.dataDir, "inbox", "turned-on"), JSON.stringify({ on: true, by: "command" }) + "\n");

    expect(zcodeSessionStartOutput(s.dataDir, { inboxReminder: false })).toBeNull();

    const custom = zcodeSessionStartOutput(s.dataDir, {
      prompts: { inbox: { reminder: "Custom reminder." } },
    })!;
    expect(JSON.parse(custom).hookSpecificOutput.additionalContext).toBe("Custom reminder.");

    const withRules = zcodeSessionStartOutput(s.dataDir, {
      prompts: { inbox: { rules: "Use one thread per work stream." } },
    })!;
    expect(JSON.parse(withRules).hookSpecificOutput.additionalContext).toContain("Use one thread per work stream.");
  });
});
