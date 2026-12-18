/**
 * `plannotator inbox agents choices`: what `agents start --project` takes on each computer, as its New message offers
 * it there: the agents (`--agent`), each one's models and efforts (`--model`, `--effort`), and where a new one can start
 * (`--in`). Read from each computer's own New message read (`sessions`, its launch block); never its folders.
 */

import type { InboxComposeLaunch } from "@plannotator/core/inbox-types";
import type { AgentRef } from "./agents";
import { backWords, baseOf, type Command, type Computer } from "./commands";

/** One computer's choices, as `--json` prints them. Null `agents`: that computer did not answer, or starts no agents. */
interface ComputerChoices {
  computer: string | null;
  answered: boolean;
  agents: { agent: string; name: string; models: string[]; efforts: string[]; model_efforts?: Record<string, string[]> }[];
  not_ready: { agent: string; name: string; why: string }[];
  in: { default: string; values: string[] } | null;
}

function choicesOf(computer: Computer, launch: InboxComposeLaunch | null, answered: boolean): ComputerChoices {
  const agents = (launch?.agents ?? []).map((a) => ({
    agent: a.agent,
    name: a.name,
    models: a.choices?.models ?? [],
    efforts: a.choices?.efforts ?? [],
    ...(a.choices?.model_efforts ? { model_efforts: a.choices.model_efforts } : {}),
  }));
  const not_ready = (launch?.not_ready ?? []).map((n) => ({ agent: n.agent, name: n.name, why: n.code.replace(/_/g, " ") }));
  const start = launch?.start_in;
  const values = start ? ["inbox", ...start.places.map((p) => p.id), ...(start.boat ? ["boat"] : []), ...(start.own ?? []).map((o) => o.id)] : [];
  return { computer: computer.name, answered, agents, not_ready, in: start ? { default: start.default, values: [...new Set(values)] } : null };
}

function linesOf(c: ComputerChoices, self: boolean, again: string): string[] {
  const head = `${c.computer ?? "This computer"}${self && c.computer ? " (this computer)" : ""}:`;
  if (!c.answered) return [head, `  ${backWords([c.computer], again)}`];
  if (c.agents.length === 0 && c.not_ready.length === 0) return [head, "  starts no agents from the Inbox."];
  const list = (xs: readonly string[]) => (xs.length ? xs.join(", ") : "its default");
  return [
    head,
    ...c.agents.map((a) => {
      const efforts = a.model_efforts ? Object.entries(a.model_efforts).map(([m, e]) => `${m}: ${list(e)}`).join("; ") : list(a.efforts);
      return `  --agent ${a.agent} (${a.name})  --model ${list(a.models)}  --effort ${efforts}`;
    }),
    ...c.not_ready.map((n) => `  ${n.agent} (${n.name}) cannot start now: ${n.why}.`),
    ...(c.in ? [`  --in ${c.in.values.join(", ")} (default ${c.in.default})`] : []),
  ];
}

export const CHOICES_COMMAND: Command<AgentRef> = {
  noun: "agents",
  verb: "choices",
  args: "[--computer <c>]",
  refs: 0,
  help: "What agents start --project takes on each computer, as New message there offers it: each --agent, its --model and --effort values, and the --in places. Leave one out for its default.",
  example: "choices --computer Mini",
  run: async (_a, ctx) => {
    const all: ComputerChoices[] = [];
    for (const computer of ctx.scope) {
      const answer = await ctx.read(`${baseOf(computer)}/sessions`).catch(() => null);
      const launch = answer?.status === 200 ? ((answer.body?.launch as InboxComposeLaunch | undefined) ?? null) : null;
      all.push(choicesOf(computer, launch, answer?.status === 200));
    }
    const text = all.flatMap((c, i) => linesOf(c, ctx.scope[i]!.self, ctx.again)).join("\n");
    return { text: `${text}\n`, json: { computers: all } };
  },
};
