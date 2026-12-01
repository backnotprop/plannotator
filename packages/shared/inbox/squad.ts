/**
 * Squad's rules (docs/agent-guides/inbox-squad.md): who joins, who is told what, and what an agent reads back. The
 * store keeps the record and the ghost thread (store.ts, "Squad"); the server's route calls these
 * (packages/server/inbox-squad-route.ts), for `plannotator inbox squad` and for the window.
 *
 * Every word an agent reads from the command is in SQUAD_WORDS (DRAFT: the owner approves them before merge).
 */

import { inboxAgentName, type InboxMessage, type InboxTag } from "@plannotator/core/inbox-types";
import { INBOX_SQUAD_PLAN_MAX, sanitizeSquadDoing, type InboxSquadMember, type InboxSquadMemberWire, type InboxSquadPlan, type InboxSquadPlanPart, type InboxSquadRecord, type InboxThreadSquad } from "@plannotator/core/inbox-squad-types";
import { InboxError } from "./schema";
import type { InboxStore } from "./store";
import { inboxMessageStartsSquad } from "./squad-start";

/** Who runs the command: its session, and, through a linked computer's door, that computer. */
export interface SquadCaller {
  session: string;
  host: string | null;
  name: string | null;
  machine?: string | null;
  machine_name?: string | null;
}

/** A member's live state, as this Inbox knows it (null: not known). */
export type SquadLiveState = (member: { session: string; machine?: string | null }, threadId: string) => "working" | "idle" | "waiting" | null;

/** The longest `squad say`. */
export const SQUAD_SAY_MAX = 20_000;
/** How many ghost messages `squad join` prints, and how long each may be there. */
const JOIN_GHOST_LINES = 10;
const JOIN_GHOST_CHARS = 400;

/** Every line an agent reads from `plannotator inbox squad` (DRAFT, awaiting the owner). */
export const SQUAD_WORDS = {
  off: "Squad is off in this Inbox (experimental: PLANNOTATOR_EXPERIMENTAL=squad).",
  notSquad: (thread: string) => `Thread ${thread} has no squad. The person starts a squad from New message.`,
  turnedOff: (thread: string) => `The person turned off the squad of thread ${thread}.`,
  notJoined: "You have not joined a squad. Join first: plannotator inbox squad join <thread>.",
  several: (threads: string[]) => `You are in ${threads.length} squads: add --thread <id> (one of ${threads.join(", ")}).`,
  nameTaken: (name: string) => `${name} is taken in this squad: pick another with --as.`,
  noSuchMember: (name: string, names: string[]) => `No member is named ${name}.${names.length ? ` Members: ${names.join(", ")}.` : ""}`,
  notYourself: "--to names another member, not you.",
  emptySay: "Write what to say.",
  tooLong: `Too long: at most ${SQUAD_SAY_MAX} characters.`,
  emptyDoing: "Write one line of what you are doing.",
  joined: (name: string, thread: string, again: boolean) => `${again ? "Already in" : "Joined"} the squad of thread ${thread} as ${name}.`,
  next: 'Next: `squad propose "<plan>"` puts the plan, or your part of it, in the thread; `squad doing "<one line>"` now and when it changes; `squad status` shows every member; `squad say "<text>" [--to <name>]` talks to them; `squad leave` when you are done.',
  said: (to: string) => `Said to ${to} in the ghost thread.`,
  saidAlone: "Said in the ghost thread. No other agent has joined yet: they read it when they join.",
  doing: (line: string) => `Your status: ${line}`,
  left: (thread: string) => `You left the squad of thread ${thread}.`,
  notIn: (thread: string) => `You were not in the squad of thread ${thread}. Nothing changed.`,
  /** The refusal for an agent the person removed from the squad's thread, on any squad command there (approved as a CLI refusal line). */
  removed: "The person removed you from this squad, so nothing was written. You are back in it only if the person adds you again.",
  ghostNone: "Ghost thread: no messages yet.",
  ghostLatest: (shown: number, all: number) => (shown === all ? `Ghost thread (${all}):` : `Ghost thread, the latest ${shown} of ${all}:`),
  /** The wake's first line for a ghost message (one line, at most 300 characters). */
  proposed: (thread: string, lines: number, first: boolean) =>
    first
      ? `Proposed: the plan is in thread ${thread} as your reply, ${lines} line${lines === 1 ? "" : "s"}. Work has started; the person changes it by replying there.`
      : `Added to the plan in thread ${thread}: ${lines} line${lines === 1 ? "" : "s"}. A line for a name already in it replaced that line.`,
  emptyPlan: 'Write the plan: one line per agent, "- <name>: <what it will do>", an indented line for a sub-agent.',
  planLine: (n: number) => `Line ${n}: write "- <name>: <what it will do>".`,
  planFull: (max: number) => `A plan holds at most ${max} lines.`,
  wake: (from: string, to: string = from) => `${from} wrote in the squad's ghost thread. Answer only if it asks something or you have something they need: plannotator inbox squad say "<text>" --to ${to}. Never reply only to acknowledge.`,
  wakePerson: "The person wrote to the squad in the ghost thread. Answer with plannotator inbox squad say; ask the person in the thread itself.",
};

