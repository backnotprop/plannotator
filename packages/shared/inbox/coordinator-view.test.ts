/**
 * What the `coordinator` switch's commands show (coordinator-view.ts): the held thread's state and the person's view
 * with its `would_wonder` rules. What regresses if one fails: a merged PR read as shipped (no release fact exists), a
 * rule that fires when it should not (a person told, a question still fresh, an answer acted on) or stays quiet when it
 * should fire, or a thread the person opened read as never opened.
 */
import { describe, expect, test } from "bun:test";
import type { InboxAgent, InboxListRow, InboxThread } from "@plannotator/core/inbox-types";
import type { InboxCoordinatorThread } from "./coordinator-types";
import { chatPersonOf, personOf, showOf, threadOf as threadOut, type CoordinatorChatIn, type CoordinatorThreadIn } from "./coordinator-view";

const NOW = Date.parse("2026-12-03T12:00:00Z");
const H = 3_600_000;
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * H).toISOString();
const AGENT = { kind: "agent", host: "codex", session: "ses_worker", name: "Codex" } as const;
const COORD = { kind: "agent", host: "claude-code", session: "ses_coord", name: "Claude Code" } as const;
const PERSON = { kind: "person" } as const;

type Msg = { id: string; seq: number; author: object; body: string; created_at: string; questions?: object[]; person_seen_seq?: number };
const message = (id: string, seq: number, author: object, body: string, hoursAgo: number, extra: Partial<Msg> = {}): Msg => ({ id, seq, author, body, created_at: at(hoursAgo), ...extra });
const question = (messageId: string, key: string, extra: Record<string, unknown> = {}) => ({
  message_id: messageId,
  key,
  kind: "single",
  prompt: "Round half up or half even?",
  state: "open",
  answer: null,
  revision: 0,
  sent_revision: 0,
  picked_at: null,
  sent_reply_id: null,
  superseded_by: null,
  ...extra,
});
const threadOf = (id: string, messages: Msg[]): InboxThread => ({ thread_id: id, project: { name: "ledger" }, subject: null, thread_name: "Ledger rounding bug", messages: messages.map((m) => ({ thread_id: id, ...m })) }) as unknown as InboxThread;
const rowOf = (id: string, extra: Partial<InboxListRow> = {}): InboxListRow =>
  ({
    thread_id: id,
    project: { id: "prj_l", name: "ledger" },
    thread_name: "Ledger rounding bug",
    subject: null,
    created_at: at(40),
    last_at: at(1),
    last_agent_at: at(1),
    section: "quiet",
    waiting_since: null,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null, actions: 0 },
    sent: null,
    session_ended: false,
    unseen: 0,
    ...extra,
  }) as unknown as InboxListRow;
const entry = (how: "started" | "adopted" = "started", extra: Partial<InboxCoordinatorThread> = {}): InboxCoordinatorThread => ({ thread_id: "msg_led", how, from_message_id: null, added_at: at(48), ...extra });
const liveAgent = { id: "agt_1", session: "ses_worker", host: "codex", state: "idle", live: true, waiting: 0, started_at: at(40), last_seen_at: at(1), project: null } as unknown as InboxAgent;

function held(messages: Msg[], extra: Partial<CoordinatorThreadIn> = {}, row: Partial<InboxListRow> = {}): CoordinatorThreadIn {
  return { entry: entry(), thread: threadOf("msg_led", messages), row: rowOf("msg_led", row), owner: { host: "codex", session: "ses_worker" }, agent: liveAgent, agentHere: true, steps: null, ...extra };
}
const chat = (messages: Msg[] = [], more: Partial<CoordinatorChatIn> = {}): CoordinatorChatIn => ({ thread: threadOf("msg_chat", messages), session: "ses_coord", summary: null, activity: [], ...more });
const merged = (hoursAgo: number) => ({ count: 1, headline: { key: "github.com/acme/ledger#212", state: "merged" as const }, items: [{ key: "github.com/acme/ledger#212", state: "merged" as const, added_at: at(20), read_at: at(hoursAgo), checks: "passing" as const, review: null }] });

