/**
 * ZCode's Stop-hook cache: the only durable copy of the assistant's replies.
 *
 * ZCode writes each hook a temporary JSONL transcript and deletes it when the
 * hook exits, so `plannotator last` cannot read the session later the way the
 * Claude Code and Qwen readers do. The Stop hook receives the reply itself
 * (`last_assistant_message`, plus ZCode's `responseText`/`responsePreview`), so
 * it appends one record per completed turn under the Plannotator data dir and
 * `last` reads that. Records carry the session id and cwd, are deduplicated,
 * and are pruned to the newest 200 / 14 days on rotation.
 */

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { configuredInboxReminderForHost, loadConfig, type PlannotatorConfig } from "@plannotator/shared/config";
import { inboxReminderCustomText, inboxReminderRulesText, inboxReminderWithRules } from "@plannotator/shared/inbox/connection";
import { isInboxTurnedOn } from "@plannotator/shared/inbox/turned-on";
import type { RenderedMessage } from "./session-log";

const ZCODE_LAST_DIR = "zcode-last";
const MESSAGES_FILE = "messages.jsonl";
const MAX_FILE_BYTES = 256 * 1024;
const MAX_RECORDS = 200;
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

interface ZcodeStopRecord {
  sessionId: string;
  cwd: string;
  timestamp: string;
  text: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringField(record: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function stopText(event: Record<string, unknown>): string {
  return stringField(event, "last_assistant_message", "lastAssistantMessage", "responseText", "responsePreview");
}

function messagesPath(dataDir: string): string {
  return join(dataDir, ZCODE_LAST_DIR, MESSAGES_FILE);
}

function parseRecords(contents: string): ZcodeStopRecord[] {
  const records: ZcodeStopRecord[] = [];
  for (const line of contents.split("\n")) {
    if (!line.trim()) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    const record = asRecord(value);
    if (!record) continue;
    const text = typeof record.text === "string" ? record.text.trim() : "";
    const timestamp = typeof record.timestamp === "string" ? record.timestamp : "";
    const cwd = typeof record.cwd === "string" ? record.cwd : "";
    if (!text || !timestamp || !Number.isFinite(Date.parse(timestamp)) || !cwd) continue;
    records.push({
      sessionId: typeof record.sessionId === "string" ? record.sessionId : "",
      cwd,
      timestamp,
      text,
    });
  }
  return records;
}

function readRecords(file: string): ZcodeStopRecord[] {
  try {
    return parseRecords(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
}

function rotate(file: string, now: number): void {
  try {
    if (!existsSync(file) || statSync(file).size <= MAX_FILE_BYTES) return;
    const fresh = readRecords(file)
      .filter((record) => {
        const time = Date.parse(record.timestamp);
        return Number.isFinite(time) && now - time <= MAX_AGE_MS;
      })
      .slice(-MAX_RECORDS);
    // A reply can be long: cap the bytes too, keeping the newest that fit.
    const kept: ZcodeStopRecord[] = [];
    let bytes = 0;
    for (let index = fresh.length - 1; index >= 0; index -= 1) {
      const record = fresh[index]!;
      const size = Buffer.byteLength(JSON.stringify(record) + "\n");
      if (bytes + size > MAX_FILE_BYTES && kept.length > 0) break;
      kept.unshift(record);
      bytes += size;
    }
    const temporary = `${file}.tmp-${process.pid}`;
    writeFileSync(temporary, kept.map((record) => JSON.stringify(record)).join("\n") + (kept.length ? "\n" : ""));
    renameSync(temporary, file);
  } catch {
    // A failed rotation must not stop the turn; the next Stop tries again.
  }
}

/** Appends the Stop event's reply. Returns whether a record was added. */
export function recordZcodeStopMessage(
  input: unknown,
  options: { dataDir: string; now?: number; cwd?: string },
): boolean {
  const event = asRecord(input);
  if (!event) return false;
  const text = stopText(event);
  if (!text) return false;

  const sessionId = stringField(event, "session_id", "sessionId");
  const cwd = stringField(event, "cwd") || options.cwd || process.cwd();
  const now = options.now ?? Date.now();
  const file = messagesPath(options.dataDir);
  mkdirSync(join(options.dataDir, ZCODE_LAST_DIR), { recursive: true });
  rotate(file, now);

  const last = readRecords(file).at(-1);
  if (last && last.text === text && last.sessionId === sessionId) return false;

  appendFileSync(file, JSON.stringify({
    sessionId,
    cwd,
    timestamp: new Date(now).toISOString(),
    text,
  } satisfies ZcodeStopRecord) + "\n");
  return true;
}

function normalizePath(value: string): string {
  let resolved = resolve(value);
  // A symlinked checkout (/tmp on macOS, a linked project folder) must match
  // the other side's real path; a path that does not exist keeps its resolved
  // form (the payload cwd can be gone by the time the command runs).
  try {
    resolved = realpathSync(resolved);
  } catch {
    // keep the resolved path
  }
  const trimmed = resolved.length > 1 ? resolved.replace(/[\\/]+$/, "") : resolved;
  return process.platform === "win32" ? trimmed.toLowerCase() : trimmed;
}

function sameProject(left: string, right: string): boolean {
  const a = normalizePath(left);
  const b = normalizePath(right);
  return a === b || a.startsWith(b + sep) || b.startsWith(a + sep);
}

/** The replies the picker offers, newest first. */
export function readZcodeRecentMessages(options: {
  dataDir: string;
  cwd?: string;
  sessionId?: string;
  limit?: number;
}): RenderedMessage[] {
  const records = readRecords(messagesPath(options.dataDir));
  const sessionId = options.sessionId?.trim() ?? "";
  const cwd = options.cwd?.trim() ?? "";

  // A known session never borrows another session's reply: if its Stop hook
  // has not written yet, the command asks the user to run it again. Without a
  // session id (a shell that does not export it), the project is the scope.
  const scoped = sessionId
    ? records.filter((record) => record.sessionId === sessionId)
    : cwd
      ? records.filter((record) => sameProject(record.cwd, cwd))
      : records;

  const seen = new Set<string>();
  const limit = options.limit ?? 25;
  return scoped
    .map((record, index) => ({ record, index, time: Date.parse(record.timestamp) }))
    .sort((left, right) => (right.time - left.time) || (right.index - left.index))
    .filter(({ record }) => {
      if (seen.has(record.text)) return false;
      seen.add(record.text);
      return true;
    })
    .slice(0, limit)
    .map(({ record }) => ({
      messageId: `zcode:${createHash("sha1").update(record.text).digest("hex").slice(0, 12)}`,
      text: record.text,
      lineNumbers: [],
      timestamp: record.timestamp,
    }));
}

/** ZCode's MCP tools are bare names, so the shared reminder's `plannotator_inbox` wording does not apply. */
const ZCODE_INBOX_REMINDER =
  "Plannotator Inbox is on for this machine. Use its MCP tools (send_message, read_thread, resolve_message) to send the person a message or read their reply; plan approval still happens in the Plannotator review tab.";

/**
 * The SessionStart `compact` reminder. It is printed only while the Inbox is
 * turned on and the person's `inboxReminder` switch allows it; a custom
 * `prompts.inbox.reminder` (or `runtimes.zcode.reminder`) replaces the built-in
 * line, and `prompts.inbox.rules` ride it.
 */
export function zcodeSessionStartOutput(
  dataDir: string,
  config: PlannotatorConfig = loadConfig(),
): string | null {
  if (!isInboxTurnedOn(dataDir)) return null;
  if (configuredInboxReminderForHost(config, "zcode") === false) return null;
  const custom = inboxReminderCustomText(config, "zcode");
  const reminder = inboxReminderWithRules(custom ?? ZCODE_INBOX_REMINDER, inboxReminderRulesText(config, "zcode"));
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext: reminder,
    },
  });
}
