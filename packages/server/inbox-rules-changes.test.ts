/**
 * The rules agents took out or reworded (inbox-rules-changes.ts). What regresses: a wording the person removed, here or
 * on a linked computer, offered back again; an earlier wording offered beside the current one instead of in its place.
 */
import { describe, expect, test } from "bun:test";
import type { InboxPromptsChange } from "@plannotator/core/inbox-types";
import { createRulesShared, rulesOfConfig, type SharedRules } from "./inbox-rules-shared";
import { createRuleChanges } from "./inbox-rules-changes";

let clock = 1_000_000;
const agent = { session: "sess-1", host: "claude-code" };

function machine(rules: string | null = null, held: unknown = {}, broken = false) {
  const config: Record<string, any> = { prompts: { inbox: { rules, runtimes: {} } } };
  let file = held;
  const fail = () => {
    throw new Error("disk full");
  };
  const history = createRuleChanges(broken ? { load: fail, save: fail } : { load: () => file, save: (value) => void (file = value) });
  const shared = createRulesShared({
    now: () => (clock += 1000),
    loadConfig: () => config,
    saveConfig: (patch) => !!Object.assign(config, patch),
    savePrompts: (change: InboxPromptsChange) => {
      if (change.inbox && "rules" in change.inbox) config.prompts.inbox.rules = change.inbox.rules;
    },
    refreshNotes: async () => {},
    rulesChanged: history.changed,
  });
  const list = (reader: string): SharedRules => JSON.parse(JSON.stringify(shared.state(reader)!));
  const offered = () => history.removed(rulesOfConfig(config)).map(({ before, now }) => ({ before, now }));
  return { shared, list, offered, rules: () => rulesOfConfig(config).shared, save: (rules: string | null, by: typeof agent | null) => shared.save({ inbox: { rules } }, by) };
}

function settle(a: ReturnType<typeof machine>, b: ReturnType<typeof machine>) {
  for (let round = 0; round < 6; round++) if (!a.shared.adopt("b", b.list("a")) && !b.shared.adopt("a", a.list("b"))) return;
}

describe("rules agents changed", () => {
  test("a rule reworded twice offers each earlier wording in place of the current one; once the person removes it on a linked computer, nothing", () => {
    const a = machine("Be brief.\nRun the tests first.");
    const b = machine();
    settle(a, b);
    a.save("Be brief.\nRun the whole test file first.", agent);
    a.save("Be brief.\nRun every test file first.", agent);
    expect(a.offered()).toEqual([
      { before: "Run the whole test file first.", now: "Run every test file first." },
      { before: "Run the tests first.", now: "Run every test file first." },
    ]);
    settle(a, b);
    b.save("Be brief.", null);
    settle(a, b);
    expect(a.offered()).toEqual([]);
  });

  test("a rule an agent took out, put back by the person and removed by them again is not offered", () => {
    const a = machine("Be brief.\nRun the tests first.");
    const b = machine();
    settle(a, b);
    a.save("Be brief.", agent);
    expect(a.offered()).toEqual([{ before: "Run the tests first.", now: null }]);
    a.save("Be brief.\nRun the tests first.", null);
    settle(a, b);
    b.save("Be brief.", null);
    settle(a, b);
    expect(a.offered()).toEqual([]);
  });

  test("a history file of any shape, or one that cannot be read or written, never stops a rule being saved and synced", () => {
    const good = { id: "x1", before: "Old words.", after: null, slots: ["shared"], session: "s", host: null, at: "2026-12-01T00:00:00.000Z" };
    const shapes: [unknown, boolean][] = [[{ changes: {} }, false], [5, false], ["x", false], [[null], false], [{ changes: [null, 5, { id: 1 }, { ...good, slots: "shared" }, { ...good, after: 3 }, good] }, false], [{}, true]];
    for (const [held, broken] of shapes) {
      const a = machine("Be brief.\nRun the tests first.", held, broken);
      const b = machine();
      settle(a, b);
      a.save("Be brief.\nRun the whole test file first.", agent);
      a.save("Be brief.\nRun the whole test file first.\nUse made-up names.", null);
      settle(a, b);
      expect(b.rules()).toBe("Be brief.\nRun the whole test file first.\nUse made-up names.");
      if (!broken) expect(a.offered()).toEqual([{ before: "Run the tests first.", now: "Run the whole test file first." }, ...(JSON.stringify(held).includes("Old words") ? [{ before: "Old words.", now: null }] : [])]);
    }
  });
});
