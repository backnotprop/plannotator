/**
 * A launched Antigravity session's tool approvals on its thread's permission card: Vibe's transport
 * (inbox-launch-vibe-permission.ts, `createVibePermissions`) with Antigravity's terms.
 *
 * UNKNOWN (d), not checked on a real install: Antigravity's ACP page says only that a request has "Allow and Deny
 * options". So a request is read by ACP's own fields (the tool call's `kind`, `title`, `rawInput`, `locations`), never
 * by an Antigravity tool name. Allow once picks only an option of ACP's `allow_once` kind: a request with none is
 * declined at once, with the thread's note. Deny picks a reject kind, else an option named Deny or Reject. An option of
 * a kind or name not known here is never picked. No "for this session" choice: none is documented.
 */

import type { InboxPermissionChoice, InboxPermissionEvent, InboxPermissionOptions } from "@plannotator/core/inbox-permission";
import { INBOX_ANTIGRAVITY_HOST, INBOX_ANTIGRAVITY_NAME } from "@plannotator/core/inbox-types";
import { acpCallFolder, acpCardName, acpSingleCommand } from "./inbox-launch-acp-call";
import type { AcpPermissionAgent, VibePermissionOption, VibeToolCall } from "./inbox-launch-vibe-permission";

/** The thread note for a request the card cannot show, declined at once (Vibe's words, the agent's name changed). */
export const ANTIGRAVITY_DECLINED_NOTE = "Antigravity asked for an approval the Inbox can't show yet; declined.";

/** Allow once and Deny (no rule is suggested, so no session choice); no mode switch, no Terminal. */
export const ANTIGRAVITY_PERMISSION_TERMS: InboxPermissionOptions = { modes: false, full: false, fullPermissions: false, allowHere: true, terminal: false, note: null, handoff: null };

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const str = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);

/** The first path a tool call names: its input's, else its first location's. */
function pathOf(call: VibeToolCall & { locations?: unknown }, input: Record<string, unknown>): string | null {
  const named = str(input.path) ?? str(input.filePath) ?? str(input.file_path) ?? str(input.absolutePath);
  if (named) return named;
  const first = Array.isArray(call.locations) ? call.locations[0] : null;
  return isRecord(first) ? str(first.path) : null;
}

/**
 * A request as the card's event, by ACP's tool `kind`; null (declined, with the thread's note) when its tool call is
 * unknown, its input is not an object, its folder cannot be read, or it offers no `allow_once` option, the only one
 * Allow once may pick. An `execute` call is a command line only when its input is one command (`acpSingleCommand`),
 * else the whole input; it is declined with no input at all. Any other kind but a `read` of one path is drawn as its
 * input, named by kind and title (`acpCardName`). The card's folder is the call's own when it names one.
 */
export function antigravityPermissionEvent(session: string, cwd: string | null, call: (VibeToolCall & { locations?: unknown }) | undefined, options: readonly VibePermissionOption[]): InboxPermissionEvent | null {
  if (!call || !options.some((o) => o.kind === "allow_once")) return null;
  if (call.rawInput !== undefined && call.rawInput !== null && !isRecord(call.rawInput)) return null;
  const input = isRecord(call.rawInput) ? call.rawInput : {};
  const folder = acpCallFolder(input, cwd);
  if (folder === undefined) return null;
  const kind = str(call.kind);
  const base = { session_id: session, cwd: folder ?? cwd, permission_mode: null, permission_suggestions: [] };
  if (kind === "execute") {
    if (Object.keys(input).length === 0) return null;
    const command = acpSingleCommand(input);
    return command !== null ? { ...base, tool_name: "Bash", tool_input: { command } } : { ...base, tool_name: acpCardName(kind, call.title), tool_input: input };
  }
  const path = pathOf(call, input);
  if (kind === "read" && path) return { ...base, tool_name: "Read", tool_input: { file_path: path } };
  if (!kind && !str(call.title)) return null;
  return { ...base, tool_name: acpCardName(kind, call.title), tool_input: path && Object.keys(input).length === 0 ? { file_path: path } : input };
}

/** Allow: only the `allow_once` kind, never by name (an "Allow always" with no kind must not pass for once). Deny: a reject kind, else by name. */
const pickBy = (options: readonly VibePermissionOption[], kind: "allow" | "reject"): VibePermissionOption | undefined =>
  kind === "allow"
    ? options.find((o) => o.kind === "allow_once")
    : (options.find((o) => o.kind === "reject_once") ??
      options.find((o) => typeof o.kind === "string" && o.kind.startsWith("reject_")) ??
      options.find((o) => !o.kind && /^(deny|reject)\b/i.test(String((o as { name?: unknown }).name ?? o.optionId))));

/** The request's result for the person's choice: Antigravity's own option, or cancelled when it offered none that fits. */
export function antigravityDecision(choice: InboxPermissionChoice, options: readonly VibePermissionOption[]): { outcome: { outcome: "selected"; optionId: string } | { outcome: "cancelled" } } {
  const option = choice === "deny" ? pickBy(options, "reject") : pickBy(options, "allow");
  return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : { outcome: { outcome: "cancelled" } };
}

export const ANTIGRAVITY_PERMISSION_AGENT: AcpPermissionAgent = {
  host: INBOX_ANTIGRAVITY_HOST,
  name: INBOX_ANTIGRAVITY_NAME,
  event: antigravityPermissionEvent,
  decision: antigravityDecision,
  declinedNote: ANTIGRAVITY_DECLINED_NOTE,
  keyPrefix: "antigravity",
  terms: ANTIGRAVITY_PERMISSION_TERMS,
};
