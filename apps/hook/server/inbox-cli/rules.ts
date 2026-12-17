/**
 * `plannotator inbox rules …`: the person's "Rules for your agents" (Settings → Prompts), one list on every linked
 * computer (inbox-rules-shared.ts), so no computer is named. A rule is the person's word to every agent: a change by
 * command goes through the agent tool's `add_rule`, and so reaches exactly as far as `add_rule` does (a session is
 * needed, a rule only for coordinators only from a coordinator, never from a cloud agent), and is recorded as that
 * agent's (`saved_by`). Each change says what the rule was before and the command that undoes it.
 */

import { inboxRuleForCoordinators } from "@plannotator/shared/inbox/connection";
import type { InboxRuleChange, InboxRuleSavedBy } from "@plannotator/core/inbox-types";
import { ruleUnits } from "@plannotator/server/inbox-rules-shared";
import { type Command, type Ctx, type Kind, type Parsed, Refused, refuse, shellWord } from "./commands";

/** A rule as every command prints it (`--json`). */
export interface RuleShape {
  /** Its place in `rules list`, from 1. */
  n: number;
  text: string;
  /** Who it is for: everyone, coordinators, or one agent kind (whose own list replaces the shared one for it). */
  applies: string;
  /** The agent that saved it through `add_rule`; null for one the person wrote. */
  saved_by: string | null;
}

const AGENT_LISTS = ["claude-code", "pi", "opencode"] as const;

/** Nothing to load: rules are named by their number or their words, from the list itself. */
export const NOTHING_KIND: Kind<never> = {
  load: async () => ({ listed: [], silent: [] }),
  find: (_listed, ref) => refuse("usage", `Nothing is named by ${ref} here.`),
  where: () => refuse("usage", "Nothing to name."),
};

/** No computer is named for rules or settings: refused before anything is read. */
export const noComputer = (a: Parsed<never>, what: string): string | null =>
  a.flags.has("--computer") ? `${what} take no --computer: ${what === "rules" ? "the rules are one list on every linked computer" : "each computer has its own, as in the window; run it there"}.` : null;

async function rulesOf(ctx: Ctx<never>): Promise<RuleShape[]> {
  const answer = await ctx.read("/api/inbox/settings?store=0");
  const rules = (answer.body?.prompts as { rules?: { shared?: string | null; runtimes?: Record<string, string | null>; saved_by?: InboxRuleSavedBy[] } } | undefined)?.rules;
  if (answer.status !== 200 || !rules) refuse("inbox_unavailable", "Plannotator Inbox did not say its rules.");
  const saver = (text: string) => {
    const by = rules!.saved_by?.find((s) => s.text === text);
    return by ? `${by.host ?? "an agent"} (${by.session})` : null;
  };
  const out: RuleShape[] = [];
  for (const text of ruleUnits(rules!.shared ?? null)) out.push({ n: out.length + 1, text, applies: inboxRuleForCoordinators(text) ? "coordinators" : "everyone", saved_by: saver(text) });
  for (const host of AGENT_LISTS) for (const text of ruleUnits(rules!.runtimes?.[host] ?? null)) out.push({ n: out.length + 1, text, applies: host, saved_by: saver(text) });
  return out;
}

/** A rule by its number in `rules list` or its exact words. */
function ruleNamed(all: readonly RuleShape[], asked: string, self: string): RuleShape {
  const n = /^\d+$/.test(asked.trim()) ? Number(asked) : null;
  const found = n !== null ? all.filter((r) => r.n === n) : all.filter((r) => r.text === asked.trim());
  if (found.length >= 1) return found[0]!;
  return refuse("rule_not_found", `No rule ${n !== null ? `number ${n}` : "reads exactly that"}. Run '${self} inbox rules list' for the numbers.`, "rule");
}

const lineOf = (r: RuleShape) => {
  const first = r.text.split("\n")[0]!;
  return `${String(r.n).padStart(2)}. ${first.length > 110 ? `${first.slice(0, 109)}…` : first}${r.applies === "everyone" ? "" : `  [${r.applies}]`}${r.saved_by ? `  saved by ${r.saved_by}` : ""}`;
};

