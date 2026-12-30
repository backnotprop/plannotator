/**
 * Grid's Nudge on the store (approval "inbox-agent-grid", round 4), on a real store in a temp dir: a nudge is an
 * ordinary reply from the person whose body is exactly the window's words, marked `nudge` for the window only (an
 * agent reading the thread sees the words, never the mark); the same press (its key) writes it once; a list row says
 * where a nudge goes, to whom, and when the last one went (`grid_nudge`), stripped from a read that did not ask for
 * Grid; it goes where a typed reply's words would (a hand-off's new owner, a takeover, never a removed agent however far
 * back); a Take back makes the next press a new write; a held nudge whose work moved is refused at delivery; and the
 * outbox holds one nudge per thread. What regresses if this fails: a nudge sent twice, sent with other words, told to
 * agents as something new, sent to the wrong session, "Nudged" for a nudge that did not go, or Grid unable to say
 * "Nudged just now" or keep the nudged stretch on the bar.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseInboxThreadPullRefs, type InboxAuthor, type InboxGridNudgeRow, type InboxListRow } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { gridNudgeKey } from "@plannotator/shared/inbox/grid-nudge-key";
import { gridNudgeCheck, gridNudgeHeld, gridNudgeOfThread, gridNudgeReader, gridNudgeRefusal, gridStretchReader } from "./inbox-grid-nudge";
import { gridRowDecorator, gridRowStripped } from "./inbox-grid-row";
import { createThreadPullStates, type ThreadPullFixture } from "./inbox-thread-pulls";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const TIDE: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_tide", name: "Claude Code" };
const REVIEW: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "codex", session: "ses_review", name: "Codex" };
const WORDS = "Haptics on save has been quiet for 3 h 37 min, with tests failing on #22. Please finish it, or tell me in a few words why it stopped.";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-grid-nudge-"));
  roots.push(dir);
  const clock = { now: Date.parse("2026-11-24T04:42:00.000Z") };
  const store = InboxStore.open(dir, { now: () => new Date(clock.now) });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  return { store, clock, project };
}

const refused = (fn: () => void): string => {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code ?? "error";
  }
  return "not refused";
};

const nudgeReply = (key: string, quietFrom: string) => ({ idempotency_key: key, words: WORDS, questions: [], nudge: { quiet_from: quietFrom } });

type Pulls = Parameters<typeof gridStretchReader>[0];
type Steps = Parameters<typeof gridStretchReader>[2];
/** The reply route's own check (inbox.ts): the thread's row and nudge as the store has them, its stretch by Grid's rule. */
const refusalOf = (store: InboxStore, states: { live(key: string): { checks_at?: string | null } | undefined }, messageId: string, body: { idempotency_key?: unknown; nudge?: unknown }, opts: { pulls?: Pulls; steps?: Steps; now?: number } = {}) =>
  refused(() =>
    gridNudgeRefusal(store, messageId, body, {
      row: (thread) => store.listRow(thread),
      nudge: (thread) => gridNudgeOfThread(store, thread),
      stretch: gridStretchReader(opts.pulls ?? store.allThreadPulls(), (key) => states.live(key), opts.steps ?? null),
      now: opts.now ?? 0,
    }),
  );

