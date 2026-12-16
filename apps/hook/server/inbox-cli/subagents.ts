/**
 * `plannotator inbox subagents …`: a thread's Claude Code subagents, as its Subagents panel shows them, and its Stop.
 * Behind the experimental switch `subagents` on the thread's computer: while it is off there, each command says so.
 * The thread is named as in `threads`, or by its agent as in `agents`; a subagent by its key (`<session>.<id>`), its
 * id, or its exact name.
 */

import type { InboxSubagentView, InboxThreadSubagents } from "@plannotator/core/inbox-subagents";
import { AGENTS_KIND, type AgentRef, deliveryOf, deliveryWords } from "./agents";
import { baseOf, type Command, type Ctx, type Kind, Refused, refuse } from "./commands";
import { THREADS_KIND, type ThreadRef } from "./threads";

/** A subagent as every command prints it (`--json`). */
export interface SubagentShape {
  key: string;
  name: string;
  type: string | null;
  state: InboxSubagentView["state"];
  /** What it does now, or did last. */
  doing: string | null;
  steps: number;
  checklist: { done: number; total: number; doing: string | null } | null;
  /** Its message with a question still open: it waits on the person. */
  asked: string | null;
  /** The subagent that started it; null when its session did. */
  parent: string | null;
  started_at: string;
  ended_at: string | null;
  can_stop: boolean;
}

const threadName = (ref: ThreadRef) => {
  const name = ref.row.thread_name || ref.row.subject || ref.row.thread_id;
  return ref.computer.self || !ref.computer.name ? name : `${name} on ${ref.computer.name}`;
};

export function subagentShape(s: InboxSubagentView): SubagentShape {
  return {
    key: s.key,
    name: s.name,
    type: s.type ?? null,
    state: s.state,
    doing: s.doing ? `${s.doing.label}${s.doing.detail ? `: ${s.doing.detail}` : ""}` : null,
    steps: s.steps,
    checklist: s.checklist ?? null,
    asked: s.asked ?? null,
    parent: s.parent ?? null,
    started_at: new Date(s.started_at).toISOString(),
    ended_at: s.ended_at ? new Date(s.ended_at).toISOString() : null,
    can_stop: stoppable(s),
  };
}

/** Its row's Stop: at work, and its session can stop it. */
const stoppable = (s: InboxSubagentView) => (s.state === "working" || s.state === "waiting") && (s.can ?? []).includes("stop");

/** The thread's subagents as its computer answers them; said plainly when the switch is off there or its Inbox is older. */
async function subagentsOf(ref: ThreadRef, ctx: Ctx<ThreadRef>, every: boolean): Promise<InboxThreadSubagents> {
  const where = ref.computer.self || !ref.computer.name ? "this computer" : ref.computer.name;
  if (!ref.computer.self && ref.computer.marks && !ref.computer.marks.includes("subagents")) {
    refuse("update_needed", `Plannotator on ${where} is too old to list a thread's subagents to another computer. Update Plannotator on ${where}, then run it again.`);
  }
  const answer = await ctx.read(`${baseOf(ref.computer)}/threads/${encodeURIComponent(ref.row.thread_id)}/subagents${every ? "?every=1" : ""}`);
  if (answer.status === 404 && (answer.body?.code === "thread_not_found" || answer.body?.code === "message_not_found")) refuse("thread_not_found", `${threadName(ref)} is no longer there. Nothing changed.`);
  if (answer.status === 404) refuse("subagents_off", `Subagents are off on ${where}: the Inbox does not follow a thread's subagents there. Nothing changed.`);
  if (answer.status !== 200 || !Array.isArray(answer.body?.subagents)) refuse("inbox_unavailable", `${where === "this computer" ? "Plannotator Inbox" : where} did not list the subagents.`);
  return answer.body as unknown as InboxThreadSubagents;
}

function lineOf(s: SubagentShape): string {
  const marks = [s.doing ? `doing: ${s.doing}` : "", s.checklist ? `${s.checklist.done}/${s.checklist.total} steps` : "", s.asked ? "asks the person" : "", s.parent ? `started by ${s.parent}` : ""].filter(Boolean);
  return `${s.key}  ${s.name}${s.type ? ` (${s.type})` : ""}  ${s.state}${marks.length ? `  ${marks.join(", ")}` : ""}`.slice(0, 159);
}

/** A subagent of the thread by its key, its id, or its exact name; a name that fits two is refused with each key. */
function subagentNamed(all: readonly InboxSubagentView[], asked: string, ref: ThreadRef, self: string): InboxSubagentView {
  const byKey = all.filter((s) => s.key === asked || s.id === asked);
  const found = byKey.length > 0 ? byKey : all.filter((s) => s.name.toLowerCase() === asked.toLowerCase());
  if (found.length === 1) return found[0]!;
  if (found.length > 1) return refuse("ambiguous", `${asked} names ${found.length} subagents: ${found.map((s) => `${s.key} (${s.state})`).join(", ")}. Use the key.`, "subagent");
  return refuse("subagent_not_found", `${threadName(ref)} has no subagent ${asked}. Run '${self} inbox subagents list ${ref.row.thread_id}' for the keys.`, "subagent");
}

