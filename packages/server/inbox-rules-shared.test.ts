/**
 * One list of the person's rules on every linked machine (inbox-rules-shared.ts), between two machines that each keep
 * their own config in memory and read each other's list as a linked Inbox does. What regresses: a rule saved on one
 * machine never reaching the other (either way), a line lost when two lists first meet or two saves cross, the two
 * machines settling on different orders, a line taken out on one coming back from the other, a Settings save of
 * other prompts bumping the revision, and an older Inbox's list (no `rules`) read as an empty one.
 */
import { describe, expect, test } from "bun:test";
import type { InboxPromptsChange } from "@plannotator/core/inbox-types";
import { createRulesShared, readSharedRules, type SharedRules } from "./inbox-rules-shared";

type Config = { prompts?: { inbox?: { rules?: string; reminder?: string; runtimes?: Record<string, { rules?: string }> } }; inboxRulesRev?: number; inboxRulesSynced?: boolean };

function machine(rules?: string) {
  const config: Config = { prompts: { inbox: rules ? { rules } : {} } };
  let other: { state: () => SharedRules } | null = null;
  const savePrompts = (change: InboxPromptsChange) => {
    const inbox = (config.prompts!.inbox ??= {});
    if (change.inbox && "rules" in change.inbox) inbox.rules = change.inbox.rules ?? undefined;
    if (change.inbox && "reminder" in change.inbox) inbox.reminder = change.inbox.reminder ?? undefined;
    for (const [host, own] of Object.entries(change.inbox?.runtimes ?? {})) (inbox.runtimes ??= {})[host] = { rules: own?.rules ?? undefined };
  };
  const shared = createRulesShared({
    loadConfig: () => config,
    saveConfig: (patch) => Object.assign(config, patch),
    savePrompts,
    far: () => (other ? [other.state()] : []),
    refreshNotes: async () => {},
  });
  return { config, shared, linkTo: (to: { shared: { state: () => SharedRules } } | null) => (other = to?.shared ?? null), rules: () => config.prompts?.inbox?.rules };
}

/** Each machine reads the other's list (a linked Inbox's list read), a few rounds, as the peer link does. */
function settle(a: ReturnType<typeof machine>, b: ReturnType<typeof machine>) {
  for (let round = 0; round < 3; round++) {
    a.shared.adopt(JSON.parse(JSON.stringify(b.shared.state())));
    b.shared.adopt(JSON.parse(JSON.stringify(a.shared.state())));
  }
}

function pair(aRules?: string, bRules?: string) {
  const a = machine(aRules);
  const b = machine(bRules);
  a.linkTo(b);
  b.linkTo(a);
  return { a, b };
}

describe("the person's rules across two linked machines", () => {
  test("first link: every line of both, once, in the same order on both", () => {
    const { a, b } = pair("Be brief.\nMerge when green.", "Bring pictures.\nBe brief.");
    settle(a, b);
    expect(a.rules()).toBe("Bring pictures.\nBe brief.\nMerge when green.");
    expect(b.rules()).toBe(a.rules());
    expect(a.shared.state().rev).toBe(b.shared.state().rev);
  });

  test("a save on A reaches B, a save on B reaches A, and a line taken out on one stays out on both", () => {
    const { a, b } = pair("Be brief.");
    settle(a, b);
    a.shared.save({ inbox: { rules: "Be brief.\nMerge when green." } });
    settle(a, b);
    expect(b.rules()).toBe("Be brief.\nMerge when green.");
    b.shared.save({ inbox: { rules: "Merge when green." } });
    settle(a, b);
    expect(a.rules()).toBe("Merge when green.");
    expect(b.rules()).toBe("Merge when green.");
  });

  test("two saves of the same revision before either read the other: both lines kept, on both", () => {
    const { a, b } = pair("Be brief.");
    settle(a, b);
    // Neither has read the other's list since.
    a.linkTo(null);
    b.linkTo(null);
    a.shared.save({ inbox: { rules: "Be brief.\nMerge when green." } });
    b.shared.save({ inbox: { rules: "Be brief.\nBring pictures." } });
    expect(a.shared.state().rev).toBe(b.shared.state().rev);
    a.linkTo(b);
    b.linkTo(a);
    settle(a, b);
    expect(a.rules()).toBe(b.rules());
    expect(a.rules()?.split("\n").sort()).toEqual(["Be brief.", "Bring pictures.", "Merge when green."]);
  });

  test("a save of other prompts moves no revision; an older Inbox's list carries no rules and is never read as none", () => {
    const { a } = pair("Be brief.");
    a.shared.save({ inbox: { reminder: "Short." } });
    expect(a.shared.state().rev).toBe(0);
    expect(readSharedRules(undefined)).toBeNull();
    expect(readSharedRules({ rev: 3 })).toBeNull();
  });
});
