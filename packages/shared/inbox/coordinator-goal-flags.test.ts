import { describe, expect, test } from "bun:test";
import type { InboxCoordinatorAsk } from "./coordinator-types";
import { coordinatorGoalFlags, coordinatorGoalLine, coordinatorGoalsPart, GOAL_QUIET_MS, GOAL_RELEASE_WAIT_MS, GOAL_RENAME_MS, GOAL_UNSTARTED_MS, goalKeptWith, goalsOwe, type GoalQuestionFact, type GoalThreadFact } from "./coordinator-goal-flags";

const H = 3_600_000;
const D = 24 * H;
const AT = Date.parse("2026-12-16T12:00:00Z");

const ask = (key: string, over: Partial<InboxCoordinatorAsk> = {}): InboxCoordinatorAsk => ({ key, message_id: `msg_${key}`, name: `Goal ${key}`, state: "in-progress", ...over });
const work = (id: string, over: Partial<GoalThreadFact> = {}): GoalThreadFact => ({ id, end: null, prs: [], moved: AT - H, ...over });

function flags(asks: InboxCoordinatorAsk[], facts: GoalThreadFact[], askedAt: Record<string, number> = {}) {
  const byId = new Map(facts.map((f) => [f.id, f]));
  return coordinatorGoalFlags({ asks, fact: (id) => byId.get(id) ?? null, askedAt: (id) => askedAt[id] ?? AT - H, at: AT });
}

