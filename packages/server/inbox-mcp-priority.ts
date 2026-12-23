/**
 * Thread priority, the agent's side: send_message's `priority` field and the line its result adds. The agent's
 * mark is the person's own (store.setPriority): it shows in the Priority group and stays until the agent or the
 * person takes it out.
 *
 * While the ranking is on (experimental `priority-ranking`), the field writes the agent's item instead
 * (store.rankPriority), never the person's own mark, and read_thread's `priority_list` reads the ranked list.
 */

import { z } from "zod";
import { INBOX_HOST_NAMES, INBOX_PRIORITY_URGENCIES, type InboxAuthor, type InboxLineBy, type InboxMessage, type InboxPriorityItemInput, type InboxRankedThread } from "@plannotator/core/inbox-types";
import { INBOX_PRIORITY_FIELD_DESCRIPTION } from "@plannotator/shared/inbox/connection";
import { checkPriorityItem, compareRanked, INBOX_PRIORITY_ITEM_DESCRIPTION } from "@plannotator/shared/inbox/priority";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { FarMachine } from "./inbox-machine-agent-find";
import type { InboxMcpContext } from "./inbox-mcp";
import { farPriority } from "./inbox-mcp-far-find";
import { shortTime } from "./inbox-mcp-read";
import { okComplete, type ToolResult } from "./inbox-mcp-result";

/** send_message's `priority` field (approval "inbox-thread-priority"). */
export const PRIORITY_FIELD = z.boolean().describe(INBOX_PRIORITY_FIELD_DESCRIPTION);

/** The same field while the ranking is on. */
export const PRIORITY_ITEM_FIELD = z
  .union([
    z.boolean(),
    z
      .object({ why: z.string().min(1), urgency: z.enum(INBOX_PRIORITY_URGENCIES), blocks: z.array(z.string()).optional(), blocked_by: z.array(z.string()).optional() })
      .strict(),
  ])
  .describe(INBOX_PRIORITY_ITEM_DESCRIPTION);

/** The result's line after `priority: true`. */
export const INBOX_PRIORITY_IN_TEXT = " In the person's Priority.";

/** The result's line after `priority: false`. */
export const INBOX_PRIORITY_OUT_TEXT = " Out of the person's Priority.";

/** The result's line after `priority: false` on a thread an agent ranked. */
export const INBOX_PRIORITY_RANKED_TEXT = " Still in the Priority list: an agent ranked it there.";

/**
 * Marks or unmarks the thread the message landed in, and the result's line. Null and no line when the send passed no
 * `priority`, or the store refused (a thread the list does not draw); the send itself already went through.
 */
export function applyAgentPriority(store: InboxStore, threadId: string, priority: boolean | undefined): { priority: boolean | null; line: string } {
  if (priority === undefined) return { priority: null, line: "" };
  try {
    store.setPriority(threadId, priority, null);
  } catch {
    return { priority: null, line: "" };
  }
  if (priority) return { priority, line: INBOX_PRIORITY_IN_TEXT };
  return store.ranked(threadId) ? { priority: null, line: INBOX_PRIORITY_RANKED_TEXT } : { priority, line: INBOX_PRIORITY_OUT_TEXT };
}

/** What taking an item back did: a pin, the person's or one an agent made before the ranking, keeps the thread there. */
export const unrankedLine = ({ had, pinned }: { had: boolean; pinned: boolean }): string =>
  `${had ? "Your item is out of the Priority list." : "You had no item in the Priority list."}${pinned ? " The thread is still pinned there; only the person can take that out." : ""}`;

/** The ranking's side of a send: the item written or taken back, and the result's line. The message itself already went through. */
export function applyPriorityItem(store: InboxStore, message: InboxMessage, priority: boolean | InboxPriorityItemInput): { priority: boolean | null; line: string } {
  const threadId = message.thread_id;
  const { host, session, name, machine_name } = message.author as Extract<InboxAuthor, { kind: "agent" }>;
  const by: InboxLineBy = { ...(host ? { host } : {}), ...(session ? { session } : {}), ...(name ? { name } : {}), ...(machine_name ? { computer: machine_name } : {}) };
  try {
    if (priority === false) {
      return { priority: false, line: ` ${unrankedLine(store.unrankPriority(threadId, by))}` };
    }
    store.rankPriority(threadId, priority === true ? {} : checkPriorityItem(priority), by, message.id);
    const place = store.priorityRanking().findIndex((row) => row.thread_id === threadId) + 1;
    return { priority: true, line: place > 0 ? ` In the Priority list, place ${place} on this computer.` : " In the Priority list." };
  } catch (error) {
    return { priority: null, line: ` ${priority === false ? "Still" : "Not"} in the Priority list: ${error instanceof InboxError ? error.message : "it could not be written."}` };
  }
}

type Row = InboxRankedThread & { yours?: true; machine?: FarMachine };

function rowText(row: Row, place: number): string {
  const who = row.by ? (row.by.name ?? (row.by.host ? INBOX_HOST_NAMES[row.by.host] : undefined) ?? "an agent") : null;
  const parts = [`${place}. ${row.thread_id} ${JSON.stringify(row.name)}`, row.machine ? `on ${row.machine.name}` : "", `in ${row.project}`, row.pinned ? (row.by_person ? "the person put it here" : "pinned") : "", row.urgency ?? "", `since ${shortTime(row.since)}`, who ? `by ${who}${row.yours ? " (you)" : ""}` : ""];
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
  return okComplete([head, ...rows.map((row, i) => rowText(row, i + 1)), ...(far?.lines ?? [])].join("\n"), { priority: rows, ...(far?.lines.length ? { not_listed: far.lines } : {}), ...(far?.notRead.length ? { not_read: far.notRead } : {}) });
}
