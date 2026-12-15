/**
 * The person's "Rules for your agents" (config.json `prompts.inbox.rules` and each agent kind's own
 * `prompts.inbox.runtimes.<host>.rules`), one list on every linked machine. Each Inbox keeps its copy and sends it in
 * its list (`rules`, to a machine only, with the base it holds with that machine); on reading a linked machine's, it
 * merges three ways against what the two last agreed on (`inboxRulesBases`, one per linked machine, by the other
 * Inbox's own id, so a re-link finds it; the newer of the two sides' bases counts): every rule either side added since
 * stays, every rule either side took out goes, so nothing the person or an agent wrote on one machine is lost to a
 * save on the other. A side that holds no base with the other (config.json deleted or emptied, or not read yet) takes
 * nothing out of the other's list, and takes the other's rules back.
 * Both machines arrive at the same list in the same order; a third merges with each the same way.
 *
 * A rule is the unit the list stores: a line at the margin with the indented lines under it, kept as written.
 * The shared slot is one list everywhere; an agent kind's own slot merges only where both machines have one (a slot
 * replaces the shared rules for that agent kind, so one is never made on a machine that had none).
 *
 * Two machines at a time cannot tell a rule that is new from one a third machine deleted since, so each also keeps how
 * often a rule was taken out and put back (`removed`, config.json `inboxRulesRemoved`; RuleTurns): an odd count is gone,
 * an even one is there, and the higher of two counts is the later word whatever either clock says. A rule never taken
 * out has none. Where the counts say nothing (no save took it out: a hand edit, an Inbox from before this), the three-way
 * merge decides as above, and what it takes out is counted. Two machines meeting for the first time (no base on either
 * side) take nothing out of each other's lists.
 *
 * A linked machine that sends an empty or broken list can only take out the rules the two had agreed on, and the list
 * before any merge that took rules out is kept (`inboxRulesPrevious`). An Inbox from before this sends no `rules`
 * and reads none: it keeps its own list until it updates. A list older than one already merged from that machine
 * (its `stamp`) is not merged again. A change here, which writes no record, says `event: rules` to a linked machine
 * that asks, so it reads this list again at once.
 *
 * Who saved a rule through an agent's `add_rule` (`saved_by`, config.json `inboxRulesSavedBy`) travels beside the
 * rules, keyed by the rule's text: on every save and merge it keeps only the rules that are still there (the older of
 * two for one rule), so it never brings a rule back or takes one out. An older Inbox sends none: its rules have none.
 */
import { INBOX_PROMPT_HOSTS, type InboxPromptHost, type InboxPromptsChange, type InboxRuleSavedBy } from "@plannotator/core/inbox-types";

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
   * The rules the sender last agreed on with the machine reading this list, and the `stamp` of the reader's list it
   * was built from: the reader merges against the newer of the two sides' agreements, so a rule taken out on one side
   * since never comes back from the other. Absent: none yet, or an earlier build.
   */
  base?: RuleSlots & { stamp?: number };
  /** Who saved which of these rules through `add_rule`. Absent from an earlier build: none. */
  saved_by?: InboxRuleSavedBy[];
  /** How often each rule ever taken out was taken out and put back. Absent from an earlier build: not known. */
  removed?: RuleTurns[];
}

