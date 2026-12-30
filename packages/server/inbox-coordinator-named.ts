/**
 * Any coordinator, read by whoever asks on this computer (docs/agent-guides/inbox-coordinator.md, "From outside"):
 * `plannotator inbox coordinators`, and the coordinator's own reading commands with `--of <name or id>`. Through the
 * commands' route (inbox-coordinator-agent.ts), so a coordinator reads itself and others read it in the same words.
 *
 * - Another agent may also act on it (`actsOnCoordinator`): the command runs as the coordinator's own, under the person's
 *   same rules, and the coordinator's activity names that agent. Never a shell that names no agent.
 * - Nothing a reader does shows on the coordinator: its events stay new, its session is not taken to be at work.
 * - A coordinator that lives on a linked computer is read there, by its own Inbox (`op: "command"` of the linked door,
 *   inbox-coordinator-linked.ts), so the answer is the one that computer gives.
 */
import type { InboxCoordinator, InboxCoordinatorSwitching } from "@plannotator/shared/inbox/coordinator-types";
import { COORDINATOR_ID_RE, isLiveCoordinator, isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { isCoordinatorManageVerb } from "./inbox-coordinator-manage";
import { summaryLinesShown } from "@plannotator/shared/inbox/coordinator-cleared";
import { cleanLine } from "@plannotator/shared/inbox/coordinator-fields";
import { goalOf, type CoordinatorGoalOut } from "@plannotator/shared/inbox/coordinator-asks";
import { ageWords, COORDINATOR_STATES, stateOf, threadName, threadOf, type CoordinatorThreadIn, type CoordinatorThreadOut } from "@plannotator/shared/inbox/coordinator-view";
import { shellQuoted } from "@plannotator/shared/inbox/thread-agents";
import { InboxError } from "@plannotator/shared/inbox/schema";

/** The commands anyone here may run with `--of`. `inbox` only to read it (`readsInbox`). */
const READS: ReadonlySet<string> = new Set(["coordinators", "list", "show", "steps", "person", "agent", "asks", "review", "inbox", "projects", "instructions", "usage", "agents", "reminders"]);
export const readsCoordinator = (ask: { verb: string; handled?: boolean; op?: string; steps?: string[] }): boolean =>
  READS.has(ask.verb) && ask.steps === undefined && !ask.handled && (ask.op === undefined || ask.op === "settings" || ask.op === "threads");

/** The commands another agent of the person's may run on it. The rest are how it speaks to the person, or waits. */
const ACTS: ReadonlySet<string> = new Set(["start", "send", "tell", "steps", "adopt", "release", "done", "quiet", "unquiet", "correct", "stop", "restart", "close", "ask", "answer", "plan", "pass-up", "take-back", "remind", "forget", "follow", "unfollow", "inbox", "join"]);
export const actsOnCoordinator = (ask: { verb: string }): boolean => ACTS.has(ask.verb);

/** The person's own presses on it, by command (inbox-coordinator-manage.ts): never by that coordinator, nor by an agent it holds. */
export const managesCoordinator = (ask: { verb: string }): boolean => isCoordinatorManageVerb(ask.verb);

/** What its activity says of a command that writes no line of its own. */
export function actedWords(ask: { verb: string; thread?: string; threads?: string[]; key?: string; state?: string; remove?: boolean; op?: string; handled?: boolean }): string {
  if (ask.verb === "ask") return ask.remove ? `Removed the goal ${ask.key}` : `Changed the goal ${ask.key}${ask.state ? `: ${ask.state}` : ""}`;
  if (ask.verb === "inbox") return ask.handled ? "Marked events handled" : `Ran inbox ${ask.op}`;
  const threads = ask.thread ? [ask.thread] : (ask.threads ?? []);
  return `Ran ${ask.verb}${threads.length ? ` on ${threads.join(", ")}` : ""}`;
}

/** Goals still worked on, and lines of what it did last, that one coordinator in full shows. */
const ACTIVITY_LINES = 10;
/** Threads named under each coordinator in the text of `coordinators --state`; its own `list` has them all. */
const MATCHING_LINES = 10;

/** A coordinator as `--of` finds it: here, or on a linked computer. */
export interface NamedCoordinator {
  id: string;
  name: string | null;
  /** Absent: this computer. */
  machine?: { id: string; name: string };
}

/** The one coordinator `named` means: its id, or its name whatever the case. */
/** `ended`: the ended ones. One is found by its id; by its name it is refused, with the id to read it by. */
export function namedCoordinator(named: string, all: readonly NamedCoordinator[], ended: readonly NamedCoordinator[] = []): NamedCoordinator {
  const wanted = named.trim();
  const label = (c: NamedCoordinator) => `${shellQuoted(c.name ?? "Coordinator")}${c.machine ? ` on ${c.machine.name}` : ""}`;
  const found = COORDINATOR_ID_RE.test(wanted) ? all.filter((c) => c.id === wanted) : all.filter((c) => c.name?.trim().toLowerCase() === wanted.toLowerCase());
  if (found.length === 1) return found[0]!;
  if (found.length > 1) throw new InboxError("several_coordinators", `More than one coordinator is named ${shellQuoted(wanted)}. Give its id: ${found.map((c) => `${c.id}${c.machine ? ` (on ${c.machine.name})` : ""}`).join(", ")}.`);
  const was = ended.find((c) => c.id === wanted || c.name?.trim().toLowerCase() === wanted.toLowerCase());
  if (was?.id === wanted) return was;
  if (was) throw new InboxError("coordinator_not_found", `${label(was)} has ended. To read it, give its id: ${was.id}.`);
  throw new InboxError("coordinator_not_found", `No running coordinator is ${shellQuoted(wanted)}. ${all.length ? `There ${all.length === 1 ? "is" : "are"}: ${all.slice(0, 20).map(label).join(", ")}${all.length > 20 ? ` and ${all.length - 20} more` : ""}. ` : ""}See them all: plannotator inbox coordinators.`);
}

export interface CoordinatorOverview {
  id: string;
  name: string | null;
  /** The linked computer it lives on; null: the one that was asked. */
  computer: string | null;
  /** That computer cannot be reached now: only what it last said is here. */
  away?: true;
  /** Its chat's thread. */
  chat: string;
  ended_at: string | null;
  agent: { host: string | null; doing: string | null } | null;
  /** How many of its threads are in each state, the ones marked done too; `quiet` counts those it put in Quiet, in no other count unless they need the person. Null: not known. */
  threads: Record<string, number> | null;
  goals: { open: number; "in-progress": number; complete: number } | null;
  reminders: number;
  summary: { text: string; at: string } | null;
  /** With `--state`: its threads in that state. */
  matching?: CoordinatorThreadOut[];
}

export const goalCounts = (c: Pick<InboxCoordinator, "asks">) => {
  const counts = { open: 0, "in-progress": 0, complete: 0 };
  for (const ask of c.asks ?? []) counts[ask.state] += 1;
  return counts;
};

export const inListState = (t: CoordinatorThreadIn, state: string | undefined, now: number): boolean =>
  state === undefined ? isLiveEntry(t.entry) : state === "quiet" ? !!t.entry.quiet_at && isLiveEntry(t.entry) : stateOf(t, now) === state;

/** One of this computer's coordinators. `threads`: each it has not released, done ones too. */
export function overviewOf(c: InboxCoordinator, input: { name: string | null; agent: CoordinatorOverview["agent"]; threads: readonly CoordinatorThreadIn[]; state?: string; now: number }): CoordinatorOverview {
  const counts: Record<string, number> = { ...Object.fromEntries([...COORDINATOR_STATES, "done"].map((state) => [state, 0])), quiet: 0 };
  for (const t of input.threads) {
    const state = stateOf(t, input.now);
    if (state !== "quiet") counts[state] = (counts[state] ?? 0) + 1;
    if (inListState(t, "quiet", input.now)) counts.quiet! += 1;
  }
  return {
    id: c.id,
    name: input.name,
    computer: null,
    chat: c.thread_id,
    ended_at: c.ended_at ?? null,
    agent: input.agent,
    threads: counts,
    goals: goalCounts(c),
    reminders: c.reminders?.length ?? 0,
    summary: summaryShown(c),
    ...(input.state ? { matching: input.threads.filter((t) => inListState(t, input.state, input.now)).map((t) => threadOf(t, input.now)) } : {}),
  };
}

/** Its summary as the person sees it: without the lines they cleared. Null: none left. */
function summaryShown(c: InboxCoordinator): CoordinatorOverview["summary"] {
  const lines = summaryLinesShown(c.summary, c.cleared);
  return c.summary && lines.length ? { ...c.summary, text: lines.join("\n") } : null;
}

/** A coordinator on a computer that is away, or too old to say more: what its record last said. */
export const overviewAway = (c: InboxCoordinator, computer: string): CoordinatorOverview => ({ id: c.id, name: c.name, computer, away: true, chat: c.thread_id, ended_at: c.ended_at ?? null, agent: c.chat_agent ? { host: c.chat_agent.host, doing: null } : null, threads: null, goals: goalCounts(c), reminders: c.reminders?.length ?? 0, summary: summaryShown(c) });

const n = (value: number) => value.toLocaleString("en-US");
const WORDS: Record<string, string> = { needs_person: "needs the person", in_review: "in review" };
const tally = (counts: Record<string, number>) =>
  Object.entries(counts)
    .filter(([state, count]) => count > 0 && state !== "quiet")
    .map(([state, count]) => `${n(count)} ${WORDS[state] ?? state}`)
    .join(", ") || "no threads";
const goalWords = (g: NonNullable<CoordinatorOverview["goals"]>) => {
  const total = g.open + g["in-progress"] + g.complete;
  return total ? `goals ${n(g.complete)} of ${n(total)} done` : "no goals";
};
export const overviewLine = (o: CoordinatorOverview): string =>
  [o.name ?? "Coordinator", o.id, o.computer && `on ${o.computer}${o.away ? " (away now)" : ""}`, o.agent?.host && `${o.agent.host}${o.agent.doing ? `, ${o.agent.doing}` : ""}`, o.ended_at ? "ended" : null, o.threads ? tally(o.threads) : "its threads are not known now", o.goals && goalWords(o.goals)].filter(Boolean).join(" · ");

/** `coordinators [--state]`. */
export function overviewsText(all: readonly CoordinatorOverview[], state: string | undefined): string {
  if (!all.length) return "No coordinators. The person makes one in the Inbox: New coordinator.";
  return all
    .flatMap((o) => {
      const under = o.matching ?? [];
      const more = under.length - MATCHING_LINES;
      return [
        overviewLine(o),
        ...(state && o.threads && !under.length ? [`  nothing ${WORDS[state] ?? state}`] : []),
        ...under.slice(0, MATCHING_LINES).map((t) => `  ${[t.id, t.state, t.name, t.agent.host, t.questions[0] && `asks: ${t.questions[0].prompt} (${t.questions[0].age})`, t.line?.text].filter(Boolean).join(" · ")}`),
        ...(more > 0 ? [`  ${n(more)} more: plannotator inbox coordinator --of ${o.id} list --state ${state}`] : []),
      ];
    })
    .join("\n");
}

/** `coordinators <name>`: one in full. Its threads and all its goals are `list`'s and `asks`'. */
export interface CoordinatorInFull extends CoordinatorOverview {
  project: string | null;
  instructions: { text: string; at: string } | null;
  settings: Record<string, unknown>;
  /** The session that runs it now; null: none yet. */
  session: string | null;
  /** Another agent was asked to take it over and has not yet: `starting`, or `failed` with why. Null: no switch under way. */
  switching: { agent: string; state: "starting" | "failed"; why: string | null } | null;
  /** Goals not complete. */
  goals_left: CoordinatorGoalOut[];
  pass: InboxCoordinator["pass"];
  /** What it did last, newest first. */
  activity: { at: string; kind: string; thread: string | null; text: string; by: string | null }[];
  created_at: string;
}

const switchWhy = (s: InboxCoordinatorSwitching): string | null =>
  !s.over ? null : s.run?.untrusted ? "the person has not trusted its folder. When they press Trust folder in the coordinator's chat, the switch goes on by itself" : s.run?.state === "stopped" ? "it was stopped" : (cleanLine(s.run?.cause, 200)?.replace(/\.$/, "") ?? null);

export function inFull(c: InboxCoordinator, overview: CoordinatorOverview, input: { project: string | null; session: string | null; switching: InboxCoordinatorSwitching | null; settings: Record<string, unknown>; threads: readonly CoordinatorThreadIn[] }): CoordinatorInFull {
  const names = new Map(input.threads.map((t) => [t.entry.thread_id, threadName(t)]));
  return {
    ...overview,
    project: input.project,
    session: input.session,
    switching: input.switching && { agent: input.switching.agent, state: input.switching.over ? "failed" : "starting", why: switchWhy(input.switching) },
    instructions: c.instructions ?? null,
    settings: input.settings,
    goals_left: (c.asks ?? []).filter((ask) => ask.state !== "complete").map((ask) => goalOf(ask, (id) => names.get(id) ?? id)),
    pass: c.pass ?? null,
    activity: [...(c.activity ?? [])].reverse().slice(0, ACTIVITY_LINES).map((a) => ({ at: a.at, kind: a.kind, thread: a.thread_id, text: a.text, by: a.by ?? null })),
    created_at: c.created_at,
  };
}

export function inFullText(one: CoordinatorInFull, settingsWords: string, now: number): string {
  const indent = (text: string) => text.split("\n").map((line) => (line ? `  ${line}` : ""));
  const of = `plannotator inbox coordinator --of ${one.id}`;
  const ago = (at: string) => (Number.isFinite(Date.parse(at)) ? `${ageWords(now - Date.parse(at))} ago` : "");
  const left = one.goals_left.slice(0, ACTIVITY_LINES);
  return [
    overviewLine(one),
    `chat: ${one.chat}${one.project ? ` in ${one.project}` : ""} · made ${ago(one.created_at)}`,
    ...(one.session ? [`its agent's session: ${one.session}`] : []),
    ...(one.switching ? [`switching to a new ${one.switching.agent} agent: ${one.switching.state === "failed" ? `it did not start${one.switching.why ? ` (${one.switching.why})` : ""}. The agent it has stays. Try again with switch, or leave it: ${of} switch --cancel` : "it is starting. Until it has read its first message, the agent it has stays"}.`] : []),
    settingsWords,
    ...(one.instructions ? ["The person's instructions for it:", ...indent(one.instructions.text)] : ["No instructions from the person."]),
    ...(one.summary ? [`What it last told the person (${ago(one.summary.at)}):`, ...indent(one.summary.text)] : []),
    ...(left.length ? ["Goals not done yet:", ...left.map((g) => `  ${g.key} · ${g.state} · ${g.name}`)] : []),
    ...(one.activity.length ? ["What it did last:", ...one.activity.map((a) => `  ${ago(a.at)} · ${a.kind} · ${cleanLine(a.text.split("\n")[0], 320) ?? ""}${a.by ? ` · by ${a.by}` : ""}`)] : []),
    `Its threads: ${of} list. Its goals: ${of} asks.${one.reminders ? ` Its ${one.reminders === 1 ? "reminder" : `${n(one.reminders)} reminders`}: ${of} reminders.` : ""}`,
  ].join("\n");
}
