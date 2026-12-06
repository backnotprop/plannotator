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
import { COORDINATOR_MADE_NOTE } from "@plannotator/shared/inbox/coordinator-watch-words";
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
  const state = { on: true, live: false, waits: false };
  const tells: { threadId: string; body: string; to: unknown }[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const deps: CoordinatorMadeNotesDeps = {
    on: () => state.on,
    coordinators,
    threadOwner: (threadId) => ({ host: "t3", session: `ses_${threadId}` }),
    tellAsCoordinator: (threadId, input) => {
      tells.push({ threadId, body: input.body, to: input.to });
      return { id: `msg_note_${tells.length}` } as never;
    },
    chatLive: () => state.live,
    personWaits: () => state.waits,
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
  return { coordinators, notes, state, tells, timers, make, runTimers };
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