describe("coordinatorGoalFlags", () => {
  test("a goal whose threads all merged or were marked done is flagged as landed, naming each", () => {
    const out = flags([ask("tabs", { threads: ["msg_A", "msg_B"] })], [work("msg_A", { end: "merged", prs: ["#5531"] }), work("msg_B", { end: "done" })]);
    expect(out).toHaveLength(1);
    expect(out[0]!.kind).toBe("landed");
    expect(out[0]!.detail).toContain("msg_A merged #5531");
    expect(out[0]!.detail).toContain("msg_B marked done");
  });

  test("one thread still at work keeps the goal unflagged", () => {
    expect(flags([ask("tabs", { threads: ["msg_A", "msg_B"] })], [work("msg_A", { end: "merged" }), work("msg_B")])).toEqual([]);
  });

  test("a thread this computer knows nothing of never makes a goal landed or stopped", () => {
    expect(flags([ask("tabs", { threads: ["msg_A", "msg_GONE"] })], [work("msg_A", { end: "merged" })])).toEqual([]);
  });

  test("threads all let go with nothing merged read as stopped; one merged among them reads as landed", () => {
    const stopped = flags([ask("x", { threads: ["msg_A"] })], [work("msg_A", { end: "let_go" })])[0]!;
    expect(stopped.kind).toBe("stopped");
    // No state fits a goal whose work stopped: the line says what to do instead (ops, 2026-12-16).
    expect(stopped.detail).toBe("its threads were let go with nothing merged: msg_A. Start new work for it, or keep it with why and ask the person whether it still matters");
    expect(flags([ask("x", { threads: ["msg_A", "msg_B"] })], [work("msg_A", { end: "let_go" }), work("msg_B", { end: "merged" })])[0]!.kind).toBe("landed");
  });

  test("a complete goal is never flagged", () => {
    expect(flags([ask("x", { state: "complete", threads: ["msg_A"] })], [work("msg_A", { end: "merged" })])).toEqual([]);
  });

  test("quiet: nothing moved in its threads for a day, and not a moment before: the Inbox's daily look", () => {
    expect(GOAL_QUIET_MS).toBe(24 * H);
    const goal = [ask("x", { threads: ["msg_A"] })];
    expect(flags(goal, [work("msg_A", { moved: AT - GOAL_QUIET_MS + 60_000 })], { msg_x: AT - 5 * D })).toEqual([]);
    const out = flags(goal, [work("msg_A", { moved: AT - 3 * D })], { msg_x: AT - 5 * D });
    expect(out[0]!.kind).toBe("quiet");
    expect(out[0]!.detail).toContain("3 d");
  });

  test("quiet: a goal with no thread at all is flagged after a day", () => {
    expect(flags([ask("x")], [], { msg_x: AT - GOAL_UNSTARTED_MS + 60_000 })).toEqual([]);
    expect(flags([ask("x")], [], { msg_x: AT - 2 * D })[0]!.kind).toBe("quiet");
  });

  test("twice: the same name on two open goals is flagged once, on the newer, naming the older and a thread they share", () => {
    const out = flags([ask("old", { name: "Fix Back", threads: ["msg_A"] }), ask("new", { name: "fix back.", threads: ["msg_A"] })], [work("msg_A")], { msg_old: AT - 2 * H, msg_new: AT - H });
    expect(out.map((f) => [f.key, f.kind, f.other])).toEqual([["new", "twice", "old"]]);
    expect(out[0]!.detail).toBe('the same name as old "Fix Back"; both on msg_A');
  });

  test("twice: two goals that only share a thread are not the same work (ops, 2026-12-16: it invites a wrong fold)", () => {
    expect(flags([ask("a", { name: "Fix Back", threads: ["msg_A"] }), ask("b", { name: "Test the install", threads: ["msg_A"] })], [work("msg_A")])).toEqual([]);
  });

  test("twice: the same name after clean-up, or one name inside the other; one message alone is not enough", () => {
    expect(flags([ask("a", { name: "Ship the /ship command" }), ask("b", { name: "ship the  /SHIP command." })], [])[0]!.kind).toBe("twice");
    expect(flags([ask("a", { name: "Back never reopens a closed tab" }), ask("b", { name: "Back never reopens a closed tab on a phone" })], [])[0]!.kind).toBe("twice");
    expect(flags([ask("a", { name: "Fix the login redirect" }), ask("b", { name: "Test the install on a Mac", message_id: "msg_a" })], [])).toEqual([]);
  });

  test("a kept flag is not named again until something new happens", () => {
    const facts = [work("msg_A", { end: "merged" })];
    const first = flags([ask("x", { threads: ["msg_A"] })], facts)[0]!;
    const kept = ask("x", { threads: ["msg_A"], kept: [{ fact: first.fact, why: "until it ships", at: new Date(AT).toISOString() }] });
    expect(flags([kept], facts)).toEqual([]);
    // A new thread that finishes is something new.
    const more = { ...kept, threads: ["msg_A", "msg_B"] };
    expect(flags([more], [...facts, work("msg_B", { end: "done" })])[0]!.kind).toBe("landed");
  });

  test("a kept quiet goal comes back after another quiet stretch", () => {
    const facts = [work("msg_A", { moved: AT - 10 * D })];
    const first = flags([ask("x", { threads: ["msg_A"] })], facts, { msg_x: AT - 10 * D })[0]!;
    const keptAt = AT - H;
    const kept = ask("x", { threads: ["msg_A"], kept: [{ fact: first.fact, why: "waiting on a vendor", at: new Date(keptAt).toISOString() }] });
    expect(flags([kept], facts, { msg_x: AT - 10 * D })).toEqual([]);
    const later = coordinatorGoalFlags({ asks: [kept], fact: () => facts[0]!, askedAt: () => AT - 10 * D, at: keptAt + GOAL_QUIET_MS + 1 });
    expect(later[0]!.kind).toBe("quiet");
  });

  test("a kept landed or stopped goal comes back as quiet after a day, and repeats daily until settled or paused", () => {
    for (const end of ["done", "let_go"] as const) {
      const fact = work("msg_A", { end });
      const first = flags([ask("x", { threads: ["msg_A"] })], [fact])[0]!;
      expect(first.kind).toBe(end === "done" ? "landed" : "stopped");
      const keptAt = AT;
      const kept = ask("x", { threads: ["msg_A"], kept: [{ fact: first.fact, why: "waiting on follow-up", at: new Date(keptAt).toISOString() }] });
      // Quiet before a day has passed.
      expect(coordinatorGoalFlags({ asks: [kept], fact: () => fact, askedAt: () => AT - H, at: keptAt + GOAL_QUIET_MS - 60_000 })).toEqual([]);
      // Flagged as quiet once GOAL_QUIET_MS elapses.
      const dayOne = coordinatorGoalFlags({ asks: [kept], fact: () => fact, askedAt: () => AT - H, at: keptAt + GOAL_QUIET_MS });
      expect(dayOne).toHaveLength(1);
      expect(dayOne[0]!.kind).toBe("quiet");
      expect(dayOne[0]!.fact).toBe(`quiet:${keptAt}`);
      // Keeping the quiet flag silences it for another day, then flags it again.
      const keptAgainAt = keptAt + GOAL_QUIET_MS + H;
      const keptAgain = ask("x", {
        threads: ["msg_A"],
        kept: [
          ...kept.kept!,
          { fact: dayOne[0]!.fact, why: "still waiting", at: new Date(keptAgainAt).toISOString() },
        ],
      });
      expect(coordinatorGoalFlags({ asks: [keptAgain], fact: () => fact, askedAt: () => AT - H, at: keptAgainAt + GOAL_QUIET_MS - 1 })).toEqual([]);
      const dayTwo = coordinatorGoalFlags({ asks: [keptAgain], fact: () => fact, askedAt: () => AT - H, at: keptAgainAt + GOAL_QUIET_MS });
      expect(dayTwo[0]!.kind).toBe("quiet");
      expect(dayTwo[0]!.fact).toBe(`quiet:${keptAgainAt}`);
      // Pausing suppresses the quiet check.
      const paused = { ...kept, paused: { why: "parked", at: new Date(keptAt).toISOString() } };
      expect(coordinatorGoalFlags({ asks: [paused], fact: () => fact, askedAt: () => AT - H, at: keptAt + 2 * GOAL_QUIET_MS })).toEqual([]);
    }
  });

  describe("a kept goal that waits on the person", () => {
    const keptAt = AT - 5 * D;
    const answeredAt = AT - 2 * D;
    const goal = (waits_on?: string, threads?: string[]) => ask("x", { ...(threads ? { threads } : {}), kept: [{ fact: "quiet:1", why: "asked", at: new Date(keptAt).toISOString(), ...(waits_on ? { waits_on } : {}) }] });
    const look = (one: InboxCoordinatorAsk, at: number, question: (id: string) => GoalQuestionFact | null, fact: GoalThreadFact | null = null) =>
      coordinatorGoalFlags({ asks: [one], fact: () => fact, askedAt: () => AT - 10 * D, question, at }).map((f) => f.fact);
    const open = (id: string): GoalQuestionFact | null => (id === "msg_q/q-1" ? { open: true } : null);

    test("the question its keep names: not quiet while it is open, a day after it ended, and not a moment before", () => {
      expect(look(goal("msg_q/q-1"), AT, open)).toEqual([]);
      const ended = () => ({ open: false as const, ended: answeredAt });
      expect(look(goal("msg_q/q-1"), answeredAt + GOAL_QUIET_MS - 1, ended)).toEqual([]);
      expect(look(goal("msg_q/q-1"), answeredAt + GOAL_QUIET_MS, ended)).toEqual([`quiet:${answeredAt}`]);
    });

    test("another open question does not silence it, and one that cannot be known leaves the daily look", () => {
      expect(look(goal(), AT, open)).toEqual([`quiet:${keptAt}`]);
      expect(look(goal("msg_other/q-1"), AT, open)).toEqual([`quiet:${keptAt}`]);
      expect(look(goal("msg_q/q-1"), AT, () => ({ open: false, ended: null }))).toEqual([`quiet:${keptAt}`]);
    });

    test("a newer keep replaces the wait", () => {
      const one = goal("msg_q/q-1");
      const again = { ...one, kept: goalKeptWith(one.kept, { fact: "quiet:2", why: "a vendor", at: new Date(keptAt + D).toISOString() }) };
      expect(look(again, AT, open)).toEqual([`quiet:${keptAt + D}`]);
    });

    test("a question open in one of its threads: the same, also when the thread is finished; the answer starts the clock", () => {
      for (const end of [null, "done"] as const) {
        const thread = work("msg_A", { end, moved: end ? null : AT - 9 * D });
        const settled = { ...goal(undefined, ["msg_A"]), kept: [{ fact: "landed:msg_A", why: "asked", at: new Date(keptAt).toISOString() }] };
        expect(look(settled, AT, open, { ...thread, asks: true })).toEqual([]);
        expect(look(settled, AT, open, { ...thread, answered: answeredAt })).toEqual([`quiet:${answeredAt}`]);
        expect(look(settled, AT, open, thread)).toEqual([`quiet:${keptAt}`]);
      }
    });

    test("one never kept is still named, and a wait hides no other flag", () => {
      expect(look(ask("x", { threads: ["msg_A"] }), AT, open, work("msg_A", { moved: AT - 3 * D, asks: true }))).toEqual([`quiet:${AT - 3 * D}`]);
      expect(look(goal("msg_q/q-1", ["msg_A"]), AT, open, work("msg_A", { end: "merged", asks: true }))).toEqual(["landed:msg_A"]);
    });
  });

  test("a goal waiting on a release stays unflagged even if it has an older keep", () => {
    const fact = work("msg_A", { end: "merged", shipped: null, since: AT - 2 * D });
    const goal = ask("x", {
      threads: ["msg_A"],
      kept: [{ fact: "quiet:0", why: "earlier keep", at: new Date(AT - 3 * D).toISOString() }],
    });
    expect(flags([goal], [fact])).toEqual([]);
  });

  test("a goal kept for one flag is still named for another", () => {
    const pair = [ask("old", { name: "Fix Back", threads: ["msg_A"] }), ask("new", { name: "Fix Back", threads: ["msg_A"] })];
    const twice = flags(pair, [work("msg_A", { end: "merged" })], { msg_old: AT - 2 * H, msg_new: AT - H }).find((f) => f.key === "new")!;
    const kept = [pair[0]!, { ...pair[1]!, kept: [{ fact: twice.fact, why: "two parts", at: new Date(AT).toISOString() }] }];
    const out = flags(kept, [work("msg_A", { end: "merged" })], { msg_old: AT - 2 * H, msg_new: AT - H });
    expect(out.map((f) => [f.key, f.kind])).toEqual([["old", "landed"], ["new", "landed"]]);
  });

  test("how many times a flag was named carries over only for the same fact", () => {
    const facts = [work("msg_A", { end: "merged" })];
    const first = flags([ask("x", { threads: ["msg_A"] })], facts)[0]!;
    expect(flags([ask("x", { threads: ["msg_A"], named: { fact: first.fact, times: 2, at: new Date(AT).toISOString() } })], facts)[0]!.times).toBe(2);
    expect(flags([ask("x", { threads: ["msg_A"], named: { fact: "other", times: 2, at: new Date(AT).toISOString() } })], facts)[0]!.times).toBe(0);
  });
});

