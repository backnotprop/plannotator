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
 * left that a message wakes: refused, nothing written. Presses on one thread run one at a time, so two at once (two
 * windows, two keys) write one message; a thread that is a swarm already writes nothing, unless it is Make this a
 * swarm's and its message was never written; and the key is written once (the outbox sends it again to a computer
 * that was away).
 */

import { isPersonAuthor } from "@plannotator/core/inbox-types";
import { INBOX_BUILTIN_SKILL_ROOT } from "@plannotator/core/inbox-review";
import { composeInboxSkillsBlock } from "@plannotator/core/inbox-skills-compose";
import type { InboxTag } from "@plannotator/core/inbox-types";
import { INBOX_MESSAGE_SKILL_AUDIENCE } from "@plannotator/core/skill-reference-block";
import type { SkillCatalogEntry } from "@plannotator/core/skill-references-render";
import { SWARM_CONVERT_BODY, SWARM_SKILL } from "@plannotator/core/swarm-skill";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { startSwarm } from "@plannotator/shared/inbox/swarm";
import { swarmConvertMessage } from "@plannotator/shared/inbox/swarm-convert-members";
import type { SwarmRouteContext } from "./inbox-swarm-route";

/** The refusal while fewer than two agents of the thread can be reached (the window shows the link only with two). */
export const SWARM_CONVERT_TOO_FEW = "A swarm needs two agents in this thread that are still running: nothing changed.";

/** The message Make this a swarm writes: `/swarm` and its skills block, the skill named `swarm` with the convert text. */
export function swarmConvertBody(): string {
  const ref = { name: SWARM_SKILL.name, description: SWARM_SKILL.description, root: INBOX_BUILTIN_SKILL_ROOT, humanOnly: true } as SkillCatalogEntry;
  const block = composeInboxSkillsBlock([ref], new Map([[SWARM_SKILL.name, { content: SWARM_CONVERT_BODY, truncated: false, dir: "", path: "" }]]), INBOX_MESSAGE_SKILL_AUDIENCE);
  return ["/swarm", block].filter((part) => part !== "").join("\n\n");
}

/** One agent of the thread: `member`, it wrote in it or the person added it before (no second "You added" for it). */
interface ThreadAgent {
  session: string;
  host: string | null;
  machine: string | null;
  member: boolean;
}

/** Every agent the thread holds, the first to write first: its agents' messages, its `to`s and its person tags. */
export function threadAgentsOf(store: InboxStore, threadId: string): ThreadAgent[] {
  const out = new Map<string, ThreadAgent>();
  const add = (session: string | null | undefined, host: string | null | undefined, machine: string | null | undefined, member: boolean) => {
    if (!session) return;
    const known = out.get(session);
    if (known) known.member ||= member;
    else out.set(session, { session, host: host ?? null, machine: machine ?? null, member });
  };
  for (const id of store.threadMessageIds(threadId)) {
    const message = store.message(id);
    if (!message) continue;
    if (message.author.kind === "agent") add(message.author.session, message.author.host, message.author.machine, true);
    if (!isPersonAuthor(message.author)) continue;
    if (message.to) add(message.to.session, message.to.host, message.to.machine, true);
    for (const tag of message.tags ?? []) add(tag.session, tag.host, tag.machine, tag.joined === true);
  }
  const removed = store.swarmRemoved(threadId);
  return [...out.values()].filter((agent) => !removed.has(agent.session));
}

/** A tag's refusal that means "this agent is not there to hand it to": left out, never a refusal of the whole press. */
const GONE = new Set(["session_not_live", "tag_needs_update", "tag_host_mismatch"]);

/** The presses being answered, per store and thread: a second press (another key, another window) waits for the first. */
const running = new WeakMap<InboxStore, Map<string, Promise<void>>>();

