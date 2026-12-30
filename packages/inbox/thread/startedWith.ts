/**
 * The messages that carry a reply's words to the new agents it started (`started_with`): the thread is drawn without
 * them, each a line under its reply (components/StartedLines.tsx), and an agent's answer to one answers the reply. One
 * whose reply is not there stays a message of its own, with its line under it: a running agent is never out of sight.
 */
import { nameOfSession, type NameOf } from './authorNameContext';
import { inboxLaunchInOrca, inboxLaunchInT3, type InboxMessageWire, type InboxThread } from '@plannotator/core/inbox-types';

export interface ThreadWithStarts {
  thread: InboxThread;
  starts: ReadonlyMap<string, readonly InboxMessageWire[]>;
}

export interface StartedAgent {
  session: string;
  host: string | null;
  /** What the reply's words call it, without their "New ". */
  name: string;
}

export const startedName = (label: string) => label.replace(/^New /, '');
/** What a "started …" line calls an agent: the thread's name for it, where its computer keeps one. */
export const startedNow = (nameOf: NameOf, kept: boolean, host: string | null, session: string | undefined, label: string) => (kept && session && nameOfSession(nameOf, host, session)) || startedName(label);

/** The agents a message started: a reply's (`started`), or the one its words went to (`started_with`). */
export function startsOf({ started, started_with: own, to }: InboxMessageWire): StartedAgent[] {
  const all = [...(started ?? []), ...(own && to ? [{ session: to.session, host: to.host, label: own.label }] : [])];
  return all.filter((s) => s.session && s.label).map((s) => ({ session: s.session, host: s.host, name: startedName(s.label) }));
}

const NONE: ReadonlyMap<string, readonly InboxMessageWire[]> = new Map();
/** T3 Code and Orca are given the words as they start it. */
const hasWords = ({ delivery, read_by_agent, launch }: InboxMessageWire) => !!delivery || !!read_by_agent || (!!launch && (inboxLaunchInT3(launch) || inboxLaunchInOrca(launch)));
const split = new WeakMap<InboxThread, ThreadWithStarts>();

export function threadWithStarts(thread: InboxThread): ThreadWithStarts {
  if (!thread.messages.some((m) => m.started_with)) return { thread, starts: NONE };
  const known = split.get(thread);
  if (known) return known;
  const starts = new Map<string, InboxMessageWire[]>();
  const replyOf = new Map<string, string>();
  const here = new Set(thread.messages.map((m) => m.id));
  for (const message of thread.messages) {
    if (!message.started_with) continue;
    const under = !message.started_with.own && here.has(message.started_with.reply) ? message.started_with.reply : message.id;
    if (under !== message.id) replyOf.set(message.id, under);
    starts.set(under, [...(starts.get(under) ?? []), message]);
  }
  // Without a kept name the heads number by who writes first, so a line says what its reply's words did (`startedNow`).
  const kept = thread.messages.some((m) => m.agent_names) ? { kept: true as const } : {};
  const messages = thread.messages
    .filter((m) => !replyOf.has(m.id))
    .map((m) => (m.reply_to && replyOf.has(m.reply_to) ? { ...m, reply_to: replyOf.get(m.reply_to)! } : m))
    .map((m) => (starts.has(m.id) && !m.started_with ? { ...m, started: starts.get(m.id)!.map((s) => ({ label: s.started_with!.label, host: s.to?.host ?? null, session: s.to?.session ?? '', ...(hasWords(s) ? { has: true as const } : {}), ...kept })) } : m));
  const next = { thread: { ...thread, messages }, starts };
  split.set(thread, next);
  return next;
}