describe("a nudge on the store", () => {
  test("is the person's reply to the agent, its body exactly the words, marked for the window, and written once per key", () => {
    const { store, clock, project } = setup();
    const opened = store.sendMessage({ project_id: project.id, author: TIDE, thread: "Haptics on save", body: "Opened #22." }).message;
    clock.now += 15 * 60_000;
    const failing = store.sendMessage({ project_id: project.id, author: TIDE, body: "One test fails on the simulator.", reply_to: opened.id }).message;
    clock.now += 217 * 60_000;
    const row = gridNudgeOfThread(store, opened.thread_id)!;
    expect([row.to, row.agent]).toEqual([failing.id, { host: "claude-code", session: "ses_tide" }]);

    const input = nudgeReply("grid-nudge-a-1", failing.created_at);
    const sent = store.sendReply(row.to, input);
    expect(sent.replayed).toBe(false);
    expect(sent.reply.body).toBe(WORDS);
    expect(sent.reply.author.kind).toBe("person");
    expect(sent.reply.nudge).toEqual({ quiet_from: failing.created_at });
    // The same press again (a second window, a double click, a held copy): the same reply, nothing new.
    expect(store.sendReply(row.to, input).replayed).toBe(true);
    expect(store.thread(opened.thread_id)!.messages.filter((m) => m.nudge).length).toBe(1);

    // The agent reads the words and nothing about Grid.
    const agentView = store.agentThread(opened.thread_id)!.messages.at(-1)!;
    expect(agentView.body).toBe(WORDS);
    expect("nudge" in agentView).toBe(false);

    // A mark that is not one: refused, nothing written.
    expect(refused(() => store.sendReply(row.to, { ...input, idempotency_key: "grid-nudge-a-2", nudge: { quiet_from: "soon" } }))).toBe("validation_error");
    expect(store.thread(opened.thread_id)!.messages.filter((m) => m.nudge).length).toBe(1);
  });

  test("the row says where a nudge goes, to whom, and the last one; the agent's answer is its end; a read without Grid keeps it (the list nudges too)", () => {
    const { store, clock, project } = setup();
    // A plan: a thread the person started that no agent answered. A nudge goes on the person's first message (to its session).
    const plan = store.startPersonThread({ project_id: project.id, body: "Add receipts by email.", to: { host: "claude-code", session: "ses_harbor" }, idempotency_key: "plan-1" }).message;
    expect(gridNudgeOfThread(store, plan.thread_id)).toMatchObject({ to: plan.id, agent: { host: "claude-code", session: "ses_harbor" } });
    const planNudge = store.sendReply(plan.id, nudgeReply("grid-nudge-plan", plan.created_at)).reply;
    expect(planNudge.to?.session).toBe("ses_harbor");

    const asked = store.sendMessage({ project_id: project.id, author: TIDE, thread: "Haptics on save", body: "Opened #22." }).message;
    const read = gridNudgeReader(store);
    const rowOf = (over: Partial<InboxListRow> = {}) => ({ thread_id: asked.thread_id, section: "quiet", waiting_since: null, questions: { open: 0 }, ...over }) as InboxListRow;
    expect(read(rowOf())).toEqual({ to: asked.id, seq: store.messageCursor(asked.id)!, agent: { host: "claude-code", session: "ses_tide" }, taken: 0, last: null });

    clock.now += 4 * 3600_000;
    const nudge = store.sendReply(asked.id, nudgeReply("grid-nudge-b", asked.created_at)).reply;
    expect(read(rowOf())!.last).toEqual({ at: nudge.created_at, quiet_from: asked.created_at, answered_at: null });

    clock.now += 16 * 60_000;
    const answer = store.sendMessage({ project_id: project.id, author: TIDE, body: "Stubbed the engine and pushed to #22.", reply_to: asked.id }).message;
    // `seq`: the thread's newest, which the nudge sends as what the person saw.
    expect(read(rowOf())).toMatchObject({ to: answer.id, seq: store.messageCursor(answer.id)!, last: { at: nudge.created_at, quiet_from: asked.created_at, answered_at: answer.created_at } });

    const decorated = gridRowDecorator({ get: () => undefined }, null, { hidden: () => false }, read)(rowOf());
    expect(decorated.grid_nudge?.to).toBe(answer.id);
    // The Inbox list's picks nudge whether or not Grid is on: a linked row read without Grid keeps where its nudge goes.
    expect(gridRowStripped(decorated).grid_nudge?.to).toBe(answer.id);
    // A read that does not ask for Grid gets the decorator with no looks, lists or hides (inbox.ts): the nudge and nothing else of Grid.
    const off = gridRowDecorator({ get: () => undefined }, null, undefined, read)(rowOf());
    expect(Object.keys(off).filter((key) => key.startsWith("grid_") || key === "steps_progress")).toEqual(["grid_nudge"]);
  });

  test("a nudge from the list's picks is marked so (the thread says \"Nudge\"), and an agent reads only its words", () => {
    const { store, project } = setup();
    const asked = store.sendMessage({ project_id: project.id, author: TIDE, thread: "Receipts by email", body: "Drafted the template." }).message;
    const sent = store.sendReply(asked.id, { ...nudgeReply("grid-nudge-list-1", asked.created_at), nudge: { quiet_from: asked.created_at, from: "list" } }).reply;
    expect(sent.nudge).toEqual({ quiet_from: asked.created_at, from: "list" });
    const agentView = store.agentThread(asked.thread_id)!.messages.at(-1)!;
    expect(agentView.body).toBe(WORDS);
    expect("nudge" in agentView).toBe(false);
    expect(JSON.stringify(store.agentThread(asked.thread_id))).not.toContain("\"list\"");
    // Any other source is not a nudge's: refused, nothing written.
    expect(refused(() => store.sendReply(asked.id, { ...nudgeReply("grid-nudge-list-2", asked.created_at), nudge: { quiet_from: asked.created_at, from: "grid" } }))).toBe("validation_error");
    expect(store.thread(asked.thread_id)!.messages.filter((m) => m.nudge).length).toBe(1);
  });

  test("goes where a typed reply's words go: a hand-off's new owner, a takeover's session, never a removed agent however far back", () => {
    const { store, clock, project } = setup();
    const opened = store.sendMessage({ project_id: project.id, author: TIDE, thread: "Haptics on save", body: "Opened #22." }).message;
    // Handed from tide to review: the nudge goes to review (the hand-off reply itself until review writes), even after tide writes again.
    const handoff = store.sendReply(opened.id, { idempotency_key: "hand-1", words: "Over to you.", questions: [], handoff: { to: { host: "codex", session: "ses_review" }, from: { host: "claude-code", session: "ses_tide", wakes: true } } }).reply;
    expect(gridNudgeOfThread(store, opened.thread_id)).toMatchObject({ to: handoff.id, agent: { session: "ses_review" } });
    clock.now += 60_000;
    store.sendMessage({ project_id: project.id, author: TIDE, body: "Still here.", reply_to: opened.id });
    const theirs = store.sendMessage({ project_id: project.id, author: REVIEW, body: "On it.", reply_to: handoff.id }).message;
    store.sendMessage({ project_id: project.id, author: TIDE, body: "Me again.", reply_to: opened.id });
    expect(gridNudgeOfThread(store, opened.thread_id)).toMatchObject({ to: theirs.id, agent: { host: "codex", session: "ses_review" } });

    // A takeover: tide's session ended and the person sent to review instead; review holds the thread until an agent writes.
    const other = store.sendMessage({ project_id: project.id, author: TIDE, thread: "Retry queue", body: "Retrying." }).message;
    const took = store.sendReply(other.id, { idempotency_key: "took-1", words: "Carry on.", questions: [], to: { host: "codex", session: "ses_review" }, took_over: true }).reply;
    expect(gridNudgeOfThread(store, other.thread_id)).toMatchObject({ to: took.id, agent: { session: "ses_review" } });

    // A removal 70 messages back still stands: the removed agent is never the nudge's.
    const long = store.sendMessage({ project_id: project.id, author: TIDE, thread: "Long thread", body: "Start." }).message;
    store.sendMessage({ project_id: project.id, author: REVIEW, body: "Joining.", reply_to: long.id });
    store.removeFromThread(long.thread_id, "ses_tide");
    for (let i = 0; i < 70; i++) store.sendMessage({ project_id: project.id, author: TIDE, body: `Line ${i}.`, reply_to: long.id });
    expect(gridNudgeOfThread(store, long.thread_id)!.agent?.session).toBe("ses_review");
  });

  test("Take back, then Nudge: the row forgets the nudge and counts it taken, so the next press is a new key and really writes", () => {
    const { store, project } = setup();
    const asked = store.sendMessage({ project_id: project.id, author: TIDE, thread: "Haptics on save", body: "Opened #22." }).message;
    const press = (taken: number) => gridNudgeKey({ thread: asked.thread_id, quietFrom: Date.parse(asked.created_at), turn: 1, taken });
    const first = store.sendReply(asked.id, nudgeReply(press(0), asked.created_at)).reply;
    store.takeBack(first.id);
    const row = gridNudgeOfThread(store, asked.thread_id)!;
    expect([row.last, row.taken]).toEqual([null, 1]);
    // The old key would replay the taken-back reply and write nothing; the window's next key carries `taken`.
    expect(store.sendReply(asked.id, nudgeReply(press(0), asked.created_at)).replayed).toBe(true);
    const again = store.sendReply(asked.id, nudgeReply(press(row.taken), asked.created_at));
    expect(again.replayed).toBe(false);
    expect(gridNudgeOfThread(store, asked.thread_id)!.last?.at).toBe(again.reply.created_at);
  });

  test("a held nudge delivered after its work moved (a step, a PR put on, a check run seen) is refused, nothing written; a replay answers", () => {
    const { store, project } = setup();
    const asked = store.sendMessage({ project_id: project.id, author: TIDE, thread: "Haptics on save", body: "Opened #22." }).message;
    const from = Date.parse(asked.created_at);
    const at = (minutes: number) => new Date(from + minutes * 60_000).toISOString();
    let pulls: Pulls = [];
    let steps: NonNullable<Steps> = [];
    let checksAt: string | null = null;
    const live = { live: () => (checksAt ? { checks_at: checksAt } : {}) };
    const check = (key = "grid-nudge-held") => refusalOf(store, live, asked.id, { idempotency_key: key, nudge: { quiet_from: asked.created_at } }, { pulls, steps });
    // The movement that began the stretch, or before it, is not movement since.
    pulls = [{ thread_id: asked.thread_id, pull: "github.com/ada/tide#22", added_at: at(0), state: "open" }];
    steps = [{ thread_id: asked.thread_id, updated_at: at(-5), steps: [{ at: at(-5) }] }];
    expect(check()).toBe("not refused");
    checksAt = at(90);
    expect(check()).toBe("thread_moved_on");
    checksAt = null;
    steps = [{ thread_id: asked.thread_id, updated_at: at(120), steps: [{ at: at(120) }] }];
    expect(check()).toBe("thread_moved_on");
    steps = [];
    // The first PR put on after the stretch began moves it; a second one does not (Grid's PR piece starts at the first).
    pulls = [{ thread_id: asked.thread_id, pull: "github.com/ada/tide#23", added_at: at(30), state: "open" }];
    expect(check()).toBe("thread_moved_on");
    // Another thread's movement is not this one's.
    pulls = [{ thread_id: "msg_other", pull: "github.com/ada/tide#23", added_at: at(30), state: "open" }];
    expect(check()).toBe("not refused");
    // A key already written answers what it wrote, moved or not.
    store.sendReply(asked.id, nudgeReply("grid-nudge-written", asked.created_at));
    steps = [{ thread_id: asked.thread_id, updated_at: at(120), steps: [{ at: at(120) }] }];
    expect(check("grid-nudge-written")).toBe("not refused");
  });

  test("the thread's computer checks a nudge itself, whatever the window sent: archived, waiting on the person, no agent, nudged in this stretch", () => {
    const { store, clock, project } = setup();
    const none = { live: () => undefined };
    const press = (id: string, key: string, quietFrom: string) => refusalOf(store, none, id, { idempotency_key: key, nudge: { quiet_from: quietFrom, from: "list" } }, { now: clock.now });
    const asked = store.sendMessage({ project_id: project.id, author: TIDE, thread: "Haptics on save", body: "Opened #22." }).message;
    clock.now += 4 * 3600_000;
    expect(press(asked.id, "grid-nudge-x-1", asked.created_at)).toBe("not refused");
    // One went (Grid's press): another key in the same stretch (the list's, a crafted one) is refused, nothing written.
    store.sendReply(asked.id, nudgeReply("grid-nudge-x-1", asked.created_at));
    clock.now += 10 * 60_000;
    expect(press(asked.id, "made-up-key", asked.created_at)).toBe("nudge_sent");
    // The same key is a replay: it answers what it wrote.
    expect(press(asked.id, "grid-nudge-x-1", asked.created_at)).toBe("not refused");
    // Three hours after that nudge, still quiet: one more may go.
    clock.now += 3 * 3600_000;
    expect(press(asked.id, "grid-nudge-x-2", asked.created_at)).toBe("not refused");
    // A quiet stretch the window made up, earlier than the thread's own: the work moved since it, so refused.
    expect(press(asked.id, "grid-nudge-x-3", new Date(Date.parse(asked.created_at) - 3600_000).toISOString())).toBe("thread_moved_on");

    // Waiting on the person: a question open.
    const asking = store.sendMessage({ project_id: project.id, author: TIDE, thread: "Retry queue", body: [":::question", "Retry the queue now?", "", "- [ ] Yes", "- [ ] No", ":::"].join("\n") }).message;
    expect(press(asking.id, "grid-nudge-q", asking.created_at)).toBe("question_open");
    // Archived.
    const done = store.sendMessage({ project_id: project.id, author: TIDE, thread: "Receipts", body: "Done." }).message;
    store.resolveThread(done.id, true, "person");
    expect(press(done.id, "grid-nudge-r", done.created_at)).toBe("thread_resolved");
    // No agent to wake (the thread names no session a reply reaches): refused, whatever the window believed.
    const lone = store.sendMessage({ project_id: project.id, author: TIDE, thread: "Export", body: "Started." }).message;
    const noAgent = () =>
      gridNudgeRefusal(store, lone.id, { idempotency_key: "grid-nudge-n", nudge: { quiet_from: lone.created_at, from: "list" } }, {
        row: (thread) => store.listRow(thread),
        nudge: (thread) => ({ ...gridNudgeOfThread(store, thread)!, agent: null }),
        stretch: gridStretchReader([], () => undefined, null),
        now: clock.now,
      });
    expect(refused(noAgent)).toBe("ask_no_owner");
  });

  test("the route's check counts a step only while the Checklist switch is on, as Grid's line and the list's quiet_from do", () => {
    const { store, clock, project } = setup();
    const asked = store.sendMessage({ project_id: project.id, author: TIDE, thread: "Haptics on save", body: "Opened #22." }).message;
    clock.now += 10 * 60_000;
    store.setThreadSteps({ thread_id: asked.thread_id, agent: TIDE, steps: [{ step: "Fix the simulator test", status: "doing" }] });
    clock.now += 3 * 3600_000;
    const check = (stepsOn: boolean) =>
      refused(() => gridNudgeCheck(store, { live: () => undefined, decorate: (row) => row, stepsOn: () => stepsOn, now: clock.now }, asked.id, { idempotency_key: "grid-nudge-steps", nudge: { quiet_from: asked.created_at } }));
    expect(check(true)).toBe("thread_moved_on");
    expect(check(false)).toBe("not refused");
  });

  test("the route's check reads the row as the list draws it (the launch decorator): Stopped on a prompt, or a launched session at work, is refused", () => {
    const { store, clock, project } = setup();
    const asked = store.sendMessage({ project_id: project.id, author: TIDE, thread: "Haptics on save", body: "Opened #22." }).message;
    clock.now += 3 * 3600_000;
    const check = (decorate: (row: InboxListRow) => InboxListRow) =>
      refused(() => gridNudgeCheck(store, { live: () => undefined, decorate, stepsOn: () => false, now: clock.now }, asked.id, { idempotency_key: "grid-nudge-launch", nudge: { quiet_from: asked.created_at } }));
    expect(check((row) => row)).toBe("not refused");
    // A launched session blocked on a prompt: the list places it in Stopped, where the window offers no Nudge.
    expect(check((row) => ({ ...row, section: "stopped" }))).toBe("question_open");
    // A launched session at work, or starting: the window offers no Nudge either.
    expect(check((row) => ({ ...row, run: "working" }))).toBe("thread_moved_on");
    expect(check((row) => ({ ...row, run: "starting" }))).toBe("thread_moved_on");
  });

  test("a check run seen after the stretch began still refuses the nudge when the PR's last read failed (the real reader)", async () => {
    const { store, clock, project } = setup();
    const asked = store.sendMessage({ project_id: project.id, author: TIDE, thread: "Haptics on save", body: "Opened #22." }).message;
    const parsed = parseInboxThreadPullRefs(["ada/tide#22"], "add");
    if ("error" in parsed) throw new Error(parsed.error);
    store.changeThreadPulls({ thread_id: asked.thread_id, add: parsed.refs, by: { kind: "agent", session: TIDE.session, host: TIDE.host, name: TIDE.name } });
    let fixture: ThreadPullFixture = { "ada/tide#22": { state: "open", checks: "running" } };
    const states = createThreadPullStates({ store, now: () => clock.now, fixture: () => fixture });
    const read = () => states.refresh(store.threadPulls(asked.thread_id), { refresh: true, retry: true });
    const check = () => refusalOf(store, states, asked.id, { idempotency_key: "grid-nudge-held", nudge: { quiet_from: asked.created_at } });
    clock.now += 60 * 60_000;
    await read();
    expect(check()).toBe("not refused");
    // Four minutes on, the run failed: the work moved after its stretch began.
    clock.now += 4 * 60_000;
    fixture = { "ada/tide#22": { state: "open", checks: "failing" } };
    await read();
    expect(check()).toBe("thread_moved_on");
    // The next read fails (no answer): the change it saw is still a change, so the nudge is still refused.
    clock.now += 60_000;
    fixture = {};
    await read();
    expect(states.live("github.com/ada/tide#22")?.checks).toBeNull();
    expect(check()).toBe("thread_moved_on");
  });

  test("by Grid's rule: a check run seen on a PR that later merged, or on a PR another thread is the work of, does not refuse a nudge on the still-open line", async () => {
    const { store, clock, project } = setup();
    const by = { kind: "agent", session: TIDE.session, host: TIDE.host, name: TIDE.name } as const;
    const put = (thread: string, ...values: string[]) => {
      const parsed = parseInboxThreadPullRefs(values, "add");
      if ("error" in parsed) throw new Error(parsed.error);
      store.changeThreadPulls({ thread_id: thread, add: parsed.refs, by });
    };
    // #24 was put on another thread first: it is that thread's work, and moves only that line.
    const other = store.sendMessage({ project_id: project.id, author: TIDE, thread: "Export retries", body: "Opened #24." }).message;
    put(other.thread_id, "ada/tide#24");
    clock.now += 60_000;
    const asked = store.sendMessage({ project_id: project.id, author: TIDE, thread: "Haptics on save", body: "Opened #22 and #23." }).message;
    put(asked.thread_id, "ada/tide#22", "ada/tide#23", "ada/tide#24");
    const pr = (state: "open" | "merged", checks: "running" | "failing") => ({ state, checks });
    let fixture: ThreadPullFixture = { "ada/tide#22": pr("open", "running"), "ada/tide#23": pr("open", "running"), "ada/tide#24": pr("open", "running") };
    const states = createThreadPullStates({ store, now: () => clock.now, fixture: () => fixture });
    const read = async () => {
      await states.refresh(store.threadPulls(asked.thread_id), { refresh: true, retry: true });
      await states.refresh(store.threadPulls(other.thread_id), { refresh: true, retry: true });
    };
    const check = () => refusalOf(store, states, asked.id, { idempotency_key: "grid-nudge-held", nudge: { quiet_from: asked.created_at } });
    clock.now += 60 * 60_000;
    await read();
    expect(check()).toBe("not refused");
    // #24's run failed: seen, but it is the other thread's work.
    clock.now += 4 * 60_000;
    fixture = { ...fixture, "ada/tide#24": pr("open", "failing") };
    await read();
    expect(states.live("github.com/ada/tide#24")?.checks_at).toBeDefined();
    expect(check()).toBe("not refused");
    // #22's run failed: this line moved.
    clock.now += 4 * 60_000;
    fixture = { ...fixture, "ada/tide#22": pr("open", "failing") };
    await read();
    expect(check()).toBe("thread_moved_on");
    // #22 merged since (#23 still open, so the line is still open work): Grid no longer counts #22's run, nor does the refusal.
    clock.now += 60_000;
    fixture = { ...fixture, "ada/tide#22": pr("merged", "failing") };
    await read();
    expect(store.threadPulls(asked.thread_id).find((p) => p.pull === "github.com/ada/tide#22")?.state).toBe("merged");
    expect(states.live("github.com/ada/tide#22")?.checks_at).toBeDefined();
    expect(check()).toBe("not refused");
  });

  test("the outbox holds one nudge per thread: a second press under another key (another window, a later turn) answers the held one", () => {
    const a = gridNudgeKey({ thread: "msg_tide", quietFrom: 1_000, turn: 1, taken: 0 });
    const b = gridNudgeKey({ thread: "msg_tide", quietFrom: 1_000, turn: 2, taken: 0 });
    const other = gridNudgeKey({ thread: "msg_ship", quietFrom: 1_000, turn: 1, taken: 0 });
    const pending = [{ key: a }, { key: "reply-xyz" }];
    expect(gridNudgeHeld(pending, b)).toEqual({ thread: "msg_tide", held: { key: a } });
    // The same key is the outbox's own replay; another thread's nudge, or a typed reply, is not held back.
    expect(gridNudgeHeld(pending, a)).toEqual({ thread: "msg_tide", held: null });
    expect(gridNudgeHeld(pending, other)).toEqual({ thread: "msg_ship", held: null });
    expect(gridNudgeHeld(pending, "reply-abc")).toBeNull();
  });

  test("a list read works a row out only when it can go stale or was before, and reads its thread again only when it changed", () => {
    const { store, project } = setup();
    const asked = store.sendMessage({ project_id: project.id, author: TIDE, thread: "Haptics on save", body: "Opened #22." }).message;
    let reads = 0;
    const counted = { threadMessageIds: (id: string) => (reads++, store.threadMessageIds(id)), message: (id: string) => store.message(id), messageCursor: (id: string) => store.messageCursor(id), threadVersion: (id: string) => store.threadVersion(id), threadNudge: (id: string): InboxGridNudgeRow | undefined => gridNudgeOfThread(counted, id) };
    const read = gridNudgeReader(counted);
    const waiting = { thread_id: asked.thread_id, section: "stopped", waiting_since: asked.created_at, questions: { open: 1 } } as InboxListRow;
    expect(read(waiting)).toBeUndefined();
    expect(reads).toBe(0);
    const open = { thread_id: asked.thread_id, section: "quiet", waiting_since: null, questions: { open: 0 } } as InboxListRow;
    read(open);
    read(open);
    expect(reads).toBe(1);
    store.sendMessage({ project_id: project.id, author: TIDE, body: "More.", reply_to: asked.id });
    expect(read(open)!.seq).toBe(store.messageCursor(store.threadMessageIds(asked.thread_id).at(-1)!)!);
    expect(reads).toBe(2);
  });
});
