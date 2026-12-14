/**
 * The person's "Rules for your agents" (config.json `prompts.inbox.rules` and each agent kind's own
 * `prompts.inbox.runtimes.<host>.rules`), one list on every linked machine. Each Inbox keeps its copy and sends it in
 * its list (`rules`, to a machine only, with the base it holds with that machine); on reading a linked machine's, it
 * merges three ways against what the two last agreed on (`inboxRulesBases`, one per linked machine, by the other
 * Inbox's own id, so a re-link finds it; either side's base counts): every rule either side added since stays, every
 * rule either side took out goes, so nothing the person or an agent wrote on one machine is lost to a save on the other.
 * Both machines arrive at the same list in the same order; a third merges with each the same way.
 *
 * A rule is the unit the list stores: a line at the margin with the indented lines under it, kept as written.
 * The shared slot is one list everywhere; an agent kind's own slot merges only where both machines have one (a slot
 * replaces the shared rules for that agent kind, so one is never made on a machine that had none).
 *
 * A linked machine that sends an empty or broken list can only take out the rules the two had agreed on, and the list
 * before any merge that took rules out is kept (`inboxRulesPrevious`). An Inbox from before this sends no `rules`
 * and reads none: it keeps its own list until it updates. A list older than one already merged from that machine
 * (its `stamp`) is not merged again. A change here, which writes no record, says `event: rules` to a linked machine
 * that asks, so it reads this list again at once.
 */
import { INBOX_PROMPT_HOSTS, type InboxPromptHost, type InboxPromptsChange } from "@plannotator/core/inbox-types";

export interface RuleSlots {
  shared: string | null;
  runtimes: Record<InboxPromptHost, string | null>;
}

/**
 * What a list says about the rules. `stamp`: moves forward with every change of the rules on that machine
 * (`inboxRulesStamp`), so a list read late, older than one already merged, is not merged again (it would bring back
 * a rule taken out since). Absent from an earlier build: no such check.
 */
export interface SharedRules {
  rules: RuleSlots;
  stamp?: number;
  /**
   * The rules the sender last agreed on with the machine reading this list: the reader merges against both sides'
   * agreement, so a rule taken out on one side since never comes back from the other. Absent: none yet, or an earlier build.
   */
  base?: RuleSlots;
}

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);
const slotsOf = (shared: unknown, runtimes: Record<string, unknown> | null, pick: (value: unknown) => unknown): RuleSlots => ({
  shared: text(shared),
  runtimes: Object.fromEntries(INBOX_PROMPT_HOSTS.map((host) => [host, text(pick(runtimes?.[host]))])) as Record<InboxPromptHost, string | null>,
});

/** The rules config.json holds now. */
export function rulesOfConfig(config: unknown): RuleSlots {
  const inbox = record(record(record(config)?.prompts)?.inbox);
  return slotsOf(inbox?.rules, record(inbox?.runtimes), (slot) => record(slot)?.rules);
}

/** A linked machine's `rules` as its list said them; null for an Inbox before this, or anything unreadable. */
export function readSharedRules(value: unknown): SharedRules | null {
  const rules = record(record(value)?.rules);
  if (!rules || (rules.shared != null && typeof rules.shared !== "string")) return null;
  const stamp = record(value)?.stamp;
  const base = record(record(value)?.base);
  return {
    rules: slotsOf(rules.shared, record(rules.runtimes), (slot) => slot),
    ...(Number.isSafeInteger(stamp) ? { stamp: stamp as number } : {}),
    ...(base && (base.shared == null || typeof base.shared === "string") ? { base: slotsOf(base.shared, record(base.runtimes), (slot) => slot) } : {}),
  };
}

/** The rules in a slot's text: a line at the margin and the indented (or blank) lines under it, as written. */
export function ruleUnits(value: string | null): string[] {
  return spaced(value).map(({ unit }) => unit);
}

/** Each rule and the blank lines that stood above it (`gap`): a merge keeps the person's spacing. */
function spaced(value: string | null): { unit: string; gap: number }[] {
  const out: { unit: string; gap: number }[] = [];
  let blank = 0;
  for (const line of (value ?? "").split("\n")) {
    const raw = line.replace(/\s+$/, "");
    if (raw === "") blank++;
    else if (out.length > 0 && /^\s/.test(raw)) {
      out[out.length - 1]!.unit += `${"\n".repeat(blank)}\n${raw}`;
      blank = 0;
    } else {
      out.push({ unit: raw, gap: out.length > 0 ? blank : 0 });
      blank = 0;
    }
  }
  return out;
}

