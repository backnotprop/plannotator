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
 * Two machines at a time cannot tell a rule that is new from one a third machine took out since, so a rule carries a mark
 * from each time it was typed or saved (`marks`, config.json `inboxRulesMarks`; RuleMark). Taking it out marks gone the
 * ones that machine knew, for good: an old copy of the rule holds only gone marks and goes, wherever it is read; the
 * same words typed again, or on a machine that had not heard, have a mark of their own and stay. No clock is compared.
 * A rule with no mark (from before this, an older Inbox, or written into config.json by hand) is weighed three ways, as
 * above; one that stays though it was once taken out is marked then, so the machines settle.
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
 *
 * A rule only for coordinators (INBOX_COORDINATOR_RULE_PREFIX) is one of the list, kept, shown and merged as any other.
 * An Inbox from before that kind would hand it to every agent there, so the plain list says nothing of these rules but
 * in `base`, which names each: the older Inbox reads them as taken out and drops them. The whole list is in `all`, which
 * an Inbox that knows the kind reads instead. What an older one's list says of them, or leaves out, is no news here: only
 * the other rules are merged with it, and these stay at their place. Its marks for them, gone once it dropped them, would
 * take them out everywhere after it updates, so these rules' marks have ids of their own (COORDINATOR_MARK) that no older
 * Inbox ever reads, and a base it wrote counts without them (`Base.kinds`): after its update it takes them back.
 */
import { randomUUID } from "node:crypto";
import { INBOX_PROMPT_HOSTS, type InboxPromptHost, type InboxPromptsChange, type InboxRuleChange, type InboxRuleSavedBy } from "@plannotator/core/inbox-types";
import { mergeRuleChanges, putBackChange, ruleChangesMade, ruleChangesOf } from "./inbox-rules-changes";
import { inboxRuleForCoordinators, inboxRulesOfKind } from "@plannotator/shared/inbox/connection";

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
  /** The rules agents took out or reworded, with the words before (inbox-rules-changes.ts). Absent from an earlier build: none. */
  changes?: InboxRuleChange[];
  /** The marks of the sender's rules, and of those taken out. Absent from an earlier build: its rules are weighed three ways alone. */
  marks?: RuleMark[];
  /**
   * The whole list, the rules only for coordinators too: what of the fields above reads otherwise with them ({} when
   * nothing does). Absent from an Inbox before that kind of rule: what is above is all it knows.
   */
  all?: Pick<SharedRules, "base" | "saved_by" | "marks"> & { rules?: RuleSlots };
}

type Slot = "shared" | InboxPromptHost;
/** One typing of a rule in one slot, by its own `id`; `gone`: taken out since. An unmarked rule taken out has `id` "". */
export interface RuleMark {
  slot: Slot;
  text: string;
  id: string;
  gone?: true;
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
  const said = readPlainRules(value);
  const all = record(record(value)?.all);
  if (!said || !all) return said;
  const whole = readPlainRules({ ...(value as object), ...all });
  // Unreadable: as an older Inbox's list, which takes none of the coordinators' rules out.
  return whole ? { ...said, all: { rules: whole.rules, ...(whole.base ? { base: whole.base } : {}), ...(whole.saved_by ? { saved_by: whole.saved_by } : {}), ...(whole.marks ? { marks: whole.marks } : {}) } } : said;
}

