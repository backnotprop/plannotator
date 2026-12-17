import { INBOX_NOTE_AGENT_IDS, INBOX_PROMPT_HOSTS, type InboxNoteAgentId, type InboxPromptHost, type InboxPromptsSettings, type InboxRulesUnsent } from "@plannotator/core/inbox-types";
import type { InboxNoteRulesState } from "./inbox-agent-notes";
import type { PlannotatorConfig } from "@plannotator/shared/config";
import { INBOX_MCP_TIERS, inboxMcpSent, resolveInboxMcpReminder } from "./inbox-mcp-instructions";
import { rulesOfConfig, savedByKept, savedByOf } from "./inbox-rules-shared";
import { ruleChangesOf } from "./inbox-rules-changes";

type Wakes = Record<InboxPromptHost, boolean>;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function slots(config: PlannotatorConfig): { shared: string | null; runtimes: Record<InboxPromptHost, string | null> } {
  const inbox = record(record(config.prompts)?.inbox);
  return {
    shared: text(inbox?.rules),
    runtimes: Object.fromEntries(INBOX_PROMPT_HOSTS.map((host) => [host, text(record(record(inbox?.runtimes)?.[host])?.rules)])) as Record<InboxPromptHost, string | null>,
  };
}

/**
 * How the rules reach each agent (inbox.ts): whose note holds them now (noteRulesStates), whose
 * reminder is on, and who is connected through MCP. Without it (a caller that has neither) the model is the reminder's alone.
 */
export interface InboxRulesDelivery {
  notes: Partial<Record<InboxNoteAgentId, InboxNoteRulesState>>;
  on: Record<InboxPromptHost, boolean>;
  /** The note agents connected to the Inbox through MCP (inbox/agents.json): the MCP instructions carry them the shared rules. */
  mcp?: Partial<Record<InboxNoteAgentId, boolean>>;
}

export function inboxRulesModel(config: PlannotatorConfig, wakes: Wakes, delivery?: InboxRulesDelivery): NonNullable<InboxPromptsSettings["rules"]> {
  const { shared, runtimes } = slots(config);
  // Agents over MCP: the shared text only, in the server instructions' smaller room (inbox-mcp-instructions.ts).
  const mcpText = resolveInboxMcpReminder(config);
  const mcp = { reminder_dropped: mcpText?.custom != null ? INBOX_MCP_TIERS.filter((tier) => !inboxMcpSent(mcpText, tier).reminder) : [] };
  const saved_by = savedByKept(savedByOf(config.inboxRulesSavedBy), rulesOfConfig(config));
  const changes = ruleChangesOf(config.inboxRulesChanges);
  if (!delivery) return { shared, runtimes, saved_by, changes, mcp };
  // The note agents other than Claude Code, Pi and OpenCode (Codex, Gemini CLI, Qwen Code): connected through MCP, they
  // read the shared rules in the server instructions, or on their first tool result when they do not fit there
  // (inbox-rules-told.ts).
  const mcpCarries = mcpText?.rules != null;
  const unsent: InboxRulesUnsent[] = [];
  for (const agent of INBOX_NOTE_AGENT_IDS) {
    const state = delivery.notes[agent];
    if (state === undefined || state === "held") continue;
    const host = (INBOX_PROMPT_HOSTS as readonly string[]).includes(agent) ? (agent as InboxPromptHost) : null;
    // Claude Code, Pi and OpenCode get them by the reminder while it is on.
    if (host && delivery.on[host]) continue;
    if (!host && mcpCarries && delivery.mcp?.[agent]) continue;
    unsent.push({ agent, slot: host && runtimes[host] !== null ? host : "shared", why: state.why, fix: state.fix });
  }
  return { shared, runtimes, saved_by, changes, mcp, unsent };
}