/** The rules as one text, each with the blank lines above it in the first of `sources` that holds it. */
const joined = (units: readonly string[], ...sources: (string | null)[]) => {
  const gaps = new Map<string, number>();
  for (const source of sources.reverse()) for (const { unit, gap } of spaced(source)) gaps.set(unit, gap);
  return units.length > 0 ? units.map((unit, i) => (i > 0 ? "\n".repeat(gaps.get(unit) ?? 0) : "") + unit).join("\n") : null;
};
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((unit) => b.includes(unit));

/**
 * One slot, three ways: theirs, with what mine added since the base and without what mine took out since. When both
 * already hold the same rules in another order, the order that sorts higher, so both machines settle on one.
 */
export function mergeRuleUnits(base: string | null, mine: string | null, theirs: string | null): string | null {
  const [b, m, t] = [ruleUnits(base), ruleUnits(mine), ruleUnits(theirs)];
  if (sameSet(m, t)) return m.join("\n") >= t.join("\n") ? joined([...new Set(m)], mine) : joined([...new Set(t)], theirs);
  const out = t.filter((unit) => !(b.includes(unit) && !m.includes(unit)));
  for (const unit of m) if (!b.includes(unit)) out.push(unit);
  return joined([...new Set(out)], theirs, mine);
}

/** The rules of `theirs` that are also in one of `also`: what the two agree on, or one side took out and the other has yet to hear. */
const agreedOf = (theirs: string | null, ...also: (string | null)[]) => {
  const known = new Set(also.flatMap(ruleUnits));
  return joined(ruleUnits(theirs).filter((unit) => known.has(unit)), theirs);
};

/** Every rule either base holds. */
const either = (a: string | null, b: string | null) => joined([...new Set([...ruleUnits(a), ...ruleUnits(b)])], a, b);

const emptySlots = (): RuleSlots => slotsOf(null, null, () => null);
const same = (a: RuleSlots, b: RuleSlots) => JSON.stringify(a) === JSON.stringify(b);

/**
 * What this Inbox keeps after reading a linked machine's rules, and the new base with that machine. The merge's base
 * is what either side last agreed on with the other (`theirBase`, the one their list carried), so a rule one side
 * took out cannot come back from the other. The new base: their rules this one holds too, and those this one took out
 * that they still hold (so the removal still reaches them). An agent kind's slot merges where both have one, or where
 * the two had agreed on one and one side emptied it since; never made on a machine that had none.
 */
export function settleSharedRules(mine: RuleSlots, theirs: RuleSlots, base: RuleSlots | null, theirBase: RuleSlots | null = null): { rules: RuleSlots; base: RuleSlots } {
  const from = base ?? emptySlots();
  const also = theirBase ?? emptySlots();
  const sharedFrom = either(from.shared, also.shared);
  const shared = mergeRuleUnits(sharedFrom, mine.shared, theirs.shared);
  const rules: RuleSlots = { shared, runtimes: { ...mine.runtimes } };
  const agreed: RuleSlots = { shared: agreedOf(theirs.shared, shared, sharedFrom), runtimes: { ...from.runtimes } };
  for (const host of INBOX_PROMPT_HOSTS) {
    const hostFrom = either(from.runtimes[host], also.runtimes[host]);
    if ((mine.runtimes[host] === null || theirs.runtimes[host] === null) && hostFrom === null) continue;
    const merged = mergeRuleUnits(hostFrom, mine.runtimes[host], theirs.runtimes[host]);
    rules.runtimes[host] = merged;
    agreed.runtimes[host] = agreedOf(theirs.runtimes[host], merged, hostFrom);
  }
  return { rules, base: agreed };
}

/** The prompts change that writes these rules (every slot, so one left empty there is emptied here). */
export function sharedRulesChange(rules: RuleSlots): InboxPromptsChange {
  return { inbox: { rules: rules.shared, runtimes: Object.fromEntries(INBOX_PROMPT_HOSTS.map((host) => [host, { rules: rules.runtimes[host] }])) as NonNullable<NonNullable<InboxPromptsChange["inbox"]>["runtimes"]> } };
}