const refuse = (code: string, message: string) => new InboxError(code, message);

/** The thread a thread, message or ghost thread id names (a ghost thread's is its parent's). */
export function squadThreadOf(store: InboxStore, ref: string): string {
  const message = store.message(ref.trim());
  if (!message) throw refuse("thread_not_found", `No thread ${ref}.`);
  return store.ghostParentOf(message.thread_id) ?? message.thread_id;
}

/** The squad a caller means: the thread it named, else the one squad it is in. */
export function callerSquadThread(store: InboxStore, caller: SquadCaller, thread?: string | null): string {
  if (thread) return squadThreadOf(store, thread);
  const mine = store.allSquads().filter((squad) => squad.on && squad.members.some((m) => m.session === caller.session) && !store.squadRemoved(squad.thread_id).has(caller.session));
  if (mine.length === 0) {
    const out = store.allSquads().some((squad) => squad.on && squad.members.some((m) => m.session === caller.session));
    throw out ? refuse("removed_from_squad", SQUAD_WORDS.removed) : refuse("not_in_squad", SQUAD_WORDS.notJoined);
  }
  if (mine.length > 1) throw refuse("several_squads", SQUAD_WORDS.several(mine.map((squad) => squad.thread_id)));
  return mine[0]!.thread_id;
}

/** A thread's squad, on, or the refusal. */
function onSquad(store: InboxStore, threadId: string): InboxSquadRecord {
  const squad = store.squadOf(threadId);
  if (!squad) throw refuse("not_a_squad", SQUAD_WORDS.notSquad(threadId));
  if (!squad.on) throw refuse("squad_off", SQUAD_WORDS.turnedOff(threadId));
  return squad;
}

/** Start (or turn back on) the squad of `threadId`, with its ghost thread. */
export function startSquad(store: InboxStore, threadId: string): InboxSquadRecord {
  const root = store.message(threadId);
  if (!root || root.thread_id !== threadId || store.ghostParentOf(threadId)) throw refuse("thread_not_found", `No thread ${threadId}.`);
  const was = store.squadOf(threadId);
  if (was?.on && was.ghost_id && store.message(was.ghost_id)) return was;
  const ghost = store.ghostThreadFor(threadId);
  const at = new Date().toISOString();
  // Turned back on: the store stamps `on_seq`, so what was said before waits for nobody (no burst of old wakes).
  return store.writeSquad({ id: threadId, thread_id: threadId, project_id: root.project_id, on: true, ghost_id: ghost.id, members: was?.members ?? [], person_seen_at: was?.person_seen_at ?? null, on_seq: was?.on_seq ?? null, started_at: was?.started_at ?? at, updated_at: at });
}

