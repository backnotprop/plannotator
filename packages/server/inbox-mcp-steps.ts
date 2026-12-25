/**
 * Thread steps for agents (approval "inbox-thread-steps", 2026-11-03): the
 * `steps` tool, send_message's `steps` field, and the lines read_thread adds.
 * One silent call sends the session's whole list for a thread; it writes no
 * message and notifies no one (the store's "thread steps").
 *
 * Served to every agent, whatever the person's Checklist switch says (the
 * owner, 2026-12-04: the checklist is on for everybody; the switch only hides
 * it in the window). Not while code review only (the MCP context's `stepsOn`):
 * then `steps` is not in tools/list, send_message has no `steps` field, and
 * read_thread says nothing of steps. A call from a session that listed the
 * tool before answers `steps_off` with nothing written.
 *
 * Reached by the `plannotator_inbox` tool's action "steps" (the Claude Code
 * mod, Pi, OpenCode, DeepSeek Harness), the stdio shim, `plannotator inbox
 * call steps` and `plannotator inbox steps` (apps/hook/server/inbox-steps-command.ts).
 */

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { parseInboxPlanBlock } from "@plannotator/core/inbox-actions";
import { inboxStoredAgentName } from "@plannotator/core/inbox-format";
import {
  INBOX_STEP_STATUSES,
  INBOX_STEP_TEXT_MAX,
  INBOX_STEPS_MAX,
  inboxAgentName,
  inboxStepStatusOf,
  inboxStepsProgress,
  normalizeInboxSteps,
  type InboxAuthor,
  type InboxSteps,
} from "@plannotator/core/inbox-types";
import { INBOX_STEPS_FIELD_DESCRIPTION, INBOX_STEPS_LEAD } from "@plannotator/shared/inbox/connection";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { correctionWords, type StepCorrection } from "@plannotator/shared/inbox/step-corrections";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { sessionWho, shortTime, type SessionNameOf } from "./inbox-mcp-read";
import { guarded, okComplete } from "./inbox-mcp-result";
import { askWritesOf } from "@plannotator/shared/inbox/thread-asks";
import { ASKS_FIELD, type AskThreadHolder, saveAsks } from "./inbox-mcp-asks";

/** What a `steps` call gets while agents have no steps (code review only): nothing is written. */
export const INBOX_STEPS_OFF_TEXT =
  "steps_off: This Inbox is set to code review only, so it keeps no checklists and nothing was written.";

/**
 * A send_message carrying `steps` while this Inbox keeps none (code review only): the message still goes, without the
 * list, instead of failing on a field the schema no longer has. A session that listed the field before code review
 * only began sends it (the `/mcp` route), and so does a linked computer's agent whose own Inbox keeps steps
 * (inbox-far-send.ts). Null when the JSON-RPC body needs no change.
 */
export function withoutOffSteps(body: unknown, stepsOn: boolean): unknown | null {
  if (stepsOn || !body || typeof body !== "object" || Array.isArray(body)) return null;
  const call = body as { method?: unknown; params?: { name?: unknown; arguments?: Record<string, unknown> } };
  if (call.method !== "tools/call" || call.params?.name !== "send_message" || !call.params.arguments || !("steps" in call.params.arguments || "asks" in call.params.arguments)) return null;
  const { steps: _dropped, asks: _asks, ...rest } = call.params.arguments;
  return { ...call, params: { ...call.params, arguments: rest } };
}

/** One step as an agent sends it: the schema advertises the limits, the store words the refusals. */
const STEP_ITEM = z
  .object({
    step: z.string().max(INBOX_STEP_TEXT_MAX),
    status: z.preprocess((value) => inboxStepStatusOf(value) ?? value, z.enum(INBOX_STEP_STATUSES)),
    note: z.string().max(INBOX_STEP_TEXT_MAX).optional(),
  })
  .strict();

/** The `steps` field: the steps tool's, and send_message's while steps are on. */
export const STEPS_FIELD = z.array(STEP_ITEM).max(INBOX_STEPS_MAX).describe(INBOX_STEPS_FIELD_DESCRIPTION);

export interface InboxStepsMcpContext {
  store: InboxStore;
  /** Whether agents have steps (every agent, but none while code review only), read on every request. Absent: off. */
  stepsOn?: () => boolean;
  /** Whose thread it is, when a coordinator is in it (inbox-mcp-asks.ts). */
  askHolder?: AskThreadHolder;
  /** An agent's asks for a thread a linked machine holds, written there (inbox-machines.ts); null: none holds it. */
  asksOnMachine?: (id: string, input: { agent: InboxAuthor; asks: unknown }) => Promise<{ machine: string; name: string; text: string; held: string | null } | null>;
  /** The `subagents` switch, and the thread a session's subagent belongs to (inbox-mcp.ts). */
  subagentsOn?: () => boolean;
  subagentThread?: (session: string, id: string) => string | null;
}