describe("coordinatorGoalLine", () => {
  test("names the goal, the fact and how often it was named before", () => {
    const [flag] = flags([ask("tabs", { name: "Back never reopens a closed tab", threads: ["msg_A"], named: { fact: "landed:msg_A", times: 2, at: "" } })], [work("msg_A", { end: "merged", prs: ["#5531"] })]);
    expect(coordinatorGoalLine(flag!)).toBe('tabs "Back never reopens a closed tab": its threads are finished: msg_A merged #5531. Named 2 times.');
  });
});

describe("shipped", () => {
  test("a landed goal whose merged PRs all went out in a release is named shipped, with the newest release and what to say", () => {
    const out = flags([ask("x", { threads: ["msg_A", "msg_B"] })], [work("msg_A", { end: "merged", prs: ["#9"], shipped: "v0.29.9" }), work("msg_B", { end: "merged", prs: ["#36"], shipped: "v0.29.36" })]);
    expect(out[0]!.kind).toBe("shipped");
    expect(out[0]!.detail).toContain("it shipped in v0.29.36");
    expect(out[0]!.detail).toContain("names v0.29.36 and what it changed for the person");
  });

  test("merged but not out yet where releases are known: named nothing, not even quiet, until it ships (the person: a merge alone is not done)", () => {
    const pending = [work("msg_A", { end: "merged", shipped: "v0.29.36" }), work("msg_B", { end: "merged", shipped: null, since: AT - 2 * D })];
    const goal = ask("x", { threads: ["msg_A", "msg_B"] });
    expect(flags([goal], pending, { msg_x: AT - 30 * 24 * H })).toEqual([]);
    expect(flags([goal], [pending[0]!, { ...pending[1]!, shipped: "v0.29.37" }])[0]!.kind).toBe("shipped");
  });

  test("the wait for a release ends: merged a week ago and in no release yet is named, in plain words", () => {
    const late = work("msg_B", { end: "merged", prs: ["#12"], shipped: null, since: AT - GOAL_RELEASE_WAIT_MS });
    const [flag] = flags([ask("x", { threads: ["msg_B"] })], [late]);
    expect(flag).toMatchObject({ kind: "landed", fact: "unreleased:msg_B" });
    expect(flag!.detail).toContain("merged 7 d ago and no release has it yet");
    // Not a day earlier.
    expect(flags([ask("x", { threads: ["msg_B"] })], [{ ...late, since: AT - GOAL_RELEASE_WAIT_MS + D }])).toEqual([]);
  });

  test("merged where releases are not known (another repository): landed on the merge, as before", () => {
    expect(flags([ask("x", { threads: ["msg_A"] })], [work("msg_A", { end: "merged", prs: ["#7"] })])[0]!.kind).toBe("landed");
  });
});

