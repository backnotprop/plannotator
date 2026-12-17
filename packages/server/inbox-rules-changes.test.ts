/**
 * The rules agents took out or reworded (inbox-rules-changes.ts). What regresses: the words before lost (to a later
 * save, a merge, a linked machine that knows nothing of them), Put back that does not restore exactly those words at
 * their place, and a change made on a linked machine that is not listed here or cannot be put back from here.
 */
import { describe, expect, test } from "bun:test";
import type { InboxPromptsChange } from "@plannotator/core/inbox-types";
import { createRulesShared, readSharedRules, rulesOfConfig, type SharedRules } from "./inbox-rules-shared";
import { ruleChangesOf } from "./inbox-rules-changes";

let clock = 1_000_000;
const agent = { session: "sess-1", host: "claude-code" };

function machine(rules: string | null = null) {
  const config: Record<string, any> = { prompts: { inbox: { rules, runtimes: {} } } };
  const shared = createRulesShared({
    now: () => (clock += 1000),
    loadConfig: () => config,
    saveConfig: (patch) => !!Object.assign(config, patch),
    savePrompts: (change: InboxPromptsChange) => {
      if (change.inbox && "rules" in change.inbox) config.prompts.inbox.rules = change.inbox.rules;
      for (const [host, slot] of Object.entries(change.inbox?.runtimes ?? {})) config.prompts.inbox.runtimes[host] = { rules: slot?.rules ?? null };
    },
    refreshNotes: async () => {},
  });
  const list = (reader: string | null = null): SharedRules => JSON.parse(JSON.stringify(shared.state(reader)!));
  return { config, shared, list, rules: () => rulesOfConfig(config).shared, changes: () => ruleChangesOf(config.inboxRulesChanges) };
}

function settle(machines: Record<string, ReturnType<typeof machine>>) {
  for (let round = 0; round < 6; round++) {
    let moved = false;
    for (const [id, m] of Object.entries(machines)) for (const [other, o] of Object.entries(machines)) if (other !== id && m.shared.adopt(other, o.list(id))) moved = true;
    if (!moved) return;
  }
  throw new Error("never settled");
}

const ORIGINAL = "Be brief.\nAsk me before you merge anything to main — even a typo fix.\n  Unless I said \"ship it\" in the thread.\nRun the tests first.";

describe("rules agents changed", () => {
  test("the words before are kept exactly, through later saves and a linked machine that sends none", () => {
    const a = machine(ORIGINAL);
    a.shared.save({ inbox: { rules: "Be brief.\nRun the tests first." } }, agent);
    a.shared.save({ inbox: { rules: "Be brief.\nRun the whole test file first." } }, agent);
    a.shared.save({ inbox: { rules: "Be brief.\nRun the whole test file first.\nUse made-up names." } });
    // An older linked Inbox sends no `changes`; another sends an unreadable one.
    const older = machine("Be brief.\nRun the whole test file first.\nUse made-up names.");
    a.shared.adopt("older", { ...older.list("a"), changes: undefined });
    a.shared.adopt("broken", readSharedRules({ ...older.list("a"), changes: [{ id: 3 }] })!);
    expect(a.changes().map(({ before, after }) => ({ before, after }))).toEqual([
      { before: "Ask me before you merge anything to main — even a typo fix.\n  Unless I said \"ship it\" in the thread.", after: null },
      { before: "Run the tests first.", after: "Run the whole test file first." },
    ]);
    // The person's own save made none.
    expect(a.changes()).toHaveLength(2);
  });

  test("Put back restores exactly the words before: in place of the new words, or back in the list; the record stays, settled", () => {
    const a = machine(ORIGINAL);
    a.shared.save({ inbox: { rules: ORIGINAL.replace("Run the tests first.", "Run the whole test file first.") } }, agent);
    a.shared.save({ inbox: { rules: "Be brief.\nRun the whole test file first." } }, agent);
    const [reworded, removed] = a.changes();
    a.shared.save({ inbox: { put_back: reworded!.id } });
    expect(a.rules()).toBe("Be brief.\nRun the tests first.");
    a.shared.save({ inbox: { put_back: removed!.id } });
    expect(a.rules()).toBe("Be brief.\nRun the tests first.\nAsk me before you merge anything to main — even a typo fix.\n  Unless I said \"ship it\" in the thread.");
    expect(a.changes().every((change) => change.back)).toBe(true);
    expect(a.changes().map(({ before }) => before)).toEqual(["Run the tests first.", removed!.before]);
  });

  test("a change an agent made on a linked machine is listed here, and put back here it is back on both", () => {
    const a = machine(ORIGINAL);
    const b = machine();
    settle({ a, b });
    b.shared.save({ inbox: { rules: "Be brief.\nRun the tests first." } }, agent);
    settle({ a, b });
    expect(a.rules()).toBe("Be brief.\nRun the tests first.");
    const [change] = a.changes();
    expect(change?.before).toBe("Ask me before you merge anything to main — even a typo fix.\n  Unless I said \"ship it\" in the thread.");
    a.shared.save({ inbox: { put_back: change!.id } });
    settle({ a, b });
    expect(b.rules()).toBe(a.rules());
    expect(b.rules()).toContain(change!.before);
    expect(b.changes()[0]?.back).toBeDefined();
  });
});
