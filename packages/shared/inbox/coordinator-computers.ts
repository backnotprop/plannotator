/**
 * `plannotator inbox machines` (docs/agent-guides/inbox-coordinator.md, "The computers and who works on them"): each
 * linked computer now, its coordinators, and the agents on it, those no coordinator looks after too. Pure: the reading
 * is packages/server/inbox-coordinator-computers.ts.
 */
import { inboxRunsInWords, inboxHostName, type InboxAgent, type InboxRunsIn } from "@plannotator/core/inbox-types";
import { cleanLine, withoutListMarker } from "./coordinator-fields";
import { agentsRunningHere, computerFigures, type ComputerAgents, type ComputerLoad } from "./coordinator-usage";
import { ageWords } from "./coordinator-view";
import { shellQuoted } from "./thread-agents";

export interface ComputerCoordinator {
  id: string;
  name: string;
  host: string | null;
  doing: string | null;
  /** The agents of its threads that run now, on whichever computer. */
  agents: { open: number; working: number };
  /** It is the agent that asks. */
  you?: true;
  /** Since when words of the person's in its chat wait for its turn to end. Absent: none do. */
  person_waits_since?: string;
  /** What it last told the person. */
  summary: { text: string; at: string } | null;
}

export interface ComputerAgent {
  session: string;
  name: string;
  host: string | null;
  project: string | null;
  /** Null: its app does not say. */
  doing: "working" | "waiting on the person" | "idle" | null;
  runs_in: InboxRunsIn | null;
  /** The coordinator it is, or works for. */
  coordinator: string | null;
}

/** One computer as its own Inbox says it. */
export interface ComputerNow {
  id: string;
  name: string;
  /** Why nothing of it is known now. The rest is then empty. */
  unread?: "away" | "needs_update";
  load: ComputerLoad | null;
  agents: (ComputerAgents & { no_coordinator: number }) | null;
  coordinators: ComputerCoordinator[];
  /** Only when asked for one computer. */
  agent_list?: ComputerAgent[];
}

/** A summary on one line, what it works on first: enough to see whether two do the same. */
const SUMMARY_MAX = 240;
const summaryLine = (text: string): string | null => {
  const lines = text.split("\n").map((line) => withoutListMarker(line).trim()).filter(Boolean);
  const working = (line: string) => /^\W*working\b/i.test(line);
  return cleanLine([...lines.filter(working), ...lines.filter((line) => !working(line))].join("; "), SUMMARY_MAX);
};

const doingOf = (a: InboxAgent): ComputerAgent["doing"] =>
  a.state === "working" || a.launch?.run === "working" || a.launch?.run === "starting" ? "working" : a.turns_unknown ? null : a.state === "waiting" ? "waiting on the person" : "idle";

/** The agents that run on this computer, each with the coordinator it belongs to (`of`, by any id its conversation had). */
export function computerAgentList(agents: readonly InboxAgent[], of: ReadonlyMap<string, string>, runsIn: (session: string, host: string | null) => InboxRunsIn | null): ComputerAgent[] {
  return agentsRunningHere(agents).map((a) => ({
    session: a.session,
    name: cleanLine(a.label ?? a.title ?? a.first_thread?.name, 80) ?? inboxHostName(a.host ?? ""),
    host: a.host,
    project: a.project?.name ?? null,
    doing: doingOf(a),
    runs_in: runsIn(a.session, a.host),
    coordinator: [a.session, ...(a.continues ?? [])].map((id) => of.get(id)).find((name) => name !== undefined) ?? null,
  }));
}

const agentsWords = (n: number) => `${n} agent${n === 1 ? "" : "s"}`;

/** One computer's line, as `usage` has it too. */
export function computerLine(c: ComputerNow, here: boolean): string {
  const name = here ? `${c.name} (this computer)` : c.name;
  if (c.unread === "away") return `${name} · cannot be reached now`;
  if (c.unread) return `${name} · its Plannotator is too old to say how busy it is`;
  const alone = c.agents && c.agents.open > 0 ? `${c.agents.no_coordinator} of them with no coordinator` : null;
  return [name, ...(c.load && c.agents ? computerFigures({ ...c.load, agents: c.agents }) : ["how busy it is could not be read"]), alone].filter(Boolean).join(" · ");
}

function coordinatorLine(c: ComputerCoordinator, now: number): string {
  const text = c.summary && summaryLine(c.summary.text);
  const age = c.summary && Number.isFinite(Date.parse(c.summary.at)) ? ` (${ageWords(now - Date.parse(c.summary.at))} ago)` : "";
  const waits = Date.parse(c.person_waits_since ?? "");
  return `  Coordinator ${[`${shellQuoted(c.name)}${c.you ? " (you)" : ""}`, c.host && `${inboxHostName(c.host)}${c.doing ? `, ${c.doing}` : ""}`, `${agentsWords(c.agents.open)} running${c.agents.open ? `, ${c.agents.working} working` : ""}`, Number.isFinite(waits) && `the person's message has waited ${ageWords(now - waits)} for its turn to end`, text ? `last told the person${age}: ${shellQuoted(text)}` : "has told the person nothing yet"].filter(Boolean).join(" · ")}`;
}

const agentLine = (a: ComputerAgent) =>
  `  ${[a.name, inboxHostName(a.host ?? ""), a.project, a.doing ?? "its app does not say if it works", a.runs_in && `in ${inboxRunsInWords(a.runs_in)}`, a.coordinator ? `coordinator ${shellQuoted(a.coordinator)}` : "no coordinator"].filter(Boolean).join(" · ")}`;

/** What the command prints. `self`: the computer it was run on. */
export function computersText(all: readonly ComputerNow[], self: string, now: number): string {
  return all
    .flatMap((c) => [
      computerLine(c, c.id === self),
      ...c.coordinators.map((one) => coordinatorLine(one, now)),
      ...(c.agent_list ? c.agent_list.map(agentLine) : []),
    ])
    .join("\n");
}
