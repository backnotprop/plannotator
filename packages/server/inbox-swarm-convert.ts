/**
 * Make this a swarm (`POST threads/:id/swarm/start`, docs/agent-guides/inbox-swarm.md "Turning a thread into a swarm"):
 * the person turns a thread already under way, with two or more agents, into a swarm. No plan step: the swarm starts
 * (its record, marked `converted`, and its ghost thread), then ONE person message is written to every agent still in
 * the thread, carrying the `swarm` skill with Make this a swarm's text (`SWARM_CONVERT_BODY`), so each is handed the
 * join line as the first agents of a `/swarm` thread are (inbox-swarm-wake.ts). Nobody proposes a plan.
 *
 * Who gets it: every agent the thread holds (the agents that wrote in it, its `to`s and every person tag), less the
 * ones the person removed, each resolved as a reply's tag is (the route's `tagOf`, so one on a linked computer is a
 * far tag and its wake goes there); one that ended (or cannot be tagged) is left out, never a refusal. Fewer than two
 * left: refused, nothing written. A thread that is a swarm already writes nothing (pressed twice), and the key is
 * written once (the outbox sends it again to a computer that was away).
 */

import { INBOX_BUILTIN_SKILL_ROOT } from "@plannotator/core/inbox-review";
import { composeInboxSkillsBlock } from "@plannotator/core/inbox-skills-compose";
import type { InboxTag } from "@plannotator/core/inbox-types";
import { INBOX_MESSAGE_SKILL_AUDIENCE } from "@plannotator/core/skill-reference-block";
import type { SkillCatalogEntry } from "@plannotator/core/skill-references-render";
import { SWARM_CONVERT_BODY, SWARM_SKILL } from "@plannotator/core/swarm-skill";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { startSwarm } from "@plannotator/shared/inbox/swarm";
import type { SwarmRouteContext } from "./inbox-swarm-route";

/** The refusal while fewer than two agents of the thread can be reached (the window shows the link only with two). */
export const SWARM_CONVERT_TOO_FEW = "A swarm needs two agents in this thread that are still running: nothing changed.";

/** The message Make this a swarm writes: `/swarm` and its skills block, the skill named `swarm` with the convert text. */
export function swarmConvertBody(): string {
  const ref = { name: SWARM_SKILL.name, description: SWARM_SKILL.description, root: INBOX_BUILTIN_SKILL_ROOT, humanOnly: true } as SkillCatalogEntry;
  const block = composeInboxSkillsBlock([ref], new Map([[SWARM_SKILL.name, { content: SWARM_CONVERT_BODY, truncated: false, dir: "", path: "" }]]), INBOX_MESSAGE_SKILL_AUDIENCE);
  return ["/swarm", block].filter((part) => part !== "").join("\n\n");
}

/** Every agent the thread holds, the first to write first: its agents' messages, its `to`s and its person tags. */
export function threadAgentsOf(store: InboxStore, threadId: string): { session: string; host: string | null; machine: string | null }[] {
  const out = new Map<string, { session: string; host: string | null; machine: string | null }>();
  const add = (session: string | null | undefined, host: string | null | undefined, machine: string | null | undefined) => {
    if (session && !out.has(session)) out.set(session, { session, host: host ?? null, machine: machine ?? null });
  };
  for (const id of store.threadMessageIds(threadId)) {
    const message = store.message(id);
    if (!message) continue;
    if (message.author.kind === "agent") add(message.author.session, message.author.host, message.author.machine);
    if (message.author.kind !== "person") continue;
    if (message.to) add(message.to.session, message.to.host, message.to.machine);
    for (const tag of message.tags ?? []) add(tag.session, tag.host, tag.machine);
  }
  const removed = store.swarmRemoved(threadId);
  return [...out.values()].filter((agent) => !removed.has(agent.session));
}

/** A tag's refusal that means "this agent is not there to hand it to": left out, never a refusal of the whole press. */
const GONE = new Set(["session_not_live", "tag_needs_update", "tag_host_mismatch"]);

export async function convertToSwarm(ctx: SwarmRouteContext, threadId: string, body: Record<string, unknown>): Promise<void> {
  const { store } = ctx;
  const key = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
  if (!key || key.length > 200) throw new InboxError("validation_error", "idempotency_key: required.");
  if (store.replyByKey(threadId, key) || store.swarmOf(threadId)) return;
  if (!ctx.tagOf) throw new InboxError("too_few_agents", SWARM_CONVERT_TOO_FEW);
  const tags: InboxTag[] = [];
  for (const agent of threadAgentsOf(store, threadId)) {
    try {
      const tag = (await ctx.tagOf([{ session: agent.session, ...(agent.host ? { host: agent.host } : {}), ...(agent.machine ? { machine: agent.machine } : {}) }]))[0];
      if (tag && !tags.some((t) => t.session === tag.session)) tags.push(tag);
    } catch (error) {
      if (!GONE.has(String((error as { code?: unknown })?.code))) throw error;
    }
  }
  if (tags.length < 2) throw new InboxError("too_few_agents", SWARM_CONVERT_TOO_FEW);
  // The swarm first, so the message's own wake already carries the join line (its swarm is on).
  startSwarm(store, threadId, { converted: true });
  store.writeSwarmAdd(threadId, tags.map((tag) => ({ ...tag, ...(tag.wakes && tag.host ? { joined: true } : {}) })), swarmConvertBody(), key);
}
