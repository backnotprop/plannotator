/**
 * The Priority ranking, the agent's side: send_message's `priority` field writes the agent's item (store.rankPriority)
 * and the line its result adds; read_thread's `priority_list` reads the ranked list.
 */

import { z } from "zod";
import { INBOX_HOST_NAMES, INBOX_PRIORITY_URGENCIES, type InboxAuthor, type InboxLineBy, type InboxMessage, type InboxPriorityItemInput, type InboxRankedThread } from "@plannotator/core/inbox-types";
import { inboxQuestionWaitsForList } from "@plannotator/core/inbox-questions";
import { compareRanked } from "@plannotator/core/inbox-priority";
import { checkPriorityItem, INBOX_PRIORITY_ITEM_DESCRIPTION } from "@plannotator/shared/inbox/priority";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { FarMachine } from "./inbox-machine-agent-find";
import type { InboxMcpContext } from "./inbox-mcp";
import { farPriority } from "./inbox-mcp-far-find";
import { shortTime } from "./inbox-mcp-read";
import { okComplete, type ToolResult } from "./inbox-mcp-result";

/** send_message's `priority` field. */
export const PRIORITY_ITEM_FIELD = z
  .union([
    z.boolean(),
    z
      .object({ why: z.string().min(1), urgency: z.enum(INBOX_PRIORITY_URGENCIES), blocks: z.array(z.string()).optional(), blocked_by: z.array(z.string()).optional() })
      .strict(),
  ])
  .describe(INBOX_PRIORITY_ITEM_DESCRIPTION);

/** What taking an item back did. */
export const unrankedLine = ({ had, added }: { had: boolean; added?: true }): string =>
  `${had ? "Your item is out of the Priority list." : "You had no item in the Priority list."}${added ? " The person added this thread, so it stays in." : ""}`;

/** A send's `priority`: the item written or taken back, and the result's line. The message itself already went through. */
export function applyPriorityItem(store: InboxStore, message: InboxMessage, priority: boolean | InboxPriorityItemInput): { priority: boolean | null; line: string; added?: true } {
  const threadId = message.thread_id;
  const { host, session, name, machine_name } = message.author as Extract<InboxAuthor, { kind: "agent" }>;
  const by: InboxLineBy = { ...(host ? { host } : {}), ...(session ? { session } : {}), ...(name ? { name } : {}), ...(machine_name ? { computer: machine_name } : {}) };
  try {
    if (priority === false) {
      const out = store.unrankPriority(threadId, by);
      return { priority: false, line: ` ${unrankedLine(out)}`, ...(out.added ? { added: true as const } : {}) };
    }
    store.rankPriority(threadId, priority === true ? {} : checkPriorityItem(priority), by, message.id);
    const place = store.priorityRanking().findIndex((row) => row.thread_id === threadId) + 1;
    return { priority: true, line: place > 0 ? ` In the Priority list, place ${place} on this computer.` : " In the Priority list." };
  } catch (error) {
    return { priority: null, line: ` ${priority === false ? "Still" : "Not"} in the Priority list: ${error instanceof InboxError ? error.message : "it could not be written."}` };
  }
}

/** Whether a message's question or action item holds up work in a thread nobody ranked. */
export function holdsUpUnranked(store: InboxStore, message: InboxMessage): boolean {
  return !store.ranked(message.thread_id) && store.questionsOf(message.id).some((q) => inboxQuestionWaitsForList(q) && (q.stopped !== null || q.holds_up.length > 0));
}

type Row = InboxRankedThread & { yours?: true; machine?: FarMachine };

function rowText(row: Row, place: number): string {
  const who = row.by ? (row.by.name ?? (row.by.host ? INBOX_HOST_NAMES[row.by.host] : undefined) ?? "an agent") : null;
  const parts = [`${place}. ${row.thread_id} ${JSON.stringify(row.name)}`, row.machine ? `on ${row.machine.name}` : "", `in ${row.project}`, row.urgency ?? "", `since ${shortTime(row.since)}`, who ? `by ${who}${row.yours ? " (you)" : ""}` : "", row.added ? "added by the person" : ""];
  const lines = [parts.filter(Boolean).join(" · ")];
  if (row.why) lines.push(`   Why: ${row.why}`);
  if (row.blocks.length > 0) lines.push(`   Blocks: ${row.blocks.join("; ")}`);
  if (row.blocked_by.length > 0) lines.push(`   Blocked by: ${row.blocked_by.join("; ")}`);
  return lines.join("\n");
}

/** read_thread's `priority_list`: this computer's ranking and every linked one's, in one order. */
export async function readPriorityList(context: InboxMcpContext, session: string | null): Promise<ToolResult> {
  const far = await farPriority(context);
  const rows: Row[] = [...context.store.priorityRanking(), ...(far?.rows ?? [])].sort(compareRanked).map((row) => (session && row.by?.session === session ? { ...row, yours: true as const } : row));
  const head = rows.length > 0 ? `${rows.length} in Priority, most pressing first.` : "Nothing is in Priority.";
  return okComplete([head, ...rows.map((row, i) => rowText(row, i + 1)), ...(far?.lines ?? [])].join("\n"), { priority: rows.map(({ added, ...row }) => (added ? { ...row, added_by_person: added } : row)), ...(far?.lines.length ? { not_listed: far.lines } : {}), ...(far?.notRead.length ? { not_read: far.notRead } : {}) });
}