/** The author a call's filled fields name (the session keeps the list; a subagent its own, inbox-subagents.md). */
export function stepsAgent(input: { agent_session?: string; agent_host?: string; agent_name?: string }, subagent?: { id: string; name: string } | null): InboxAuthor {
  return { kind: "agent", host: input.agent_host?.trim() || null, session: input.agent_session?.trim() || null, name: inboxStoredAgentName(input.agent_name), ...(subagent ? { subagent: { id: subagent.id, name: subagent.name } } : {}) };
}

/** Told to an agent whose list has a step `waiting` while nothing in the thread asks the person (the coordinator's words, 2026-12-16). */
export const INBOX_STEPS_WAITING_ALONE_LINE =
  "Only a question or an action item reaches the person. Send one, or set this step to todo and say in its note what it waits on.";
/** That line, led by a space, or "": no step waits, or a question, an action item or a plan to Start is open in the thread. */
export function waitingAloneLine(store: InboxStore, threadId: string, steps: readonly { status: string }[]): string {
  if (!steps.some((step) => step.status === "waiting")) return "";
  if ((store.listRow(threadId)?.questions.open ?? 0) > 0) return "";
  const last = store.windowThread(threadId)?.messages.filter((m) => m.author.kind === "agent").at(-1);
  return last && parseInboxPlanBlock(last.body) ? "" : ` ${INBOX_STEPS_WAITING_ALONE_LINE}`;
}

/** "2 of 5 done; doing: Replay the failures" for a list. */
export function stepsProgressText(record: Pick<InboxSteps, "steps"> & { kept?: StepCorrection[] }): string {
  const { done, total, doing } = inboxStepsProgress(record.steps);
  const progress = `${done} of ${total} done${doing ? `; doing: ${doing}` : ""}`;
  return record.kept ? `${keptWords(record.kept)} ${progress}` : progress;
}

const keptWords = (kept: StepCorrection[]) => `Kept the coordinator's changes. ${kept.map(correctionWords).join(" ")}`;

/**
 * Checks a list before a send, with everything the store's `setThreadSteps` would refuse it for but the thread (the
 * send makes or checks that), so a refused list never leaves a message sent without it.
 */
export function checkStepsInput(steps: unknown, agent: InboxAuthor): void {
  if (agent.kind !== "agent" || !agent.session?.trim()) {
    throw new InboxError("validation_error", "agent_session: steps belong to an agent session (the connection fills it).", { field: "agent_session" });
  }
  const checked = normalizeInboxSteps(steps, [], new Date(0).toISOString());
  if ("error" in checked) throw new InboxError("validation_error", checked.error, { field: checked.field });
}

/**
 * A thread's lists as read_thread shows them, the reader's own first: one
 * head line per list, then one line per step. Empty while steps are off or
 * the thread has none. `subagent`: the reader is this subagent of `reader` (its address), whose own list leads.
 */
export function threadStepsText(store: InboxStore, threadId: string, reader: string | null, names?: SessionNameOf, subagent?: string): string[] {
  if (subagent) reader = subagent;
  const own = subagent ? store.subagentSteps(threadId).filter((list) => list.agent.session === subagent) : [];
  const lists = [...own, ...store.threadSteps(threadId)].sort((a, b) => Number(b.agent.session === reader) - Number(a.agent.session === reader));
  const out: string[] = [];
  for (const list of lists) {
    const whose = list.agent.session === reader ? "Your steps" : `Steps of ${list.agent.session ? sessionWho(inboxAgentName(list.agent), list.agent.session, names?.(list.agent.session)) : `${inboxAgentName(list.agent)} (${list.agent.session})`}`;
    out.push(`${whose} (${stepsProgressText(list)}; updated ${shortTime(list.updated_at)}):`);
    for (const change of store.stepHistory(list)) out.push(correctionWords(change));
    for (const step of list.steps) {
      const when = step.status === "done" ? ` (${shortTime(step.at)})` : "";
      out.push(`- ${step.status}: ${step.step}${step.note ? ` · ${step.note}` : ""}${when}`);
    }
  }
  return out;
}

/** The session's progress in a thread for a list row and the compaction line, or undefined (off, or no list). */
export function rowSteps(context: InboxStepsMcpContext, threadId: string, session: string | null): { done: number; total: number } | undefined {
  if (!session || !context.stepsOn?.()) return undefined;
  const list = context.store.stepsOf(threadId, session);
  if (!list) return undefined;
  const { done, total } = inboxStepsProgress(list.steps);
  return total > 0 ? { done, total } : undefined;
}

