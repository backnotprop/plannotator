/**
 * The person's "Rules for your agents" (config.json `prompts.inbox.rules` and each agent kind's own
 * `prompts.inbox.runtimes.<host>.rules`), one list on every linked machine, as the reaction tray's emoji are
 * (inbox-reactions-shared.ts). Each Inbox keeps its copy and a revision (`inboxRulesRev`); a change here (an agent's
 * `add_rule`, Settings, an Undo) carries a revision one past the newest this Inbox knows of on any machine, and every
 * Inbox takes a linked machine's rules (its list's `rules`, sent to a machine only) when they are newer, then rewrites
 * its agents' notes, as Settings' Save does.
 *
 * Nothing is dropped when two lists meet. The first time either side syncs (`inboxRulesSynced`), and whenever two
 * machines saved the same revision at once, the lists are merged: every line either has, once, in one order both
 * machines arrive at. After that the newest wins, so a line taken out on one machine goes on both.
 *
 * An Inbox from before this sends no `rules` and reads none: it keeps its own list until it updates, and then merges.
 */
import { INBOX_PROMPT_HOSTS, type InboxPromptHost, type InboxPromptsChange } from "@plannotator/core/inbox-types";

export interface RuleSlots {
  shared: string | null;
  runtimes: Record<InboxPromptHost, string | null>;
}

export interface SharedRules {
  rules: RuleSlots;
  rev: number;
  /** This Inbox has synced its rules with a linked machine before (absent: never). */
  synced?: boolean;
}

/** The highest revision kept; a far copy past it reads as none. */
export const SHARED_RULES_REV_MAX = 2 ** 31;

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

/** The rules config.json holds now. */
export function rulesOfConfig(config: unknown): RuleSlots {
  const inbox = record(record(record(config)?.prompts)?.inbox);
  const runtimes = record(inbox?.runtimes);
  return { shared: text(inbox?.rules), runtimes: Object.fromEntries(INBOX_PROMPT_HOSTS.map((host) => [host, text(record(runtimes?.[host])?.rules)])) as Record<InboxPromptHost, string | null> };
}

/** A linked machine's `rules` as its list said them; null for an Inbox before this, or anything unreadable. */
export function readSharedRules(value: unknown): SharedRules | null {
  const v = record(value);
  if (!v || typeof v.rev !== "number" || !Number.isInteger(v.rev) || v.rev < 0 || v.rev > SHARED_RULES_REV_MAX) return null;
  const rules = record(v.rules);
  const runtimes = record(rules?.runtimes);
  if (!rules || (rules.shared !== null && typeof rules.shared !== "string")) return null;
  return {
    rules: { shared: text(rules.shared), runtimes: Object.fromEntries(INBOX_PROMPT_HOSTS.map((host) => [host, text(runtimes?.[host])])) as Record<InboxPromptHost, string | null> },
    rev: v.rev,
    ...(v.synced === true ? { synced: true } : {}),
  };
}

const lines = (value: string | null) => (value ?? "").split("\n").map((line) => line.trim()).filter((line) => line !== "");

/**
 * Two slots' rules as one: every line either has, once. The one with more lines (the same count: the one that sorts
 * higher) gives the order, and the other's lines follow in theirs, so both machines merge the same two the same way.
 */
export function mergeRuleLines(a: string | null, b: string | null): string | null {
  const [la, lb] = [lines(a), lines(b)];
  const aFirst = la.length !== lb.length ? la.length > lb.length : la.join("\n") >= lb.join("\n");
  const [first, second] = aFirst ? [la, lb] : [lb, la];
  const out = [...new Set(first)];
  for (const line of second) if (!out.includes(line)) out.push(line);
  return out.length > 0 ? out.join("\n") : null;
}

export function mergeSharedRules(a: RuleSlots, b: RuleSlots): RuleSlots {
  return {
    shared: mergeRuleLines(a.shared, b.shared),
    runtimes: Object.fromEntries(INBOX_PROMPT_HOSTS.map((host) => [host, mergeRuleLines(a.runtimes[host], b.runtimes[host])])) as Record<InboxPromptHost, string | null>,
  };
}

