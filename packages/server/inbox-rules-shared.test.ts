/**
 * The person's rules as one list on linked machines (inbox-rules-shared.ts). What regresses: a rule typed on one
 * machine lost to saves on another, a removal not spreading, a stale or empty list wiping rules, machines that never
 * settle on one list, an agent kind's own slot made on a machine that had none, multi-line rules flattened. Machines
 * are in memory here; the two-process case is in inbox-archived-machines.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { INBOX_PROMPT_HOSTS, type InboxPromptsChange } from "@plannotator/core/inbox-types";
import { createRulesShared, mergeBase, readSharedRules, ruleUnits, rulesOfConfig, settleSharedRules, type SharedRules } from "./inbox-rules-shared";

type Config = { prompts?: { inbox?: { rules?: string | null; runtimes?: Record<string, { rules?: string | null }> } }; inboxRulesBases?: unknown; inboxRulesPrevious?: unknown };

/** One clock for every machine here, a second a tick: stamps never tie by chance. */
let clock = 1_000_000;

/** One machine: its config.json in memory, and its list as a linked machine reads it. */
function machine(rules: string | null = null, own: Record<string, string> = {}) {
  const config: Config = { prompts: { inbox: { rules, runtimes: Object.fromEntries(Object.entries(own).map(([h, r]) => [h, { rules: r }])) } } };
  const writable = { now: true };
  let baseWrites = 0;
  const shared = createRulesShared({
    now: () => (clock += 1000),
    loadConfig: () => config,
    saveConfig: (patch) => {
      if (!writable.now) return false;
      if ("inboxRulesBases" in patch) baseWrites++;
      return !!Object.assign(config, patch);
    },
    savePrompts: (change: InboxPromptsChange) => {
      if (change.inbox && "rules" in change.inbox) config.prompts!.inbox!.rules = change.inbox.rules;
      for (const [host, slot] of Object.entries(change.inbox?.runtimes ?? {})) config.prompts!.inbox!.runtimes![host] = { rules: slot?.rules ?? null };
    },
    refreshNotes: async () => {},
  });
  /** Its list as the machine `reader` reads it (with what the two last agreed on). */
  const list = (reader: string | null = null): SharedRules => JSON.parse(JSON.stringify(shared.state(reader)!));
  return { config, shared, list, writable, baseWrites: () => baseWrites, rules: () => rulesOfConfig(config).shared, type: (text: string | null) => shared.save({ inbox: { rules: text } }) };
}

/** Each machine reads every other's list until nothing changes (a link's polls). */
function settle(machines: Record<string, ReturnType<typeof machine>>) {
  for (let round = 0; round < 6; round++) {
    let moved = false;
    for (const [id, m] of Object.entries(machines)) for (const [other, o] of Object.entries(machines)) if (other !== id && m.shared.adopt(other, o.list(id))) moved = true;
    if (!moved) return round;
  }
  throw new Error("never settled");
}