type Slot = "shared" | InboxPromptHost;
/** A rule's turns in one slot: taken out (1), put back (2), taken out again (3)…: odd is gone, even is there. */
export interface RuleTurns {
  slot: Slot;
  text: string;
  turns: number;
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
  const savedBy = record(value)?.saved_by;
  const removed = record(value)?.removed;
  return {
    rules: slotsOf(rules.shared, record(rules.runtimes), (slot) => slot),
    ...(Number.isSafeInteger(stamp) ? { stamp: stamp as number } : {}),
    ...(savedBy !== undefined ? { saved_by: savedByOf(savedBy) } : {}),
    ...(Array.isArray(removed) ? { removed: turnsOf(removed) } : {}),
    ...(base && (base.shared == null || typeof base.shared === "string")
      ? { base: { ...slotsOf(base.shared, record(base.runtimes), (slot) => slot), ...(Number.isSafeInteger(base.stamp) ? { stamp: base.stamp as number } : {}) } }
      : {}),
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

/** Saved-by records as written (config.json, a linked machine's list); anything unreadable is left out. */
export function savedByOf(value: unknown): InboxRuleSavedBy[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const one = record(item);
    if (!one || typeof one.text !== "string" || typeof one.session !== "string" || typeof one.at !== "string") return [];
    return [{ text: one.text, session: one.session, host: typeof one.host === "string" ? one.host : null, at: one.at }];
  });
}

/** The records of the rules `rules` holds (in any slot), one per rule (the older), oldest first. */
export function savedByKept(records: readonly InboxRuleSavedBy[], rules: RuleSlots): InboxRuleSavedBy[] {
  const held = new Set([rules.shared, ...INBOX_PROMPT_HOSTS.map((host) => rules.runtimes[host])].flatMap(ruleUnits));
  const one = new Map<string, InboxRuleSavedBy>();
  for (const saved of records) {
    const was = one.get(saved.text);
    if (held.has(saved.text) && (!was || saved.at < was.at)) one.set(saved.text, saved);
  }
  return [...one.values()].sort((a, b) => (a.at === b.at ? (a.text < b.text ? -1 : 1) : a.at < b.at ? -1 : 1));
}

const SLOTS: readonly Slot[] = ["shared", ...INBOX_PROMPT_HOSTS];
const slotText = (rules: RuleSlots, slot: Slot) => (slot === "shared" ? rules.shared : rules.runtimes[slot]);

/** Turns as written (config.json, a linked machine's list); anything unreadable is left out. */
export function turnsOf(value: unknown): RuleTurns[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const one = record(item);
    if (!one || !SLOTS.includes(one.slot as Slot) || typeof one.text !== "string" || !Number.isSafeInteger(one.turns) || (one.turns as number) < 1) return [];
    return [{ slot: one.slot as Slot, text: one.text, turns: one.turns as number }];
  });
}

/** One slot's turns by rule, the higher where two lists both count it. */
const turnsIn = (slot: Slot, ...lists: (readonly RuleTurns[])[]) => {
  const out = new Map<string, number>();
  for (const one of lists.flat()) if (one.slot === slot) out.set(one.text, Math.max(one.turns, out.get(one.text) ?? 0));
  return out;
};

/**
 * The turns after a change, so each says what the lists now say: a rule held before (or in the list just read, `far`)
 * that is not in its slot is gone, one that is there is there; a rule whose count says so already keeps it. An agent
 * kind's slot this machine has not, and had not, says nothing of that kind's rules: their counts stay as they are. In
 * one order, so equal turns read equal.
 */