export const INBOX_SUBAGENT_NO_THREAD_TEXT =
  "Not kept: the agent that started you has no thread in the Inbox yet, so nobody sees a checklist. Go on without one, and don't send a message for it.";

export function registerInboxStepsTool(server: McpServer, context: InboxStepsMcpContext, callerOf: (ctx: unknown, session: string | undefined) => { id: string; name: string; thread: string | null } | null = () => null): void {
  const threadId = z.string().describe("The thread (or a message id in it).");
  server.registerTool(
    "steps",
    {
      title: "Keep your steps in a thread",
      description: INBOX_STEPS_LEAD,
      inputSchema: z
        .object({
          // A subagent may leave it out: its list goes in its session's thread.
          thread_id: context.subagentsOn?.() ? threadId.optional() : threadId,
          steps: STEPS_FIELD.optional(),
          asks: ASKS_FIELD.optional(),
          agent_session: z.string().optional().describe("Your session id; the `plannotator inbox mcp` shim fills it. The list is your session's."),
          agent_name: z.string().optional().describe("How the person sees you, e.g. \"Claude Code\"."),
          agent_host: z.string().optional().describe("Your agent host, e.g. claude-code, codex, cursor."),
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input, ctx) =>
      guarded(async () => {
        // Turned off after this session listed the tool: refused, nothing written.
        if (!context.stepsOn?.()) throw new InboxError("steps_off", INBOX_STEPS_OFF_TEXT.replace(/^steps_off: /, ""));
        const subagent = callerOf(ctx, input.agent_session);
        const named = input.thread_id ?? subagent?.thread;
        // Its session wrote in no thread yet: an error would have it start one only to hold its list.
        if (!named && subagent) return okComplete(INBOX_SUBAGENT_NO_THREAD_TEXT, { changed: false });
        if (!named) throw new InboxError("validation_error", "thread_id: name the thread the steps belong to.", { field: "thread_id" });
        if (input.steps === undefined && input.asks === undefined) throw new InboxError("validation_error", "steps: pass steps (the whole list), asks (the ones that changed), or both.", { field: "steps" });
        const agent = stepsAgent(input, subagent);
        const root = context.store.message(named)?.thread_id;
        const known = new Set(root ? context.store.threadAsks(root).map((ask) => ask.key) : []);
        // A linked machine's thread: whether a key is new is that machine's to say.
        if (input.asks) askWritesOf(input.asks, (key) => (root ? known.has(key) : true));
        const far = root || input.asks === undefined ? null : await context.asksOnMachine?.(named, { agent, asks: input.asks });
        if (far) {
          const checklist = input.steps === undefined ? "" : ` Your steps were not saved: put them on your next send_message there, with reply_to ${named}.`;
          return okComplete(`${far.held ?? `${far.text || "No asks given."} The thread is on ${far.name}.`}${checklist} Nothing was sent to the person.`, { thread_id: named, machine: far.machine, ...(far.held ? { held: far.held } : {}) });
        }
        if (input.steps === undefined) {
          if (!root) throw new InboxError("thread_not_found", `No thread or message ${named}.`, { field: "thread_id" });
          return okComplete(`${saveAsks(context.store, context.askHolder, { thread_id: root, agent, asks: input.asks }).trim() || "No asks given."} Nothing was sent to the person.`, { thread_id: root, asks: context.store.threadAsks(root) });
        }
        const { record, changed } = context.store.setThreadSteps({ thread_id: named, agent, steps: input.steps });
        // No record: an empty list from a session that never had one here; nothing written.
        const steps = record?.steps ?? [];
        const threadId = record?.thread_id ?? context.store.message(named)?.thread_id ?? named;
        const saved = steps.length === 0 ? (changed ? "Cleared your steps" : "No steps to clear") : changed ? "Steps saved" : "Steps unchanged";
        const verb = record?.kept ? `${keptWords(record.kept)} ${saved}` : saved;
        const progress = steps.length > 0 ? `: ${stepsProgressText({ steps })}` : "";
        if (record?.kept) context.store.acknowledgeStepCorrections(record.id, record.kept);
        const asked = saveAsks(context.store, context.askHolder, { thread_id: threadId, agent, asks: input.asks });
        return okComplete(`${verb} in thread ${threadId}${progress}.${asked} Nothing was sent to the person.${waitingAloneLine(context.store, threadId, steps)}`, {
          thread_id: threadId,
          changed,
          ...(record?.kept ? { kept: record.kept } : {}),
          ...inboxStepsProgress(steps),
          steps,
        });
      }),
  );
}