describe("three-way merge", () => {
  test("the review's loss case: X typed on A while away, two agent saves on B: all three on both, in one order", () => {
    const a = machine("Be brief.");
    const b = machine();
    settle({ a, b });
    // A goes to sleep; the person adds X there; agents on B save two rules.
    a.type("Be brief.\nX: ask before deploys.");
    b.type("Be brief.\nMerge when green.");
    b.type("Be brief.\nMerge when green.\nShip on Fridays.");
    settle({ a, b });
    expect(ruleUnits(a.rules()).sort()).toEqual(["Be brief.", "Merge when green.", "Ship on Fridays.", "X: ask before deploys."]);
    expect(b.rules()).toBe(a.rules());
  });

  test("a removal on one side spreads, and a list read again (a repeated poll) changes nothing", () => {
    const a = machine("Be brief.\nMerge when green.");
    const b = machine();
    settle({ a, b });
    b.type("Be brief.");
    const said = b.list();
    settle({ a, b });
    expect(a.rules()).toBe("Be brief.");
    expect(a.shared.adopt("b", said)).toBe(false);
    expect(a.rules()).toBe("Be brief.");
  });

  test("unchanged linked rules do not rewrite their saved base on every poll", () => {
    const a = machine("Be brief.");
    const b = machine();
    settle({ a, b });
    const peer = b.list("a");
    a.shared.adopt("b", peer);
    const writes = a.baseWrites();
    const otherWrites = b.baseWrites();
    for (let i = 0; i < 10; i++) {
      expect(a.shared.adopt("b", peer)).toBe(false);
      expect(b.shared.adopt("a", a.list("b"))).toBe(false);
    }
    expect(a.baseWrites()).toBe(writes);
    expect(b.baseWrites()).toBe(otherWrites);
    // A newer list with the same rules still advances the remembered stamp.
    const nextStamp = (peer.stamp ?? 0) + 1;
    a.shared.adopt("b", { ...peer, stamp: nextStamp });
    expect(a.baseWrites()).toBe(writes + 1);
    expect(a.list("b").base?.stamp).toBe(nextStamp);
  });

  test("alternating polls from two peers leave the config file's serialized rules bases unchanged", () => {
    const a = machine("Be brief.");
    const b = machine();
    const c = machine();
    settle({ a, b, c });
    // A second round leaves all peers' known stamps up to date.
    settle({ a, b, c });
    const before = JSON.stringify(a.config.inboxRulesBases);
    for (const peer of ["b", "c", "b", "c"] as const) {
      expect(a.shared.adopt(peer, { b, c }[peer].list("a"))).toBe(false);
      expect(JSON.stringify(a.config.inboxRulesBases)).toBe(before);
    }
  });

  test("an empty or broken list takes out only what the two had agreed on; the list before is kept", () => {
    const a = machine("Be brief.");
    const b = machine();
    settle({ a, b });
    a.type("Be brief.\nMine only, since.");
    const none = Object.fromEntries(INBOX_PROMPT_HOSTS.map((h) => [h, null])) as never;
    // A list from a machine that keeps no record with this one takes nothing out.
    const c = machine();
    c.type("Be brief.\nMine only, since.");
    c.shared.adopt("b", b.list("c"));
    c.shared.adopt("b", { rules: { shared: null, runtimes: none } });
    expect(c.rules()).toBe("Be brief.\nMine only, since.");
    a.shared.adopt("b", { ...b.list("a"), rules: { shared: null, runtimes: none } });
    expect(a.rules()).toBe("Mine only, since.");
    expect((a.config.inboxRulesPrevious as { rules: { shared: string } }).rules.shared).toBe("Be brief.\nMine only, since.");
    expect(readSharedRules({ rules: "garbage" })).toBeNull();
    expect(readSharedRules(undefined)).toBeNull();
  });

  test("a list read late, older than one already merged, cannot bring back a rule taken out since", () => {
    const a = machine("Be brief.\nMerge when green.");
    const b = machine();
    settle({ a, b });
    const older = a.list();
    a.type("Be brief.");
    settle({ a, b });
    expect(b.rules()).toBe("Be brief.");
    expect(b.shared.adopt("a", older)).toBe(false);
    expect(b.rules()).toBe("Be brief.");
  });

  test("a hand edit of config.json is merged on the next read; each change here tells a linked machine to read again", () => {
    const a = machine("Be brief.");
    const b = machine();
    settle({ a, b });
    let told = 0;
    b.shared.subscribe(() => told++);
    a.config.prompts!.inbox!.rules = "Be brief.\nTyped into config.json.";
    settle({ a, b });
    expect(b.rules()).toBe("Be brief.\nTyped into config.json.");
    // The merge changed B's rules: B's own linked machines hear it.
    expect(told).toBe(1);
    b.type("Be brief.");
    expect(told).toBe(2);
  });

  test("three machines settle on the same list with every side's additions", () => {
    const [a, b, c] = [machine("One."), machine("Two."), machine("Three.")];
    settle({ a, b, c });
    expect(ruleUnits(a.rules()).sort()).toEqual(["One.", "Three.", "Two."]);
    expect(b.rules()).toBe(a.rules());
    expect(c.rules()).toBe(a.rules());
  });

  test("an agent kind's own slot merges only where both have one; multi-line rules and blank lines are kept", () => {
    const a = machine("Be brief.", { pi: "Pi only." });
    const b = machine("Deploys:\n  - staging yourself\n\n  - production: ask\n\nAsk before deleting.");
    settle({ a, b });
    expect(rulesOfConfig(b.config).runtimes.pi).toBeNull();
    expect(rulesOfConfig(a.config).runtimes.pi).toBe("Pi only.");
    expect(a.rules()).toContain("Deploys:\n  - staging yourself\n\n  - production: ask\n\nAsk before deleting.");
    expect(b.rules()).toBe(a.rules());
  });

  test("first link: a rule taken out on one machine before the other read it back does not return", () => {
    const a = machine("Mine.");
    const b = machine("Theirs.");
    // A reads B (both rules on A); B is away before it reads A.
    a.shared.adopt("b", b.list("a"));
    expect(ruleUnits(a.rules()).sort()).toEqual(["Mine.", "Theirs."]);
    // The person takes "Theirs." out on A; B comes back with the same list.
    a.type("Mine.");
    a.shared.adopt("b", b.list("a"));
    expect(a.rules()).toBe("Mine.");
    settle({ a, b });
    expect(a.rules()).toBe("Mine.");
    expect(b.rules()).toBe("Mine.");
  });

  test("a machine whose config.json does not read sends no list and merges none: nothing is wiped on either side", () => {
    let reads = true;
    const config = { prompts: { inbox: { rules: "Be brief." as string | null } } } as Record<string, any>;
    const b = createRulesShared({ loadConfig: () => (reads ? config : {}), saveConfig: (patch) => Object.assign(config, patch), savePrompts: () => {}, refreshNotes: async () => {}, readable: () => reads });
    const a = machine("Be brief.");
    a.shared.adopt("b", b.state("a")!);
    reads = false;
    expect(b.state("a")).toBeNull();
    expect(b.adopt("a", a.list("b"))).toBe(false);
    expect(a.rules()).toBe("Be brief.");
  });

  test("config.json deleted on A: A takes the full list back, and nothing is wiped on B, whichever reads first", () => {
    const reset = (m: ReturnType<typeof machine>) => {
      m.config.prompts = { inbox: { rules: null, runtimes: {} } };
      delete m.config.inboxRulesBases;
      delete (m.config as Record<string, unknown>).inboxRulesStamp;
    };
    // A reads B first, then an agent on A saves a rule. Pi's own list comes back too, and B's later edits of it reach A.
    let a = machine("Be brief.\nMerge when green.", { pi: "Pi only." });
    let b = machine(null, { pi: "Pi only." });
    settle({ a, b });
    reset(a);
    a.shared.adopt("b", b.list("a"));
    expect(a.rules()).toBe("Be brief.\nMerge when green.");
    expect(rulesOfConfig(a.config).runtimes.pi).toBe("Pi only.");
    a.type(`${a.rules()}\nShip on Fridays.`);
    b.shared.save({ inbox: { runtimes: { pi: { rules: "Pi only.\nPi reviews first." } } } });
    settle({ a, b });
    expect(ruleUnits(b.rules()).sort()).toEqual(["Be brief.", "Merge when green.", "Ship on Fridays."]);
    expect(a.rules()).toBe(b.rules());
    expect(rulesOfConfig(a.config).runtimes.pi).toBe("Pi only.\nPi reviews first.");
    // An agent on A saves a rule before A reads B; B reads A first.
    a = machine("Be brief.\nMerge when green.");
    b = machine();
    settle({ a, b });
    reset(a);
    a.type("Ship on Fridays.");
    b.shared.adopt("a", a.list("b"));
    expect(ruleUnits(b.rules()).sort()).toEqual(["Be brief.", "Merge when green.", "Ship on Fridays."]);
    settle({ a, b });
    expect(a.rules()).toBe(b.rules());
  });

  test("config.json restored on A from an older copy: the rules added since come back, and none is taken out on B", () => {
    const a = machine("Be brief.", { pi: "Pi only." });
    const b = machine(null, { pi: "Pi only." });
    settle({ a, b });
    const copy = structuredClone(a.config);
    a.type("Be brief.\nMerge when green.");
    a.shared.save({ inbox: { runtimes: { pi: { rules: "Pi only.\nShip on Fridays." } } } });
    settle({ a, b });
    for (const key of Object.keys(a.config)) delete (a.config as Record<string, unknown>)[key];
    Object.assign(a.config, structuredClone(copy));
    settle({ a, b });
    expect(a.rules()).toBe("Be brief.\nMerge when green.");
    expect(b.rules()).toBe(a.rules());
    expect(rulesOfConfig(a.config).runtimes.pi).toBe("Pi only.\nShip on Fridays.");
    expect(rulesOfConfig(b.config).runtimes.pi).toBe("Pi only.\nShip on Fridays.");
  });

  test("a save that changes no rule moves no stamp and tells no linked machine: a reminder, or the remove of a rule already gone", () => {
    const a = machine();
    a.type("Be brief.");
    const stamp = (a.config as Record<string, unknown>).inboxRulesStamp;
    let told = 0;
    a.shared.subscribe(() => told++);
    a.shared.save({ inbox: { reminder: "Short replies." } });
    a.shared.save({ inbox: { remove_rule: "Merge when green." } });
    expect((a.config as Record<string, unknown>).inboxRulesStamp).toBe(stamp);
    expect(told).toBe(0);
    expect(a.rules()).toBe("Be brief.");
  });

  test("a rule typed again after a removal survives a read the other machine missed", () => {
    const a = machine("X: ask before deploys.");
    const b = machine();
    settle({ a, b });
    b.type(null);
    a.shared.adopt("b", b.list("a"));
    expect(a.rules()).toBeNull();
    // B misses the event that A's list changed; the person types the rule again on A.
    a.type("X: ask before deploys.");
    b.shared.adopt("a", a.list("b"));
    expect(b.rules()).toBe("X: ask before deploys.");
    settle({ a, b });
    expect(a.rules()).toBe("X: ask before deploys.");
    expect(b.rules()).toBe("X: ask before deploys.");
  });

  test("Settings' remove takes the rule out of the lists as they are when it lands: an agent's rule saved since stays, and every list that held it loses it", () => {
    const a = machine("Be brief.\nMerge when green.", { pi: "Pi only.\nMerge when green." });
    // The window read the lists, then an agent saved a rule.
    a.type("Be brief.\nMerge when green.\nShip on Fridays.");
    a.shared.save({ inbox: { remove_rule: "Merge when green." } });
    expect(a.rules()).toBe("Be brief.\nShip on Fridays.");
    expect(rulesOfConfig(a.config).runtimes.pi).toBe("Pi only.");
  });

  test("config.json restored on A, then a rule saved on A before A reads B: the rules added since the copy still come back", () => {
    const a = machine("Be brief.");
    const b = machine();
    settle({ a, b });
    const copy = structuredClone(a.config);
    a.type("Be brief.\nMerge when green.");
    settle({ a, b });
    for (const key of Object.keys(a.config)) delete (a.config as Record<string, unknown>)[key];
    Object.assign(a.config, structuredClone(copy));
    // The save stamps past every list B saw from A: the restore is still known by the stamp kept outside config.json.
    a.type("Be brief.\nShip on Fridays.");
    a.shared.adopt("b", b.list("a"));
    expect(ruleUnits(a.rules()).sort()).toEqual(["Be brief.", "Merge when green.", "Ship on Fridays."]);
    settle({ a, b });
    expect(b.rules()).toBe(a.rules());
  });

  test("config.json restored on A: a read of B that changes nothing still tells B to read A again", () => {
    const a = machine("Be brief.");
    const b = machine();
    settle({ a, b });
    const copy = structuredClone(a.config);
    a.type("Be brief.\nMerge when green.");
    a.type("Be brief.");
    settle({ a, b });
    for (const key of Object.keys(a.config)) delete (a.config as Record<string, unknown>)[key];
    Object.assign(a.config, structuredClone(copy));
    const stamp = ((a.config as Record<string, unknown>).inboxRulesStamp as number | undefined) ?? 0;
    let told = 0;
    a.shared.subscribe(() => told++);
    expect(a.shared.adopt("b", b.list("a"))).toBe(false);
    expect(told).toBe(1);
    expect((a.config as Record<string, unknown>).inboxRulesStamp as number).toBeGreaterThan(stamp);
  });

  test("config.json unreadable for a moment on A is no restore: a rule removed afterwards stays removed when B comes back", () => {
    let reads = true;
    let stampFile: Record<string, unknown> = {};
    const config = { prompts: { inbox: { rules: "Be brief." as string | null, runtimes: {} } } } as Record<string, any>;
    const shared = createRulesShared({
      now: () => (clock += 1000),
      loadConfig: () => (reads ? config : {}),
      saveConfig: (patch) => Object.assign(config, patch),
      savePrompts: (change: InboxPromptsChange) => {
        if (change.inbox && "rules" in change.inbox) config.prompts.inbox.rules = change.inbox.rules;
      },
      refreshNotes: async () => {},
      readable: () => reads,
      stamps: { load: () => stampFile as never, save: (value) => void (stampFile = value as Record<string, unknown>) },
    });
    const listOfA = (): SharedRules => JSON.parse(JSON.stringify(shared.state("b")!));
    const b = machine("Be brief.");
    // A has saved before (its stamp is past 0), and the two are in step, both ways.
    shared.save({ inbox: { rules: "Be brief.\nMerge when green." } });
    shared.adopt("b", b.list("a"));
    b.shared.adopt("a", listOfA());
    shared.adopt("b", b.list("a"));
    // An editor half-writes config.json while A reads B: nothing merges, and no restore is recorded.
    reads = false;
    expect(shared.adopt("b", b.list("a"))).toBe(false);
    reads = true;
    expect(stampFile.lost).toBeUndefined();
    // The person removes a rule on A while B sleeps; B wakes and A reads B's older list first.
    shared.save({ inbox: { rules: "Be brief." } });
    shared.adopt("b", b.list("a"));
    expect(rulesOfConfig(config).shared).toBe("Be brief.");
    b.shared.adopt("a", listOfA());
    expect(b.rules()).toBe("Be brief.");
  });

  test("emptying an agent kind's own slot both machines had empties it on the other", () => {
    const a = machine("Be brief.", { pi: "Pi only." });
    const b = machine("Be brief.", { pi: "Pi only." });
    settle({ a, b });
    a.shared.save({ inbox: { runtimes: { pi: { rules: null } } } });
    settle({ a, b });
    expect(rulesOfConfig(b.config).runtimes.pi).toBeNull();
    expect(rulesOfConfig(a.config).runtimes.pi).toBeNull();
  });
});