/** add_rule's refusal of a rule only for coordinators, said as what it is and what to do instead. */
async function changeOf(ctx: Ctx<never>, old: RuleShape, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    return await ctx.tool("add_rule", { ...args, replaces: old.text, ...hostOf(ctx) });
  } catch (error) {
    if (error instanceof Refused && old.applies === "coordinators") refuse("coordinators_only", `Rule ${old.n} is only for coordinators: only a coordinator or the person can change or take it out. To have it apply to everyone, add it again as a rule for everyone: '${ctx.self} inbox rules add "<rule>"'. Nothing changed.`, "rule");
    throw error;
  }
}

/** A change needs the caller's session, as `add_rule` does: refused here with the command's words. */
function mustHaveSession(ctx: Ctx<never>, verb: string): void {
  if (typeof ctx.by?.session !== "string") refuse("session_unknown", `rules ${verb} runs as your session, as add_rule does: your shell names none. Add --session <host>:<id>. Nothing changed.`);
}

const line = (ctx: Ctx<never>, words: string) => `${ctx.self} inbox rules ${words}`;

/** The rules agents took out or reworded and not put back since (server inbox-rules-changes.ts), newest first. */
async function removedOf(ctx: Ctx<never>): Promise<InboxRuleChange[]> {
  const answer = await ctx.read("/api/inbox/settings?store=0");
  const changes = (answer.body?.prompts as { rules?: { changes?: InboxRuleChange[] } } | undefined)?.rules?.changes;
  if (answer.status !== 200 || !changes) refuse("inbox_unavailable", "Plannotator Inbox did not say the rules agents changed.");
  return changes!.filter((change) => !change.back).reverse();
}

const removedLine = (change: InboxRuleChange) =>
  `${change.id}  ${change.after === null ? "removed" : "reworded"} by ${change.host ?? "an agent"} (${change.session}) ${change.at}\n    was: ${change.before.split("\n")[0]}${change.after !== null ? `\n    now: ${change.after.split("\n")[0]}` : ""}`;

/** The caller's host, as add_rule records who saved a rule (the tool's connection fills it; a shell's call does not). */
const hostOf = (ctx: Ctx<never>) => (typeof ctx.by?.host === "string" ? { agent_host: ctx.by.host } : {});

