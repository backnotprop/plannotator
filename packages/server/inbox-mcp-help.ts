/**
 * `inbox_help`: the agent guide `plannotator inbox --help` prints, as an MCP tool result, for an agent that reaches
 * the Inbox over MCP alone and may have no shell to run the CLI. The text is not kept here: the CLI that starts the
 * Inbox hands it the function the CLI prints from (apps/hook/server/inbox-help-text.ts), so the two never differ.
 *
 * Served only when that function is given (`plannotator inbox` gives it), and never through the cloud agents' door
 * or a linked computer's send (`cloudAgent`): the guide names this computer's folders and commands. The
 * `plannotator_inbox` agent tool does not carry it (it is not in INBOX_TOOL_ACTIONS): its hosts have a shell, and
 * its description already ends with `plannotator inbox --help`.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { guarded, TEXT_COMPLETE_META, type ToolResult } from "./inbox-mcp-result";

export const INBOX_HELP_TOOL = "inbox_help";

/** The tool's description (words approved by the owner, 2026-11-29). */
export const INBOX_HELP_TOOL_DESCRIPTION =
  "The Plannotator Inbox guide for agents: the text `plannotator inbox --help` prints. Every tool and field, question syntax, threads, where replies go, and how to replace or withdraw your open questions. It is long: read it once, when this tool list or a result leaves you unsure.";

/** `topic`'s description (words approved by the owner, 2026-11-29). */
export const INBOX_HELP_TOPIC_DESCRIPTION = "One topic alone, as `plannotator inbox --help <topic>` prints it.";

export interface InboxHelpMcpContext {
  /** The guide as the CLI prints it, and its topics (`plannotator inbox --help <topic>`). Absent: no `inbox_help`. */
  help?: { text: (topic: string | null) => string | null; topics: readonly string[] };
}

/** `cloudAgent`: a cloud agent's or a linked computer's call, which gets no `inbox_help`. */
export function registerInboxHelpTool(server: McpServer, context: InboxHelpMcpContext & { cloudAgent?: unknown }): void {
  const help = context.help;
  if (!help || context.cloudAgent) return;
  const [first, ...rest] = help.topics;
  const topic = first === undefined ? z.string() : z.enum([first, ...rest]);
  server.registerTool(
    INBOX_HELP_TOOL,
    {
      title: "Read the Inbox guide",
      description: INBOX_HELP_TOOL_DESCRIPTION,
      inputSchema: z.object({ topic: topic.optional().describe(INBOX_HELP_TOPIC_DESCRIPTION) }).strict(),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input: { topic?: string }) =>
      guarded((): ToolResult => {
        const text = help.text(input.topic ?? null);
        if (text === null) throw new InboxError("validation_error", `topic: one of ${help.topics.join(", ")}.`, { field: "topic" });
        // The text alone: no structured copy of it, so a client that shows both does not get the guide twice.
        return { content: [{ type: "text", text }], _meta: { ...TEXT_COMPLETE_META } };
      }),
  );
}