describe("three linked machines", () => {
  type Three = { a: ReturnType<typeof machine>; b: ReturnType<typeof machine>; c: ReturnType<typeof machine> };
  const three = (): Three => {
    const all = { a: machine("Be brief."), b: machine(), c: machine() };
    settle(all);
    return all;
  };
  const texts = ({ a, b, c }: Three) => [a, b, c].map((m) => m.rules());
  const added: Record<number, string[]> = {};
  const deleted: Record<number, string[]> = {};

  test("a rule added on C, read by B alone, then deleted on C stays deleted on all three, whoever reads first", () => {
    const all = three();
    const { a, b, c } = all;
    c.type("Be brief.\nShip on Fridays.");
    b.shared.adopt("c", c.list("b"));
    c.shared.save({ inbox: { remove_rule: "Ship on Fridays." } });
    // A hears of it from B, which has not read the delete; then each reads the others in turn.
    a.shared.adopt("b", b.list("a"));
    c.shared.adopt("a", a.list("c"));
    b.shared.adopt("c", c.list("b"));
    settle(all);
    expect(texts(all)).toEqual(["Be brief.", "Be brief.", "Be brief."]);
    // Put back by the person, it is back everywhere, and a delete after that holds too.
    a.type("Be brief.\nShip on Fridays.");
    settle(all);
    expect(texts(all)).toEqual(Array(3).fill("Be brief.\nShip on Fridays."));
    b.shared.save({ inbox: { remove_rule: "Ship on Fridays." } });
    settle(all);
    expect(texts(all)).toEqual(["Be brief.", "Be brief.", "Be brief."]);
  });

  test("a machine linked for the first time keeps a rule of its own that another one once deleted", () => {
    const a = machine("Be brief.\nMerge when green.");
    a.shared.save({ inbox: { remove_rule: "Merge when green." } });
    const b = machine("Merge when green.");
    settle({ a, b });
    expect(ruleUnits(a.rules()).sort()).toEqual(["Be brief.", "Merge when green."]);
    expect(b.rules()).toBe(a.rules());
  });

  test("a machine with no Pi list of its own puts nothing back into, and takes nothing out of, the others' Pi lists", () => {
    const all = { a: machine("Be brief."), b: machine("Be brief.", { pi: "Pi only.\nAsk first." }), c: machine("Be brief.", { pi: "Pi only." }) };
    settle(all);
    const pi = () => [all.a, all.b, all.c].map((m) => rulesOfConfig(m.config).runtimes.pi);
    expect(pi()).toEqual([null, "Pi only.\nAsk first.", "Pi only.\nAsk first."]);
    all.b.shared.save({ inbox: { remove_rule: "Ask first." } });
    settle(all);
    expect(pi()).toEqual([null, "Pi only.", "Pi only."]);
    all.c.shared.save({ inbox: { runtimes: { pi: { rules: "Pi only.\nAsk first." } } } });
    settle(all);
    expect(pi()).toEqual([null, "Pi only.\nAsk first.", "Pi only.\nAsk first."]);
  });

  test("a rule typed or reworded here is kept when another machine once deleted the same words, heard of or not", () => {
    const typed = { a: machine("Be brief."), c: machine() };
    settle(typed);
    // A is away while C adds the rule and deletes it; then the person types it on A.
    typed.c.type("Be brief.\nAsk first.");
    typed.c.shared.save({ inbox: { remove_rule: "Ask first." } });
    typed.a.type("Be brief.\nAsk first.");
    settle(typed);
    expect([typed.a.rules(), typed.c.rules()]).toEqual(Array(2).fill("Be brief.\nAsk first."));

    const reworded = { a: machine("Be brief.\nAsk."), c: machine() };
    settle(reworded);
    reworded.c.type("Be brief.\nAsk.\nAsk first.");
    reworded.c.shared.save({ inbox: { remove_rule: "Ask first." } });
    reworded.a.shared.save({ inbox: { replace_rule: { from: "Ask.", to: "Ask first." } } });
    settle(reworded);
    expect([reworded.a.rules(), reworded.c.rules()]).toEqual(Array(2).fill("Be brief.\nAsk first."));
  });

  test("a Pi list one machine once cleared takes nothing out of a Pi list made since on another", () => {
    const all = { a: machine("Be brief."), b: machine("Be brief.", { pi: "Ask first." }) };
    settle(all);
    all.b.shared.save({ inbox: { runtimes: { pi: { rules: null } } } });
    all.a.shared.save({ inbox: { runtimes: { pi: { rules: "Ask first.\nUse tabs." } } } });
    settle(all);
    all.b.shared.save({ inbox: { runtimes: { pi: { rules: "No emojis." } } } });
    settle(all);
    const pi = [all.a, all.b].map((m) => rulesOfConfig(m.config).runtimes.pi);
    expect(ruleUnits(pi[0]!).sort()).toEqual(["Ask first.", "No emojis.", "Use tabs."]);
    expect(pi[1]).toBe(pi[0]!);
  });

  test("a rule from before marks is not taken out with the same words typed and deleted on another machine", () => {
    const a = machine("Be brief.\nAsk first.");
    const b = machine();
    settle({ a, b });
    const c = machine();
    c.type("Ask first.");
    b.shared.adopt("c", c.list("b"));
    a.shared.adopt("b", b.list("a"));
    c.shared.save({ inbox: { remove_rule: "Ask first." } });
    settle({ a, b, c });
    expect([a, b, c].map((m) => ruleUnits(m.rules()).sort())).toEqual(Array(3).fill(["Ask first.", "Be brief."]));
  });

  test("a rule read by an Inbox from before marks, then deleted there once it updated, stays deleted", () => {
    const a = machine("Be brief.");
    const c = machine();
    settle({ a, c });
    a.type("Be brief.\nAsk first.");
    settle({ a, c });
    // What the older Inbox left: the rule and the base, no marks.
    delete (c.config as Record<string, unknown>).inboxRulesMarks;
    c.shared.save({ inbox: { remove_rule: "Ask first." } });
    settle({ a, c });
    expect([a.rules(), c.rules()]).toEqual(["Be brief.", "Be brief."]);
  });

  test("a Pi list taken out of config.json by hand stays out", () => {
    const a = machine("Be brief.", { pi: "Old." });
    const b = machine("Be brief.", { pi: "Old." });
    a.shared.save({ inbox: { runtimes: { pi: { rules: "Old.\nUse tabs." } } } });
    settle({ a, b });
    delete a.config.prompts!.inbox!.runtimes!.pi;
    settle({ a, b });
    expect(rulesOfConfig(a.config).runtimes.pi).toBeNull();
  });

  test("a config.json that cannot be saved sends the same marks on every read", () => {
    const a = machine("Be brief.");
    a.type("Be brief.\nAsk first.");
    a.config.prompts!.inbox!.rules = "Be brief.";
    a.list();
    a.config.prompts!.inbox!.rules = "Be brief.\nAsk first.";
    a.writable.now = false;
    expect(a.list().marks).toEqual(a.list().marks!);
  });

  test("a config.json restored from before a rule was typed takes it out of no other machine", () => {
    const all = three();
    const { a, b, c } = all;
    const older = structuredClone(b.config);
    a.type("Be brief.\nShip on Fridays.");
    settle(all);
    for (const key of Object.keys(b.config)) delete (b.config as Record<string, unknown>)[key];
    Object.assign(b.config, older);
    b.type("Be brief.\nUse tabs.");
    // C reads the restored machine before that one has read anything.
    c.shared.adopt("b", b.list("c"));
    settle(all);
    expect(ruleUnits(a.rules()).sort()).toEqual(["Be brief.", "Ship on Fridays.", "Use tabs."]);
    expect(new Set(texts(all)).size).toBe(1);
  });

  test("any order of saves, deletes and missed reads settles on one list: the last word on each rule, none back, none lost", () => {
    for (let seed = 1; seed <= 400; seed++) {
      let state = seed;
      const roll = (n: number) => (state = (state * 48271) % 2147483647) % n;
      const all = three();
      const machines = Object.entries(all);
      for (let step = 0; step < 24; step++) {
        const [id, m] = machines[roll(3)]!;
        const rules = ruleUnits(m.rules());
        const did = roll(4);
        // Each rule is added once, so the one right end is every rule never deleted.
        if (did === 0) m.type([...rules, `Rule ${step}.`].join("\n"));
        else if (did === 1 && rules.length > 0) m.shared.save({ inbox: { remove_rule: rules[roll(rules.length)]! } });
        else {
          const [other, o] = machines[roll(3)]!;
          if (other !== id) m.shared.adopt(other, o.list(id));
        }
        if (did === 0) (added[seed] ??= []).push(`Rule ${step}.`);
        if (did === 1 && rules.length > 0) (deleted[seed] ??= []).push(...rules.filter((rule) => !ruleUnits(m.rules()).includes(rule)));
      }
      settle(all);
      const want = ["Be brief.", ...(added[seed] ?? [])].filter((rule) => !(deleted[seed] ?? []).includes(rule)).sort();
      expect({ seed, rules: ruleUnits(all.a.rules()).sort() }).toEqual({ seed, rules: want });
      expect(new Set(texts(all)).size).toBe(1);
    }
  }, 30_000);
});

