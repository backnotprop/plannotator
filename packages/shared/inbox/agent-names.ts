/**
 * One name per agent in a thread, given once and kept on the thread's root (`InboxMessage.agent_names`) by the machine
 * that owns the thread: as the agent first writes there, is addressed or tagged there, is started there or joins its
 * swarm. A name is never given to another agent, not even one its agent had before (`was`). Pure.
 *
 * A thread from before names were kept is named as the window numbered it (`namesOfOlder`), and that is what the next
 * agent to enter it stores. An agent already in its swarm keeps the name it was told there.
 */
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { inboxAgentName, isPersonAuthor, type InboxAgentName, type InboxMessage } from "@plannotator/core/inbox-types";

export interface Entering {
  session: string;
  /** Its agent's name ("Claude Code"). */
  agent: string;
  /** Its project's name when it is not the thread's; else null. */
  folder: string | null;
  /** The name the reply that started it, or the agent itself, asks for. */
  wish?: string;
  /** The sessions its conversation had before: it is the same agent, under the same name. */
  came: readonly string[];
}

type Named = Pick<InboxMessage, "author" | "to" | "tags" | "started_by_person" | "started_with" | "from_project" | "handoff" | "coordinator_note" | "launch">;

/** `project`: the thread's own. `folderOf`: a live session's project's name when it is not the thread's, null when it is, undefined when not known. */
export interface NameContext {
  project: string;
  folderOf: (session: string) => string | null | undefined;
  /** The sessions a live one's conversation goes on from. */
  cameFrom?: (session: string) => readonly string[];
}

const agentOf = (host: string | null | undefined, name?: string | null) => inboxAgentName({ kind: "agent", host: host ?? null, name: name ?? null });
export const sameAgentName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The sessions a message brings into its thread. `older`: those the window numbered before names were kept. */
export function enteringSessions(message: Named, at: NameContext, older = false): Entering[] {
  const out: Entering[] = [];
  const add = (session: string | null | undefined, agent: string, folder: string | null | undefined, wish?: string) => {
    if (!session || isInboxPermissionSession(session) || out.some((one) => one.session === session)) return;
    const live = at.folderOf(session);
    const known = live === undefined ? (folder ?? null) : live;
    out.push({ session, agent, folder: known === at.project ? null : known, ...(wish ? { wish } : {}), came: at.cameFrom?.(session) ?? [] });
  };
  const { author, to } = message;
  const label = message.started_with?.label;
  if (author.kind === "agent") add(author.session, agentOf(author.host, author.name), author.machine_project ?? message.from_project?.name);
  else if (message.coordinator_note?.kind === "switch") {
    const owner = message.handoff?.as ?? to;
    add(owner?.session, agentOf(owner?.host), null);
  } else if (isPersonAuthor(author) && to && (message.started_by_person || !older)) add(to.session, agentOf(to.host), null, label?.startsWith("New ") ? label.slice(4) : undefined);
  for (const tag of message.tags ?? []) add(tag.session, agentOf(tag.host, tag.name), tag.machine_project);
  if (!older && message.handoff?.as) add(message.handoff.as.session, agentOf(message.handoff.as.host), null);
  return out;
}

const taken = (names: readonly InboxAgentName[], name: string) => names.some((one) => sameAgentName(one.name, name) || one.was?.some((was) => sameAgentName(was, name)));

/** `base`, or `base` with the first number no agent of `names` has or had. */
export function freeAgentName(names: readonly InboxAgentName[], base: string, max = Infinity): string {
  let name = base;
  for (let n = 2; taken(names, name); n++) name = `${[...base].slice(0, max - String(n).length - 1).join("").trim()} ${n}`;
  return name;
}

/** `names` with each of `entering` that has none named; the same list when all have. */
export function withEntering(names: readonly InboxAgentName[], entering: readonly Entering[]): readonly InboxAgentName[] {
  let out = names;
  for (const { session, agent, folder, wish, came } of entering) {
    if (out.some((one) => one.session === session)) continue;
    const before = out.find((one) => came.includes(one.session));
    if (before) {
      out = [...out, { ...before, session }];
      continue;
    }
    const kin = out.some((one) => one.name === agent || one.name.startsWith(`${agent} `) || one.was?.some((was) => was === agent || was.startsWith(`${agent} `)));
    const base = folder && kin ? `${agent} (${folder})` : agent;
    const name = !wish ? freeAgentName(out, base) : taken(out, wish) ? freeAgentName(out, wish === agent ? agent : wish.replace(/ \d+$/, "")) : wish;
    out = [...out, { session, name }];
  }
  return out;
}

/**
 * The thread's agents by first appearance, those the window did not number before names were kept last; each folder
 * where it last wrote from. Read from the stored messages alone: who is live now never moves another agent's number.
 */
