/**
 * The body of a curated Super Thread event in the person's Inbox: the event first, then what the reading agent added.
 *
 * The agent read outside text, so what it writes is escaped exactly as event text is (`escapeComposioMarkdown`, the
 * snippet lines' escaping): every markdown mark, `:` and `~` escaped. No live block (`:::question`, `:::run`…), link,
 * image or HTML can come from it, in a blockquote, a list or anywhere else.
 */
import type { InboxSuperIncomingEvent } from "@plannotator/core/inbox-types";
import { escapeComposioMarkdown } from "./inbox-super-composio";

const LINE_MAX = 2_000;

/** The agent's words, escaped as event text, line by line. */
const escapeLines = (text: string): string[] => text.split("\n").map((line) => (line.trim() ? escapeComposioMarkdown(line, LINE_MAX) : ""));

/** The agent's draft, escaped as event text and quoted line by line. */
export function quoteCuratedDraft(draft: string): string {
  return escapeLines(draft)
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
}

export function formatCuratedBody(
  event: InboxSuperIncomingEvent,
  count: number,
  ctx: { reason: string; summary?: string; draft?: string },
): string {
  const parts: string[] = [];
  if (event.body) parts.push(event.body);
  if (ctx.summary) parts.push(escapeLines(ctx.summary).join("\n"));
  if (ctx.draft) parts.push(`**Draft reply (not sent):**\n${quoteCuratedDraft(ctx.draft)}`);
  if (count > 1) parts.push(`_Collapsed ${count} occurrences._`);
  if (ctx.reason) parts.push(`_${escapeComposioMarkdown(ctx.reason, 240)}_`);
  return parts.join("\n\n") || escapeComposioMarkdown(event.title, 240);
}