describe("who saved each rule", () => {
  const ADA = { session: "ses-ada", host: "codex" };
  const BOB = { session: "ses-bob", host: "claude-code" };
  const who = (m: ReturnType<typeof machine>) => (m.list().saved_by ?? []).map(({ text, session, host }) => ({ text, session, host }));

  test("undo keeps the original saver and another machine’s edits, even on retry", () => {
    const a = machine("First.", { pi: "Pi only." });
    const b = machine();
    a.shared.save({ inbox: { rules: "First.\nShow a preview.", runtimes: { pi: { rules: "Pi only.\nShow a preview." } } } }, ADA);
    settle({ a, b });
    const original = a.list().saved_by![0]!;
    a.shared.save({ inbox: { remove_rule: original.text } });
    settle({ a, b });
    expect(who(b)).toEqual([]);
    b.type("First.\nAdded elsewhere.");
    settle({ a, b });
    const undo: InboxPromptsChange = { inbox: { restore_rule: { ...original, slots: ["shared", "pi"] } } };
    a.shared.save(undo);
    a.shared.save(undo);
    settle({ a, b });
    expect(a.rules()).toBe("First.\nAdded elsewhere.\nShow a preview.");
    expect(b.rules()).toBe(a.rules());
    expect(rulesOfConfig(a.config).runtimes.pi).toBe("Pi only.\nShow a preview.");
    expect(b.list().saved_by).toEqual([original]);
  });

  test("goes with the rule to the linked machine, moves with a replace, and leaves with the rule everywhere", () => {
    const a = machine("Be brief.");
    const b = machine();
    settle({ a, b });
    a.shared.save({ inbox: { rules: "Be brief.\nShip on Fridays." } }, ADA);
    // A rule the person types has none.
    b.type("Be brief.\nShip on Fridays.\nMerge when green.");
    settle({ a, b });
    expect(who(b)).toEqual([{ text: "Ship on Fridays.", ...ADA }]);
    b.shared.save({ inbox: { rules: "Be brief.\nShip on Mondays.\nMerge when green." } }, BOB);
    settle({ a, b });
    expect(who(a)).toEqual([{ text: "Ship on Mondays.", ...BOB }]);
    // Removed on A while B still holds the record: no read brings it (or the rule) back.
    a.shared.save({ inbox: { remove_rule: "Ship on Mondays." } });
    b.shared.adopt("a", a.list("b"));
    settle({ a, b });
    expect(ruleUnits(b.rules())).toEqual(["Be brief.", "Merge when green."]);
    expect(who(a)).toEqual([]);
    expect(who(b)).toEqual([]);
    // Typed again by the person: still none.
    a.type("Be brief.\nMerge when green.\nShip on Mondays.");
    settle({ a, b });
    expect(who(b)).toEqual([]);
  });

  test("the person's own rewording of a saved rule keeps who saved it, in its place, on both machines; a rule already gone, or words that are a rule already, invent no record", () => {
    const a = machine("Be brief.", { pi: "Pi only." });
    const b = machine();
    settle({ a, b });
    a.shared.save({ inbox: { rules: "Be brief.\n\nShip on Fridays.\nMerge when green.", runtimes: { pi: { rules: "Pi only.\nShip on Fridays." } } } }, ADA);
    settle({ a, b });
    // Pressed on the other machine, as in a window there.
    b.shared.save({ inbox: { replace_rule: { from: "Ship on Fridays.", to: "Ship on Mondays." } } });
    expect(b.rules()).toBe("Be brief.\n\nShip on Mondays.\nMerge when green.");
    settle({ a, b });
    expect(ruleUnits(a.rules())).toContain("Ship on Mondays.");
    expect(ruleUnits(a.rules())).not.toContain("Ship on Fridays.");
    expect(rulesOfConfig(a.config).runtimes.pi).toBe("Pi only.\nShip on Mondays.");
    expect(who(a).find((one) => one.text === "Ship on Mondays.")).toEqual({ text: "Ship on Mondays.", ...ADA });
    // Deleted there too: out of the Pi list this machine keeps and that one does not.
    a.shared.save({ inbox: { rules: `${a.rules()}\nAsk before deploys.`, runtimes: { pi: { rules: "Pi only.\nShip on Mondays.\nAsk before deploys." } } } }, ADA);
    settle({ a, b });
    b.shared.save({ inbox: { remove_rule: "Ask before deploys." } });
    settle({ a, b });
    expect(rulesOfConfig(a.config).runtimes.pi).toBe("Pi only.\nShip on Mondays.");
    expect(who(a).map((one) => one.text)).not.toContain("Ask before deploys.");
    const held = a.rules();
    a.shared.save({ inbox: { replace_rule: { from: "Ship on Fridays.", to: "Never ship." } } });
    expect(a.rules()).toBe(held);
    a.shared.save({ inbox: { replace_rule: { from: "Ship on Mondays.", to: "Be brief." } } });
    expect(ruleUnits(a.rules())).toEqual(["Be brief.", "Merge when green."]);
    expect(who(a).map((one) => one.text)).toEqual(["Merge when green."]);
  });

  test("a saved rule an agent on the other machine rewords changes in the Pi list kept only here; several coming and going at once leave that list its words", () => {
    const both = () => {
      const a = machine("Be brief.");
      const b = machine("Be brief.", { pi: "Pi only." });
      settle({ a, b });
      b.shared.save({ inbox: { rules: "Be brief.\nShip on Fridays.", runtimes: { pi: { rules: "Pi only.\nShip on Fridays." } } } }, ADA);
      settle({ a, b });
      return { a, b };
    };
    const one = both();
    one.a.shared.save({ inbox: { rules: "Be brief.\nShip on Mondays." } }, BOB);
    settle(one);
    expect(rulesOfConfig(one.b.config).runtimes.pi).toBe("Pi only.\nShip on Mondays.");
    const many = both();
    many.a.type("Short replies.\nAsk before deploys.");
    settle(many);
    expect(rulesOfConfig(many.b.config).runtimes.pi).toBe("Pi only.\nShip on Fridays.");
  });

  test("an older linked machine that sends none keeps its rules and loses none of this side's records; one rule, the older record", () => {
    const a = machine("Be brief.");
    const b = machine();
    settle({ a, b });
    b.shared.save({ inbox: { rules: "Be brief.\nShip on Fridays." } }, BOB);
    a.shared.save({ inbox: { rules: "Be brief.\nShip on Fridays." } }, ADA);
    settle({ a, b });
    expect(who(a)).toEqual([{ text: "Ship on Fridays.", ...BOB }]);
    expect(who(b)).toEqual(who(a));
    const older = (m: ReturnType<typeof machine>): SharedRules => {
      const list = m.list("b");
      delete list.saved_by;
      return list;
    };
    const old = machine("Be brief.\nShip on Fridays.\nTyped there.");
    old.shared.adopt("b", b.list("old"));
    b.shared.adopt("old", older(old));
    expect(ruleUnits(b.rules()).sort()).toEqual(["Be brief.", "Ship on Fridays.", "Typed there."]);
    expect(who(b)).toEqual([{ text: "Ship on Fridays.", ...BOB }]);
  });
});