export const SUBAGENT_COMMANDS: readonly Command<ThreadRef>[] = [
  {
    noun: "subagents",
    verb: "list",
    args: "<thread or agent> [--every]",
    refs: 1,
    switches: ["--every"],
    help: "A thread's Claude Code subagents, those at work first, with what each is doing; an agent names its thread. --every adds every finished one.",
    example: "list msg_01JZ…",
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const read = await subagentsOf(ref, ctx, a.flags.has("--every"));
      const rank = (s: InboxSubagentView) => ["waiting", "working", "paused", "failed", "stopped", "done"].indexOf(s.state);
      const all = [...read.subagents].sort((x, y) => rank(x) - rank(y)).map(subagentShape);
      const json = { thread: { id: ref.row.thread_id, name: ref.row.thread_name || ref.row.subject || ref.row.thread_id, computer: ref.computer.name }, subagents: all, more_finished: read.more_finished };
      if (all.length === 0) return { text: `No subagents in ${threadName(ref)}.${read.more_finished ? ` ${read.more_finished} finished: --every lists them.` : ""}\n`, json };
      const lines = [`${all.length} ${all.length === 1 ? "subagent" : "subagents"} in ${threadName(ref)}:`, ...all.map(lineOf)];
      if (read.more_finished) lines.push(`${read.more_finished} more finished: --every lists them.`);
      return { text: `${lines.join("\n")}\n`, json };
    },
  },
  {
    noun: "subagents",
    verb: "stop",
    args: "<thread or agent> <subagent>",
    refs: 1,
    words: "rest",
    route: { method: "POST", path: "threads/:id/subagents/stop" },
    help: "Stop a subagent at work, as its row's Stop. Its session goes on.",
    example: "stop msg_01JZ… 7f3c2a10.a1b2c3",
    check: (a) => (a.words.length === 0 ? "subagents stop takes <thread> <subagent>: its key from subagents list." : null),
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const read = await subagentsOf(ref, ctx, true);
      const s = subagentNamed(read.subagents, a.words.join(" "), ref, ctx.self);
      if (!stoppable(s)) {
        const why = s.state === "working" || s.state === "waiting" ? "its session cannot stop it from the Inbox (an older Claude Code or plugin)" : `it is ${s.state}`;
        refuse("not_stoppable", `${s.name} (${s.key}) has no Stop: ${why}. Nothing changed.`, "subagent");
      }
      await ctx.post(ref, { key: s.key });
      return { text: `Stopped ${s.name} (${s.key}) in ${threadName(ref)}. Its session goes on.\n`, json: { subagent: { ...subagentShape(s), state: "stopped", can_stop: false } }, undo: null, subject: s.name };
    },
  },
  {
    noun: "subagents",
    verb: "message",
    args: "<thread or agent> <subagent> <message> [--key <k>]",
    refs: 1,
    words: "rest",
    flags: ["--key"],
    route: { method: "POST", path: "threads/:id/tell" },
    help: "Write to one subagent, where its session can hand words to it: it reads them at its next step. It reads that the words are yours, not the person's. Same --key again: nothing is sent twice.",
    example: 'message msg_01JZ… 7f3c2a10.a1b2c3 "Skip the docs folder."',
    check: (a) => (a.words.length < 2 ? "subagents message takes <thread> <subagent> <message>: its key from subagents list, then the words." : null),
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const read = await subagentsOf(ref, ctx, true);
      const s = subagentNamed(read.subagents, a.words[0]!, ref, ctx.self);
      if (!(s.can ?? []).includes("tell")) refuse("cannot_tell", `${s.name} (${s.key}) cannot be written to: its session cannot hand words to it (an older Claude Code or plugin). Write to its session instead. Nothing was sent.`, "subagent");
      const body = a.words.slice(1).join(" ").trim();
      const key = typeof a.flags.get("--key") === "string" ? String(a.flags.get("--key")) : `cli-${crypto.randomUUID()}`;
      const answer = await ctx.post(ref, { subagent: s.key, body, idempotency_key: key });
      const sent = answer.message as { id?: string } | undefined;
      const delivery = answer.replayed || !sent?.id ? null : await deliveryOf(ctx, ref.computer, ref.row.thread_id, sent.id);
      const said = answer.replayed ? "Already sent: nothing new was sent." : `Sent to ${s.name} (${s.key}) in ${threadName(ref)}. ${deliveryWords(delivery, "its session")}`;
      return { text: `${said}\n`, json: { subagent: subagentShape(s), message: answer.message ?? null, delivery, replayed: answer.replayed === true }, undo: null, subject: s.name };
    },
  },
];

/** Each load's agents, for a name that is an agent's rather than a thread's. */
const agentsOf = new WeakMap<readonly ThreadRef[], readonly AgentRef[]>();

/** A thread as `threads` names it, else an agent as `agents` names it, for its thread. */
export const SUBAGENTS_KIND: Kind<ThreadRef> = {
  load: async (request, computers, scope) => {
    const threads = await THREADS_KIND.load(request, computers, scope);
    const agents = await AGENTS_KIND.load(request, computers, scope).catch(() => null);
    if (agents) agentsOf.set(threads.listed, agents.listed);
    return threads;
  },
  find: (listed, ref, silent, self) => {
    try {
      return THREADS_KIND.find(listed, ref, silent, self);
    } catch (error) {
      const agents = agentsOf.get(listed);
      if (!agents || !(error instanceof Refused) || error.refusal.code !== "thread_not_found") throw error;
      let agent: AgentRef;
      try {
        agent = AGENTS_KIND.find(agents, ref, silent, self);
      } catch {
        throw error;
      }
      const thread = agent.thread ? listed.find((t) => t.row.thread_id === agent.thread!.id && t.computer.id === agent.computer.id) : undefined;
      return thread ?? refuse("thread_not_found", `${ref} has no thread in the Inbox, so it has no subagents to list.`, "thread");
    }
  },
  where: THREADS_KIND.where,
};