/** Turn a thread's squad on or off (the person's Turn off). Off keeps its members and ghost thread. */
export function setSquadOn(store: InboxStore, threadId: string, on: boolean): InboxSquadRecord | null {
  if (on) return startSquad(store, threadId);
  const squad = store.squadOf(threadId);
  return squad && squad.on ? store.writeSquad({ ...squad, on: false }) : squad;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The longest member name, `--as` or the host's own. */
export const SQUAD_NAME_MAX = 60;

/** A member name: one clean line, at most `max` characters. */
const memberName = (text: string, max = SQUAD_NAME_MAX) => [...sanitizeSquadDoing(text)].slice(0, max).join("").trim();

/** `squad join`: the caller is in, once (again: its name or parent updated). */
export function joinSquad(store: InboxStore, threadId: string, caller: SquadCaller, options: { as?: string | null; for?: string | null } = {}): { squad: InboxSquadRecord; member: InboxSquadMember; again: boolean } {
  // The join line is handed from the root's own words (inbox-squad-wake.ts), so a join can come before the Inbox has
  // written the record: a root that starts a squad starts it here.
  const root = store.message(threadId);
  if (!store.squadOf(threadId) && root && root.thread_id === threadId && inboxMessageStartsSquad(root)) startSquad(store, threadId);
  const squad = onSquad(store, threadId);
  // Removed by the person: out until the person adds it again (Add an agent, or any message of theirs to it).
  if (store.squadRemoved(threadId).has(caller.session)) throw refuse("removed_from_squad", SQUAD_WORDS.removed);
  const others = squad.members.filter((m) => m.session !== caller.session);
  const existing = squad.members.find((m) => m.session === caller.session) ?? null;
  const asked = options.as ? memberName(options.as) : "";
  // The host's own name (a session's title can run long): one clean line of at most SQUAD_NAME_MAX, its number too.
  const given = memberName(inboxAgentName({ kind: "agent", host: caller.host, name: caller.name })) || inboxAgentName({ kind: "agent", host: caller.host, name: null });
  let name = asked || existing?.name || given;
  if (asked && others.some((m) => sameName(m.name, asked))) throw refuse("name_taken", SQUAD_WORDS.nameTaken(asked));
  if (!asked && !existing) for (let n = 2; others.some((m) => sameName(m.name, name)); n++) name = `${memberName(given, SQUAD_NAME_MAX - String(n).length - 1)} ${n}`;
  let parent: string | null = existing?.for ?? null;
  if (options.for) {
    const of = others.find((m) => sameName(m.name, options.for!));
    if (!of) throw refuse("member_not_found", SQUAD_WORDS.noSuchMember(options.for, others.map((m) => m.name)));
    parent = of.name;
  }
  const member: InboxSquadMember = {
    session: caller.session,
    host: caller.host,
    name,
    ...(caller.machine ? { machine: caller.machine, machine_name: caller.machine_name ?? null } : {}),
    ...(parent ? { for: parent } : {}),
    joined_at: existing?.joined_at ?? new Date().toISOString(),
    doing: existing?.doing ?? null,
  };
  const changed = !existing || JSON.stringify(existing) !== JSON.stringify(member);
  const next = changed ? store.writeSquad({ ...squad, members: [...others, member].sort((a, b) => a.joined_at.localeCompare(b.joined_at)) }) : squad;
  return { squad: next, member, again: !!existing };
}

/** `squad leave`. */
export function leaveSquad(store: InboxStore, threadId: string, session: string): boolean {
  const squad = store.squadOf(threadId);
  if (!squad || !squad.members.some((m) => m.session === session)) return false;
  store.writeSquad({ ...squad, members: squad.members.filter((m) => m.session !== session) });
  return true;
}

/** The caller as a member, or the refusal (one the person removed is refused as removed). */
function memberOf(store: InboxStore, squad: InboxSquadRecord, session: string): InboxSquadMember {
  const member = squad.members.find((m) => m.session === session);
  if (store.squadRemoved(squad.thread_id).has(session)) throw refuse("removed_from_squad", SQUAD_WORDS.removed);
  if (!member) throw refuse("not_in_squad", SQUAD_WORDS.notJoined);
  return member;
}

/** The members the person has not removed from the thread. */
function inSquad(store: InboxStore, squad: InboxSquadRecord): InboxSquadMember[] {
  const removed = store.squadRemoved(squad.thread_id);
  return removed.size === 0 ? squad.members : squad.members.filter((m) => !removed.has(m.session));
}

/** `squad doing`: the caller's one line, cleaned. */
export function setSquadDoing(store: InboxStore, threadId: string, session: string, text: string): string {
  const squad = onSquad(store, threadId);
  memberOf(store, squad, session);
  const line = sanitizeSquadDoing(text);
  if (!line) throw refuse("validation_error", SQUAD_WORDS.emptyDoing);
  const at = new Date().toISOString();
  store.writeSquad({ ...squad, members: squad.members.map((m) => (m.session === session ? { ...m, doing: { text: line, at } } : m)) });
  return line;
}

/** A proposal's lines: the lines that are not list items are its one-line summary; each item is one agent's part. */
export function parseSquadPlan(text: string, proposer: string): { summary: string | null; parts: { who: string; does: string; for: string | null }[] } {
  const parts: { who: string; does: string; for: string | null }[] = [];
  const summary: string[] = [];
  let parent: string | null = null;
  text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .forEach((raw, i) => {
      if (raw.trim() === "") return;
      const item = /^(\s*)(?:[-*•]|\d+[.)])\s+(.*)$/.exec(raw);
      if (!item) return void summary.push(raw.trim());
      const colon = item[2]!.indexOf(":");
      // Markdown emphasis around the name ("**Codex**: …", "**Codex:** …") is not part of it.
      const who = colon > 0 ? memberName(item[2]!.slice(0, colon).replace(/[*_`]/g, "")) : "";
      const does = colon > 0 ? sanitizeSquadDoing(item[2]!.slice(colon + 1).replace(/^[\s*_]+/, "")) : "";
      if (!who || !does) throw refuse("validation_error", SQUAD_WORDS.planLine(i + 1));
      // Indented: a sub-agent of the line above it, else of the agent proposing.
      if (item[1]!.length > 0) return void parts.push({ who, does, for: parent ?? proposer });
      parts.push({ who, does, for: null });
      parent = who;
    });
  return { summary: sanitizeSquadDoing(summary.join(" ")) || null, parts };
}

/** The plan as plain words: the card message's body, for any reader that does not draw the card. */
export function squadPlanText(plan: Pick<InboxSquadPlan, "summary" | "parts">): string {
  const top = plan.parts.filter((p) => !p.for || !plan.parts.some((o) => sameName(o.who, p.for!)));
  const lines: string[] = [];
  for (const part of top) {
    lines.push(`- ${part.who}: ${part.does}`);
    for (const sub of plan.parts.filter((p) => p !== part && p.for && sameName(p.for, part.who))) lines.push(`  - ${sub.who}: ${sub.does}`);
  }
  return [plan.summary ? `Squad plan: ${plan.summary}` : "Squad plan", lines.join("\n")].filter(Boolean).join("\n\n");
}

/**
 * `squad propose`: the caller's plan lines go into the squad's one plan. The first proposal writes the plan card in the
 * thread, as the caller's reply to the person's latest message (`squad_plan`); later ones (another agent adding its
 * part, or one changing its line) change the plan the card draws, never a second card. A line for a name already in
 * the plan replaces that line; a summary given replaces the summary.
 */
export function proposeSquad(store: InboxStore, threadId: string, caller: SquadCaller, text: string, wakes = false): { plan: InboxSquadPlan; lines: number; first: boolean } {
  const squad = onSquad(store, threadId);
  const me = memberOf(store, squad, caller.session);
  const asked = parseSquadPlan(text, me.name);
  if (asked.parts.length === 0 && !asked.summary) throw refuse("validation_error", SQUAD_WORDS.emptyPlan);
  const at = new Date().toISOString();
  const was = squad.plan && store.message(squad.plan.message_id) ? squad.plan : null;
  const parts: InboxSquadPlanPart[] = [...(was?.parts ?? [])];
  for (const part of asked.parts) {
    const line: InboxSquadPlanPart = { who: part.who, does: part.does, ...(part.for ? { for: part.for } : {}), by: me.name, at };
    const i = parts.findIndex((p) => sameName(p.who, part.who));
    if (i >= 0) parts[i] = line;
    else parts.push(line);
  }
  if (parts.length > INBOX_SQUAD_PLAN_MAX) throw refuse("validation_error", SQUAD_WORDS.planFull(INBOX_SQUAD_PLAN_MAX));
  const summary = asked.summary ?? was?.summary ?? null;
  let messageId = was?.message_id ?? null;
  if (!messageId) {
    const root = store.message(threadId)!;
    const ids = store.threadMessageIds(threadId);
    // The reply to the person's latest words: the message the agents were handed.
    const answers = [...ids].reverse().find((id) => store.message(id)?.author.kind === "person") ?? threadId;
    const author: Extract<InboxMessage["author"], { kind: "agent" }> = { kind: "agent", host: caller.host, session: caller.session, name: me.name, ...(caller.machine ? { machine: caller.machine, ...(caller.machine_name ? { machine_name: caller.machine_name } : {}) } : {}) };
    messageId = store.sendMessage({ author, body: squadPlanText({ summary, parts }), squad_plan: true, project_id: root.project_id, reply_to: answers, ...(wakes ? { wakes: true } : {}) }).message.id;
  }
  const plan: InboxSquadPlan = { ...(summary ? { summary } : {}), parts, message_id: messageId, at: was?.at ?? at };
  store.writeSquad({ ...(store.squadOf(threadId) ?? squad), plan });
  return { plan, lines: asked.parts.length, first: !was };
}

const tagOfMember = (m: InboxSquadMember): InboxTag => ({ host: m.host, session: m.session, name: m.name, wakes: true, ...(m.machine ? { machine: m.machine } : {}) });

/**
 * `squad say` (an agent, `from` its session) or the ghost pane's box (the person, `from` null): words in the ghost
 * thread for every other member, or the one `to` names. Delivered only to members (store.ts `pendingFor`).
 */
export function saySquad(store: InboxStore, threadId: string, from: SquadCaller | null, text: string, to?: string | null, key: string | null = null): { message: InboxMessage; to: string | null; alone: boolean } {
  const squad = onSquad(store, threadId);
  const words = text.trim();
  if (!words) throw refuse("validation_error", SQUAD_WORDS.emptySay);
  if (words.length > SQUAD_SAY_MAX) throw refuse("validation_error", SQUAD_WORDS.tooLong);
  const me = from ? memberOf(store, squad, from.session) : null;
  // "To everyone" is the members the person has not removed.
  const others = inSquad(store, squad).filter((m) => m.session !== from?.session);
  let targets = others;
  if (to) {
    if (me && sameName(me.name, to)) throw refuse("validation_error", SQUAD_WORDS.notYourself);
    const one = others.find((m) => sameName(m.name, to) || m.session === to);
    if (!one) throw refuse("member_not_found", SQUAD_WORDS.noSuchMember(to, others.map((m) => m.name)));
    targets = [one];
  }
  const ghost = squad.ghost_id && store.message(squad.ghost_id) ? squad.ghost_id : startSquad(store, threadId).ghost_id!;
  const author: InboxMessage["author"] = from
    ? { kind: "agent", host: from.host, session: from.session, name: me!.name, ...(from.machine ? { machine: from.machine, ...(from.machine_name ? { machine_name: from.machine_name } : {}) } : {}) }
    : { kind: "person" };
  // `key`: a held say from a linked computer (inbox-squad-far.ts), written once however often it is sent.
  const message = store.writeGhostMessage(ghost, author, words, targets.map(tagOfMember), from ? key : null);
  return { message, to: to ? targets[0]!.name : null, alone: targets.length === 0 };
}

/** The person looked at the ghost thread: its count goes to zero. */
export function markGhostSeen(store: InboxStore, threadId: string): void {
  const squad = store.squadOf(threadId);
  if (squad) store.writeSquad({ ...squad, person_seen_at: new Date().toISOString() });
}

/** The sessions the thread is addressed to (New message's `to` and every tag the person gave), each once. */
function addressed(store: InboxStore, threadId: string): { session: string; host: string | null; name: string; machine: string | null }[] {
  const out = new Map<string, { session: string; host: string | null; name: string; machine: string | null }>();
  for (const id of store.threadMessageIds(threadId)) {
    const message = store.message(id);
    if (!message || message.author.kind !== "person") continue;
    // `machine`: an agent on a linked computer (its tag, or a hand-off's `to`); absent for this computer's.
    const add = (session: string, host: string | null, name: string | null | undefined, machine: string | undefined) => {
      if (!out.has(session)) out.set(session, { session, host, name: name || inboxAgentName({ kind: "agent", host, name: null }), machine: machine ?? null });
    };
    if (message.to) add(message.to.session, message.to.host, null, message.to.machine);
    for (const tag of message.tags ?? []) add(tag.session, tag.host, tag.label ?? tag.name, tag.machine);
  }
  return [...out.values()];
}

/**
 * `InboxThread.squad`: the members (joined first, then the agents the thread names that have not joined), the count and
 * the plan. `nameOf`: a linked computer's name, so an agent there that has not joined says its own computer. A member on
 * a linked computer whose name is not known carries `machine_name: null` (absent: the thread's own computer), so the
 * window never names this computer for it.
 */
export function squadWire(store: InboxStore, threadId: string, live: SquadLiveState, nameOf?: (machine: string) => string | null): InboxThreadSquad | undefined {
  const squad = store.squadOf(threadId);
  if (!squad) return undefined;
  // One the person removed is in neither list until the person adds it again (its ghost words stay).
  const removed = store.squadRemoved(threadId);
  const joined: InboxSquadMemberWire[] = inSquad(store, squad).map((m) => ({
    session: m.session,
    host: m.host,
    name: m.name,
    ...(m.machine_name || m.machine ? { machine_name: m.machine_name || (nameOf?.(m.machine!) ?? null) } : {}),
    ...(m.for ? { for: m.for } : {}),
    joined: true,
    state: live(m, threadId),
    doing: m.doing ?? null,
  }));
  const waiting = addressed(store, threadId).filter((a) => !squad.members.some((m) => m.session === a.session) && !removed.has(a.session));
  const seen = squad.person_seen_at ?? "";
  const unread = squad.ghost_id ? store.ghostMessages(squad.ghost_id).filter((m) => m.author.kind === "agent" && m.created_at > seen).length : 0;
  return {
    on: squad.on,
    ghost_id: squad.ghost_id,
    members: [
      ...joined,
      ...waiting.map((a) => {
        return { session: a.session, host: a.host, name: a.name, ...(a.machine ? { machine_name: nameOf?.(a.machine) ?? null } : {}), joined: false, state: live(a, threadId), doing: null };
      }),
    ],
    ghost_unread: unread,
    ...(squad.plan && store.message(squad.plan.message_id) ? { plan: squad.plan } : {}),
  };
}

/** A member's line in `squad status` and `squad join`: name, where, state, doing and when. */
function memberLine(m: InboxSquadMemberWire, now: number): string {
  const where = m.machine_name ? `on ${m.machine_name}` : "on the thread's computer";
  const state = !m.joined ? "not joined yet" : (m.state ?? "state not known");
  const doing = m.doing ? `: ${m.doing.text} (${ago(m.doing.at, now)})` : "";
  return `- ${m.name}${m.for ? ` (for ${m.for})` : ""}, ${where}, ${state}${doing}`;
}

function ago(at: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(at)) / 1000));
  if (!Number.isFinite(s)) return at;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} d ago`;
}

/** `squad status`'s text. */
export function squadStatusText(threadId: string, wire: InboxThreadSquad, now = Date.now()): string {
  return [`Squad of thread ${threadId}${wire.on ? "" : " (turned off)"}: ${wire.members.length} member${wire.members.length === 1 ? "" : "s"}.`, ...wire.members.map((m) => memberLine(m, now))].join("\n");
}

/** `squad join`'s text: who is in, the ghost thread's latest words, and what to run next. */
export function squadJoinText(store: InboxStore, threadId: string, wire: InboxThreadSquad, name: string, again: boolean, now = Date.now()): string {
  const ghost = wire.ghost_id ? store.ghostMessages(wire.ghost_id) : [];
  const latest = ghost.slice(-JOIN_GHOST_LINES).map((m) => {
    const from = m.author.kind === "agent" ? (m.author.name ?? inboxAgentName(m.author)) : "The person";
    const to = (m.tags ?? []).length === 1 ? (m.tags![0]!.name ?? "one member") : "everyone";
    const body = m.body.length > JOIN_GHOST_CHARS ? `${m.body.slice(0, JOIN_GHOST_CHARS)}…` : m.body;
    return `- ${from} to ${to}, ${ago(m.created_at, now)}: ${body.replace(/\s*\n\s*/g, " ")}`;
  });
  return [
    SQUAD_WORDS.joined(name, threadId, again),
    squadStatusText(threadId, wire, now),
    ghost.length === 0 ? SQUAD_WORDS.ghostNone : [SQUAD_WORDS.ghostLatest(latest.length, ghost.length), ...latest].join("\n"),
    SQUAD_WORDS.next,
  ].join("\n\n");
}