describe("rules only for coordinators, with a linked Inbox from before them", () => {
  const ONLY = "Only for coordinators: Never code yourself.";
  const LIST = `Be brief.\n${ONLY}\nMerge when green.`;
  /** What an older Inbox holding `mine`, its base with the sender `held`, makes of a list: it reads the plain fields alone. */
  const olderReads = (mine: string, held: string, { all: _, ...list }: SharedRules) => {
    const slots = (shared: string) => ({ ...list.rules, shared });
    const base = mergeBase(slots(mine), list.rules, { ...slots(held), own: 0 }, list.base ?? null);
    return settleSharedRules(slots(mine), list.rules, base, { mine: [], theirs: list.marks ?? [] }).rules.shared;
  };
  /** Its own list, as it sends it: no `all`. */
  const olderSays = (shared: string | null, extra: Partial<SharedRules> = {}): SharedRules => ({ rules: { shared, runtimes: Object.fromEntries(INBOX_PROMPT_HOSTS.map((h) => [h, null])) as never }, stamp: (clock += 1000), marks: [], ...extra });

  test("it drops the ones it has and is sent no word of them but that; here the list stays whole, whatever it says", () => {
    const a = machine(LIST);
    a.shared.adopt("old", olderSays(LIST));
    const { all, base, ...plain } = a.list("old");
    expect(all!.rules!.shared).toBe(LIST);
    expect(JSON.stringify(plain)).not.toContain("coordinators");
    expect(olderReads(LIST, LIST, a.list("old"))).toBe("Be brief.\nMerge when green.");
    // Its answers since: without them, with them marked gone for good, then a change of its own.
    a.shared.adopt("old", olderSays("Be brief.\nMerge when green.", { marks: [{ slot: "shared", text: ONLY, id: "old-1", gone: true }] }));
    expect(a.rules()).toBe(LIST);
    a.shared.adopt("old", olderSays("Merge when green.\nShip on Fridays.", { base: { ...a.list("old").base!, stamp: a.list("old").stamp } }));
    expect(ruleUnits(a.rules())).toEqual(["Merge when green.", ONLY, "Ship on Fridays."]);
  });

  test("once it updates it takes them back, though it had dropped them and marked them gone; then a removal spreads", () => {
    const a = machine(LIST);
    const b = machine("Be brief.\nMerge when green.");
    const agreed = (shared: string) => ({ shared, runtimes: {}, stamp: 1, own: 1 });
    Object.assign(a.config, { inboxRulesBases: { b: agreed(LIST) } });
    Object.assign(b.config, { inboxRulesBases: { a: agreed(LIST) }, inboxRulesMarks: [{ slot: "shared", text: ONLY, id: "old-1", gone: true }] });
    settle({ a, b });
    expect([a.rules(), b.rules()].map((rules) => ruleUnits(rules).sort())).toEqual([ruleUnits(LIST).sort(), ruleUnits(LIST).sort()]);
    b.type("Be brief.\nMerge when green.");
    settle({ a, b });
    expect(a.rules()).toBe("Be brief.\nMerge when green.");
  });
});
