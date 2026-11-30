/**
 * "Nudge on its own" holds "At most 3" for every thread, and acts only on PR reads that are current. A stand-in store
 * and a hand-turned clock, ticking every 30 minutes over simulated days; no Inbox runs and no timer sleeps.
 *
 * - A thread whose stuck thing has no time of its own (a GitLab merge request: no push time; finished work left open)
 *   is not started over by the agent merely writing: an agent that answers each nudge in words still reaches 3×.
 * - Whatever moved, no 4th nudge of its own within 7 days; the person's press still goes.
 * - A PR read older than BEHIND_AUTO_READ_MS is not known to it (a checklist on the thread still counts).
 */
import { describe, expect, test } from "bun:test";
import type { InboxListRow, InboxMessage, InboxSteps, InboxThreadPull } from "@plannotator/core/inbox-types";
import { BEHIND_AUTO_READ_MS, type BehindPullIn } from "@plannotator/shared/inbox/behind";
import { createInboxBehind } from "./inbox-behind";
import { BEHIND_AUTO_TICK_MS } from "./inbox-behind-auto";

const MIN = 60_000;
const H = 60 * MIN;
const D = 24 * H;
const T0 = Date.parse("2026-11-30T12:00:00Z");
const THREAD = "msg_01JZ0000000000000000000001";
const iso = (ms: number) => new Date(ms).toISOString();

interface Read {
  checks: BehindPullIn["checks"];
  review?: string | null;
  signals?: { conflict: boolean | null; pushedAt: string | null; changesRequestedAt: string | null } | null;
  at?: number;
}

function world(opts: { pull?: { key: string; state: InboxThreadPull["state"] }; read?: (now: number) => Read | undefined; checklist?: boolean; quietSince?: number }) {
  const clock = { now: T0 };
  const since = opts.quietSince ?? T0 - 3 * D;
  const thread = { last_at: iso(since), last_agent_at: iso(since), last_author: "agent" as const, unseen: 0 };
  const notes: InboxMessage[] = [];
  const messages: InboxMessage[] = [];
  const pulls: InboxThreadPull[] = opts.pull
    ? [{ id: "tpl_1", thread_id: THREAD, project_id: "prj_x", pull: opts.pull.key, url: `https://${opts.pull.key}`, state: opts.pull.state, added_at: iso(T0 - 10 * D), read_at: iso(T0 - 10 * D), removed_at: null } as unknown as InboxThreadPull]
    : [];
  const steps = (): InboxSteps[] =>
    opts.checklist
      ? [
          {
            id: "stp_1",
            project_id: "prj_x",
            thread_id: THREAD,
            agent: { kind: "agent", host: "pi", session: "s-1" },
            updated_at: iso(T0 - 3 * D),
            steps: [
              { step: "One", status: "done", note: null, at: null },
              { step: "Two", status: "todo", note: null, at: null },
            ],
          } as unknown as InboxSteps,
        ]
      : [];
  const row = (): InboxListRow =>
    ({
      thread_id: THREAD,
      subject: "Ship the fern-api client",
      thread_name: null,
      created_at: iso(T0 - 20 * D),
      resolved_at: null,
      questions: { open: 0, picked: 0, stopped: 0, holds_up: [], prompt: null },
      section: "quiet",
      ...thread,
    }) as unknown as InboxListRow;
  const behind = createInboxBehind({
    store: {
      allSteps: steps,
      allThreadPulls: () => pulls,
      tidyNotes: () => notes,
      threadOwner: () => ({ host: "pi", session: "s-1" }),
      sendTidy: (input) => {
        const note = { id: `msg_note${notes.length}`, thread_id: THREAD, body: input.body, idempotency_key: input.idempotency_key, created_at: iso(clock.now), tidy: { id: input.run, wake: true } } as unknown as InboxMessage;
        notes.push(note);
        return { notes: [note], replayed: false };
      },
      thread: () => ({ messages }),
    },
    rows: () => [row()],
    stepsWaiting: () => false,
    stepsOn: () => opts.checklist === true,
    pullLive: () => opts.read?.(clock.now),
    isSessionLive: () => true,
    busy: () => false,
    idleSince: () => null,
    reachFor: () => () => "wakes",
    resumes: () => true,
    serverSession: "srv",
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    now: () => clock.now,
    auto: () => true,
  });
  /** The agent answers in words (nothing of the stuck thing moves); the person has read it. */
  const agentReplies = (at: number) => {
    thread.last_at = iso(at);
    thread.last_agent_at = iso(at);
  };
  /** Tick every 30 minutes for `days`; the agent answers each nudge in words 5 minutes later. Returns the nudges sent. */
  const run = (days: number): number => {
    const before = notes.length;
    const end = clock.now + days * D;
    for (; clock.now <= end; clock.now += BEHIND_AUTO_TICK_MS) {
      const sent = behind.autoNudge(false, `auto-tick-${clock.now}`).nudged.length;
      if (sent > 0) agentReplies(clock.now + 5 * MIN);
    }
    return notes.length - before;
  };
  return { clock, notes, messages, behind, run, agentReplies };
}