export const RULE_COMMANDS: readonly Command<never>[] = [
  {
    noun: "rules",
    verb: "list",
    args: "[--for everyone|coordinators|claude-code|pi|opencode]",
    refs: 0,
    flags: ["--for"],
    switches: ["--removed"],
    help: "The person's rules for agents, numbered, each with who it is for and the agent that saved it (none: the person wrote it). --removed: the rules agents took out or reworded, with their old words.",
    example: "list",
    check: (a) => noComputer(a, "rules"),
    run: async (a, ctx) => {
      if (a.flags.has("--removed")) {
        const changes = await removedOf(ctx);
        const json = { removed: changes };
        if (changes.length === 0) return { text: "No rule taken out or reworded by an agent.\n", json };
        return { text: `${changes.map(removedLine).join("\n")}\n`, json };
      }
      const only = a.flags.get("--for");
      const all = (await rulesOf(ctx)).filter((r) => typeof only !== "string" || r.applies === only);
      const json = { rules: all };
      if (all.length === 0) return { text: "No rules.\n", json };
      return { text: `${all.length} ${all.length === 1 ? "rule" : "rules"}:\n${all.map(lineOf).join("\n")}\n`, json };
    },
  },
  {
    noun: "rules",
    verb: "add",
    args: '"<rule>" [--for everyone|coordinators]',
    refs: 0,
    words: "rest",
    flags: ["--for"],
    tool: "add_rule",
    help: "Add a rule the person gave you, as add_rule does: for every agent; --for coordinators only from a coordinator.",
    example: 'add "Run the tests before you say done."',
    check: (a) => noComputer(a, "rules") ?? (a.words.join(" ").trim() === "" ? 'rules add takes the rule: rules add "<rule>".' : null),
    run: async (a, ctx) => {
      mustHaveSession(ctx, "add");
      const asked = a.flags.get("--for");
      const result = await ctx.tool("add_rule", { rule: a.words.join(" "), ...(typeof asked === "string" ? { for: asked } : {}), ...hostOf(ctx) });
      const saved = typeof result.rule === "string" ? result.rule : a.words.join(" ");
      return { text: `Added to the person's rules: ${saved}\nBefore: no such rule.\n`, json: { rule: saved, before: null }, undo: line(ctx, `remove ${shellWord(saved)}`) };
    },
  },
  {
    noun: "rules",
    verb: "change",
    args: '<rule or number> "<new words>"',
    refs: 0,
    words: "rest",
    tool: "add_rule",
    help: "Reword one rule as the person asked, as add_rule's replaces does. Name it by its number in rules list or its exact words.",
    example: 'change 3 "Run the whole test file before you say done."',
    check: (a) => noComputer(a, "rules") ?? (a.words.length < 2 ? 'rules change takes the rule (its number) and its new words: rules change 3 "<new words>".' : null),
    run: async (a, ctx) => {
      mustHaveSession(ctx, "change");
      const old = ruleNamed(await rulesOf(ctx), a.words[0]!, ctx.self);
      const result = await changeOf(ctx, old, { rule: a.words.slice(1).join(" ") });
      const saved = typeof result.rule === "string" ? result.rule : a.words.slice(1).join(" ");
      return { text: `Changed the person's rule ${old.n}.\nBefore: ${old.text}\nNow: ${saved}\n`, json: { rule: saved, before: old.text }, undo: line(ctx, `change ${shellWord(saved)} ${shellWord(old.text)}`) };
    },
  },
  {
    noun: "rules",
    verb: "restore",
    args: "<id>",
    refs: 0,
    words: "rest",
    help: "Put back exactly the old words of a rule an agent took out or reworded, as the person asked. <id> from rules list --removed.",
    example: "restore 3f2a…",
    check: (a) => noComputer(a, "rules") ?? (a.words.length !== 1 ? "rules restore takes one id from rules list --removed." : null),
    run: async (a, ctx) => {
      const asked = a.words[0]!.trim();
      const found = (await removedOf(ctx)).filter((change) => change.id === asked || change.id.startsWith(asked));
      if (found.length !== 1) refuse("rule_not_found", `${found.length === 0 ? "No rule taken out or reworded has" : "More than one change starts with"} that id. Run '${ctx.self} inbox rules list --removed'.`, "rule");
      const change = found[0]!;
      const self = ctx.computers.find((c) => c.self)!;
      await ctx.postOn(self, "/api/inbox/settings", { prompts: { inbox: { put_back: change.id } } });
      return { text: `Put back the person's rule: ${change.before}${change.after !== null ? `\nInstead of: ${change.after}` : ""}\n`, json: { rule: change.before, before: change.after } };
    },
  },
  {
    noun: "rules",
    verb: "remove",
    args: "<rule or number>",
    refs: 0,
    words: "rest",
    tool: "add_rule",
    help: "Take out one rule as the person asked, as add_rule with replaces and no rule does. Name it by its number or its exact words.",
    example: "remove 3",
    check: (a) => noComputer(a, "rules") ?? (a.words.length === 0 ? "rules remove takes the rule: its number in rules list, or its exact words." : null),
    run: async (a, ctx) => {
      mustHaveSession(ctx, "remove");
      const old = ruleNamed(await rulesOf(ctx), a.words.join(" "), ctx.self);
      await changeOf(ctx, old, { rule: "" });
      return { text: `Took out the person's rule ${old.n}.\nBefore: ${old.text}\n`, json: { rule: null, before: old.text }, undo: line(ctx, `add ${shellWord(old.text)}${old.applies === "coordinators" ? " --for coordinators" : ""}`) };
    },
  },
];
