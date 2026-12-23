/**
 * The made note held while a new coordinator's agent starts (inbox-coordinator-made.ts `createCoordinatorMadeNotes`):
 * New coordinator's Send makes the chat a coordinator while its agent is still starting, and a host that builds its
 * first turn before the make (T3 Code) gets neither the recap nor the note unless the note waits for the agent.
 * A real coordinators' record in a temp folder; the chat's liveness, its waiting messages and the timer are given.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COORDINATOR_FILES_CHANGED, COORDINATOR_SETUP_CHANGED } from "@plannotator/shared/inbox/coordinator-setup-words";
import { INBOX_MOVED_WAKE_INSTRUCTION } from "@plannotator/shared/inbox/connection";
import { COORDINATOR_MADE_NOTE } from "@plannotator/shared/inbox/coordinator-watch-words";
import { coordinatorWakeOf } from "@plannotator/shared/inbox/coordinator-words";
import { createCoordinatorMadeNotes, COORDINATOR_MADE_SETTLE_MS, type CoordinatorMadeNotesDeps } from "./inbox-coordinator-made";
import { createInboxCoordinators } from "./inbox-coordinators";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-coordinator-made-"));
  roots.push(dir);
  const coordinators = createInboxCoordinators(dir);
  // `live`: the chat's agent is live; `waits`: a person's message in the chat still waits for its session.
  // `ended`: the chat's start failed, went missing or was stopped (its run line); `looks`: list models built.
  const state = { on: true, live: false, waits: false, ended: false, looks: 0, logs: [] as string[] };
  const tells: { threadId: string; body: string; to: unknown }[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const deps: CoordinatorMadeNotesDeps<number> = {
    on: () => state.on,
    coordinators,
    threadOwner: (threadId) => ({ host: "t3", session: `ses_${threadId}` }),
    tellAsCoordinator: (threadId, input) => {
      tells.push({ threadId, body: input.body, to: input.to });
      return { id: `msg_note_${tells.length}` } as never;
    },
    look: () => ++state.looks,
    chatLive: () => state.live,
    startEnded: () => state.ended,
    personWaits: () => state.waits,
    log: (line) => state.logs.push(line),
    setTimer: (fn, ms) => timers.push({ fn, ms }),
    clearTimer: () => {},
  };
  const notes = createCoordinatorMadeNotes(deps);
  const make = (threadId = "msg_chat") => {
    const c = coordinators.make({ thread_id: threadId, name: null });
    notes.made(c);
    return c;
  };
  const runTimers = () => {
    for (const t of timers.splice(0)) t.fn();
  };
  return { coordinators, deps, notes, state, tells, timers, make, runTimers };
}

describe("a coordinator made while its chat's agent is still starting", () => {
  test("is told once, in the made note's words, when its agent turns live", () => {
    const { notes, state, tells, make } = setup();
    make();
    expect(tells).toEqual([]);
    expect(notes.check()).toBe(0);
    state.live = true;
    expect(notes.check()).toBe(1);
    expect(tells).toEqual([{ threadId: "msg_chat", body: COORDINATOR_MADE_NOTE, to: { host: "t3", session: "ses_msg_chat" } }]);
    // Never again: later looks and changes write nothing more.
    expect(notes.check()).toBe(0);
    expect(tells.length).toBe(1);
  });

  test("one another agent made is never told that the person did, told at once or held, and its wake is still the Inbox's notice", () => {
    const { coordinators, notes, state, tells } = setup();
    notes.made(coordinators.make({ thread_id: "msg_held", name: null }), "Claude Code on Mini");
    state.live = true;
    notes.check();
    notes.made(coordinators.make({ thread_id: "msg_now", name: null }), "Claude Code on Mini");
    expect(tells.map((t) => t.threadId)).toEqual(["msg_held", "msg_now"]);
    for (const { body } of tells) {
      expect(body).toContain("(Claude Code on Mini)");
      expect(body).not.toContain("The person made this chat");
      expect(coordinatorWakeOf({ coordinator_note: { kind: "watch" } }, body, "Codex")!.notice).toBe(INBOX_MOVED_WAKE_INSTRUCTION);
    }
  });

  test("a change looks again after a short settle, not at once", () => {
    const { notes, state, tells, timers, make, runTimers } = setup();
    make();
    state.live = true;
    notes.changed();
    notes.changed();
    expect(tells).toEqual([]);
    expect(timers.map((t) => t.ms)).toEqual([COORDINATOR_MADE_SETTLE_MS]);
    runTimers();
    expect(tells.length).toBe(1);
  });

  test("a wake that carried the recap since the make (its first message) means no note", () => {
    const { notes, state, tells, make } = setup();
    make();
    notes.recapped("msg_chat");
    state.live = true;
    expect(notes.check()).toBe(0);
    expect(tells).toEqual([]);
  });

  test("while the person's message still waits for the session (its wake will carry the recap), nothing is written", () => {
    const { notes, state, tells, make } = setup();
    make();
    state.live = true;
    state.waits = true;
    expect(notes.check()).toBe(0);
    // Its wake was built with the recap: the note is never needed.
    notes.recapped("msg_chat");
    state.waits = false;
    expect(notes.check()).toBe(0);
    expect(tells).toEqual([]);
  });

  test("a recap in another chat does not stand for this one", () => {
    const { notes, state, tells, make } = setup();
    make();
    notes.recapped("msg_other");
    state.live = true;
    expect(notes.check()).toBe(1);
    expect(tells.map((t) => t.threadId)).toEqual(["msg_chat"]);
  });

  test("a chat that stopped being a coordinator before its agent was live is never told", () => {
    const { notes, state, tells, coordinators, make } = setup();
    const c = make();
    coordinators.end(c.id);
    state.live = true;
    expect(notes.check()).toBe(0);
    expect(tells).toEqual([]);
  });

  test("nothing is written once the switch is off, even after it is on again", () => {
    const { notes, state, tells, make } = setup();
    make();
    state.on = false;
    state.live = true;
    expect(notes.check()).toBe(0);
    state.on = true;
    expect(notes.check()).toBe(0);
    expect(tells).toEqual([]);
  });

  test("live at the make with its first message still unread: held, and never written once that wake carried the recap", () => {
    const { notes, state, tells, make } = setup();
    state.live = true;
    state.waits = true;
    make();
    expect(tells).toEqual([]);
    // Its poll takes the first message, the recap under it.
    notes.recapped("msg_chat");
    state.waits = false;
    expect(notes.check()).toBe(0);
    expect(tells).toEqual([]);
  });

  test("a chat whose agent is live at the make is told at once and never again", () => {
    const { notes, state, tells, make } = setup();
    state.live = true;
    make();
    expect(tells.length).toBe(1);
    expect(notes.check()).toBe(0);
    expect(tells.length).toBe(1);
  });

  test("a note that cannot be written when the agent turns live is not tried again", () => {
    const { coordinators, state } = setup();
    let tries = 0;
    const notes = createCoordinatorMadeNotes({
      on: () => true,
      coordinators,
      threadOwner: () => ({ host: "t3", session: "ses" }),
      tellAsCoordinator: () => {
        tries++;
        throw new Error("disk full");
      },
      look: () => null,
      chatLive: () => state.live,
      personWaits: () => false,
      log: () => {},
    });
    notes.made(coordinators.make({ thread_id: "msg_chat", name: null }));
    state.live = true;
    expect(notes.check()).toBe(0);
    expect(notes.check()).toBe(0);
    expect(tries).toBe(1);
  });
});

describe("the held notes' looks", () => {
  test("a look that throws for one held note is logged from the timer, and the other held notes are still written", () => {
    const { coordinators, deps, state, tells, timers } = setup();
    const first = coordinators.make({ thread_id: "msg_bad", name: null });
    let broken = false;
    const notes = createCoordinatorMadeNotes({
      ...deps,
      threadOwner: (threadId) => {
        if (broken && threadId === "msg_bad") throw new Error("record unreadable");
        return { host: "t3", session: `ses_${threadId}` };
      },
    });
    notes.made(first);
    notes.made(coordinators.make({ thread_id: "msg_good", name: null }));
    broken = true;
    state.live = true;
    notes.changed();
    expect(() => timers.splice(0)[0]!.fn()).not.toThrow();
    expect(tells.map((t) => t.threadId)).toEqual(["msg_good"]);
    expect(state.logs.some((line) => line.includes(first.id) && line.includes("record unreadable"))).toBe(true);
  });

  test("a look that throws during the make holds the note (logged), and a later check writes it once", () => {
    const { coordinators, deps, state, tells } = setup();
    // Each read the make's look makes: the list model, the chat's owner, its run line.
    for (const read of ["look", "threadOwner", "startEnded"] as const) {
      tells.length = 0;
      state.logs.length = 0;
      let broken = true;
      const fail = (which: typeof read) => {
        if (broken && which === read) throw new Error(`${read} unreadable`);
      };
      const notes = createCoordinatorMadeNotes({
        ...deps,
        look: () => {
          fail("look");
          return deps.look();
        },
        threadOwner: (threadId) => {
          fail("threadOwner");
          return deps.threadOwner(threadId);
        },
        startEnded: (threadId) => {
          fail("startEnded");
          return deps.startEnded!(threadId);
        },
      });
      state.live = true;
      const c = coordinators.make({ thread_id: `msg_${read}`, name: null });
      expect(notes.made(c)).toBeNull();
      expect(tells).toEqual([]);
      expect(state.logs.some((line) => line.includes(c.id) && line.includes(`${read} unreadable`))).toBe(true);
      broken = false;
      expect(notes.check()).toBe(1);
      expect(tells.map((t) => t.threadId)).toEqual([`msg_${read}`]);
      expect(notes.check()).toBe(0);
      notes.close();
    }
  });

  test("a held note whose start failed builds no list, and is told once that chat's agent is started again", () => {
    const { notes, state, tells, make } = setup();
    state.ended = true;
    make();
    const atMake = state.looks;
    state.live = true;
    expect(notes.check()).toBe(0);
    expect(state.looks).toBe(atMake);
    // Try again on its run line: the same chat, the same held note.
    state.ended = false;
    expect(notes.check()).toBe(1);
    expect(tells.map((t) => t.threadId)).toEqual(["msg_chat"]);
  });

  test("two held notes share one list per look, and a write does not build it again", () => {
    const { notes, state, tells, make } = setup();
    make("msg_one");
    make("msg_two");
    state.looks = 0;
    expect(notes.check()).toBe(0);
    expect(state.looks).toBe(1);
    state.live = true;
    expect(notes.check()).toBe(2);
    expect(state.looks).toBe(2);
    expect(tells.length).toBe(2);
    // Nothing held: a look builds nothing.
    expect(notes.check()).toBe(0);
    expect(state.looks).toBe(2);
  });
});

describe("the person saves other instructions", () => {
  test("a running coordinator is told their words at once; cleared ones are said to be gone", () => {
    const { coordinators, notes, state, tells, make } = setup();
    state.live = true;
    const c = make();
    notes.instructionsChanged(coordinators.setInstructions(c.id, "Propose before you start anything in ledger."));
    expect(tells.at(-1)!.body).toContain("Propose before you start anything in ledger.");
    notes.instructionsChanged(coordinators.setInstructions(c.id, null));
    expect(tells.at(-1)!.body).not.toContain("Propose");
    expect(tells.length).toBe(3);
  });

  test("one not live is never started by a Save: it is told the newest words once, when it is live", () => {
    const { coordinators, notes, state, tells, make } = setup();
    const c = make();
    notes.recapped("msg_chat");
    notes.instructionsChanged(coordinators.setInstructions(c.id, "First words."));
    notes.instructionsChanged(coordinators.setInstructions(c.id, "Second words."));
    expect(tells).toEqual([]);
    state.live = true;
    expect(notes.check()).toBe(1);
    expect(tells[0]!.body).toContain("Second words.");
    expect(notes.check()).toBe(0);
  });

  test("projects and instructions saved before it is live go as one note that says both", () => {
    const { coordinators, notes, state, tells, make } = setup();
    const c = make();
    notes.recapped("msg_chat");
    notes.projectsChanged(coordinators.setSettings(c.id, { looks_after: ["prj_a"] }));
    notes.instructionsChanged(coordinators.setInstructions(c.id, "Be brief."));
    state.live = true;
    expect(notes.check()).toBe(1);
    expect(tells).toHaveLength(1);
    expect(tells[0]!.body.startsWith(COORDINATOR_SETUP_CHANGED)).toBe(true);
  });

  test("while the made note is still held, only that one goes, as a made note", () => {
    const { coordinators, notes, state, tells, make } = setup();
    const c = make();
    notes.instructionsChanged(coordinators.setInstructions(c.id, "Be brief."));
    state.live = true;
    expect(notes.check()).toBe(1);
    expect(tells[0]!.body.startsWith(COORDINATOR_MADE_NOTE)).toBe(true);
  });
});

test("one held made note uses the latest answers, and a first recap cancels it", () => {
  const { deps, notes, state, coordinators, tells, make } = setup();
  deps.setup = (c) => [c.settings?.cloud?.rule, c.instructions?.text].join(" ");
  for (const id of ["msg_starts", "msg_recaps"]) {
    const c = make(id);
    const saved = coordinators.setSettings(c.id, { cloud: { providers: ["boat"], rule: "Only for tests." } }, { instructions: "Reply in German.", welcome: "done" });
    notes.setupChanged(saved);
  }
  notes.recapped("msg_recaps");
  state.live = true;
  expect(notes.check()).toBe(1);
  expect(tells[0]?.threadId).toBe("msg_starts");
  expect(tells[0]?.body).toContain("Only for tests. Reply in German.");
  expect(notes.check()).toBe(0);
  expect(tells).toHaveLength(1);
});

describe("Context files added or removed", () => {
  const file = (id: string, name: string) => ({ id: `att_${id}`, name, path: `/data/coordinator-files/${id}/${name}` });

  test("a live agent is told at once which file is new and where to read it, with the Inbox's plain notice", () => {
    const { notes, state, tells, coordinators } = setup();
    state.live = true;
    const c = coordinators.make({ thread_id: "msg_chat", name: null });
    notes.filesChanged(c, { added: [file("A", "brief.md")], removed: [] });
    expect(tells).toHaveLength(1);
    const body = tells[0]!.body;
    expect(body.startsWith(COORDINATOR_FILES_CHANGED)).toBe(true);
    expect(body).toContain("- brief.md: /data/coordinator-files/A/brief.md");
    expect(body).not.toContain("Removed");
    expect(coordinatorWakeOf({ coordinator_note: { kind: "watch" } }, body, "Claude Code")!.notice).toBe(INBOX_MOVED_WAKE_INSTRUCTION);
    notes.filesChanged(c, { added: [], removed: [file("A", "brief.md")] });
    expect(tells[1]!.body).toContain("[Removed from your Context tab. They no longer hold.]\n- brief.md");
  });

  test("held while its agent is away, several changes become one note; a file added and removed meanwhile is never named", () => {
    const { notes, state, tells, coordinators } = setup();
    const c = coordinators.make({ thread_id: "msg_chat", name: null });
    notes.filesChanged(c, { added: [file("A", "draft.md"), file("B", "brief.md")], removed: [] });
    notes.filesChanged(c, { added: [], removed: [file("A", "draft.md"), file("C", "old.md")] });
    state.live = true;
    expect(notes.check()).toBe(1);
    const body = tells[0]!.body;
    expect(body).toContain("- brief.md: ");
    expect(body).toContain("- old.md");
    expect(body).not.toContain("draft.md");

    const d = coordinators.make({ thread_id: "msg_other", name: null });
    state.live = false;
    notes.filesChanged(d, { added: [file("D", "x.md")], removed: [] });
    notes.filesChanged(d, { added: [], removed: [file("D", "x.md")] });
    state.live = true;
    expect(notes.check()).toBe(0);
    expect(tells).toHaveLength(1);
  });

  test("with a held setup change, one setup note goes and still names the new file", () => {
    const { notes, state, tells, coordinators } = setup();
    const c = coordinators.make({ thread_id: "msg_chat", name: null });
    notes.filesChanged(c, { added: [file("A", "brief.md")], removed: [] });
    notes.setupChanged(c);
    state.live = true;
    expect(notes.check()).toBe(1);
    expect(tells[0]!.body.startsWith(COORDINATOR_SETUP_CHANGED)).toBe(true);
    expect(tells[0]!.body).toContain("[Added to your Context tab.");
    expect(tells[0]!.body).toContain("- brief.md: /data/coordinator-files/A/brief.md");
  });
});
