/**
 * Rename for agents: the `rename_thread` tool (the `plannotator_inbox` action of
 * that name, and `plannotator inbox call rename_thread`). Lets an agent rename an
 * existing thread or update its one-line subject through `InboxStore.renameThreadByAgent`,
 * keeping previous thread names routable so in-flight agents using an old name still
 * join the same thread.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { MachineRenameAnswer, MachineResolveAnswer } from "./inbox-machines";
import { guarded, okComplete } from "./inbox-mcp-result";

export const INBOX_RENAME_DESCRIPTION = "Rename an existing thread or update its one-line subject. A thread that routes by name keeps answering to its previous names.";

export interface InboxRenameMcpContext {
  store: InboxStore;
  /** A thread only a linked machine holds, through the forward and the outbox (as `snoozeOnMachine`). Null: no linked machine lists it. Absent: no machines here. */
  renameOnMachine?: (threadId: string, input: { name?: string; subject?: string; agent: { session: string | null; host: string | null } }) => Promise<MachineRenameAnswer | null>;
  /** `resolve_message` of a thread only a linked machine holds, as `renameOnMachine`. A message id there is taken too. */
  /** A session runs now, here or on a linked computer: its checklist's open steps hold another agent's Done back (inbox-agent-done.ts). */
  agentLive?: (session: string) => boolean;
  resolveOnMachine?: (id: string, resolved: boolean, agent: { session: string | null; host: string | null }) => Promise<MachineResolveAnswer | null>;
}

function summaryLine(result: { thread_id: string; thread_name: string | null; subject: string | null; changed: boolean }, where = ""): string {
  const parts: string[] = [];
  if (result.thread_name) parts.push(`name "${result.thread_name}"`);
  if (result.subject) parts.push(`subject "${result.subject}"`);
  const desc = parts.length > 0 ? `: ${parts.join(", ")}` : "";
  return result.changed ? `Thread ${result.thread_id}${where} updated${desc}.` : `Thread ${result.thread_id}${where} unchanged${desc}.`;
}

export function registerInboxRenameTool(server: McpServer, context: InboxRenameMcpContext): void {
  server.registerTool(
    "rename_thread",
    {
      title: "Rename a thread",
      description: INBOX_RENAME_DESCRIPTION,
      inputSchema: z
        .object({
          thread_id: z.string().describe("Thread or message id."),
          name: z.string().optional().describe("New thread name (1-120 characters, one line)."),
          subject: z.string().optional().describe("New one-line subject / scope summary for the thread."),
          agent_session: z.string().optional().describe("Session id (filled by the connection)."),
          agent_host: z.string().optional().describe("Agent host (filled by the connection)."),
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) =>
      guarded(async () => {
        if (!input.thread_id.trim()) throw new InboxError("validation_error", "thread_id: required.", { field: "thread_id" });
        // A thread only a linked machine holds: renamed there, as that agent's rename (`snooze_thread` goes the same way).
        if (!context.store.message(input.thread_id) && context.renameOnMachine) {
          if (input.name === undefined && input.subject === undefined) throw new InboxError("validation_error", "Provide name, subject, or both.");
          const agent = { session: input.agent_session ?? null, host: input.agent_host ?? null };
          const far = await context.renameOnMachine(input.thread_id, { ...(input.name !== undefined ? { name: input.name } : {}), ...(input.subject !== undefined ? { subject: input.subject } : {}), agent });
          if (!far) throw new InboxError("thread_not_found", `No thread ${input.thread_id}.`);
          // The sentences ride the structured result too: an MCP client may show the agent only that.
          if (far.held) return okComplete(far.held, { thread_id: input.thread_id, machine: far.machine, held: far.held });
          const there = { thread_id: input.thread_id, thread_name: far.thread_name, subject: far.subject, changed: far.changed };
          return okComplete(summaryLine(there, ` on ${far.name}`), { thread_id: input.thread_id, machine: far.machine, thread_name: far.thread_name, subject: far.subject });
        }
        const result = context.store.renameThreadByAgent(input.thread_id, {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.subject !== undefined ? { subject: input.subject } : {}),
          actor: { host: input.agent_host ?? null, session: input.agent_session ?? null },
        });
        return okComplete(summaryLine(result), {
          thread_id: result.thread_id,
          thread_name: result.thread_name,
          subject: result.subject,
        });
      }),
  );
}