describe("merged, never shipped: no release fact is kept", () => {
  test("a merged PR reads merged in list and show, its release null", () => {
    const t = held([message("msg_led", 1, AGENT, "Working on it.", 30)], {}, { pulls: merged(3) });
    expect(threadOut(t, NOW).state).toBe("merged");
    const shown = showOf(t, NOW);
    expect(shown.state).toBe("merged");
    expect(shown.prs).toEqual([{ ref: "#212", state: "merged", checks: "passing", checks_at: null, review: null, merged_at: at(3), release: null }]);
  });
});

describe("would_wonder", () => {
  test("merged and nothing of it ever told: fires; told in the chat or seen in the thread: quiet", () => {
    const thread = [message("msg_led", 1, AGENT, "Working on it.", 30)];
    const t = held(thread, {}, { pulls: merged(3) });
    expect(personOf(t, chat(), NOW)).toMatchObject({ would_wonder: ["Merged #212 3 h ago. They were never told."], last_told: null });
    // Told in the chat since (by its id), or the person saw the agent's word in the thread after the merge.
    const told = chat([message("msg_c2", 2, COORD, "msg_led is merged; tests were green.", 1)]);
    expect(personOf(t, told, NOW).would_wonder).toEqual([]);
    const seen = held([message("msg_led", 1, AGENT, "Working on it.", 30, { person_seen_seq: 2 }), message("msg_m", 2, AGENT, "Merged.", 2)], {}, { pulls: merged(3) });
    expect(personOf(seen, chat(), NOW)).toMatchObject({ would_wonder: [], last_told: { where: "thread", words: "Merged." }, never_opened: false, seen_up_to: at(2) });
    // Another session's words in the chat are not the coordinator telling them.
    const other = chat([message("msg_c3", 3, { ...COORD, session: "ses_other" }, "msg_led merged", 1)]);
    expect(personOf(t, other, NOW).would_wonder).toHaveLength(1);
  });

  test("the merge line never says what the record cannot tell", () => {
    const t = (more: Partial<CoordinatorThreadIn> = {}, thread = [message("msg_led", 1, AGENT, "Working on it.", 30)]) => held(thread, more, { pulls: merged(3) });
    // The agent said "merged" (seen) minutes before the Inbox noticed the merge: they were told.
    const early = t({}, [message("msg_led", 1, AGENT, "Working on it.", 30, { person_seen_seq: 2 }), message("msg_m", 2, AGENT, "Merged #212.", 3.1)]);
    expect(personOf(early, chat(), NOW).would_wonder).toEqual([]);
    // Told before the Inbox saw it merged: the merge may have come first, so it cannot say "never told".
    expect(personOf(t(), chat([message("msg_c1", 1, COORD, "Codex has the Ledger rounding bug.", 10)]), NOW).would_wonder).toEqual([]);
    // The coordinator's status line, and its summary naming the thread, are telling them.
    const lined = personOf(t({ entry: entry("started", { status_line: { text: "merged #212, not released yet", at: at(2) } }) }), chat(), NOW);
    expect(lined).toMatchObject({ would_wonder: [], last_told: { where: "status_line", at: at(2), words: "merged #212, not released yet" } });
    const summed = personOf(t(), chat([], { summary: { text: "Stuck: Retry policy\nMerged: Ledger rounding bug, #212", at: at(1) }, activity: [{ kind: "summary", thread_id: null, text: "Summary: 2 lines", at: at(1) }] }), NOW);
    expect(summed).toMatchObject({ would_wonder: [], last_told: { where: "summary", at: at(1), words: "Merged: Ledger rounding bug, #212" } });
    // A summary line that names it only by its PR's label told them too; another number does not.
    const byLabel = (text: string) => personOf(t(), chat([], { summary: { text, at: at(1) }, activity: [{ kind: "summary", thread_id: null, text: "Summary: 2 lines", at: at(1) }] }), NOW);
    expect(byLabel("Stuck: Retry policy\nMerged: #212, rounding fixed")).toMatchObject({ would_wonder: [], last_told: { where: "summary", words: "Merged: #212, rounding fixed" } });
    expect(byLabel("Stuck: Retry policy\nMerged: #2120").would_wonder).toHaveLength(1);
    // A status line since cleared still told them (its activity line keeps it).
    expect(personOf(t(), chat([], { activity: [{ kind: "status", thread_id: "msg_led", text: "merged", at: at(2) }] }), NOW).would_wonder).toEqual([]);
    // A summary that does not name it tells nothing; but an earlier summary's words are not kept, nor a full activity.
    const other = { text: "Stuck: Retry policy", at: at(1) };
    expect(personOf(t(), chat([], { summary: other, activity: [{ kind: "summary", thread_id: null, text: "Summary: 1 lines", at: at(1) }] }), NOW).would_wonder).toHaveLength(1);
    expect(personOf(t(), chat([], { summary: other, activity: [{ kind: "summary", thread_id: null, text: "Summary: 3 lines", at: at(6) }] }), NOW).would_wonder).toEqual([]);
    const full = Array.from({ length: 100 }, () => ({ kind: "note" as const, thread_id: null, text: "x", at: at(5) }));
    expect(personOf(t(), chat([], { activity: full }), NOW).would_wonder).toEqual([]);
  });

  test("a question waiting over a day with work done since: fires and names what moved; fresh or with nothing since: quiet", () => {
    const steps = (hoursAgo: number) => ({ id: "stp", project_id: "prj_l", thread_id: "msg_led", agent: AGENT, updated_at: at(hoursAgo), steps: [{ step: "Read", status: "done", note: null, at: at(40) }, { step: "Fix", status: "done", note: null, at: at(hoursAgo) }, { step: "Test", status: "done", note: null, at: at(hoursAgo) }] });
    const asked = (hoursAgo: number) => [message("msg_led", 1, AGENT, "Start.", 45, { person_seen_seq: 2 }), message("msg_q", 2, AGENT, "One question.", hoursAgo, { questions: [question("msg_q", "q-1")] })];
    const old = held(asked(30), { steps: steps(5) } as Partial<CoordinatorThreadIn>);
    expect(personOf(old, chat(), NOW).would_wonder).toEqual(["Asked 1 d ago. The work moved on: 2 steps done. Does the question still matter?"]);
    expect(personOf(old, chat(), NOW).questions).toMatchObject([{ id: "msg_q/q-1", prompt: "Round half up or half even?", state: "open", asked: at(30), age: "1 d" }]);
    expect(personOf(held(asked(5), { steps: steps(2) } as Partial<CoordinatorThreadIn>), chat(), NOW).would_wonder).toEqual([]);
    expect(personOf(held(asked(30)), chat(), NOW).would_wonder).toEqual([]);
    // The coordinator passed it up: the question is already put to them.
    const passed = held(asked(30), { steps: steps(5), entry: entry("started", { passed_up: [{ id: "msg_q/q-1", kind: "question", prompt: "Round half up or half even?", at: at(4) }] }) } as Partial<CoordinatorThreadIn>);
    expect(personOf(passed, chat(), NOW)).toMatchObject({ would_wonder: [], questions: [{ id: "msg_q/q-1" }] });
  });

  test("an answer with nothing after it for 2 hours: fires; acted on, or answered an hour ago: quiet", () => {
    const answered = (hoursAgo: number, after: Msg[] = []) => [
      message("msg_led", 1, AGENT, "Start.", 45, { person_seen_seq: 3 }),
      message("msg_q", 2, AGENT, "Which?", 20, { questions: [question("msg_q", "q-1", { state: "sent", answer: { selected: ["Half even"] }, revision: 1, sent_revision: 1, sent_reply_id: "msg_r" })] }),
      message("msg_r", 3, PERSON, "Half even", hoursAgo),
      ...after,
    ];
    const quiet = personOf(held(answered(3)), chat(), NOW);
    expect(quiet.would_wonder).toEqual(['They answered "Half even" 3 h ago. Nothing since.']);
    expect(quiet.past_questions[0]).toMatchObject({ state: "sent", answered: at(3), answer: "Half even", acted_on: false });
    const acted = personOf(held(answered(3, [message("msg_a", 4, AGENT, "Using half even.", 2)])), chat(), NOW);
    expect([acted.would_wonder, acted.past_questions[0]?.acted_on]).toEqual([[], true]);
    expect(personOf(held(answered(1)), chat(), NOW).would_wonder).toEqual([]);
  });

  test("a question replaced while their pick on it was not sent: fires; a sent pick: quiet", () => {
    const replaced = (sent: number) => [message("msg_led", 1, AGENT, "Start.", 45, { person_seen_seq: 2 }), message("msg_q", 2, AGENT, "Which?", 20, { questions: [question("msg_q", "q-1", { state: "superseded", answer: { selected: ["Half up"] }, revision: 1, sent_revision: sent })] })];
    expect(personOf(held(replaced(0)), chat(), NOW).would_wonder).toEqual(['Their pick on "Round half up or half even?" was never sent.']);
    expect(personOf(held(replaced(1)), chat(), NOW).would_wonder).toEqual([]);
  });

  test("a started thread that needs them and that they never opened: fires; adopted, or opened: quiet", () => {
    const waiting = (seen?: number) => [message("msg_led", 1, AGENT, "Start.", 5, seen ? { person_seen_seq: seen } : {}), message("msg_q", 2, AGENT, "Which?", 4, { questions: [question("msg_q", "q-1")] })];
    const row = { questions: { open: 1, picked: 0, stopped: false, holds_up: [], prompt: "Which?", actions: 0 }, section: "waiting" } as Partial<InboxListRow>;
    expect(personOf(held(waiting(), {}, row), chat(), NOW).would_wonder).toEqual(["They have never opened this thread."]);
    expect(personOf(held(waiting(), { entry: entry("adopted") }, row), chat(), NOW).would_wonder).toEqual([]);
    expect(personOf(held(waiting(2), {}, row), chat(), NOW)).toMatchObject({ would_wonder: [], never_opened: false });
  });
});

