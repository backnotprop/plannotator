/**
 * What an ACP agent's permission request is for, read so the card shows what runs (Vibe and Antigravity alike).
 *
 * - The request's own `toolCall` is the newest word on the call: its fields are laid over the `tool_call` updates the
 *   host saw for it (`acpRequestCall`), and the card shows what the request says.
 * - A command reads as one command line only when the input holds one command field and nothing else that changes what
 *   runs (`acpOneCommand`); otherwise the card shows the whole input, never a part of it.
 * - That command's card is in the tool call's own folder when its input names one the card's "in" line shows whole; every
 *   other card is in the launch folder.
 * - A tool the card does not draw in its own way is named by ACP's `kind` and the agent's title (`acpCardName`), or for
 *   an Antigravity MCP call by agy's own `mcp_<server>_<tool>` name; never by a name the card treats specially.
 */

import { isAbsolute, resolve } from "node:path";
import { inboxPermissionDrawsAsBuiltIn, inboxPermissionFolderShownWhole } from "@plannotator/core/inbox-permission";

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** One tool call as the host knows it (inbox-launch-acp.ts's `AcpToolCall`). */
export interface AcpCall {
  toolCallId: string;
  title?: unknown;
  kind?: unknown;
  rawInput?: unknown;
  locations?: unknown;
  /** Not ACP's: Antigravity's own tool name (`mcp_<server>_<tool>` for an MCP tool, `call_mcp_tool`, `run_command`). */
  name?: unknown;
  _meta?: { tool_name?: unknown };
}

/**
 * Keep a `tool_call` or `tool_call_update` session update for the approval that may follow (at most `kept` calls,
 * the oldest dropped). A `tool_call` starts its call over, so an id the agent uses again is never merged with the
 * earlier call's input; a `tool_call_update` adds to the call it names. False for any other update.
 */
export function acpRememberCall(calls: Map<string, AcpCall>, update: Record<string, unknown>, kept: number): boolean {
  if ((update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") || typeof update.toolCallId !== "string") return false;
  const earlier = update.sessionUpdate === "tool_call" ? {} : (calls.get(update.toolCallId) ?? {});
  calls.delete(update.toolCallId);
  calls.set(update.toolCallId, { ...earlier, ...update } as AcpCall);
  if (calls.size > kept) calls.delete(calls.keys().next().value!);
  return true;
}

/**
 * The tool calls of a turn still open: a `tool_call` opens one (unless it says it is over already), a
 * `tool_call_update` whose status is `completed` or `failed` closes it.
 */
export function acpTrackOpen(open: Set<string>, update: Record<string, unknown>): void {
  if ((update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") || typeof update.toolCallId !== "string") return;
  if (update.status === "completed" || update.status === "failed") open.delete(update.toolCallId);
  else if (update.sessionUpdate === "tool_call") open.add(update.toolCallId);
}

/** JSON with every object's keys in order, so two values compare by what they hold. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isRecord(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

const given = (value: unknown) => value !== undefined && value !== null;

/** The fields of a tool call that say what it does (`name`: Antigravity's tool name, which names an MCP tool). */
const FIELDS = ["kind", "title", "rawInput", "locations", "name"] as const;

/**
 * The tool call a request is for: the request's own `toolCall` laid over the updates seen before it (`cached`), so the
 * card shows what the request says. `differs` names a field both carry with different values (for the log only).
 */
export function acpRequestCall(cached: AcpCall | undefined, own: unknown): { call: AcpCall | undefined; differs: string | null } {
  if (!isRecord(own)) return { call: cached, differs: null };
  const ownMeta = isRecord(own._meta) ? own._meta : {};
  const both = (a: unknown, b: unknown) => given(a) && given(b) && canonical(a) !== canonical(b);
  const differs = !cached ? null : (FIELDS.find((field) => both(cached[field], own[field])) ?? (both(cached._meta?.tool_name, ownMeta.tool_name) ? "_meta.tool_name" : null));
  const id = typeof own.toolCallId === "string" ? own.toolCallId : cached?.toolCallId;
  if (!id) return { call: cached, differs };
  const merged: AcpCall = { ...(cached ?? {}), toolCallId: id };
  for (const field of FIELDS) if (given(own[field])) merged[field] = own[field];
  if (isRecord(own._meta)) merged._meta = { ...(cached?._meta ?? {}), ...own._meta };
  return { call: merged, differs };
}

/** The input keys that hold a command line. */
export const ACP_COMMAND_KEYS: readonly string[] = ["command", "commandLine", "CommandLine"];
/** The input keys that name the folder a command runs in. */
export const ACP_FOLDER_KEYS: readonly string[] = ["cwd", "Cwd", "workdir", "workingDirectory", "working_directory"];

/** One command as the card's command line: what runs, what the agent says it is for (the card's "Purpose:"), and where. */
export interface AcpCommand {
  command: string;
  description: string | null;
  /** The tool call's own folder, or null when it names none (the launch folder). */
  folder: string | null;
}

/** The input keys whose text says what a command is for (the card's "Purpose:"), the first one set winning. */
const PURPOSE_KEYS: readonly string[] = ["description", "toolSummary"];

/**
 * Keys beside the command and folder that never change what runs: a numeric timeout, a text description, and
 * Antigravity's own (agy 1.5.26 sends `{ CommandLine, WaitMsBeforeAsync, toolSummary }` on every command): a numeric
 * `WaitMsBeforeAsync` (how long agy waits before it goes on), a text `toolSummary`, and a boolean `SafeToAutoRun`.
 */
const quiet = (key: string, value: unknown) =>
  ((key === "timeout" || key === "WaitMsBeforeAsync") && typeof value === "number") ||
  (PURPOSE_KEYS.includes(key) && typeof value === "string") ||
  (key === "SafeToAutoRun" && typeof value === "boolean");

/**
 * The command, when the input is one command and nothing else that changes what runs: exactly one command key (a
 * string that is not blank), a folder the card's "in" line shows whole, and the quiet keys above. A key whose value
 * is null or missing is unset and changes nothing. Null otherwise: the card shows the whole input, in the launch folder.
 * The purpose is the first of `description`, `toolSummary` that is not blank.
 */
export function acpOneCommand(input: Record<string, unknown>, cwd: string | null): AcpCommand | null {
  const set = Object.entries(input).filter(([, value]) => given(value));
  const commands = set.filter(([key]) => ACP_COMMAND_KEYS.includes(key)).map(([, value]) => value);
  if (commands.length !== 1 || set.some(([key, value]) => !ACP_COMMAND_KEYS.includes(key) && !ACP_FOLDER_KEYS.includes(key) && !quiet(key, value))) return null;
  const command = commands[0];
  if (typeof command !== "string" || !command.trim()) return null;
  const folder = callFolder(set.filter(([key]) => ACP_FOLDER_KEYS.includes(key)).map(([, value]) => value), cwd);
  if (folder === undefined) return null;
  const purpose = PURPOSE_KEYS.map((key) => input[key]).find((value): value is string => typeof value === "string" && value.trim() !== "");
  return { command, description: purpose ?? null, folder };
}

/**
 * The one folder these values name (relative to `cwd`, the launch folder), null for none, or undefined when the card's
 * "in" line could not show it as it is: not text, two that differ, or one the line would cut or change.
 */
function callFolder(values: unknown[], cwd: string | null): string | null | undefined {
  if (values.length === 0) return null;
  if (values.some((value) => typeof value !== "string")) return undefined;
  const folders = new Set((values as string[]).map((value) => (isAbsolute(value) || !cwd ? value : resolve(cwd, value))));
  const [folder] = folders;
  return folders.size === 1 && folder && inboxPermissionFolderShownWhole(folder) ? folder : undefined;
}

/** The Bash card's input for one command: the command, and its description when it has one. */
export const acpCommandInput = (one: AcpCommand): Record<string, unknown> => ({ command: one.command, ...(one.description !== null ? { description: one.description } : {}) });

/**
 * A tool call's input as the card's JSON: an object as it is; any other value the agent sent (text, a number, a list)
 * under `rawInput`, so it is shown too; nothing for none.
 */
export const acpShownInput = (raw: unknown): Record<string, unknown> => (isRecord(raw) ? raw : given(raw) ? { rawInput: raw } : {});

/** ACP's tool kinds (the protocol's `ToolKind`). */
const ACP_KINDS: ReadonlySet<string> = new Set(["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode", "other"]);

/**
 * The card's name for a tool it draws as its input (the way an unknown MCP tool is drawn): ACP's kind (`other` for a
 * kind ACP does not define), then the agent's label. Never a name the card draws in its own way.
 */
export function acpCardName(kind: unknown, label: unknown): string {
  const k = typeof kind === "string" && ACP_KINDS.has(kind) ? kind : "other";
  const name = typeof label === "string" && label.trim() ? `${k}: ${label}` : k;
  return inboxPermissionDrawsAsBuiltIn(name) ? `other: ${name}` : name;
}
