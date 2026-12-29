/**
 * An agent's `resolve_message` as Done (core inbox-done.ts `InboxAgentDone`): the thread goes to the person's Done list
 * once they have read what is new in it. Not made while something there still asks the person or another agent is at
 * work: the answer names what, and nothing changes. `resolve_message` with `moved_to` archives, as before.
 */
import { isInboxPersonSend } from "@plannotator/core/inbox-last-sent";
import type { InboxAgentDone, InboxSteps } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";

export interface AgentDoneAnswer {
  moved: boolean;
  text: string;
}

/** The mark an Inbox that takes a linked computer's agents' Done lists (core `INBOX_LINKED_MARKS`). */
export const AGENT_DONE_MARK = "agent-done";

const left = (list: InboxSteps) => list.steps.filter((step) => step.status === "todo" || step.status === "doing").length;
const nameOf = (author: { name?: string | null; host?: string | null }) => author.name || author.host || "another agent";
const joined = (parts: string[]) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);

function openLine(store: InboxStore, threadId: string, session: string | null): string | null {
  const mine: string[] = [];
  const theirs: string[] = [];
  for (const id of store.threadMessageIds(threadId)) {
    const author = store.message(id)?.author;
    if (author?.kind !== "agent") continue;
    for (const q of store.questionsOf(id)) {
      if (q.state !== "open" && q.state !== "picked") continue;
      if (author.session === session) mine.push(`${id}/${q.key}`);
      else theirs.push(`${id}/${q.key} (asked by ${nameOf(author)})`);
    }
  }
  if (mine.length + theirs.length === 0) return null;
  const one = mine.length === 1;
  return [
    `Not moved: ${joined([...mine, ...theirs])} ${mine.length + theirs.length === 1 ? "is" : "are"} still open.`,
    ...(mine.length > 0 ? [`If ${one ? "it is" : "yours are"} settled, take ${one ? "it" : "them"} back with supersedes.`] : []),
  ].join(" ");
}

/** What keeps the thread from Done, for the agent, or null. `live`: the session runs now, here or on a linked computer. */
function refusal(store: InboxStore, threadId: string, session: string | null, live: (session: string) => boolean): string | null {
  const row = store.listRow(threadId);
  if (!row) return `No thread ${threadId}.`;
  if (row.resolved_at) return `Thread ${threadId} is archived already.`;
  const open = openLine(store, threadId, session);
  if (open) return open;
  if (row.plan_waiting) return "Not moved: a plan here still waits for the person.";
  const lists = store.threadSteps(threadId);
  if (lists.some((list) => (list.agent.session === session || (!!list.agent.session && live(list.agent.session))) && list.steps.some((step) => step.status === "waiting"))) return "Not moved: a checklist step here still waits for the person.";
  const busy = lists.find((list) => list.agent.session !== session && !!list.agent.session && left(list) > 0 && live(list.agent.session));
  if (busy) return `Not moved: ${nameOf(busy.agent)} is still at work here (${left(busy)} of its checklist's steps left).`;
  const owing = store.agentOwing(threadId, session, live);
  if (owing) {
    const name = nameOf({ name: owing.name });
    if (owing.got) return `Not moved: the person asked ${name} here, and it has not answered yet. Leave the thread as it is.`;
    return owing.session === session ? "Not moved: the person wrote here and you have not got it yet. Read the thread first." : `Not moved: the person wrote here and ${name} has not got it yet. Leave the thread as it is.`;
  }
  return null;
}

/** The person, or another agent, wrote after `newestAt`. */
const wroteSince = (store: InboxStore, threadId: string, session: string | null, newestAt: string): boolean =>
  store.threadMessageIds(threadId).some((id) => {
    const m = store.message(id);
    return !!m && m.created_at > newestAt && (m.author.kind === "agent" ? m.author.session !== session : isInboxPersonSend(m));
  });

/** `newestAt`: the newest message a linked computer knew when its agent asked, so a word since then wins over a late one. */
export function agentDone(store: InboxStore, threadId: string, agent: Omit<InboxAgentDone, "at">, live: (session: string) => boolean, newestAt?: string): AgentDoneAnswer {
  const why = refusal(store, threadId, agent.session, live);
  if (why) return { moved: false, text: why };
  if (newestAt !== undefined && wroteSince(store, threadId, agent.session, newestAt)) return { moved: false, text: "Not moved: someone wrote here since." };
  const before = store.agentDoneMark(threadId);
  store.setAgentDone(threadId, { ...agent, at: new Date().toISOString() });
  if (!store.agentDone(threadId)) {
    store.setAgentDone(threadId, before);
    return { moved: false, text: "Not moved: the person took this thread out of Done. It stays out until an agent writes here again." };
  }
  return { moved: true, text: store.listRow(threadId)?.unread ? `Thread ${threadId} moves to the person's Done list once they have read what is new in it.` : `Thread ${threadId} is in the person's Done list.` };
}

/** `resolved: false`: out of the archive, and the agents' Done taken back. The person's own Done is theirs. */
export function agentNotDone(store: InboxStore, threadId: string): AgentDoneAnswer {
  if (store.message(threadId)?.resolved_at) store.resolveThread(threadId, false, "agent");
  store.setAgentDone(threadId, null);
  const theirs = store.doneMark(threadId)?.done === true && store.personDoneStands(threadId);
  return { moved: false, text: theirs ? `Thread ${threadId} is in Done because the person moved it there. A message from you brings it back.` : `Thread ${threadId} is open.` };
}