test("the chat: last here is the later of the newest message they had seen and their own last message", () => {
  // They looked through the coordinator's first answer (seq 2), not its second.
  const c = chat([message("msg_chat", 1, PERSON, "Where are we?", 20, { person_seen_seq: 2 }), message("msg_c1", 2, COORD, "Here.", 19), message("msg_c2", 3, COORD, "More.", 2)]);
  expect(chatPersonOf(c)).toEqual({ last_here: at(19), last_wrote: at(20) });
  // Never looked past their own message: their message is the last time known.
  expect(chatPersonOf(chat([message("msg_chat", 1, PERSON, "Where are we?", 20), message("msg_c1", 2, COORD, "Here.", 19)]))).toEqual({ last_here: at(20), last_wrote: at(20) });
});

test("list and show distinguish a merged phase from a finished thread", () => {
  const states = (done: number, more: Partial<InboxListRow> = {}) => {
    const t = held([], {}, { pulls: merged(1), steps_progress: { done, total: 8, doing: null, at: at(0) }, ...more });
    return [threadOut(t, NOW).state, showOf(t, NOW).state];
  };
  expect(states(4, { questions: { ...rowOf("msg_led").questions, open: 3, actions: 3 }, steps_waiting: true })).toEqual(["needs_person", "needs_person"]);
  expect(states(6)).toEqual(["working", "working"]);
  expect(states(4, { plan_waiting: true })).toEqual(["needs_person", "needs_person"]);
  // A step left waiting asks the person nothing: `list` and `show` read it as work.
  expect(states(4, { steps_waiting: true })).toEqual(["working", "working"]);
  expect(states(8)).toEqual(["merged", "merged"]);
});
