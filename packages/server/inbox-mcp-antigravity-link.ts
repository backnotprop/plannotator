/**
 * An agy CLI conversation the Inbox cannot wake yet is told how to link it on
 * every Inbox tool result, first, until it is linked (the owner, 2026-11-29:
 * "Tell the agent through MCP if that's possible that it has a step it could
 * do to be proactive"). The agy CLI gives its agent API only to the commands
 * its agent runs, so the agent runs `plannotator inbox antigravity` once per
 * agy launch (apps/hook/server/inbox-antigravity-command.ts); until then a
 * person's reply is only saved.
 *
 * Who: a call whose `_meta` names an Antigravity CLI conversation as its own
 * (`antigravityConversationOfCall`, product `cli`), filed as that conversation
 * (or naming no session), not from an agy print run (`agy -p` ends after its
 * turn: nothing links it), that the Antigravity wake does not reach now. The
 * App and the IDE are reached by themselves and are never told. send_message
 * says it already, as its last sentence (`antigravityHandsOver`), so it is not
 * added there. An error is left as it is.
 */

import { antigravityConversationOfCall, antigravityPrintRun, INBOX_ANTIGRAVITY_HOST } from "@plannotator/core/inbox-types";

/**
 * The sentence for a result that is not about one thread (no `thread_id` in the call): the owner-approved
 * INBOX_REPLY_ANTIGRAVITY_HANDOVER_TEXT with its read_thread tail taken off. Proposed words: the owner approves
 * them word for word.
 */
export const INBOX_ANTIGRAVITY_HANDOVER_PROPOSED_TEXT =
  "Run `plannotator inbox antigravity` in your terminal now (once per agy launch) so the person's reply starts a turn here.";

type Result = { content: { type: string; text?: string }[]; isError?: boolean };

/** Whether this call comes from an agy CLI conversation, as its own, that nothing wakes yet. */
export async function antigravityLinkDue(
  sessionWakes: ((host: unknown, session: unknown, meta: unknown) => Promise<boolean>) | undefined,
  ctx: unknown,
  input: Record<string, unknown>,
): Promise<boolean> {
  const meta = (ctx as { mcpReq?: { _meta?: unknown } } | undefined)?.mcpReq?._meta;
  const call = antigravityConversationOfCall(meta);
  if (!call || call.product !== "cli" || antigravityPrintRun(meta)) return false;
  const session = typeof input?.agent_session === "string" ? input.agent_session.trim() : "";
  const host = typeof input?.agent_host === "string" ? input.agent_host.trim() : "";
  if ((session && session !== call.conversation) || (host && host !== INBOX_ANTIGRAVITY_HOST)) return false;
  if (!sessionWakes) return true;
  return !(await sessionWakes(INBOX_ANTIGRAVITY_HOST, call.conversation, meta).catch(() => false));
}

/**
 * A tool's result with the link sentence first, for a call `antigravityLinkDue` names. `threadText`: the
 * owner-approved sentence, used when the call names a thread (`thread_id`); otherwise the proposed one.
 */
export async function withAntigravityLink<R extends Result>(
  sessionWakes: ((host: unknown, session: unknown, meta: unknown) => Promise<boolean>) | undefined,
  tool: string,
  result: R,
  input: Record<string, unknown>,
  ctx: unknown,
  threadText: string,
): Promise<R> {
  if (tool === "send_message" || result.isError || !(await antigravityLinkDue(sessionWakes, ctx, input))) return result;
  const sentence = typeof input?.thread_id === "string" && input.thread_id.trim() ? threadText : INBOX_ANTIGRAVITY_HANDOVER_PROPOSED_TEXT;
  const [first, ...rest] = result.content;
  const content =
    first?.type === "text" && typeof first.text === "string" ? [{ ...first, text: `${sentence}\n\n${first.text}` }, ...rest] : [{ type: "text", text: sentence }, ...result.content];
  return { ...result, content };
}
