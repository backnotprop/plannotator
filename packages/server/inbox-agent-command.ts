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
 *                                     subagents. A retry with the same key, words and sender answers the note it wrote.
 */
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import type { InboxAddressee, InboxMessage } from "@plannotator/core/inbox-types";
import { cleanLines } from "@plannotator/shared/inbox/coordinator-fields";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { commandByOf, commandSenderOf } from "./inbox-command-by";

/** A message's words, as a coordinator's (`COORDINATOR_RUN_LIMITS.body`). */
const BODY_MAX = 8000;

/**
 * The note on what an agent wrote by command: its session, its host, and a name from its host's kind only ("Claude
 * Code"; an unknown host "An agent"), never from words the caller sends (inbox-command-by.ts).
 */
export function agentCommandNote(by: Record<string, unknown>, kind: "start" | "send" | "tell"): NonNullable<InboxMessage["coordinator_note"]> {
  const sender = commandSenderOf(by);
  const agent = sender.kind === "agent" ? sender : { host: null, session: null, name: "An agent" };
  return { coordinator: agent.session ?? "command", name: agent.name, host: agent.host, kind, agent: true };
}

/** Its own words again under the same key, from the same sender: a retry. The key with other words or another sender is refused. */
export function agentCommandReplay(earlier: Pick<InboxMessage, "body" | "coordinator_note">, note: NonNullable<InboxMessage["coordinator_note"]>, words: string): boolean {
  if (earlier.coordinator_note?.agent && earlier.coordinator_note.coordinator === note.coordinator && earlier.body.trim() === words.trim()) return true;
  throw new InboxError("key_used", "That --key was already used for other words or by another sender: nothing was sent. Run it again with a new --key.", { field: "idempotency_key" });
}

/** A session a command names as its own must be one this Inbox has seen; else "not to yourself" could be got round with any id. */
export function checkSenderKnown(note: NonNullable<InboxMessage["coordinator_note"]>, known: ((session: string) => boolean) | undefined): void {
  if (!known || note.coordinator === "command" || known(note.coordinator)) return;
  throw new InboxError("unknown_session", `This Inbox has never seen session ${note.coordinator}: nothing was sent. Name your own session with --session, as your Inbox tool shows it.`, { field: "by" });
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
  /** Whether this Inbox has seen a session (live, or one that wrote here). Absent for a linked computer's forward: its sessions are not this one's. */
  knownSession?: (session: string) => boolean;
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
    const words = cleanLines(body.body, BODY_MAX);
    if (!words) throw new InboxError("validation_error", "body: write a message.", { field: "body" });
    const note = agentCommandNote(by, "tell");
    const thread = deps.store.thread(threadId);
    const earlier = thread?.messages.find((m) => m.idempotency_key === key);
    if (earlier && agentCommandReplay(earlier, note, words)) return { message: { id: earlier.id, thread_id: threadId }, to: earlier.to ?? null, replayed: true };
    checkSenderKnown(note, deps.knownSession);
    const asked = body.to as { host?: unknown; session?: unknown } | undefined;
    const owner = deps.store.threadOwner(threadId);
    let to: InboxAddressee | null = asked && typeof asked.session === "string" && typeof asked.host === "string" ? { host: asked.host, session: asked.session } : owner?.host ? { host: owner.host, session: owner.session } : null;
    // Only an agent of this thread: one that owns it, wrote in it, or was written to or tagged in it.
    if (to && asked && !sessionsOf(thread?.messages ?? [], owner?.session ?? null).has(to.session)) throw new InboxError("not_in_thread", "That agent is not in this thread: nothing was sent. Write to it in its own thread.", { field: "to" });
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
    if (to.session === note.coordinator && !forSubagent) throw new InboxError("own_session", "That is your own session: nothing was sent.");
    const told = deps.store.tellAsCoordinator(threadId, { body: words, to, coordinator_note: note, idempotency_key: key, ...(forSubagent ? { for_subagent: forSubagent } : {}) });
    if (!told) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    return { message: { id: told.id, thread_id: threadId }, to };
  };
}

/** The sessions of a thread: its owner's, and each that wrote in it, was written to, or was tagged in it. */
function sessionsOf(messages: readonly InboxMessage[], owner: string | null): Set<string> {
  const out = new Set<string>(owner ? [owner] : []);
  for (const m of messages) {
    if (m.author.kind === "agent" && m.author.session) out.add(m.author.session);
    if (m.to?.session) out.add(m.to.session);
    for (const tag of m.tags ?? []) out.add(tag.session);
  }
  return out;
}