/** `coming`: the new agents the same Send starts in it, each handed the same text by its own start. */
export async function convertToSwarm(ctx: SwarmRouteContext, threadId: string, body: Record<string, unknown>, coming = 0): Promise<void> {
  const key = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
  if (!key || key.length > 200) throw new InboxError("validation_error", "idempotency_key: required.");
  const runs = running.get(ctx.store) ?? new Map<string, Promise<void>>();
  running.set(ctx.store, runs);
  const run = (runs.get(threadId) ?? Promise.resolve()).catch(() => {}).then(() => convertOnce(ctx, threadId, key, coming));
  runs.set(threadId, run);
  try {
    await run;
  } finally {
    if (runs.get(threadId) === run) runs.delete(threadId);
  }
}

/**
 * Nothing (more) to write: this key's message is written, the thread is a swarm some other way (`/swarm`), or Make this
 * a swarm's message is. A converted swarm without its message (the write failed after the swarm started) is not done:
 * the next press writes it.
 */
function converted(store: InboxStore, threadId: string, key: string): boolean {
  if (store.replyByKey(threadId, key)) return true;
  const swarm = store.swarmOf(threadId);
  return !!swarm && (!swarm.converted || swarmConvertMessage(store, threadId) !== null);
}

async function convertOnce(ctx: SwarmRouteContext, threadId: string, key: string, coming: number): Promise<void> {
  const { store } = ctx;
  if (converted(store, threadId, key)) return;
  if (!ctx.tagOf) throw new InboxError("too_few_agents", SWARM_CONVERT_TOO_FEW);
  const reached: { tag: InboxTag; member: boolean }[] = [];
  for (const agent of threadAgentsOf(store, threadId)) {
    try {
      const tag = (await ctx.tagOf([{ session: agent.session, ...(agent.host ? { host: agent.host } : {}), ...(agent.machine ? { machine: agent.machine } : {}) }]))[0];
      if (tag && !reached.some((r) => r.tag.session === tag.session)) reached.push({ tag, member: agent.member });
    } catch (error) {
      if (!GONE.has(String((error as { code?: unknown })?.code))) throw error;
    }
  }
  // Two agents a message wakes: one only seen lately through MCP (no wake) is tagged too, but does not make the two.
  const awake = reached.filter((r) => r.tag.wakes).length;
  if (awake + coming < 2) throw new InboxError("too_few_agents", SWARM_CONVERT_TOO_FEW);
  // Only new agents: their own starts carry the text, so no message is written for anyone else.
  if (awake === 0) return void startSwarm(store, threadId, { converted: true });
  // The message answers the thread's first message: an agent's root makes that agent its owner, handed it as the
  // person's reply, so it is not tagged as well (it would be handed it twice). Only while that agent is running and
  // woken, and its root asked for a wake: otherwise the first agent reached that wakes owns it (`to`), and the root's
  // agent is tagged if it is still running (one that ended or was removed is left out, never handed it). Every other
  // agent is tagged; one not in the thread yet (only asked before) is added, as Add an agent adds it.
  const root = store.message(threadId);
  const rootAgent = root?.author.kind === "agent" ? root.author.session : null;
  const rootOwns = !!rootAgent && root?.wakes === true && reached.some((r) => r.tag.session === rootAgent && r.tag.wakes);
  const handed = rootAgent && !rootOwns ? reached.find((r) => r.tag.wakes && r.tag.host)?.tag : undefined;
  const to = handed?.host ? { host: handed.host, session: handed.session, ...(handed.machine ? { machine: handed.machine } : {}) } : undefined;
  const owner = rootOwns ? rootAgent : (to?.session ?? null);
  const tags = reached.filter((r) => r.tag.session !== owner).map(({ tag, member }) => ({ ...tag, ...(tag.wakes && tag.host && !member ? { joined: true } : {}) }));
  // Read again after the tags (they may ask a linked computer): another press, or a `/swarm` message, may have won.
  if (converted(store, threadId, key)) return;
  // The swarm first, so the message's own wake already carries the join line (its swarm is on).
  startSwarm(store, threadId, { converted: true });
  store.writeSwarmAdd(threadId, tags, swarmConvertBody(), key, to);
}