function readPlainRules(value: unknown): SharedRules | null {
  const rules = record(record(value)?.rules);
  if (!rules || (rules.shared != null && typeof rules.shared !== "string")) return null;
  const stamp = record(value)?.stamp;
  const base = record(record(value)?.base);
  const savedBy = record(value)?.saved_by;
  const marks = record(value)?.marks;
  const changes = record(value)?.changes;
  return {
    rules: slotsOf(rules.shared, record(rules.runtimes), (slot) => slot),
    ...(Number.isSafeInteger(stamp) ? { stamp: stamp as number } : {}),
    ...(savedBy !== undefined ? { saved_by: savedByOf(savedBy) } : {}),
    ...(Array.isArray(marks) ? { marks: marksOf(marks) } : {}),
    ...(Array.isArray(changes) ? { changes: ruleChangesOf(changes) } : {}),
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
    else if (out.length > 0 && /^\s/.test(raw) && !inboxRuleForCoordinators(raw)) {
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

/** Starts the id of a mark of a rule only for coordinators: such a mark never goes to an Inbox from before that kind. */
const COORDINATOR_MARK = "c:";
const newMark = (slot: Slot, text: string): RuleMark => ({ slot, text, id: `${inboxRuleForCoordinators(text) ? COORDINATOR_MARK : ""}${randomUUID()}` });
/**
 * A coordinators' rule's mark as this Inbox counts it: one from before the kind (a plain id) has the same new id on every
 * machine, or is none when gone (an older Inbox drops these rules by itself: not a person's removal). Null: none.
 */
function ownKind(mark: RuleMark): RuleMark | null {
  if (mark.id === "" || mark.id.startsWith(COORDINATOR_MARK) || !inboxRuleForCoordinators(mark.text)) return mark;
  return mark.gone ? null : { ...mark, id: `${COORDINATOR_MARK}${mark.id}` };
}

/** Marks as written (config.json, a linked machine's list), each once, gone where any copy says so; anything unreadable is left out. */
export function marksOf(value: unknown): RuleMark[] {
  if (!Array.isArray(value)) return [];
  const out = new Map<string, RuleMark>();
  for (const item of value) {
    const one = record(item);
    if (!one || !SLOTS.includes(one.slot as Slot) || typeof one.text !== "string" || typeof one.id !== "string" || (one.id === "" && one.gone !== true)) continue;
    const mark = ownKind({ slot: one.slot as Slot, text: one.text, id: one.id, ...(one.gone === true ? { gone: true as const } : {}) });
    if (!mark) continue;
    const key = JSON.stringify([mark.slot, mark.text, mark.id]);
    out.set(key, out.get(key)?.gone ? { ...mark, gone: true } : mark);
  }
  return [...out.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, mark]) => mark);
}

/**
 * The marks once the rules are `rules`, so each says what the lists say: every mark of a rule not there is gone (one that
 * had none, held `before` or in the list just read, is marked so), and a rule there with only gone marks, or typed just
 * now (`typed`: not held `before`), has a new one.
 */
function marksNow(marks: readonly RuleMark[], rules: RuleSlots, before: RuleSlots = rules, far: RuleSlots = rules, typed = false): RuleMark[] {
  return marksOf(SLOTS.flatMap((slot) => {
    const mine = marks.filter((mark) => mark.slot === slot);
    // An agent kind's slot this machine has not: what the linked machine holds there is none of its rules.
    if (slot !== "shared" && slotText(rules, slot) === null && slotText(before, slot) === null) return mine.map((mark) => ({ ...mark, gone: true as const }));
    const [held, had] = [ruleUnits(slotText(rules, slot)), ruleUnits(slotText(before, slot))];
    const of = (text: string) => mine.filter((mark) => mark.text === text);
    const fresh = (text: string) => newMark(slot, text);
    return [...new Set([...mine.map((mark) => mark.text), ...held, ...had, ...ruleUnits(slotText(far, slot))])].flatMap((text): RuleMark[] => {
      const own = of(text);
      if (!held.includes(text)) return own.length > 0 ? own.map((mark) => ({ ...mark, gone: true })) : [{ slot, text, id: "", gone: true }];
      if (own.some((mark) => !mark.gone)) return own;
      return own.length > 0 || (typed && !had.includes(text)) ? [...own, fresh(text)] : [];
    });
  }));
}

const marksFor = (marks: readonly RuleMark[], slot: Slot, text: string) => marks.filter((mark) => mark.slot === slot && mark.text === text);
const holds = (rules: RuleSlots | null, slot: Slot, text: string) => !!rules && ruleUnits(slotText(rules, slot)).includes(text);

/** One side of a merge: its rules, its marks, and what it last agreed on with the other. */
interface Side {
  rules: RuleSlots;
  marks: readonly RuleMark[];
  base: RuleSlots | null;
}

/**
 * The marks a merge may go by. Where one side took a rule out with no mark of it to say so (it was read or taken out by
 * an Inbox from before marks), the other's marks would bring it back: they are left out, so the three-way merge decides.
 */
function marksWeighed(mine: Side, theirs: Side): { mine: RuleMark[]; theirs: RuleMark[] } {
  const tookOut = (side: Side, other: Side, { slot, text }: RuleMark) =>
    holds(side.base, slot, text) && !holds(side.rules, slot, text) &&
    !marksFor(side.marks, slot, text).some((mark) => mark.id !== "") && !marksFor(other.marks, slot, text).some((mark) => mark.gone);
  const weighed = (marks: readonly RuleMark[]) => marks.filter((mark) => !tookOut(mine, theirs, mark) && !tookOut(theirs, mine, mark));
  return { mine: weighed(mine.marks), theirs: weighed(theirs.marks) };
}

/**
 * A mark of their own for this side's unmarked rules that the other side typed too, apart (`agreed`, the merge's base,
 * has them not): the other's mark alone would stand for both, and taking its rule out there would take this one too.
 */
function marksOfOwn(mine: RuleSlots, marks: readonly RuleMark[], theirs: readonly RuleMark[], agreed: RuleSlots | null): RuleMark[] {
  return SLOTS.flatMap((slot) => ruleUnits(slotText(mine, slot)).filter((text) =>
    !holds(agreed, slot, text) && !marksFor(marks, slot, text).some((mark) => !mark.gone) && marksFor(theirs, slot, text).some((mark) => !mark.gone),
  ).map((text) => newMark(slot, text)));
}

/** What two lists' marks settle in one slot before its three-way merge. */
interface Settled {
  /** There: a mark that neither side knows gone. */
  there: ReadonlySet<string>;
  /** In my list, in theirs, only by marks the other side knows gone. */
  mineGone: ReadonlySet<string>;
  theirsGone: ReadonlySet<string>;
}
function settledIn(slot: Slot, mine: readonly RuleMark[], theirs: readonly RuleMark[]): Settled {
  const there = new Set(marksOf([...mine, ...theirs]).filter((mark) => mark.slot === slot && !mark.gone).map((mark) => mark.text));
  const gone = (marks: readonly RuleMark[]) => new Set(marks.filter((mark) => mark.slot === slot && !mark.gone && !there.has(mark.text)).map((mark) => mark.text));
  return { there, mineGone: gone(mine), theirsGone: gone(theirs) };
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
export function mergeRuleUnits(base: string | null, mine: string | null, theirs: string | null, marks?: Settled): string | null {
  // What the marks settle comes first: a rule that is there reads as added since the base, an old copy as not there.
  const [b, m, t] = [
    ruleUnits(base).filter((unit) => !marks?.there.has(unit)),
    ruleUnits(mine).filter((unit) => !marks?.mineGone.has(unit)),
    ruleUnits(theirs).filter((unit) => !marks?.theirsGone.has(unit)),
  ];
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
const mapSlots = (rules: RuleSlots, to: (value: string | null, slot: Slot) => string | null): RuleSlots => ({
  shared: to(rules.shared, "shared"),
  runtimes: Object.fromEntries(INBOX_PROMPT_HOSTS.map((host) => [host, to(rules.runtimes[host], host)])) as Record<InboxPromptHost, string | null>,
});
/** The rules an Inbox from before the coordinators' kind is told of, and merged with. */
const forEveryone = (rules: RuleSlots): RuleSlots => mapSlots(rules, (value) => inboxRulesOfKind(value, "everyone"));
const marksForEveryone = (marks: readonly RuleMark[]) => marks.filter(({ text }) => !inboxRuleForCoordinators(text));
/** `rules`, for everyone, with the coordinators' rules `mine` holds back at the places they had. */
const withCoordinators = (rules: RuleSlots, mine: RuleSlots): RuleSlots => mapSlots(rules, (value, slot) => {
  const was = slotText(mine, slot);
  if (inboxRulesOfKind(was, "everyone") === value) return was;
  const units = ruleUnits(value);
  ruleUnits(was).forEach((unit, i) => void (inboxRuleForCoordinators(unit) && units.splice(i, 0, unit)));
  return joined(units, value, was);
});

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
export function settleSharedRules(mine: RuleSlots, theirs: RuleSlots, base: RuleSlots | null, marks: { mine: readonly RuleMark[]; theirs: readonly RuleMark[] } = { mine: [], theirs: [] }): { rules: RuleSlots; base: RuleSlots } {
  const from = base ?? emptySlots();
  const sharedFrom = from.shared;
  const shared = mergeRuleUnits(sharedFrom, mine.shared, theirs.shared, settledIn("shared", marks.mine, marks.theirs));
  const rules: RuleSlots = { shared, runtimes: { ...mine.runtimes } };
  const agreed: RuleSlots = { shared: agreedOf(theirs.shared, shared, sharedFrom), runtimes: { ...from.runtimes } };
  for (const host of INBOX_PROMPT_HOSTS) {
    const hostFrom = from.runtimes[host];
    if ((mine.runtimes[host] === null || theirs.runtimes[host] === null) && hostFrom === null) continue;
    const merged = mergeRuleUnits(hostFrom, mine.runtimes[host], theirs.runtimes[host], settledIn(host, marks.mine, marks.theirs));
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
type Base = RuleSlots & { stamp?: number; own?: number; /** Written by an Inbox that knows the coordinators' rules: one without says nothing of them. */ kinds?: true };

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
  loadConfig: () => { inboxRulesBases?: unknown; inboxRulesStamp?: unknown; inboxRulesSavedBy?: unknown; inboxRulesMarks?: unknown; inboxRulesChanges?: unknown };
  saveConfig: (patch: { inboxRulesBases?: Record<string, Base>; inboxRulesPrevious?: { rules: RuleSlots; at: string }; inboxRulesStamp?: number; inboxRulesSavedBy?: InboxRuleSavedBy[]; inboxRulesMarks?: RuleMark[]; inboxRulesChanges?: InboxRuleChange[] }) => unknown;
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
  const changesHeld = () => ruleChangesOf(host.loadConfig().inboxRulesChanges);
  /** Writes the agents' changes when they changed; whether they did. */
  const keepChanges = (next: InboxRuleChange[]): boolean => JSON.stringify(next) !== JSON.stringify(changesHeld()) && host.saveConfig({ inboxRulesChanges: next }) !== false;
  const marksHeld = () => marksOf(host.loadConfig().inboxRulesMarks);
  /** Writes the marks when they changed; whether they did (false too when the save did not land). */
  const keepMarks = (next: RuleMark[]): boolean => JSON.stringify(next) !== JSON.stringify(marksHeld()) && host.saveConfig({ inboxRulesMarks: next }) !== false;
  /** This Inbox's marks, as its rules are now: a rule taken out of config.json, or put back, by hand is marked so here, once. */
  const marksHere = (rules: RuleSlots): RuleMark[] => {
    const held = marksHeld();
    const next = marksNow(held, rules);
    if (JSON.stringify(next) === JSON.stringify(held) || keepMarks(next)) return next;
    // Not saved: a new id would be another one on every read, and two machines would tell each other of them for good.
    return next.filter((mark) => mark.id === "" || marksFor(held, mark.slot, mark.text).some(({ id }) => id === mark.id));
  };
  /**
   * This Inbox's list; for a linked machine (`peer`, its link id), with what the two last agreed on. Null while
   * config.json does not read: an empty list from it would take every rule out on the linked machines.
   */
  const state = (peer: string | null = null): SharedRules | null => {
    if (!readable()) return null;
    const agreed = peer ? bases()[peer] : undefined;
    const stamp = agreed?.stamp !== undefined ? { stamp: agreed.stamp } : {};
    const rules = rulesOfConfig(host.loadConfig());
    const marks = marksHere(rules);
    const changes = changesHeld();
    const whole = { rules, ...(agreed ? { base: { ...slotsOnly(agreed), ...stamp } } : {}), saved_by: savedByKept(savedBy(), rules), marks, changes };
    // For an Inbox from before the coordinators' rules: the others, and a base that names these, so it takes them out.
    const plain = forEveryone(rules);
    const base = agreed && mapSlots(forEveryone(agreed), (value, slot) => {
      if (slot !== "shared" && value === null) return null;
      const known = [...ruleUnits(slotText(rules, slot)), ...marks.filter((mark) => mark.slot === slot).map((mark) => mark.text)].filter(inboxRuleForCoordinators);
      return joined([...ruleUnits(value), ...new Set(known)], value);
    });
    const said = { rules: plain, ...(base ? { base: { ...base, ...stamp } } : {}), saved_by: savedByKept(savedBy(), plain), marks: marksForEveryone(marks), changes };
    return { ...said, stamp: stampNow(), all: JSON.stringify(said) === JSON.stringify(whole) ? {} : whole };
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
      const kinds = record(value)?.kinds === true;
      return read ? [[peer, { ...(kinds ? read.rules : forEveryone(read.rules)), ...(kinds ? { kinds } : {}), ...(read.stamp !== undefined ? { stamp: read.stamp } : {}), ...(Number.isSafeInteger(own) ? { own: own as number } : {}) }]] : [];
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
      const marks = readable() ? marksHere(before) : [];
      const restore = change.inbox?.restore_rule;
      // An agent's change put back, or let stand (inbox-rules-changes.ts): settled here, and on every linked machine.
      const settle = change.inbox?.put_back ?? change.inbox?.keep_change;
      if (settle !== undefined) {
        const one = changesHeld().find(({ id }) => id === settle);
        if (!one) return;
        const back = change.inbox?.put_back !== undefined ? putBackChange(one, before, ruleUnits) : null;
        if (back) host.savePrompts(withRuleReplaced(back, before));
        const at = new Date(clock()).toISOString();
        keepChanges(mergeRuleChanges(changesHeld(), [change.inbox?.put_back !== undefined ? { ...one, back: at } : { ...one, kept: at }]));
        if (!back) return changed();
      } else if (restore) {
        // Apply Undo to the lists as they are now. A concurrent addition or a repeated Undo survives intact.
        const inbox: NonNullable<InboxPromptsChange["inbox"]> = {};
        for (const slot of restore.slots) {
          const current = slotText(before, slot);
          if (ruleUnits(current).includes(restore.text)) continue;
          const rules = current ? `${current}\n${restore.text}` : restore.text;
          if (slot === "shared") inbox.rules = rules;
          else inbox.runtimes = { ...inbox.runtimes, [slot]: { rules } };
        }
        if (!Object.keys(inbox).length) return;
        host.savePrompts({ inbox });
      } else {
        host.savePrompts(withRuleReplaced(withRuleRemoved(change, before), before));
      }
      const after = rulesOfConfig(host.loadConfig());
      // Only a change of the rules moves the stamp and tells linked machines: not a reminder, guide or writing-style
      // save, nor the remove of a rule already gone.
      if (same(before, after)) return settle !== undefined ? changed() : undefined;
      const had = unitsIn(before);
      const at = new Date(clock()).toISOString();
      const added = saver ? [...unitsIn(after)].filter((unit) => !had.has(unit)).map((text) => ({ text, session: saver.session, host: saver.host, at })) : [];
      // The person's own rewording stays the rule that session saved; words that were a rule already keep their own record.
      const edit = change.inbox?.replace_rule;
      if (restore && !had.has(restore.text)) {
        const { slots: _, ...original } = restore;
        added.push(original);
      }
      const was = savedByKept(savedBy(), before);
      const reworded = edit && !had.has(edit.to) ? was.filter((one) => one.text === ruleUnits(edit.from)[0]).map((one) => ({ ...one, text: edit.to })) : [];
      keepSavedBy(savedByKept([...was, ...reworded, ...added], after));
      if (saver) keepChanges(mergeRuleChanges(changesHeld(), ruleChangesMade(before, after, ruleUnits, saver, at)));
      keepMarks(marksNow(marks, after, before, after, true));
      changed();
    },
    /** A linked machine's rules, read in its list: merged three ways against what the two last agreed on. */
    adopt(peer: string, said: SharedRules): boolean {
      const lostHere = restoreSeen();
      const here = state();
      if (!here) return false;
      // An Inbox from before the coordinators' rules: only the others are merged with it; these stay here as they are.
      const older = said.all === undefined;
      const plain = <T extends RuleSlots>(rules: T): T => (older ? { ...rules, ...forEveryone(rules) } : rules);
      const far: SharedRules = older
        ? { ...said, rules: plain(said.rules), ...(said.base ? { base: plain(said.base) } : {}), ...(said.marks ? { marks: marksForEveryone(said.marks) } : {}) }
        : { ...said, ...said.all };
      const own = { ...here, ...here.all };
      const whole = own.rules;
      const mine = plain(whole);
      const all = bases();
      // Their base was built from a list of this side that this config.json no longer knows (restored from an older
      // copy, or deleted; seen even after a save here, by the stamp file): what the restore lost is taken back, as
      // after a deletion, not taken out on every machine.
      const theirBase = far.base?.stamp;
      const restored = theirBase !== undefined && (theirBase > (own.stamp ?? 0) || (lostHere !== null && theirBase > lostHere.from && theirBase <= lostHere.to));
      const held = restored || !all[peer] ? undefined : plain(all[peer]);
      // Read late, older than a list of that machine already merged: nothing in it is news.
      if (far.stamp !== undefined && held?.stamp !== undefined && far.stamp < held.stamp) return false;
      const from = mergeBase(mine, far.rules, held ?? null, far.base ?? null);
      // Marks of an agent kind's slot the two do not share (settleSharedRules leaves it alone) are not for this list. An
      // earlier build sends none: its rules are weighed three ways alone.
      const shares = (slot: Slot) => slot === "shared" || (mine.runtimes[slot] !== null && far.rules.runtimes[slot] !== null) || (from !== null && from.runtimes[slot] !== null);
      const ownMarks = own.marks ?? [];
      const marks = { mine: older ? marksForEveryone(ownMarks) : ownMarks, theirs: (far.marks ?? []).filter(({ slot }) => shares(slot)) };
      marks.mine = [...marks.mine, ...marksOfOwn(mine, marks.mine, marks.theirs, from)];
      const settled = settleSharedRules(mine, far.rules, from, far.marks ? marksWeighed({ rules: mine, marks: marks.mine, base: held ?? null }, { rules: far.rules, marks: marks.theirs, base: far.base ?? null }) : undefined);
      const merged = withSavedFollowed(settled.rules, mine, far.rules, own.saved_by ?? [], far.saved_by ?? []);
      const next = { ...settled, rules: older ? withCoordinators(merged, whole) : merged };
      const moved = !same(next.rules, whole);
      if (moved) {
        if (lost(whole, next.rules)) host.saveConfig({ inboxRulesPrevious: { rules: whole, at: new Date().toISOString() } });
        host.savePrompts(sharedRulesChange(next.rules));
      }
      // Marked before any linked machine is told, so it reads the rules and their marks together; marks learned alone are told too.
      const learned = keepMarks(marksNow([...ownMarks, ...marks.mine, ...marks.theirs], next.rules, whole, far.rules));
      const heard = keepChanges(mergeRuleChanges(own.changes ?? [], far.changes ?? []));
      if (moved || learned || restored || heard) changed(); // `restored`: so the linked machine reads this list, and its base with this side, again
      if (moved) void host.refreshNotes().catch(() => {});
      keepSavedBy(savedByKept([...(own.saved_by ?? []), ...(far.saved_by ?? [])], next.rules));
      const nextBase: Base = { ...next.base, ...(far.stamp !== undefined ? { stamp: far.stamp } : {}), own: stampNow(), kinds: true };
      if (!held || !same(held, nextBase)) host.saveConfig({ inboxRulesBases: { ...bases(), [peer]: nextBase } });
      return moved;
    },
  };
}

export type RulesShared = ReturnType<typeof createRulesShared>;
