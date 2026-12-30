/**
 * The rules agents took out or reworded through `add_rule` (the tool, the rules command, a coordinator), kept with
 * their words before in a file of this computer's own (`inbox/rule-changes.json`, no cap), so an agent the person asks
 * can put one back: `plannotator inbox rules list --removed`, then `rules restore <id>`, which is `add_rule` itself.
 * Read only by `GET /api/inbox/settings/rule-changes`: never by the window, a settings read or a linked computer.
 *
 * Wordings a rewording joins are one rule. Anything but an agent's `add_rule` here that takes one of its wordings out
 * (the person in Settings, a linked computer's list) forgets that rule, so what the person removed stays gone.
 */
import { randomUUID } from "node:crypto";
import { INBOX_PROMPT_HOSTS, type InboxPromptHost } from "@plannotator/core/inbox-types";
import { ruleUnits, type RuleSaver, type RuleSlots } from "./inbox-rules-shared";

type Slot = "shared" | InboxPromptHost;
const SLOTS: readonly Slot[] = ["shared", ...INBOX_PROMPT_HOSTS];

/** An agent's change: `after` null when it took the rule out. `slots`: the lists that held the words before. */
export interface RuleChange {
  id: string;
  before: string;
  after: string | null;
  slots: Slot[];
  session: string;
  host: string | null;
  at: string;
}

/** A wording that can go back: `now` is the rule's wording in the lists now, which it replaces (null: it is added). */
export type RemovedRule = RuleChange & { now: string | null };

const unitsOf = (rules: RuleSlots, slot: Slot) => ruleUnits(slot === "shared" ? rules.shared : rules.runtimes[slot]);
const allUnits = (rules: RuleSlots) => new Set(SLOTS.flatMap((slot) => unitsOf(rules, slot)));

/** Each wording's rule: one key for the wordings rewordings join. */
function ruleOf(changes: readonly RuleChange[]): (text: string) => string {
  const up = new Map<string, string>();
  const top = (text: string) => {
    while (up.has(text)) text = up.get(text)!;
    return text;
  };
  for (const { before, after } of changes) {
    const [a, b] = [top(before), after === null ? null : top(after)];
    if (b !== null && a !== b) up.set(b, a);
  }
  return top;
}

/** Newest first, each wording once: those not in the lists now, of a rule an agent here took out or that is there now. */
export function removedRules(changes: readonly RuleChange[], rules: RuleSlots): RemovedRule[] {
  const top = ruleOf(changes);
  const held = allUnits(rules);
  const now = new Map(changes.flatMap(({ before, after }) => [before, after].flatMap((text) => (text !== null && held.has(text) ? [[top(text), text] as const] : []))));
  const takenOut = new Set(changes.filter(({ after }) => after === null).map(({ before }) => top(before)));
  const seen = new Set<string>();
  return [...changes].reverse().flatMap((change) => {
    const rule = top(change.before);
    if (held.has(change.before) || seen.has(change.before) || !(now.has(rule) || takenOut.has(rule))) return [];
    seen.add(change.before);
    return [{ ...change, now: now.get(rule) ?? null }];
  });
}

const isChange = (one: unknown): one is RuleChange => {
  const c = one as Partial<RuleChange> | null;
  return !!c && typeof c === "object" && typeof c.id === "string" && typeof c.before === "string" && (c.after === null || typeof c.after === "string")
    && Array.isArray(c.slots) && c.slots.every((slot) => SLOTS.includes(slot)) && typeof c.session === "string" && (c.host === null || typeof c.host === "string") && typeof c.at === "string";
};

/** Never in the way of a rule: an unreadable file counts as empty, a bad entry is skipped, a failure is a log line. */
export function createRuleChanges(file: { load: () => unknown; save: (value: { changes: RuleChange[] }) => void }) {
  const held = (): RuleChange[] => {
    const changes = (file.load() as { changes?: unknown } | null)?.changes;
    return Array.isArray(changes) ? changes.filter(isChange) : [];
  };
  const safely = <T>(run: () => T, fallback: T): T => {
    try {
      return run();
    } catch (error) {
      console.error(`Inbox: the rules agents changed (inbox/rule-changes.json): ${error instanceof Error ? error.message : String(error)}`);
      return fallback;
    }
  };
  return {
    removed: (rules: RuleSlots) => safely(() => removedRules(held(), rules), []),
    /** A change of the rules here: an agent's is kept; any other forgets each rule it took a wording of out. */
    changed: (before: RuleSlots, after: RuleSlots, saver: RuleSaver | null): void => safely(() => changedNow(before, after, saver), undefined),
  };
  function changedNow(before: RuleSlots, after: RuleSlots, saver: RuleSaver | null): void {
    const [had, has] = [allUnits(before), allUnits(after)];
    const gone = [...had].filter((unit) => !has.has(unit));
    const came = [...has].filter((unit) => !had.has(unit));
    if (gone.length === 0) return;
    const changes = held();
    if (saver) {
      const instead = gone.length === 1 && came.length === 1 ? came[0]! : null;
      const at = new Date().toISOString();
      const made = gone.map((text) => ({ id: randomUUID(), before: text, after: instead, slots: SLOTS.filter((slot) => unitsOf(before, slot).includes(text)), session: saver.session, host: saver.host, at }));
      return file.save({ changes: [...changes, ...made] });
    }
    const top = ruleOf(changes);
    const forgotten = new Set(gone.map(top));
    const kept = changes.filter(({ before }) => !forgotten.has(top(before)));
    if (kept.length !== changes.length) file.save({ changes: kept });
  }
}
