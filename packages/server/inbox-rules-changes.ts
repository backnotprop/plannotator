/**
 * The rules agents took out or reworded (`add_rule` with `replaces`, the rules command and a coordinator all go through
 * it), kept with their words before (config.json `inboxRulesChanges`): Settings → Prompts lists the ones still open,
 * and Put back restores exactly those words. The person's own changes in Settings make none.
 *
 * The record travels beside the rules to linked machines (`changes` in their list, inbox-rules-shared.ts) and merges
 * as a union by id: a change made on one machine is listed on every other, and put back or let stand on any of them,
 * it is settled on all. Nothing is ever dropped, and there is no cap on how many are kept.
 */
import { randomUUID } from "node:crypto";
import { INBOX_PROMPT_HOSTS, type InboxPromptHost, type InboxPromptsChange, type InboxRuleChange } from "@plannotator/core/inbox-types";

type Slot = "shared" | InboxPromptHost;
const SLOTS: readonly Slot[] = ["shared", ...INBOX_PROMPT_HOSTS];
type Slots = { shared: string | null; runtimes: Record<InboxPromptHost, string | null> };
const slotText = (rules: Slots, slot: Slot) => (slot === "shared" ? rules.shared : rules.runtimes[slot]);

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const when = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);

/** Records as written (config.json, a linked machine's list); anything unreadable is left out. */
export function ruleChangesOf(value: unknown): InboxRuleChange[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const one = record(item);
    if (!one || typeof one.id !== "string" || typeof one.before !== "string" || one.before === "" || !(one.after === null || typeof one.after === "string")) return [];
    if (typeof one.session !== "string" || typeof one.at !== "string" || !Array.isArray(one.slots)) return [];
    const slots = one.slots.filter((slot): slot is Slot => SLOTS.includes(slot as Slot));
    const back = when(one.back);
    const kept = when(one.kept);
    return [{ id: one.id, before: one.before, after: one.after as string | null, slots, session: one.session, host: typeof one.host === "string" ? one.host : null, at: one.at, ...(back ? { back } : {}), ...(kept ? { kept } : {}) }];
  });
}

/** Every change either list knows, each once by id, settled where either says so; oldest first. */
export function mergeRuleChanges(...lists: readonly (readonly InboxRuleChange[])[]): InboxRuleChange[] {
  const one = new Map<string, InboxRuleChange>();
  for (const change of lists.flat()) {
    const was = one.get(change.id);
    const back = was?.back ?? change.back;
    const kept = was?.kept ?? change.kept;
    one.set(change.id, { ...(was ?? change), ...(back ? { back } : {}), ...(kept ? { kept } : {}) });
  }
  return [...one.values()].sort((a, b) => (a.at === b.at ? (a.id < b.id ? -1 : 1) : a.at < b.at ? -1 : 1));
}

/**
 * What an agent's save changed: each rule no list holds any more, with the words that came in its place when one rule
 * went and one came (a rewording), else as taken out.
 */
export function ruleChangesMade(before: Slots, after: Slots, units: (value: string | null) => string[], saver: { session: string; host: string | null }, at: string): InboxRuleChange[] {
  const all = (rules: Slots) => new Set(SLOTS.flatMap((slot) => units(slotText(rules, slot))));
  const [had, has] = [all(before), all(after)];
  const gone = [...had].filter((unit) => !has.has(unit));
  const came = [...has].filter((unit) => !had.has(unit));
  return gone.map((text) => ({
    id: randomUUID(),
    before: text,
    after: gone.length === 1 && came.length === 1 ? came[0]! : null,
    slots: SLOTS.filter((slot) => units(slotText(before, slot)).includes(text)),
    session: saver.session,
    host: saver.host,
    at,
  }));
}

/**
 * The prompts change that puts the words before back, on the lists as they are now: in place of the new words where
 * those still are (a `replace_rule`), else at the end of the lists that held them (an agent kind's list that is gone
 * since gets none; with none left, the rules for all agents). Null: the words are there already and the new ones gone.
 */
export function putBackChange(change: InboxRuleChange, now: Slots, units: (value: string | null) => string[]): InboxPromptsChange | null {
  const holds = (text: string) => SLOTS.some((slot) => units(slotText(now, slot)).includes(text));
  if (change.after !== null && holds(change.after)) return { inbox: { replace_rule: { from: change.after, to: change.before } } };
  if (holds(change.before)) return null;
  const live = change.slots.filter((slot) => slot === "shared" || now.runtimes[slot] !== null);
  const inbox: NonNullable<InboxPromptsChange["inbox"]> = {};
  for (const slot of live.length > 0 ? live : (["shared"] as Slot[])) {
    const current = slotText(now, slot);
    const text = current ? `${current}\n${change.before}` : change.before;
    if (slot === "shared") inbox.rules = text;
    else inbox.runtimes = { ...inbox.runtimes, [slot]: { rules: text } };
  }
  return { inbox };
}
