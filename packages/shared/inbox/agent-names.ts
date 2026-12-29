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
}

type Named = Pick<InboxMessage, "author" | "to" | "tags" | "started_by_person" | "started_with" | "from_project" | "handoff" | "coordinator_note">;

/** `project`: the thread's own. `folderOf`: a live session's project's name when it is not the thread's, null when it is, undefined when not known. */
export interface NameContext {
  project: string;
  folderOf: (session: string) => string | null | undefined;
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
    out.push({ session, agent, folder: known === at.project ? null : known, ...(wish ? { wish } : {}) });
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
  for (const { session, agent, folder, wish } of entering) {
    if (out.some((one) => one.session === session)) continue;
    const kin = out.some((one) => one.name === agent || one.name.startsWith(`${agent} `) || one.was?.some((was) => was === agent || was.startsWith(`${agent} `)));
    const base = folder && kin ? `${agent} (${folder})` : agent;
    const name = !wish ? freeAgentName(out, base) : taken(out, wish) ? freeAgentName(out, wish === agent ? agent : wish.replace(/ \d+$/, "")) : wish;
    out = [...out, { session, name }];
  }
  return out;
}

/** A thread from before names were kept: numbered as the window did, but for those of `told` (its swarm's members). */
export function namesOfOlder(messages: readonly Named[], at: NameContext, told: readonly { session: string; name: string }[] = []): readonly InboxAgentName[] {
  const slots: Entering[] = [];
  for (const older of [true, false]) for (const message of messages) for (const one of enteringSessions(message, at, older)) if (!slots.some((slot) => slot.session === one.session)) slots.push(one);
  // Its folder is where it last wrote from, as the window reads it.
  for (const slot of slots) {
    if (at.folderOf(slot.session) !== undefined) continue;
    const wrote = messages.findLast((message) => message.author.kind === "agent" && message.author.session === slot.session);
    const there = (wrote?.author.kind === "agent" && wrote.author.machine_project) || messages.flatMap((message) => message.tags ?? []).findLast((tag) => tag.session === slot.session)?.machine_project || wrote?.from_project?.name;
    slot.folder = !there || there === at.project ? null : there;
  }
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
  return out;
}

/** A session goes by a new name: the one it had stays its own. */
export function renamedAgent(names: readonly InboxAgentName[], session: string, name: string): readonly InboxAgentName[] {
  return names.map((one) => (one.session !== session || one.name === name ? one : { session, name, was: [...(one.was ?? []).filter((was) => !sameAgentName(was, name)), one.name] }));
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