const same = (a: RuleSlots, b: RuleSlots) => JSON.stringify(a) === JSON.stringify(b);

/** A save's revision: one past this Inbox's and every linked machine's it has read. */
export function nextSharedRulesRev(held: number, far: readonly SharedRules[]): number {
  return Math.min(SHARED_RULES_REV_MAX, Math.max(held, ...far.map((copy) => copy.rev)) + 1);
}

/**
 * What this Inbox keeps after reading a linked machine's rules, or null to keep its own: newer wins once both have
 * synced; otherwise, and for two saves of the same revision, the merge, written one past both revisions so the other
 * machine takes it too (or the far rules as they are, when the merge is exactly those).
 */
export function settleSharedRules(held: SharedRules, far: SharedRules): SharedRules | null {
  if (same(held.rules, far.rules)) return far.rev > held.rev ? { rules: far.rules, rev: far.rev } : null;
  if (held.synced && far.synced && far.rev !== held.rev) return far.rev > held.rev ? { rules: far.rules, rev: far.rev } : null;
  const merged = mergeSharedRules(held.rules, far.rules);
  if (same(merged, far.rules)) return { rules: far.rules, rev: Math.max(held.rev, far.rev) };
  if (same(merged, held.rules) && held.rev > far.rev) return null;
  return { rules: merged, rev: nextSharedRulesRev(Math.max(held.rev, far.rev), []) };
}

/** The prompts change that writes these rules (every slot, so one left empty there is emptied here). */
export function sharedRulesChange(rules: RuleSlots): InboxPromptsChange {
  return { inbox: { rules: rules.shared, runtimes: Object.fromEntries(INBOX_PROMPT_HOSTS.map((host) => [host, { rules: rules.runtimes[host] }])) as NonNullable<NonNullable<InboxPromptsChange["inbox"]>["runtimes"]> } };
}

export interface RulesSharedHost {
  loadConfig: () => { inboxRulesRev?: unknown; inboxRulesSynced?: unknown };
  saveConfig: (patch: { inboxRulesRev?: number; inboxRulesSynced?: true }) => unknown;
  savePrompts: (change: InboxPromptsChange) => void;
  /** Every linked machine's rules this Inbox has read. */
  far: () => readonly SharedRules[];
  /** Rewrites every agent note Plannotator wrote, as Settings' Save does. */
  refreshNotes: () => Promise<unknown>;
}

export function createRulesShared(host: RulesSharedHost) {
  const state = (): SharedRules => {
    const config = host.loadConfig();
    const rev = config.inboxRulesRev;
    return { rules: rulesOfConfig(config), rev: typeof rev === "number" && Number.isSafeInteger(rev) && rev > 0 ? rev : 0, ...(config.inboxRulesSynced === true ? { synced: true } : {}) };
  };
  return {
    state,
    /** Any change of the prompts here: when the rules moved, they carry a revision past every machine's. */
    save(change: InboxPromptsChange): void {
      const before = state();
      host.savePrompts(change);
      if (!same(before.rules, rulesOfConfig(host.loadConfig()))) host.saveConfig({ inboxRulesRev: nextSharedRulesRev(before.rev, host.far()) });
    },
    /** A linked machine's rules, read in its list: taken when newer, merged when either side never synced. */
    adopt(far: SharedRules): boolean {
      const held = state();
      const next = settleSharedRules(held, far);
      if (!next) {
        if (!held.synced) host.saveConfig({ inboxRulesSynced: true });
        return false;
      }
      if (!same(next.rules, held.rules)) host.savePrompts(sharedRulesChange(next.rules));
      host.saveConfig({ inboxRulesRev: next.rev, inboxRulesSynced: true });
      void host.refreshNotes().catch(() => {});
      return true;
    },
  };
}

export type RulesShared = ReturnType<typeof createRulesShared>;
