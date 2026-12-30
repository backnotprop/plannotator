/**
 * The hooks Plannotator adds to Antigravity so a conversation the Inbox did not start shows its steps
 * (inbox-antigravity-steps.ts): one `plannotator-inbox` key in `~/.gemini/config/hooks.json`, the global hooks file the
 * agy CLI reads (and, by Antigravity's page, the App and the IDE: not seen running there). Added with the Antigravity
 * connection (inbox-agents.ts), removed when it is turned off and by `plannotator uninstall`.
 *
 * Every tool call runs two of them, so each must cost next to nothing while no window shows the conversation: off
 * Windows the command is a `/bin/sh` line that looks for the Inbox's file for the conversation and starts Plannotator
 * only when it is there (or when Antigravity names no conversation in the environment); on Windows Plannotator looks.
 * The key is ours only while every command in it runs `inbox antigravity-hook`; any other is the person's and is left.
 */
import { join } from "node:path";
import { INBOX_ANTIGRAVITY_HOOK_EVENTS, INBOX_ANTIGRAVITY_STEPS_FOLDER, type InboxAntigravityHookEvent } from "@plannotator/core/inbox-types";
import { inboxDir } from "@plannotator/shared/inbox/schema";
import { readAgentFile, withBom, writeAgentFileAtomic } from "./agent-files";
import { removeJsonMember, setJsonMember } from "./json-edit";

/** The MCP entry's name (inbox-agents.ts), here a hook's. */
const NAME = "plannotator-inbox";
const HOOK_ARG = "antigravity-hook";
const TIMEOUT_S = 5;

export function antigravityHooksPath(homeDir: string): string {
  return join(homeDir, ".gemini", "config", "hooks.json");
}

const sh = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`;
const cmd = (word: string): string => (/[\s"&|<>^()]/.test(word) ? `"${word}"` : word);

/** The command one event runs. It names this Inbox's data folder: agy's own environment may name another, or none. */
export function antigravityHookCommand(event: InboxAntigravityHookEvent, self: readonly string[], dataDir: string, platform: NodeJS.Platform): string {
  const argv = [...self, "inbox", HOOK_ARG, event, dataDir];
  if (platform === "win32") return argv.map(cmd).join(" ");
  const dir = join(inboxDir(dataDir), ...INBOX_ANTIGRAVITY_STEPS_FOLDER);
  const reply = INBOX_ANTIGRAVITY_HOOK_EVENTS[event];
  const script = [
    `c="$ANTIGRAVITY_CONVERSATION_ID"`,
    `if [ -z "$c" ] || [ -f ${sh(dir)}/"$c" ]; then exec ${argv.map(sh).join(" ")}; fi`,
    `cat >/dev/null`,
    ...(reply ? [`printf '%s\\n' ${sh(reply)}`] : []),
  ].join("; ");
  return `/bin/sh -c ${sh(script)}`;
}

/** The whole `plannotator-inbox` value. */
export function antigravityHooksEntry(self: readonly string[], dataDir: string, platform: NodeJS.Platform): Record<string, unknown> {
  const hook = (event: InboxAntigravityHookEvent) => ({ type: "command", command: antigravityHookCommand(event, self, dataDir, platform), timeout: TIMEOUT_S });
  return {
    PreInvocation: [hook("PreInvocation")],
    PreToolUse: [{ matcher: "*", hooks: [hook("PreToolUse")] }],
    PostToolUse: [{ matcher: "*", hooks: [hook("PostToolUse")] }],
    Stop: [hook("Stop")],
  };
}

function commandsOf(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(commandsOf);
  const record = value as Record<string, unknown>;
  return [...(typeof record.command === "string" ? [record.command] : []), ...Object.entries(record).filter(([key]) => key !== "command").flatMap(([, inner]) => commandsOf(inner))];
}

/** Whether the key holds Plannotator's hooks alone. */
export function ownsAntigravityHooks(value: unknown): boolean {
  const commands = commandsOf(value);
  return commands.length > 0 && commands.every((command) => /\binbox\b.*\bantigravity-hook\b/.test(command));
}

/**
 * Put Plannotator's hooks in (`on`) or take them out. An entry of ours with another command (another binary, another
 * data folder) is replaced; anything else under the key is the person's. Null, or why the file was left as it was.
 */
export function setAntigravityHooks(on: boolean, input: { homeDir: string; self: readonly string[]; dataDir: string; platform: NodeJS.Platform }): string | null {
  const path = antigravityHooksPath(input.homeDir);
  const read = readAgentFile(path);
  if (read.kind === "refused") return `${path} can't be edited (${read.reason})`;
  if (read.kind === "missing" && !on) return null;
  const text = read.kind === "file" ? read.text : "";
  if (text.trim()) {
    let current: unknown;
    try {
      current = (JSON.parse(text) as Record<string, unknown> | null)?.[NAME];
    } catch {
      return `${path} is not plain JSON, so Plannotator left it as it was`;
    }
    if (current !== undefined && !ownsAntigravityHooks(current)) return `${path} has its own ${NAME} hooks`;
  }
  const edit = on ? setJsonMember(text, [], NAME, antigravityHooksEntry(input.self, input.dataDir, input.platform)) : removeJsonMember(text, [], NAME);
  if (!edit.ok) return `${path} can't be edited without reshaping it (${edit.reason}), so Plannotator left it as it was`;
  if (!edit.changed) return null;
  try {
    writeAgentFileAtomic(read.kind === "file" ? read.target : path, withBom(edit.text, read.kind === "file" && read.bom), read.kind === "file" ? read.mode : 0o600);
  } catch (error) {
    return `${path} can't be written (${error instanceof Error ? error.message : String(error)})`;
  }
  return null;
}

/** Whether Plannotator's hooks are in the file now (uninstall's plan). */
export function antigravityHooksPresent(homeDir: string): boolean {
  const read = readAgentFile(antigravityHooksPath(homeDir));
  if (read.kind !== "file") return false;
  try {
    return ownsAntigravityHooks((JSON.parse(read.text) as Record<string, unknown> | null)?.[NAME]);
  } catch {
    return false;
  }
}
