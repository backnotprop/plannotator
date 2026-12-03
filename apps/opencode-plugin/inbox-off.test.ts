import { afterEach, expect, test } from "bun:test";
import { INBOX_OFF_AGENT_TEXT } from "@plannotator/shared/inbox/connection";
import { clearInboxSessionsOff, isInboxSessionOff, setInboxSessionOff } from "@plannotator/shared/inbox/session-off";
import { readInboxStartOff } from "@plannotator/shared/inbox/session-start-off";
import { openCode1ReminderLine, openCodeInboxSilent, openCodeRootInboxOff } from "./inbox-off";
import serverPlugin from "./server";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const START_OFF = Symbol.for("plannotator.inbox.startOff");
const keptStartOff = (globalThis as Record<symbol, unknown>)[START_OFF];

afterEach(() => {
  clearInboxSessionsOff();
  if (keptStartOff === undefined) delete (globalThis as Record<symbol, unknown>)[START_OFF];
  else (globalThis as Record<symbol, unknown>)[START_OFF] = keptStartOff;
});

const parents: Record<string, string> = { ses_sub2: "ses_sub1", ses_sub1: "ses_root", ses_other_sub: "ses_other" };
const parentOf = async (id: string) => parents[id];

test("OpenCode 1: a subagent of a session turned off is off too, for its sends and its reminder; another session's subagent is not", async () => {
  setInboxSessionOff("ses_root", true);
  expect(await openCodeRootInboxOff("ses_sub2", parentOf)).toBe(true);
  expect(await openCodeRootInboxOff("ses_other_sub", parentOf)).toBe(false);
  expect(await openCode1ReminderLine("ses_sub2", parentOf, () => "the reminder")).toBe(INBOX_OFF_AGENT_TEXT);
  expect(await openCode1ReminderLine("ses_other_sub", parentOf, () => "the reminder")).toBe("the reminder");
});

test("PLANNOTATOR_INBOX=off: every session and its subagents start off with no Inbox line at all; on in one session lifts it for it and its subagents only", async () => {
  delete (globalThis as Record<symbol, unknown>)[START_OFF];
  readInboxStartOff({ PLANNOTATOR_INBOX: "off" });
  for (const id of ["ses_root", "ses_sub2", "ses_other_sub"]) {
    expect(await openCodeRootInboxOff(id, parentOf)).toBe(true);
    expect(await openCode1ReminderLine(id, parentOf, () => "the reminder")).toBeNull();
  }
  setInboxSessionOff("ses_root", true);
  expect(await openCode1ReminderLine("ses_root", parentOf, () => "the reminder")).toBeNull();
  expect(openCodeInboxSilent("ses_root")).toBe(true);

  setInboxSessionOff("ses_root", false);
  expect(await openCode1ReminderLine("ses_root", parentOf, () => "the reminder")).toBe("the reminder");
  expect(await openCodeRootInboxOff("ses_sub2", parentOf)).toBe(false);
  expect(isInboxSessionOff("ses_sub2")).toBe(false);
  expect(await openCodeRootInboxOff("ses_other_sub", parentOf)).toBe(true);

  setInboxSessionOff("ses_root", true);
  expect(await openCode1ReminderLine("ses_sub2", parentOf, () => "the reminder")).toBe(INBOX_OFF_AGENT_TEXT);
});

test("PLANNOTATOR_INBOX=off: on typed inside a subagent lifts it for that subagent and its own subagents, not for the root", async () => {
  delete (globalThis as Record<symbol, unknown>)[START_OFF];
  readInboxStartOff({ PLANNOTATOR_INBOX: "off" });
  setInboxSessionOff("ses_sub1", false);
  expect(await openCodeRootInboxOff("ses_sub1", parentOf)).toBe(false);
  expect(await openCodeRootInboxOff("ses_sub2", parentOf)).toBe(false);
  expect(isInboxSessionOff("ses_sub2")).toBe(false);
  expect(await openCodeRootInboxOff("ses_root", parentOf)).toBe(true);
  setInboxSessionOff("ses_root", true);
  expect(await openCode1ReminderLine("ses_sub2", parentOf, () => "the reminder")).toBeNull();
});

test("PLANNOTATOR_INBOX=off: OpenCode 2 reads it at setup even when no Inbox is found", async () => {
  delete (globalThis as Record<symbol, unknown>)[START_OFF];
  const keys = ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_INBOX", "PLANNOTATOR_INBOX_CONNECT"] as const;
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-oc2-start-off-"));
  try {
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    process.env.PLANNOTATOR_INBOX_CONNECT = "0";
    process.env.PLANNOTATOR_INBOX = "off";
    const context = {
      options: {},
      agent: { list: async () => ({ data: [] }), transform: async () => ({ dispose: async () => {} }) },
      session: { get: async () => ({}), hook: async () => ({ dispose: async () => {} }) },
      tool: { transform: async () => ({ dispose: async () => {} }) },
    };
    const cleanup = await serverPlugin.setup(context as never);
    expect(isInboxSessionOff("ses_root")).toBe(true);
    if (typeof cleanup === "function") await cleanup();
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    rmSync(dataDir, { recursive: true, force: true });
  }
});
