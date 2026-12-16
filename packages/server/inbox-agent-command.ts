/**
 * Another agent's start or words by command (`plannotator inbox agents start|message`, `subagents message`;
 * apps/hook/server/inbox-cli/agents.ts). The coordinator's own paths: a start is New message's Send marked with a note
 * (inbox-compose.ts `startThread`, as `startForCoordinator`), words into a thread are an Inbox note (store
 * `tellAsCoordinator`), never the person's reply. The note (`coordinator_note` with `agent`) names that agent, so the
 * window says who started or wrote it, the wake says it is another agent's and not the person's approval
 * (coordinator-words.ts `agentCommandNotice`), and read_thread names it as that agent. Nothing it writes answers a
 * question, settles a plan or a permission prompt, or reads as the person's last message: it is not their reply.
 *
 * Its permission mode is the person's: a start takes only the agent, project, model, effort and place New message
 * offers (never a trust press), and the launch reads Full permissions from the person's own setting.
 *
 *   POST /api/inbox/threads/:id/tell  `{ body, to?: { host, session }, subagent?, idempotency_key, by }`: the note,
 *                                     to `to`, else the thread's agent; `subagent` (`<session>.<id>`) for one of its
 *                                     subagents. A retry with the same key answers the note it wrote.
 */
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { INBOX_HOST_NAMES, type InboxAddressee, type InboxMessage } from "@plannotator/core/inbox-types";
import { cleanLine, cleanLines } from "@plannotator/shared/inbox/coordinator-fields";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { commandByOf } from "./inbox-command-by";
import { readsAsYou } from "./inbox-sessions";

/** A message's words, as a coordinator's (`COORDINATOR_RUN_LIMITS.body`). */
const BODY_MAX = 8000;

/** The note on what an agent wrote by command: its session and name (never one that reads as the person), its host. */
export function agentCommandNote(by: Record<string, unknown>, kind: "start" | "send" | "tell"): NonNullable<InboxMessage["coordinator_note"]> {
  const host = typeof by.host === "string" && by.host.trim() ? by.host.trim() : null;
  const given = cleanLine(typeof by.name === "string" ? by.name : null, 80);
  const visible = given?.replace(/\p{Default_Ignorable_Code_Point}/gu, "").trim();
  const name = given && visible && !readsAsYou(visible) ? given : host ? (INBOX_HOST_NAMES[host] ?? host) : "An agent";
  return { coordinator: typeof by.session === "string" && by.session ? by.session : "command", name, host, kind, agent: true };
}

/** New message's body for an agent's start or new thread: only what New message offers, never a trust press or a window's extras. */
export function agentCommandSend(body: Record<string, unknown>): Record<string, unknown> {
  const to = body.to as Record<string, unknown> | null | undefined;
  const launch = to && typeof to === "object" ? (to.launch as Record<string, unknown> | undefined) : undefined;
  const pick = (from: Record<string, unknown>, keys: readonly string[]) => Object.fromEntries(keys.filter((k) => from[k] !== undefined).map((k) => [k, from[k]]));
  const target = launch && typeof launch === "object" ? { launch: pick(launch, ["agent", "project_id", "model", "effort", "start_in"]) } : to && typeof to === "object" ? pick(to, ["host", "session"]) : to;
  return { ...pick(body, ["body", "thread_name", "idempotency_key"]), to: target };
}

export interface AgentTellDeps {
  store: Pick<InboxStore, "message" | "threadOwner" | "thread" | "tellAsCoordinator">;
  /** One of the thread's subagents by its key (inbox-subagents.ts `who`), or null; absent while the switch is off. */
  subagent?: (threadId: string, key: string) => { session: string; id: string; name: string } | null;
}

export function createAgentTellRoute(deps: AgentTellDeps) {
  return (threadId: string, body: Record<string, unknown>): { message: { id: string; thread_id: string }; to: InboxAddressee | null; replayed?: true } => {
    const by = commandByOf(body);
    if (!by) throw new InboxError("validation_error", "by: who sends it, as a command names it.", { field: "by" });
    const key = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
    if (!key) throw new InboxError("validation_error", "idempotency_key: required.", { field: "idempotency_key" });
    const root = deps.store.message(threadId);
    if (!root || root.thread_id !== threadId || root.id !== threadId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const replay = deps.store.thread(threadId)?.messages.find((m) => m.idempotency_key === key && m.coordinator_note?.agent);
    if (replay) return { message: { id: replay.id, thread_id: threadId }, to: replay.to ?? null, replayed: true };
    const words = cleanLines(body.body, BODY_MAX);
    if (!words) throw new InboxError("validation_error", "body: write a message.", { field: "body" });
    const asked = body.to as { host?: unknown; session?: unknown } | undefined;
    const owner = deps.store.threadOwner(threadId);
    let to: InboxAddressee | null = asked && typeof asked.session === "string" && typeof asked.host === "string" ? { host: asked.host, session: asked.session } : owner?.host ? { host: owner.host, session: owner.session } : null;
    let forSubagent: { id: string; name: string } | undefined;
    if (body.subagent !== undefined) {
      const one = typeof body.subagent === "string" ? (deps.subagent?.(threadId, body.subagent) ?? null) : null;
      if (!one) throw new InboxError("subagent_gone", "That subagent is not known here any more; nothing was sent. Write to its session instead.");
      // Subagents are Claude Code's: the note goes to the session that runs it, which hands it over.
      to = { host: "claude-code", session: one.session };
      forSubagent = { id: one.id, name: one.name };
    }
    if (!to) throw new InboxError("no_agent", "That thread has no agent to write to: nothing was sent.");
    // A permission prompt is the person's to answer, in the window: never a note's addressee.
    if (isInboxPermissionSession(to.session)) throw new InboxError("window_only", "A permission prompt is answered in the Inbox window: nothing was sent.");
    if (typeof by.session === "string" && to.session === by.session && !forSubagent) throw new InboxError("own_session", "That is your own session: nothing was sent.");
    const note = deps.store.tellAsCoordinator(threadId, { body: words, to, coordinator_note: agentCommandNote(by, "tell"), idempotency_key: key, ...(forSubagent ? { for_subagent: forSubagent } : {}) });
    if (!note) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    return { message: { id: note.id, thread_id: threadId }, to };
  };
}
