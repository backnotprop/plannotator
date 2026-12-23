/**
 * An agy CLI conversation the Inbox cannot wake yet is told how to link it on
 * every Inbox tool result, first, until it is linked (the owner, 2026-11-29:
 * "Tell the agent through MCP if that's possible that it has a step it could
 * do to be proactive"). An agy CLI conversation the Inbox sees open is reached
 * by itself (inbox-antigravity-open.ts) and is told nothing. Any other's agent
 * API is known only to the commands its agent runs, so the agent runs `plannotator inbox antigravity` once per
 * agy launch (apps/hook/server/inbox-antigravity-command.ts); until then a
 * person's reply is only saved.
 *
 * Who: a call whose `_meta` names an Antigravity CLI conversation as its own
 * (`antigravityConversationOfCall`, product `cli`), filed as that conversation
 * (or naming no session), not from an agy print run (`agy -p` ends after its
 * turn: nothing links it), that has not handed over (no hand-over file, not
 * found: `linkNeeded`, the rule the person's line reads). A hand-over that is
 * there but cannot be reached now is not told to run the command again. The
 * App and the IDE are reached by themselves and are never told. send_message
 * says it already, as its last sentence (`antigravityHandsOver`), so it is not
 * added there. An error is left as it is.
 */

import { antigravityConversationOfCall, antigravityPrintRun, INBOX_ANTIGRAVITY_HOST } from "@plannotator/core/inbox-types";

/**
 * The sentence for a result that is not about one thread (no `thread_id` in the call): the owner-approved
 * INBOX_REPLY_ANTIGRAVITY_HANDOVER_TEXT with its last sentence (the read_thread one) taken off. The owner approved
 * these words: change them only with the owner.
 */
export const INBOX_ANTIGRAVITY_HANDOVER_PROPOSED_TEXT =
  "Run `plannotator inbox antigravity` now with your shell tool. Run it yourself; don't ask the person. It exits at once, and then the person's reply starts a turn here. Run it again only when an Inbox result asks.";

type Result = { content: { type: string; text?: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> };

/**
 * Whether the conversation has not handed over (`InboxAntigravityWake.linkNeeded`, given the call's `_meta`): the
 * one rule the person's line reads too, so the agent is told exactly when the window says `link`. Absent: never.
 */
export type AntigravityLinkNeeded = (conversation: string, meta: unknown) => boolean;

/** Whether this call comes from an agy CLI conversation, as its own, that has not handed over. */
export function antigravityLinkDue(linkNeeded: AntigravityLinkNeeded | undefined, ctx: unknown, input: Record<string, unknown>): boolean {
  if (!linkNeeded) return false;
  const meta = (ctx as { mcpReq?: { _meta?: unknown } } | undefined)?.mcpReq?._meta;
  const call = antigravityConversationOfCall(meta);
  if (!call || call.product !== "cli" || antigravityPrintRun(meta)) return false;
  const session = typeof input?.agent_session === "string" ? input.agent_session.trim() : "";
  const host = typeof input?.agent_host === "string" ? input.agent_host.trim() : "";
  if ((session && session !== call.conversation) || (host && host !== INBOX_ANTIGRAVITY_HOST)) return false;
  return linkNeeded(call.conversation, meta);
}

/**
 * A tool's result with the link sentence first, for a call `antigravityLinkDue` names. `threadText`: the
 * owner-approved sentence, used when the call names a thread (`thread_id`); otherwise the proposed one. A result
 * with structured content carries it as `hint` too (as send_message does), for a client that hands the model that.
 */
export function withAntigravityLink<R extends Result>(
  linkNeeded: AntigravityLinkNeeded | undefined,
  tool: string,
  result: R,
  input: Record<string, unknown>,
  ctx: unknown,
  threadText: string,
): R {
  if (tool === "send_message" || result.isError || !antigravityLinkDue(linkNeeded, ctx, input)) return result;
  const sentence = typeof input?.thread_id === "string" && input.thread_id.trim() ? threadText : INBOX_ANTIGRAVITY_HANDOVER_PROPOSED_TEXT;
  const [first, ...rest] = result.content;
  const content =
    first?.type === "text" && typeof first.text === "string" ? [{ ...first, text: `${sentence}\n\n${first.text}` }, ...rest] : [{ type: "text", text: sentence }, ...result.content];
  const structured = result.structuredContent;
  const hint = typeof structured?.hint === "string" ? `${sentence}\n\n${structured.hint}` : sentence;
  return { ...result, content, ...(structured ? { structuredContent: { ...structured, hint } } : {}) };
}