const lost = (before: RuleSlots, after: RuleSlots) =>
  [before.shared, ...INBOX_PROMPT_HOSTS.map((h) => before.runtimes[h])].some((slot, i) => {
    const kept = ruleUnits(i === 0 ? after.shared : after.runtimes[INBOX_PROMPT_HOSTS[i - 1]!]);
    return ruleUnits(slot).some((unit) => !kept.includes(unit));
  });

/** What this Inbox last agreed with a linked machine, and the stamp of that machine's list it last merged. */
type Base = RuleSlots & { stamp?: number };

export interface RulesSharedHost {
  loadConfig: () => { inboxRulesBases?: unknown; inboxRulesStamp?: unknown };
  saveConfig: (patch: { inboxRulesBases?: Record<string, Base>; inboxRulesPrevious?: { rules: RuleSlots; at: string }; inboxRulesStamp?: number }) => unknown;
  savePrompts: (change: InboxPromptsChange) => void;
  /** Rewrites every agent note Plannotator wrote, as Settings' Save does. */
  refreshNotes: () => Promise<unknown>;
  now?: () => number;
  /** Whether config.json reads now: one that does not would read as no rules at all, and is neither sent nor merged into. */
  readable?: () => boolean;
}

export function createRulesShared(host: RulesSharedHost) {
  const stampNow = (): number => {
    const held = host.loadConfig().inboxRulesStamp;
    return Number.isSafeInteger(held) ? (held as number) : 0;
  };
  const readable = () => host.readable?.() ?? true;
  /**
   * This Inbox's list; for a linked machine (`peer`, its link id), with what the two last agreed on. Null while
   * config.json does not read: an empty list from it would take every rule out on the linked machines.
   */
  const state = (peer: string | null = null): SharedRules | null => {
    if (!readable()) return null;
    const agreed = peer ? bases()[peer] : undefined;
    const { stamp: _stamp, ...base } = agreed ?? ({} as Base);
    return { rules: rulesOfConfig(host.loadConfig()), stamp: stampNow(), ...(agreed ? { base: base as RuleSlots } : {}) };
  };
  /** The rules changed here: the stamp moves past every earlier one (and the clock, so a config restored from before still moves on). */
  const stamped = () => host.saveConfig({ inboxRulesStamp: Math.max(stampNow() + 1, (host.now ?? Date.now)()) });
  const listeners = new Set<() => void>();
  const changed = () => {
    stamped();
    for (const listener of listeners) listener();
  };
  const bases = (): Record<string, Base> => {
    const all = record(host.loadConfig().inboxRulesBases) ?? {};
    return Object.fromEntries(Object.entries(all).flatMap(([peer, value]) => {
      const read = readSharedRules({ rules: value, stamp: record(value)?.stamp });
      return read ? [[peer, { ...read.rules, ...(read.stamp !== undefined ? { stamp: read.stamp } : {}) }]] : [];
    }));
  };
  return {
    state,
    /** Told when the rules change here (a save, a merge): a linked machine that asks (`rules=1`) reads this list again. */
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Any change of the prompts here (Settings, an agent's `add_rule`, an Undo): linked machines merge it in. */
    save(change: InboxPromptsChange): void {
      host.savePrompts(change);
      changed();
    },
    /** A linked machine's rules, read in its list: merged three ways against what the two last agreed on. */
    adopt(peer: string, far: SharedRules): boolean {
      const own = state();
      if (!own) return false;
      const mine = own.rules;
      const all = bases();
      const held = all[peer];
      // Read late, older than a list of that machine already merged: nothing in it is news.
      if (far.stamp !== undefined && held?.stamp !== undefined && far.stamp < held.stamp) return false;
      const { stamp: _seen, ...base } = held ?? ({} as Base);
      const next = settleSharedRules(mine, far.rules, held ? base : null, far.base ?? null);
      const nextBase: Base = { ...next.base, ...(far.stamp !== undefined ? { stamp: far.stamp } : {}) };
      if (!held || !same(held, nextBase)) host.saveConfig({ inboxRulesBases: { ...all, [peer]: nextBase } });
      if (same(next.rules, mine)) return false;
      if (lost(mine, next.rules)) host.saveConfig({ inboxRulesPrevious: { rules: mine, at: new Date().toISOString() } });
      host.savePrompts(sharedRulesChange(next.rules));
      changed();
      void host.refreshNotes().catch(() => {});
      return true;
    },
  };
}

export type RulesShared = ReturnType<typeof createRulesShared>;
