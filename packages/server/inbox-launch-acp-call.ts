/**
 * What an ACP agent's permission request is for, read so the card shows what runs (Vibe and Antigravity alike).
 *
 * - The request's own `toolCall` is laid over the `tool_call` updates the host saw for it (`acpRequestCall`). A field
 *   that decides the card, present in both with different values, is a conflict: the request is declined, never guessed.
 * - A command reads as one command line only when the input holds exactly one command field and nothing else that
 *   changes what runs (`acpSingleCommand`); otherwise the card shows the whole input.
 * - The card's folder is the tool call's own when its input names one (`acpCallFolder`), the launch folder otherwise.
 * - A tool the card does not draw in its own way is named by ACP's `kind` and the agent's title (`acpCardName`), never
 *   by a name the card treats specially.
 */

import { isAbsolute, resolve } from "node:path";
import { inboxPermissionDrawsAsBuiltIn } from "@plannotator/core/inbox-permission";

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** One tool call as the host knows it (inbox-launch-acp.ts's `AcpToolCall`). */
export interface AcpCall {
  toolCallId: string;
  title?: unknown;
  kind?: unknown;
  rawInput?: unknown;
  locations?: unknown;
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

/** JSON with every object's keys in order, so two values compare by what they hold. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isRecord(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

const given = (value: unknown) => value !== undefined && value !== null;

/** The fields that decide what the card shows. */
const DECIDING = ["kind", "title", "rawInput", "locations"] as const;

/**
 * The tool call a request is for: the request's own `toolCall` over the updates seen before it (`cached`), or
 * `conflict` when a deciding field (kind, title, input, locations, the agent's tool name) is in both and differs.
 */
export function acpRequestCall(cached: AcpCall | undefined, own: unknown): { call: AcpCall | undefined } | { conflict: string } {
  if (!isRecord(own)) return { call: cached };
  if (cached) {
    for (const field of DECIDING) if (given(cached[field]) && given(own[field]) && canonical(cached[field]) !== canonical(own[field])) return { conflict: field };
    const ownMeta = isRecord(own._meta) ? own._meta : {};
    if (given(cached._meta?.tool_name) && given(ownMeta.tool_name) && canonical(cached._meta!.tool_name) !== canonical(ownMeta.tool_name)) return { conflict: "_meta.tool_name" };
  }
  const id = typeof own.toolCallId === "string" ? own.toolCallId : cached?.toolCallId;
  if (!id) return { call: cached };
  const merged: AcpCall = { ...(cached ?? {}), toolCallId: id };
  for (const field of DECIDING) if (given(own[field])) merged[field] = own[field];
  if (isRecord(own._meta)) merged._meta = { ...(cached?._meta ?? {}), ...own._meta };
  return { call: merged };
}

/** The input keys that hold a command line. */
export const ACP_COMMAND_KEYS: readonly string[] = ["command", "commandLine", "CommandLine"];
/** The input keys that name the folder a command runs in. */
export const ACP_FOLDER_KEYS: readonly string[] = ["cwd", "Cwd", "workdir", "workingDirectory", "working_directory"];
/** Keys that never change what runs. */
const QUIET_KEYS: readonly string[] = ["timeout"];

/**
 * The folder the tool call names (relative to `cwd`, the launch folder), null when it names none, or undefined when it
 * cannot be read truthfully: a folder key that is not a plain string, or two that differ.
 */
export function acpCallFolder(input: Record<string, unknown>, cwd: string | null): string | null | undefined {
  const named = ACP_FOLDER_KEYS.filter((key) => Object.hasOwn(input, key)).map((key) => input[key]);
  if (named.length === 0) return null;
  if (named.some((value) => typeof value !== "string" || !value.trim() || /[\u0000-\u001F\u007F]/.test(value))) return undefined;
  const folders = new Set((named as string[]).map((value) => (isAbsolute(value) || !cwd ? value : resolve(cwd, value))));
  return folders.size === 1 ? [...folders][0]! : undefined;
}

/**
 * The command line, when the input is one command and nothing else that changes what runs: exactly one command key
 * (a string that is not blank), at most the folder (`acpCallFolder`, shown as the card's folder) and a timeout.
 * Null otherwise: the card shows the whole input.
 */
export function acpSingleCommand(input: Record<string, unknown>): string | null {
  const rest = Object.keys(input).filter((key) => !ACP_FOLDER_KEYS.includes(key) && !(QUIET_KEYS.includes(key) && typeof input[key] === "number"));
  if (rest.length !== 1 || !ACP_COMMAND_KEYS.includes(rest[0]!)) return null;
  const command = input[rest[0]!];
  return typeof command === "string" && command.trim() ? command : null;
}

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
