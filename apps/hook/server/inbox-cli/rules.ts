/**
 * `plannotator inbox rules …`: the person's "Rules for your agents" (Settings → Prompts), one list on every linked
 * computer (inbox-rules-shared.ts), so no computer is named. A rule is the person's word to every agent: a change by
 * command goes through the agent tool's `add_rule`, and so reaches exactly as far as `add_rule` does (a session is
 * needed, a rule only for coordinators only from a coordinator, never from a cloud agent), and is recorded as that
 * agent's (`saved_by`). Each change says what the rule was before and the command that undoes it.
 */

import { inboxRuleForCoordinators } from "@plannotator/shared/inbox/connection";
import type { InboxRuleSavedBy } from "@plannotator/core/inbox-types";
import type { RemovedRule } from "@plannotator/server/inbox-rules-changes";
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

type SettingsRules = { shared?: string | null; runtimes?: Record<string, string | null>; saved_by?: InboxRuleSavedBy[] };

async function settingsRules(ctx: Ctx<never>): Promise<SettingsRules> {
  const answer = await ctx.read("/api/inbox/settings?store=0");
  const rules = (answer.body?.prompts as { rules?: SettingsRules } | undefined)?.rules;
  if (answer.status !== 200 || !rules) refuse("inbox_unavailable", "Plannotator Inbox did not say its rules.");
  return rules!;
}

async function rulesOf(ctx: Ctx<never>, rules?: SettingsRules): Promise<RuleShape[]> {
  rules ??= await settingsRules(ctx);
  const saver = (text: string) => {
    const by = rules!.saved_by?.find((s) => s.text === text);
    return by ? `${by.host ?? "an agent"} (${by.session})` : null;
  };
  const out: RuleShape[] = [];
  for (const text of ruleUnits(rules.shared ?? null)) out.push({ n: out.length + 1, text, applies: inboxRuleForCoordinators(text) ? "coordinators" : "everyone", saved_by: saver(text) });
  for (const host of AGENT_LISTS) for (const text of ruleUnits(rules.runtimes?.[host] ?? null)) out.push({ n: out.length + 1, text, applies: host, saved_by: saver(text) });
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

/** The rules agents took out or reworded on this computer, newest first (server inbox-rules-changes.ts). */
async function removedOf(ctx: Ctx<never>): Promise<RemovedRule[]> {
  const answer = await ctx.read("/api/inbox/settings/rule-changes");
  const removed = answer.body?.removed as RemovedRule[] | undefined;
  if (answer.status !== 200 || !Array.isArray(removed)) refuse("inbox_unavailable", "Plannotator Inbox did not say the rules agents changed.");
  return removed!;
}

const removedLine = (r: RemovedRule) => `${r.id}  ${r.after === null ? "removed" : "reworded"} by ${r.host ?? "an agent"} (${r.session}) ${r.at}\n    was: ${r.before}${r.now !== null ? `\n    now: ${r.now}` : ""}`;

const LIST_NAMES: Record<string, string> = { shared: "the rules for every agent", "claude-code": "Claude Code's own rules", pi: "Pi's own rules", opencode: "OpenCode's own rules" };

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
    help: "The person's rules for agents, numbered, each with who it is for and the agent that saved it (none: the person wrote it). --removed: the rules agents took out or reworded on this computer, with their old words.",
    example: "list",
    check: (a) => noComputer(a, "rules"),
    run: async (a, ctx) => {
      if (a.flags.has("--removed")) {
        const removed = await removedOf(ctx);
        if (removed.length === 0) return { text: "No rule an agent took out or reworded on this computer.\n", json: { removed } };
        return { text: `${removed.map(removedLine).join("\n")}\n`, json: { removed } };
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
    tool: "add_rule",
    help: "Put back the old words of a rule an agent took out or reworded on this computer, as the person asked, through add_rule. <id> from rules list --removed.",
    example: "restore 3f2a…",
    check: (a) => noComputer(a, "rules") ?? (a.words.length !== 1 ? "rules restore takes one id from rules list --removed." : null),
    run: async (a, ctx) => {
      mustHaveSession(ctx, "restore");
      const found = (await removedOf(ctx)).filter((r) => r.id.startsWith(a.words[0]!.trim()));
      if (found.length !== 1) refuse("rule_not_found", `${found.length === 0 ? "No rule an agent took out or reworded on this computer has" : "More than one change starts with"} that id: a change made on another linked computer is put back there. Run '${ctx.self} inbox rules list --removed'. Nothing changed.`, "rule");
      const back = found[0]!;
      const rules = await settingsRules(ctx);
      if (back.now !== null) {
        const old = ruleNamed(await rulesOf(ctx, rules), back.now, ctx.self);
        await changeOf(ctx, old, { rule: back.before });
        return { text: `Put back the person's rule ${old.n}.\nBefore: ${back.now}\nNow: ${back.before}\n`, json: { rule: back.before, before: back.now }, undo: line(ctx, `change ${shellWord(back.before)} ${shellWord(back.now)}`) };
      }
      // add_rule fills the rules for every agent and the caller's own kind's list, if it has one: only where it was.
      const own = (slot: string) => slot !== "shared" && rules.runtimes?.[slot] != null;
      const fills = ["shared", ...[ctx.by?.host].filter((host): host is string => typeof host === "string" && own(host))];
      const was = back.slots.filter((slot) => slot === "shared" || own(slot));
      if (fills.join() !== was.join()) refuse("rule_elsewhere", `That rule was in ${was.map((slot) => LIST_NAMES[slot]).join(" and ") || LIST_NAMES[back.slots[0]!]}, and add_rule from your session would put it in ${fills.map((slot) => LIST_NAMES[slot]).join(" and ")}: it cannot go back exactly. The person can put it back in Settings → Prompts. Nothing changed.`, "rule");
      await ctx.tool("add_rule", { rule: back.before, ...hostOf(ctx) });
      return { text: `Put back the person's rule: ${back.before}\nBefore: no such rule.\n`, json: { rule: back.before, before: null }, undo: line(ctx, `remove ${shellWord(back.before)}`) };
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