function turnsNow(turns: readonly RuleTurns[], rules: RuleSlots, before: RuleSlots = rules, far: RuleSlots = rules): RuleTurns[] {
  return SLOTS.flatMap((slot) => {
    const counts = turnsIn(slot, turns);
    if (slot !== "shared" && slotText(rules, slot) === null && slotText(before, slot) === null) {
      return [...counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([text, count]) => ({ slot, text, turns: count }));
    }
    const held = new Set(ruleUnits(slotText(rules, slot)));
    const known = [before, far];
    const all = new Set([...counts.keys(), ...held, ...known.flatMap((one) => ruleUnits(slotText(one, slot)))]);
    return [...all].sort().flatMap((text) => {
      const was = counts.get(text) ?? 0;
      const now = (was % 2 === 0) === held.has(text) ? was : was + 1;
      return now > 0 ? [{ slot, text, turns: now }] : [];
    });
  });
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
export function mergeRuleUnits(base: string | null, mine: string | null, theirs: string | null, turns: ReadonlyMap<string, number> = new Map()): string | null {
  // What the turns know (gone, or put back) is settled before the three-way merge, on every side of it.
  const gone = (unit: string) => (turns.get(unit) ?? 0) % 2 === 1;
  const back = (unit: string) => (turns.get(unit) ?? 0) > 0 && !gone(unit);
  const [b, m, t] = [ruleUnits(base).filter((unit) => !back(unit)), ruleUnits(mine).filter((unit) => !gone(unit)), ruleUnits(theirs).filter((unit) => !gone(unit))];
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

const emptySlots = (): RuleSlots => slotsOf(null, null, () => null);
const same = (a: RuleSlots, b: RuleSlots) => JSON.stringify(a) === JSON.stringify(b);
const slotsOnly = ({ shared, runtimes }: RuleSlots): RuleSlots => ({ shared, runtimes });
/** The rules of `base` that `held` holds too, slot by slot. */
const within = (base: RuleSlots, held: RuleSlots): RuleSlots => ({
  shared: agreedOf(base.shared, held.shared),
  runtimes: Object.fromEntries(INBOX_PROMPT_HOSTS.map((host) => [host, agreedOf(base.runtimes[host], held.runtimes[host])])) as Record<InboxPromptHost, string | null>,
});

/**
 * The base a merge runs against. Both sides hold one: the newer (theirs when it was built from a list of mine at
 * least as new as this side's own merge, `own`), so one missed read cannot let an older removal win. Only this side:
 * its rules that they still hold (they keep no record with this one, so they take nothing out). Only theirs: its rules
 * this side still holds (this side's config.json was deleted or emptied, or it never read them: it takes their rules
 * back instead of taking them out everywhere).
 */
export function mergeBase(mine: RuleSlots, theirs: RuleSlots, held: (RuleSlots & { own?: number }) | null, theirBase: (RuleSlots & { stamp?: number }) | null): RuleSlots | null {
  if (held && theirBase) return slotsOnly((theirBase.stamp ?? -1) >= (held.own ?? 0) ? theirBase : held);
  if (held) return within(held, theirs);
  if (!theirBase) return null;
  const base = within(theirBase, mine);
  // An agent kind's own list they hold and this side lost: merged from nothing, so this side takes theirs back.
  for (const host of INBOX_PROMPT_HOSTS) if (theirBase.runtimes[host] !== null && mine.runtimes[host] === null) base.runtimes[host] = "";
  return base;
}

/**
 * What this Inbox keeps after reading a linked machine's rules, and the new base with that machine. `base`: the one
 * the merge runs against (mergeBase). The new base: their rules this one holds too, and those this one took out that
 * they still hold (so the removal still reaches them). An agent kind's slot merges where both have one, or where the
 * two had agreed on one and one side emptied it since; never made on a machine that had none.
 */
export function settleSharedRules(mine: RuleSlots, theirs: RuleSlots, base: RuleSlots | null, turns: readonly RuleTurns[] = []): { rules: RuleSlots; base: RuleSlots } {
  const from = base ?? emptySlots();
  const sharedFrom = from.shared;
  const shared = mergeRuleUnits(sharedFrom, mine.shared, theirs.shared, turnsIn("shared", turns));
  const rules: RuleSlots = { shared, runtimes: { ...mine.runtimes } };
  const agreed: RuleSlots = { shared: agreedOf(theirs.shared, shared, sharedFrom), runtimes: { ...from.runtimes } };
  for (const host of INBOX_PROMPT_HOSTS) {
    const hostFrom = from.runtimes[host];
    if ((mine.runtimes[host] === null || theirs.runtimes[host] === null) && hostFrom === null) continue;
    const merged = mergeRuleUnits(hostFrom, mine.runtimes[host], theirs.runtimes[host], turnsIn(host, turns));
    rules.runtimes[host] = merged;
    agreed.runtimes[host] = agreedOf(theirs.runtimes[host], merged, hostFrom);
  }
  return { rules, base: agreed };
}

/** The prompts change that writes these rules (every slot, so one left empty there is emptied here). */
export function sharedRulesChange(rules: RuleSlots): InboxPromptsChange {
  return { inbox: { rules: rules.shared, runtimes: Object.fromEntries(INBOX_PROMPT_HOSTS.map((host) => [host, { rules: rules.runtimes[host] }])) as NonNullable<NonNullable<InboxPromptsChange["inbox"]>["runtimes"]> } };
}

/**
 * A rule an agent saved went into its agent kind's own list too (`add_rule`). Taken out or reworded on a machine that
 * has no such list, it goes from, or is reworded in, the one here as well: there the shared rules were that kind's.
 * A rewording is known by its record (the person's Edit keeps the session and time), else by being the one rule that
 * came as one went. When several came and went at once and nothing says which is which, the list here stays as it is:
 * old words are better than none.
 */
function withSavedFollowed(rules: RuleSlots, mine: RuleSlots, theirs: RuleSlots, own: readonly InboxRuleSavedBy[], far: readonly InboxRuleSavedBy[]): RuleSlots {
  const [before, after] = [ruleUnits(mine.shared), ruleUnits(rules.shared)];
  const gone = before.filter((unit) => !after.includes(unit));
  const saved = own.filter(({ text }) => gone.includes(text));
  if (saved.length === 0) return rules;
  const came = after.filter((unit) => !before.includes(unit));
  const reworded = new Map<string, string>();
  for (const { text, session, at } of saved) {
    const to = far.find((one) => one.session === session && one.at === at && came.includes(one.text))?.text;
    if (to) reworded.set(text, to);
  }
  const goneLeft = gone.filter((unit) => !reworded.has(unit));
  const cameLeft = came.filter((unit) => ![...reworded.values()].includes(unit));
  if (goneLeft.length === 1 && cameLeft.length === 1) reworded.set(goneLeft[0]!, cameLeft[0]!);
  const runtimes = { ...rules.runtimes };
  for (const host of INBOX_PROMPT_HOSTS) {
    if (theirs.runtimes[host] !== null) continue;
    for (const { text } of saved) {
      const to = reworded.get(text);
      if (!to && cameLeft.length > 0) continue;
      const now = { shared: null, runtimes };
      const next = (to ? withRuleReplaced({ inbox: { replace_rule: { from: text, to } } }, now) : withRuleRemoved({ inbox: { remove_rule: text } }, now)).inbox?.runtimes?.[host];
      if (next && "rules" in next) runtimes[host] = next.rules ?? null;
    }
  }
  return { ...rules, runtimes };
}

const lost = (before: RuleSlots, after: RuleSlots) =>
  [before.shared, ...INBOX_PROMPT_HOSTS.map((h) => before.runtimes[h])].some((slot, i) => {
    const kept = ruleUnits(i === 0 ? after.shared : after.runtimes[INBOX_PROMPT_HOSTS[i - 1]!]);
    return ruleUnits(slot).some((unit) => !kept.includes(unit));
  });

/**
 * What this Inbox last agreed with a linked machine, the stamp of that machine's list it last merged (`stamp`), and
 * this Inbox's own stamp just after that merge (`own`).
 */
type Base = RuleSlots & { stamp?: number; own?: number };

/**
 * A prompts change with `remove_rule` (Settings' remove): that rule taken out of every slot that holds it, as the
 * slots are now, so a rule an agent saved since the window last read them stays.
 */
export function withRuleRemoved(change: InboxPromptsChange, now: RuleSlots): InboxPromptsChange {
  const unit = change.inbox?.remove_rule;
  if (unit === undefined) return change;
  const { remove_rule: _gone, ...inbox } = change.inbox!;
  const [target] = ruleUnits(unit);
  const out = (slot: string | null) => (ruleUnits(slot).includes(target!) ? { value: joined(ruleUnits(slot).filter((one) => one !== target), slot) } : null);
  const shared = out(now.shared);
  if (shared) inbox.rules = shared.value;
  for (const host of INBOX_PROMPT_HOSTS) {
    const own = out(now.runtimes[host]);
    if (own) inbox.runtimes = { ...inbox.runtimes, [host]: { ...inbox.runtimes?.[host], rules: own.value } };
  }
  return { ...change, inbox };
}

/**
 * A prompts change with `replace_rule` (the person's Edit of one rule): `from` becomes `to` in every slot that holds
 * it, as the slots are now, at its place; a slot that holds `to` already only loses `from`.
 */
export function withRuleReplaced(change: InboxPromptsChange, now: RuleSlots): InboxPromptsChange {
  const asked = change.inbox?.replace_rule;
  if (!asked) return change;
  const { replace_rule: _done, ...inbox } = change.inbox!;
  const [from] = ruleUnits(asked.from);
  const put = (slot: string | null) => {
    const units = spaced(slot);
    if (!units.some(({ unit }) => unit === from)) return null;
    const kept = units.some(({ unit }) => unit === asked.to) ? units.filter(({ unit }) => unit !== from) : units.map((one) => (one.unit === from ? { ...one, unit: asked.to } : one));
    return { value: kept.length > 0 ? kept.map(({ unit, gap }, i) => (i > 0 ? "\n".repeat(gap) : "") + unit).join("\n") : null };
  };
  const shared = put(now.shared);
  if (shared) inbox.rules = shared.value;
  for (const host of INBOX_PROMPT_HOSTS) {
    const own = put(now.runtimes[host]);
    if (own) inbox.runtimes = { ...inbox.runtimes, [host]: { ...inbox.runtimes?.[host], rules: own.value } };
  }
  return { ...change, inbox };
}

/**
 * Kept outside config.json (`inbox/rules-stamp.json`), so a config.json restored from an older copy is still seen
 * after a save here: `highest`, the highest stamp this Inbox ever wrote; `lost`, the stamps of lists of this Inbox
 * a restore lost (after `from`, up to `to`).
 */
export interface RulesStampFile {
  highest?: number;
  lost?: { from: number; to: number };
}

export interface RulesSharedHost {
  loadConfig: () => { inboxRulesBases?: unknown; inboxRulesStamp?: unknown; inboxRulesSavedBy?: unknown; inboxRulesRemoved?: unknown };
  saveConfig: (patch: { inboxRulesBases?: Record<string, Base>; inboxRulesPrevious?: { rules: RuleSlots; at: string }; inboxRulesStamp?: number; inboxRulesSavedBy?: InboxRuleSavedBy[]; inboxRulesRemoved?: RuleTurns[] }) => unknown;
  savePrompts: (change: InboxPromptsChange) => void;
  /** Rewrites every agent note Plannotator wrote, as Settings' Save does. */
  refreshNotes: () => Promise<unknown>;
  now?: () => number;
  /** Whether config.json reads now: one that does not would read as no rules at all, and is neither sent nor merged into. */
  readable?: () => boolean;
  /** The stamp file (RulesStampFile); none: memory only (tests). */
  stamps?: { load: () => RulesStampFile; save: (value: RulesStampFile) => void };
}

/** Who saves a change through `add_rule`: each rule it adds is recorded as theirs. */
export interface RuleSaver {
  session: string;
  host: string | null;
}

const unitsIn = (rules: RuleSlots) => new Set([rules.shared, ...INBOX_PROMPT_HOSTS.map((host) => rules.runtimes[host])].flatMap(ruleUnits));

export function createRulesShared(host: RulesSharedHost) {
  const stampNow = (): number => {
    const held = host.loadConfig().inboxRulesStamp;
    return Number.isSafeInteger(held) ? (held as number) : 0;
  };
  const readable = () => host.readable?.() ?? true;
  const clock = () => (host.now ?? Date.now)();
  let memory: RulesStampFile = {};
  const stamps = host.stamps ?? { load: () => memory, save: (value: RulesStampFile) => void (memory = value) };
  /**
   * The stamps of lists this Inbox sent that config.json no longer knows (it was restored from an older copy, or
   * deleted: its stamp is below the highest ever written), or null.
   */
  const restoreSeen = (): { from: number; to: number } | null => {
    // A config.json that cannot be read right now (half-written by an editor) says nothing about a restore: its stamp
    // reads as 0, and recording that as a lost range would later bring back a rule the person removed.
    if (!readable()) return null;
    const now = stampNow();
    const file = stamps.load();
    const highest = Number.isSafeInteger(file.highest) ? (file.highest as number) : null;
    const lost = file.lost && Number.isSafeInteger(file.lost.from) && Number.isSafeInteger(file.lost.to) ? file.lost : null;
    if (highest === null) stamps.save({ highest: now });
    else if (now < highest && !(lost && lost.from <= now && lost.to === highest)) {
      const range = { from: Math.min(lost?.from ?? now, now), to: highest };
      stamps.save({ highest, lost: range });
      return range;
    }
    return lost;
  };
  const savedBy = () => savedByOf(host.loadConfig().inboxRulesSavedBy);
  /** Writes the records when they changed. */
  const keepSavedBy = (records: InboxRuleSavedBy[]) => {
    if (JSON.stringify(records) !== JSON.stringify(savedBy())) host.saveConfig({ inboxRulesSavedBy: records });
  };
  /** This Inbox's turns, as its rules are now: one put back or taken out by hand in config.json since reads so. */
  const turns = (rules: RuleSlots) => turnsNow(turnsOf(host.loadConfig().inboxRulesRemoved), rules);
  /** Writes the turns when they changed; whether they did. */
  const keepTurns = (next: RuleTurns[]): boolean => {
    if (JSON.stringify(next) === JSON.stringify(turnsOf(host.loadConfig().inboxRulesRemoved))) return false;
    host.saveConfig({ inboxRulesRemoved: next });
    return true;
  };
  /**
   * This Inbox's list; for a linked machine (`peer`, its link id), with what the two last agreed on. Null while
   * config.json does not read: an empty list from it would take every rule out on the linked machines.
   */
  const state = (peer: string | null = null): SharedRules | null => {
    if (!readable()) return null;
    const agreed = peer ? bases()[peer] : undefined;
    const base = agreed ? { ...slotsOnly(agreed), ...(agreed.stamp !== undefined ? { stamp: agreed.stamp } : {}) } : null;
    const rules = rulesOfConfig(host.loadConfig());
    return { rules, stamp: stampNow(), ...(base ? { base } : {}), saved_by: savedByKept(savedBy(), rules), removed: turns(rules) };
  };
  /**
   * The rules changed here: the stamp moves past every earlier one, the highest ever written included (and the clock,
   * so a config restored from before still moves on).
   */
  const stamped = () => {
    const file = stamps.load();
    const next = Math.max(stampNow() + 1, clock(), (Number.isSafeInteger(file.highest) ? (file.highest as number) : 0) + 1);
    host.saveConfig({ inboxRulesStamp: next });
    stamps.save({ ...file, highest: next });
  };
  const listeners = new Set<() => void>();
  const changed = () => {
    stamped();
    for (const listener of listeners) listener();
  };
  const bases = (): Record<string, Base> => {
    const all = record(host.loadConfig().inboxRulesBases) ?? {};
    return Object.fromEntries(Object.entries(all).flatMap(([peer, value]) => {
      const read = readSharedRules({ rules: value, stamp: record(value)?.stamp });
      const own = record(value)?.own;
      return read ? [[peer, { ...read.rules, ...(read.stamp !== undefined ? { stamp: read.stamp } : {}), ...(Number.isSafeInteger(own) ? { own: own as number } : {}) }]] : [];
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
    save(change: InboxPromptsChange, saver: RuleSaver | null = null): void {
      restoreSeen();
      const before = rulesOfConfig(host.loadConfig());
      host.savePrompts(withRuleReplaced(withRuleRemoved(change, before), before));
      const after = rulesOfConfig(host.loadConfig());
      // Only a change of the rules moves the stamp and tells linked machines: not a reminder, guide or writing-style
      // save, nor the remove of a rule already gone.
      if (same(before, after)) return;
      const had = unitsIn(before);
      const at = new Date(clock()).toISOString();
      const added = saver ? [...unitsIn(after)].filter((unit) => !had.has(unit)).map((text) => ({ text, session: saver.session, host: saver.host, at })) : [];
      // The person's own rewording stays the rule that session saved; words that were a rule already keep their own record.
      const edit = change.inbox?.replace_rule;
      const was = savedByKept(savedBy(), before);
      const reworded = edit && !had.has(edit.to) ? was.filter((one) => one.text === ruleUnits(edit.from)[0]).map((one) => ({ ...one, text: edit.to })) : [];
      keepSavedBy(savedByKept([...was, ...reworded, ...added], after));
      keepTurns(turnsNow(turns(before), after, before));
      changed();
    },
    /** A linked machine's rules, read in its list: merged three ways against what the two last agreed on. */
    adopt(peer: string, far: SharedRules): boolean {
      const lostHere = restoreSeen();
      const own = state();
      if (!own) return false;
      const mine = own.rules;
      const all = bases();
      // Their base was built from a list of this side that this config.json no longer knows (restored from an older
      // copy, or deleted; seen even after a save here, by the stamp file): what the restore lost is taken back, as
      // after a deletion, not taken out on every machine.
      const theirBase = far.base?.stamp;
      const restored = theirBase !== undefined && (theirBase > (own.stamp ?? 0) || (lostHere !== null && theirBase > lostHere.from && theirBase <= lostHere.to));
      const held = restored ? undefined : all[peer];
      // Read late, older than a list of that machine already merged: nothing in it is news.
      if (far.stamp !== undefined && held?.stamp !== undefined && far.stamp < held.stamp) return false;
      const from = mergeBase(mine, far.rules, held ?? null, far.base ?? null);
      // Its turns count only with what the two have agreed on before: a first meeting takes nothing out, and an earlier
      // build sends none, so its rules are weighed three ways alone.
      // The counts of an agent kind's slot the two do not share (settleSharedRules leaves it alone) are not for this list.
      const shares = (slot: Slot) => slot === "shared" || (mine.runtimes[slot] !== null && far.rules.runtimes[slot] !== null) || !!from && from.runtimes[slot] !== null;
      const both = [...(own.removed ?? []), ...(far.removed ?? []).filter(({ slot }) => shares(slot))];
      const settled = settleSharedRules(mine, far.rules, from, from && far.removed ? both : []);
      const next = { ...settled, rules: withSavedFollowed(settled.rules, mine, far.rules, own.saved_by ?? [], far.saved_by ?? []) };
      const moved = !same(next.rules, mine);
      if (moved) {
        if (lost(mine, next.rules)) host.saveConfig({ inboxRulesPrevious: { rules: mine, at: new Date().toISOString() } });
        host.savePrompts(sharedRulesChange(next.rules));
      }
      // Counted before any linked machine is told: it reads the rules and their turns together. Turns learned alone are told too.
      const learned = keepTurns(turnsNow(both, next.rules, mine, far.rules));
      if (moved || learned) changed();
      else if (restored) changed(); // so the linked machine reads this list, and its base with this side, again
      if (moved) void host.refreshNotes().catch(() => {});
      keepSavedBy(savedByKept([...(own.saved_by ?? []), ...(far.saved_by ?? [])], next.rules));
      const nextBase: Base = { ...next.base, ...(far.stamp !== undefined ? { stamp: far.stamp } : {}), own: stampNow() };
      if (!held || !same(held, nextBase)) host.saveConfig({ inboxRulesBases: { ...bases(), [peer]: nextBase } });
      return moved;
    },
  };
}

export type RulesShared = ReturnType<typeof createRulesShared>;