function agentsOf(messages: readonly Named[], at: NameContext): Entering[] {
  const stored = { ...at, folderOf: () => undefined };
  const slots: Entering[] = [];
  for (const older of [true, false]) for (const message of messages) for (const one of enteringSessions(message, stored, older)) if (!slots.some((slot) => slot.session === one.session)) slots.push(one);
  for (const slot of slots) {
    const wrote = messages.findLast((message) => message.author.kind === "agent" && message.author.session === slot.session);
    const there = (wrote?.author.kind === "agent" && wrote.author.machine_project) || messages.flatMap((message) => message.tags ?? []).findLast((tag) => tag.session === slot.session)?.machine_project || wrote?.from_project?.name;
    slot.folder = !there || there === at.project ? null : there;
  }
  return slots;
}

/** Those of `slots` whose conversation goes on from another's go by its name, and hold their own number (`was`), so nobody else's depends on the link. */
function goingOn(names: readonly InboxAgentName[], slots: readonly Entering[]): readonly InboxAgentName[] {
  return names.map((one) => {
    const came = slots.find((slot) => slot.session === one.session)?.came ?? [];
    const before = names.find((other) => other !== one && came.includes(other.session));
    return before && before.name !== one.name ? { session: one.session, name: before.name, was: [...(one.was ?? []), one.name] } : one;
  });
}

type Told = readonly { session: string; name: string }[];

/** A thread from before names were kept: numbered as the window did, but for those of `told` (its swarm's members). */
export function namesOfOlder(messages: readonly Named[], at: NameContext, told: Told = []): readonly InboxAgentName[] {
  const slots = agentsOf(messages, at);
  const out: InboxAgentName[] = told.map(({ session, name }) => ({ session, name }));
  const used = new Map<string, number>();
  const names = slots.map((slot) => {
    const folders = new Set(slots.filter((one) => one.agent === slot.agent).map((one) => one.folder));
    const base = folders.size > 1 ? `${slot.agent} (${slot.folder ?? at.project})` : slot.agent;
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    return { session: slot.session, base, name: n > 1 ? `${base} ${n}` : base };
  });
  const rest = names.filter((one) => !told.some((member) => member.session === one.session));
  const kept = rest.filter((one) => !taken(out, one.name));
  out.push(...kept.map(({ session, name }) => ({ session, name })));
  for (const { session, base } of rest) if (!out.some((one) => one.session === session)) out.push({ session, name: freeAgentName(out, base) });
  return goingOn(out, slots.filter((slot) => !told.some((member) => member.session === slot.session)));
}

/** Kept names with every agent an older Inbox let in since, oldest first: a start it settled keeps its name, a swarm's member the one it was told while that is free. */
export function namesWithMissed(names: readonly InboxAgentName[], messages: readonly Named[], at: NameContext, told: Told = []): readonly InboxAgentName[] {
  let out = names;
  const has = (session: string) => out.some((one) => one.session === session);
  for (const { launch, to } of messages) if (launch && to && !has(to.session)) out = agentNameMoved(out, `launch:${launch.id}`, to.session, false);
  const missed = messages.every((message) => enteringSessions(message, at).every((agent) => has(agent.session))) ? [] : agentsOf(messages, at).filter((one) => !has(one.session));
  for (const one of missed) {
    const member = told.find((other) => other.session === one.session);
    out = withEntering(out, [{ ...one, came: [], ...(member ? { wish: member.name } : {}) }]);
  }
  out = goingOn(out, missed.filter((one) => !told.some((member) => member.session === one.session)));
  for (const { session, name } of told) if (!has(session)) out = [...out, { session, name: freeAgentName(out, name) }];
  return out;
}

/** An agent goes by a new name, under every session it had: the one it had stays its own. */
export function renamedAgent(names: readonly InboxAgentName[], session: string, name: string): readonly InboxAgentName[] {
  const had = names.find((one) => one.session === session);
  if (!had || had.name === name) return names;
  return names.map((one) => (one.name !== had.name ? one : { session: one.session, name, was: [...(one.was ?? []).filter((was) => !sameAgentName(was, name)), one.name] }));
}

/** `to` stands in for `from`: the same agent under another session. `both`: what `from` wrote stays under its name. */
export function agentNameMoved(names: readonly InboxAgentName[], from: string, to: string, both: boolean): readonly InboxAgentName[] {
  const had = names.find((one) => one.session === from);
  if (!had || from === to) return names;
  const now = names.find((one) => one.session === to);
  const was = [...(had.was ?? []), ...(now ? [...(now.was ?? []), now.name] : [])].filter((name) => !sameAgentName(name, had.name));
  const moved = { session: to, name: had.name, ...(was.length > 0 ? { was } : {}) };
  return names.filter((one) => one !== now).flatMap((one) => (one !== had ? [one] : both ? [had, moved] : [moved]));
}

/** Whether `name` is what `session` is called there now, or was. */
export const agentAnswersTo = (names: readonly InboxAgentName[], session: string, name: string): boolean => {
  const one = names.find((entry) => entry.session === session);
  return !!one && (sameAgentName(one.name, name) || !!one.was?.some((was) => sameAgentName(was, name)));
};
