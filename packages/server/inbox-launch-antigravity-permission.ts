/**
 * A launched Antigravity session's tool approvals on its thread's permission card: Vibe's transport
 * (inbox-launch-vibe-permission.ts, `createVibePermissions`) with Antigravity's terms.
 *
 * UNKNOWN (d), not checked on a real install: Antigravity's ACP page says only that a request has "Allow and Deny
 * options". So a request is read by ACP's own fields (the tool call's `kind`, `title`, `rawInput`, `locations`), plus
 * agy's own `mcp_<server>_<tool>` name for an MCP call, which names that card. Allow once picks only an option of ACP's `allow_once` kind: a request with none is
 * declined at once, with the thread's note. Deny picks a reject kind, else an option named Deny or Reject. An option of
 * a kind or name not known here is never picked. No "for this session" choice: none is documented.
 */

import type { InboxPermissionChoice, InboxPermissionEvent, InboxPermissionOptions } from "@plannotator/core/inbox-permission";
import { INBOX_ANTIGRAVITY_HOST, INBOX_ANTIGRAVITY_NAME } from "@plannotator/core/inbox-types";
import { acpCardName, acpCommandInput, acpOneCommand, acpShownInput } from "./inbox-launch-acp-call";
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
 * unknown (no kind and no title) or it offers no `allow_once` option, the only one Allow once may pick. An `execute`
 * call is a command line when its input is one command (`acpOneCommand`, in the call's own folder when it names one).
 * Every other call but a `read` of one path is drawn as its whole input, whatever it is (`acpShownInput`, agy's
 * `toolSummary` included), named by kind and title (`acpCardName`), or by kind and agy's tool name for an MCP tool
 * (`name: "mcp_<server>_<tool>"`, agy 1.5.25's shape), in the launch folder.
 */
export function antigravityPermissionEvent(session: string, cwd: string | null, call: (VibeToolCall & { locations?: unknown }) | undefined, options: readonly VibePermissionOption[]): InboxPermissionEvent | null {
  if (!call || !options.some((o) => o.kind === "allow_once")) return null;
  const input = isRecord(call.rawInput) ? call.rawInput : {};
  const kind = str(call.kind);
  const base = { session_id: session, cwd, permission_mode: null, permission_suggestions: [] };
  const one = kind === "execute" ? acpOneCommand(input, cwd) : null;
  if (one) return { ...base, cwd: one.folder ?? cwd, tool_name: "Bash", tool_input: acpCommandInput(one) };
  const path = pathOf(call, input);
  if (kind === "read" && path) return { ...base, tool_name: "Read", tool_input: { file_path: path } };
  // An MCP tool is named by agy's own tool name (`mcp_<server>_<tool>`), which says what runs; else by the title.
  const mcpName = typeof call.name === "string" && call.name.startsWith("mcp_") ? call.name : null;
  if (!kind && !str(call.title) && !mcpName) return null;
  const shown = acpShownInput(call.rawInput);
  return { ...base, tool_name: acpCardName(kind, mcpName ?? call.title), tool_input: path && Object.keys(shown).length === 0 ? { file_path: path } : shown };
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
  inboxTools: "antigravity",
};