describe("the batch's goals part", () => {
  const many = Array.from({ length: 7 }, (_, i) => ask(`g${i}`, { name: `Goal number ${i}`, threads: [`msg_${i}`] }));
  const done = many.map((a) => work(a.threads![0]!, { end: "done" }));

  test("names five, counts the rest with the command that lists them, and nothing with no flag", () => {
    const part = coordinatorGoalsPart(flags(many, done))!;
    expect(part.split("\n")[0]).toBe('Goals to check: 7 look settled. Settle each now: `ask <key> --state complete --result "…" --answer <message>`, `ask <key> --keep "<why>"` or `ask <key> --into <key>`.');
    expect(part.split("\n").filter((l) => l.startsWith("- "))).toHaveLength(5);
    expect(part).toContain("And 2 more: plannotator inbox coordinator asks --check");
    expect(coordinatorGoalsPart([])).toBeNull();
  });

  test("a flag owes a batch when it is new, or six hours after it was last named; not in between", () => {
    const [flag] = flags([many[0]!], [done[0]!]);
    expect(goalsOwe([flag!], () => undefined, AT)).toBe(true);
    expect(goalsOwe([flag!], () => ({ fact: flag!.fact, at: new Date(AT - GOAL_RENAME_MS + 60_000).toISOString() }), AT)).toBe(false);
    expect(goalsOwe([flag!], () => ({ fact: flag!.fact, at: new Date(AT - GOAL_RENAME_MS).toISOString() }), AT)).toBe(true);
    expect(goalsOwe([flag!], () => ({ fact: "landed:other", at: new Date(AT).toISOString() }), AT)).toBe(true);
  });
});