const GITLAB_MR = { key: "gitlab.com/harbor/fern-api#12:pull", state: "open" as const };
/** GitLab gives no push time, conflict or review time: only the checks. Read just now. */
const gitlabFailing = (now: number): Read => ({ checks: "failing", review: null, signals: null, at: now });

describe("at most 3 for every thread", () => {
  test("a GitLab merge request with failing checks, its agent answering each nudge in words: 3 in 5 days, then Nudged 3×", () => {
    const w = world({ pull: GITLAB_MR, read: gitlabFailing });
    expect(w.run(5)).toBe(3);
    const [verdict] = w.behind.answer().rows;
    expect(verdict!.action).toBe("stuck");
    // With it on, a 3× row is the person's: the pill counts it.
    expect(w.behind.answer().count).toBe(1);
  });

  test("finished work left open, the agent saying it is done after each nudge and the person reading it: 3 in 5 days, then Nudged 3×", () => {
    const w = world({ pull: { key: "github.com/harbor/fern-api#212", state: "merged" }, read: () => undefined });
    expect(w.run(5)).toBe(3);
    expect(w.behind.answer().rows[0]!.action).toBe("stuck");
  });

  test("the person writing in the thread starts the count over; the agent writing never does", () => {
    const w = world({ pull: GITLAB_MR, read: gitlabFailing });
    expect(w.run(3)).toBe(3);
    expect(w.behind.answer().rows[0]!.action).toBe("stuck");
    // The person asks again; the 7-day cap on its own nudges still holds, so the person's press is what goes.
    w.messages.push({ id: "msg_p1", author: { kind: "person" }, created_at: iso(w.clock.now) } as unknown as InboxMessage);
    w.agentReplies(w.clock.now + 5 * MIN);
    w.clock.now += 3 * H;
    expect(w.behind.answer().rows[0]!.action).toBe("stuck");
    expect(w.behind.nudge({ threads: [THREAD], idempotency_key: "press-1" }).nudged).toEqual([THREAD]);
  });

  test("whatever moves, never a 4th nudge of its own within 7 days; a week on it may nudge again", () => {
    // A GitHub PR whose agent pushes after every nudge (the stuck thing moves) while the checks keep failing.
    let pushedAt = T0 - 3 * D;
    const w = world({
      pull: { key: "github.com/harbor/fern-api#212", state: "open" },
      read: (now) => ({ checks: "failing", review: null, signals: { conflict: false, pushedAt: iso(pushedAt), changesRequestedAt: null }, at: now }),
    });
    let sent = 0;
    const end = w.clock.now + 7 * D - H;
    for (; w.clock.now <= end; w.clock.now += BEHIND_AUTO_TICK_MS) {
      if (w.behind.autoNudge(false, `auto-tick-${w.clock.now}`).nudged.length > 0) {
        sent++;
        pushedAt = w.clock.now + 10 * MIN;
      }
    }
    expect(sent).toBe(3);
    expect(w.behind.answer().rows[0]!.action).toBe("stuck");
    // The person's own press still goes.
    expect(w.behind.nudge({ threads: [THREAD], idempotency_key: "press-2" }).nudged).toEqual([THREAD]);
  });
});

describe("only current PR reads", () => {
  const githubFailing = (age: number) => (now: number): Read => ({ checks: "failing", review: null, signals: { conflict: false, pushedAt: iso(T0 - 3 * D), changesRequestedAt: null }, at: now - age });

  test("a read older than the bound is not known to it: nothing is sent, and a current read is acted on", () => {
    const old = world({ pull: { key: "github.com/harbor/fern-api#212", state: "open" }, read: githubFailing(BEHIND_AUTO_READ_MS + MIN) });
    expect(old.behind.autoNudge(false, "auto-tick-1").nudged).toEqual([]);
    expect(old.behind.autoNudge(true, "auto-on-1").nudged).toEqual([]);
    // The person's press reads the same list the window shows: unchanged.
    expect(old.behind.answer().rows[0]?.signal).toMatchObject({ kind: "pr", why: "failing" });
    const fresh = world({ pull: { key: "github.com/harbor/fern-api#212", state: "open" }, read: githubFailing(BEHIND_AUTO_READ_MS - MIN) });
    expect(fresh.behind.autoNudge(false, "auto-tick-1").nudged).toEqual([THREAD]);
  });

  test("an old read whose checks were running is no bar to the checklist, and the nudge names the checklist", () => {
    const w = world({ pull: { key: "github.com/harbor/fern-api#212", state: "open" }, read: (now) => ({ checks: "running", signals: null, at: now - 3 * H }), checklist: true });
    expect(w.behind.autoNudge(false, "auto-tick-1").nudged).toEqual([THREAD]);
    expect(w.notes[0]!.body).toContain("its checklist is at 1 of 2");
  });
});
