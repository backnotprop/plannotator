/**
 * The thread pane's model (thread-pane.ts): what each of its three tabs holds for one thread, built from the
 * thread's messages, the foot's open lists and its checklists. Fixtures are wire messages as the window holds them;
 * the open lists come from core's `threadOpenQuestions` / `threadOpenActions`, as the thread's foot makes them.
 */
import { describe, expect, test } from "bun:test";
import { parseInboxQuestionBlocks } from "@plannotator/core/inbox-questions";
import { threadOpenActions, threadOpenQuestions } from "@plannotator/core/inbox-open-questions";
import { parseInboxActionBlocks } from "@plannotator/core/inbox-actions";
import type { InboxAuthor, InboxMessageWire, InboxQuestion, InboxStep, InboxStepsWire } from "@plannotator/core/inbox-types";
import type { QuestionAnswer } from "@plannotator/core/question-block";
import { parseThreadPaneDefaultTab, threadPaneModel, type ThreadPaneInput } from "./thread-pane";

type Agent = Extract<InboxAuthor, { kind: "agent" }>;
const CLAUDE: Agent = { kind: "agent", host: "claude-code", session: "ses_a", name: null };
const CODEX: Agent = { kind: "agent", host: "codex", session: "ses_b", name: null };
const PERSON: InboxAuthor = { kind: "person" };
const ROOT = "msg_root";

const block = (prompt: string, extra: string[] = [], choices = ["Yes", "No"]) => [":::question", prompt, ...extra, "", ...choices.map((c) => `- [ ] ${c}`), ":::"].join("\n");
const textBlock = (prompt: string) => [":::question-text", prompt, ":::"].join("\n");
const actionBlock = (what: string) => [":::action", what, "Why it matters, in a line.", ":::"].join("\n");

const at = (hhmm: string) => `2026-12-03T${hhmm}:00.000Z`;

function questionsOf(messageId: string, body: string): InboxQuestion[] {
  return parseInboxQuestionBlocks(body).map((q) => ({
    key: q.key,
    position: q.position,
    kind: q.kind,
    prompt: q.prompt,
    context: q.parsed.context,
    choices: q.parsed.choices,
    recommendation: null,
    suggested_text: null,
    stopped: q.stopped,
    holds_up: q.holds_up,
    asked_by_agent_id: null,
    orphaned: false,
    state: "open",
    answer: null,
    revision: 0,
    sent_revision: 0,
    picked_by: null,
    picked_at: null,
    sent_reply_id: null,
    message_id: messageId,
    superseded_by: null,
  }));
}

/** A message's `:::action` blocks as the window keeps them (moved into `actions`). */
function actionsOf(messageId: string, body: string): InboxQuestion[] {
  const [template] = questionsOf(messageId, block("x"));
  return parseInboxActionBlocks(body).map((p, index) => ({ ...template!, key: p.key, position: index, kind: "action", prompt: p.prompt, choices: [], context: p.why, stopped: p.stopped, holds_up: p.holds_up, action: p.action, action_result: null }));
}

/** Questions are patched by their index among the questions, action items by theirs among the action items. */
function message(id: string, author: InboxAuthor, time: string, body = "", patch: (q: InboxQuestion, index: number) => Partial<InboxQuestion> = () => ({}), extra: Partial<InboxMessageWire> = {}): InboxMessageWire {
  const questions = questionsOf(id, body).map((q, index) => ({ ...q, ...patch(q, index) }));
  const actions = actionsOf(id, body).map((a, index) => ({ ...a, ...patch(a, index) }));
  return {
    id,
    project_id: "prj_1",
    thread_id: ROOT,
    reply_to: id === ROOT ? null : ROOT,
    author,
    subject: id === ROOT ? "Offline sync" : null,
    body,
    created_at: at(time),
    resolved_at: null,
    idempotency_key: null,
    wakes: true,
    seq: 1,
    ...(questions.length > 0 ? { questions } : {}),
    ...(actions.length > 0 ? { actions } : {}),
    ...extra,
  };
}

const answer = (q: InboxQuestion, fields: Partial<QuestionAnswer>): QuestionAnswer => ({ v: 1, key: q.key, kind: q.kind === "action" ? "single" : q.kind, prompt: q.prompt, selected: [], ...fields });
/** Sent with the reply `reply`: what the store serves once a Send carried the answer. */
const sent = (q: InboxQuestion, fields: Partial<QuestionAnswer>, reply: string, picked = "09:00"): Partial<InboxQuestion> => ({ state: "sent", answer: answer(q, fields), revision: 1, sent_revision: 1, sent_reply_id: reply, picked_at: at(picked) });

function input(messages: InboxMessageWire[], checklist: Partial<ThreadPaneInput["checklist"]> = {}): ThreadPaneInput {
  return {
    messages,
    open: { questions: threadOpenQuestions(messages).questions, actions: threadOpenActions(messages) },
    checklist: { shown: true, lists: [], ...checklist },
  };
}

const step = (text: string, status: InboxStep["status"], time: string, note: string | null = null): InboxStep => ({ step: text, status, note, at: at(time) });
const list = (id: string, agent: Agent, steps: InboxStep[], presence: InboxStepsWire["presence"] = "working"): InboxStepsWire => ({ id, project_id: "prj_1", thread_id: ROOT, agent, steps, updated_at: at("12:00"), presence });

describe("an empty thread", () => {
  test("has nothing in any tab and does not offer the pane", () => {
    const model = threadPaneModel(input([message(ROOT, PERSON, "08:00", "Can you look at offline sync?")]));
    expect(model.working).toEqual({ offered: true, lists: [], count: 0 });
    expect(model.waiting).toEqual({ count: 0, items: [] });
    expect(model.decided).toEqual({ count: 0, items: [] });
    expect(model.offered).toBe(false);
    expect(model.tabs).toEqual(["working", "waiting", "decided"]);
  });
});

describe("Working on", () => {
  const claude = list("stp_1", CLAUDE, [
    step("Queue writes offline", "done", "09:10"),
    step("Retry with backoff", "done", "09:40"),
    step("Conflict handling", "doing", "11:20"),
    step("Encrypt the queue", "waiting", "10:15"),
    step("Old toast", "dropped", "10:00", "sync errors go in the banner"),
    step("Ship behind a flag", "todo", "08:30"),
  ]);
  const codex = list("stp_2", CODEX, [step("Conflict fixtures", "waiting", "10:02"), step("Soak test", "todo", "10:02")], "idle");

  test("keeps each session's checklist, in the order given, with its owner, counts and step times", () => {
    const model = threadPaneModel(input([message(ROOT, PERSON, "08:00")], { lists: [claude, codex] }));
    expect(model.working.lists.map((l) => [l.id, l.agent.host, l.presence])).toEqual([
      ["stp_1", "claude-code", "working"],
      ["stp_2", "codex", "idle"],
    ]);
    const [first] = model.working.lists;
    // Dropped steps are not counted in done of total.
    expect([first!.done, first!.total, first!.remaining]).toEqual([2, 5, 3]);
    expect(first!.lastDoneAt).toBe(at("09:40"));
    expect(first!.steps.find((s) => s.status === "doing")).toEqual({ step: "Conflict handling", status: "doing", note: null, since: at("11:20") });
    expect(first!.steps.find((s) => s.status === "dropped")?.note).toBe("sync errors go in the banner");
    expect(model.working.count).toBe(5);
    expect(model.offered).toBe(true);
  });

  test("a cleared list is left out; no list yet is the empty state, offered but not enough to offer the pane", () => {
    const model = threadPaneModel(input([message(ROOT, PERSON, "08:00")], { lists: [list("stp_9", CODEX, [])] }));
    expect(model.working).toEqual({ offered: true, lists: [], count: 0 });
    expect(model.offered).toBe(false);
  });

  test("with checklists hidden in the window the tab is not offered, whatever the agents sent", () => {
    const model = threadPaneModel(input([message(ROOT, PERSON, "08:00")], { shown: false, lists: [claude] }));
    expect(model.working).toEqual({ offered: false, lists: [], count: 0 });
    expect(model.tabs).toEqual(["waiting", "decided"]);
    expect(model.offered).toBe(false);
  });

  test("a list with no step done has no last done time", () => {
    const model = threadPaneModel(input([message(ROOT, PERSON, "08:00")], { lists: [codex] }));
    expect(model.working.lists[0]!.lastDoneAt).toBeNull();
  });
});

describe("Waiting on you", () => {
  const thread = () => [
    message(ROOT, PERSON, "08:00", "Offline sync, please."),
    message("m_late", CLAUDE, "15:40", block("Show the banner on the web app too?")),
    message("m_early", CODEX, "10:02", block("Where should the fixtures live?", ["Stopped: the conflict tests"])),
    message("m_mid", CLAUDE, "11:20", `${block("Last write wins?", ["Holds up: conflict handling; the release"])}\n\n${block("Batches of 25 or 50?")}`, (q, i) =>
      i === 1 ? { state: "picked", answer: answer(q, { selected: ["Yes"] }), revision: 1 } : {},
    ),
    message("m_acts", CLAUDE, "12:00", `${actionBlock("Approve the 2FA prompt")}\n\n${actionBlock("Rotate the key")}`),
    message("m_old", CLAUDE, "09:00", block("Toast or banner?"), () => ({ state: "superseded", superseded_by: { message_id: "m_late", key: null } })),
  ];

  test("lists the foot's open questions and action items, oldest first, with who asked and its lines", () => {
    const messages = thread();
    const model = threadPaneModel(input(messages));
    expect(model.waiting.items.map((i) => [i.kind, i.prompt])).toEqual([
      ["question", "Where should the fixtures live?"],
      ["question", "Last write wins?"],
      ["question", "Batches of 25 or 50?"],
      ["action", "Approve the 2FA prompt"],
      ["action", "Rotate the key"],
      ["question", "Show the banner on the web app too?"],
    ]);
    const [fixtures, lastWrite, batches] = model.waiting.items;
    expect(fixtures!.stopped).toBe("the conflict tests");
    expect(fixtures!.askedBy?.host).toBe("codex");
    expect(fixtures!.askedAt).toBe(at("10:02"));
    expect(lastWrite!.holdsUp).toEqual(["conflict handling", "the release"]);
    expect(batches!.draft).toBe(true);
    expect(lastWrite!.draft).toBe(false);
    expect(model.waiting.items[3]!.target).toEqual({ kind: "action", messageId: "m_acts", key: model.waiting.items[3]!.target.key });
    expect(lastWrite!.target).toEqual({ kind: "question", messageId: "m_mid", key: lastWrite!.target.key });
    // The same count the foot's button shows: its questions and action items.
    const open = input(messages).open;
    expect(model.waiting.count).toBe(open.questions.length + open.actions.length);
    expect(model.offered).toBe(true);
  });

  test("an action item marked Done, Can't do it or Skip, or one the agent saw done, waits no longer and is not a decision", () => {
    const outcomes = ["done", "cant", "skip"] as const;
    const body = [...outcomes, "agent"].map((o) => actionBlock(`Do ${o}`)).join("\n\n");
    const thread = (patch?: (q: InboxQuestion, i: number) => Partial<InboxQuestion>) => [message(ROOT, PERSON, "08:00"), message("m_acts", CLAUDE, "12:00", body, patch), message("m_r", PERSON, "12:10", "Done.")];
    // Unmarked, all four wait.
    expect(threadPaneModel(input(thread())).waiting.items.map((i) => i.kind)).toEqual(["action", "action", "action", "action"]);
    const model = threadPaneModel(
      input(
        thread((_q, i) => {
          if (i === 3) return { state: "closed", action_result: { outcome: "done", note: null, at: at("12:30"), by: "agent" } };
          return { state: "sent", revision: 1, sent_revision: 1, sent_reply_id: "m_r", action_result: { outcome: outcomes[i]!, note: i === 1 ? "No access" : null, at: at("12:10"), by: "person" } };
        }),
      ),
    );
    expect(model.waiting.count).toBe(0);
    expect(model.decided.count).toBe(0);
    expect(model.offered).toBe(false);
  });
});

describe("Decided", () => {
  test("every kind of answer the person sent, newest first, with the reply's time and who asked", () => {
    const messages = [
      message(ROOT, PERSON, "08:00"),
      message("m_1", CLAUDE, "09:00", `${block("Retry policy?", [], ["Exponential", "Linear"])}\n\n${textBlock("Warn past how many writes?")}`, (q, i) =>
        i === 0 ? sent(q, { selected: ["Exponential"], note: "5 tries" }, "r_1", "09:05") : sent(q, { text: "500" }, "r_1"),
      ),
      message("r_1", PERSON, "09:30", "Answers."),
      message("m_2", CODEX, "10:00", [":::question-multi", "Which platforms?", "", "- [ ] iOS", "- [ ] Android", "- [ ] Web", ":::"].join("\n"), (q) => sent(q, { selected: ["iOS", "Android"] }, "r_2")),
      message("m_3", CLAUDE, "10:30", `${block("Store?", [], ["IndexedDB", "SQLite"])}\n\n${block("Name the flag?")}\n\n${block("Keep v1 for one release?")}`, (q, i) =>
        i === 0 ? sent(q, { other: "OPFS" }, "r_2") : i === 1 ? sent(q, { skipped: true, note: "ask Bob Tully" }, "r_2") : sent(q, { note: "Your call" }, "r_2"),
      ),
      message("r_2", PERSON, "11:00", "More answers."),
    ];
    const model = threadPaneModel(input(messages));
    expect(model.decided.items.map((d) => [d.prompt, d.answeredAt])).toEqual([
      // One reply carried these four: the reverse of the thread's order.
      ["Keep v1 for one release?", at("11:00")],
      ["Name the flag?", at("11:00")],
      ["Store?", at("11:00")],
      ["Which platforms?", at("11:00")],
      ["Warn past how many writes?", at("09:30")],
      ["Retry policy?", at("09:30")],
    ]);
    const by = Object.fromEntries(model.decided.items.map((d) => [d.prompt, d]));
    expect(by["Retry policy?"]!.answer).toEqual({ kind: "answer", selected: ["Exponential"], other: null, text: null, note: "5 tries" });
    expect(by["Warn past how many writes?"]!.answer).toEqual({ kind: "answer", selected: [], other: null, text: "500", note: null });
    expect(by["Warn past how many writes?"]!.questionKind).toBe("text");
    expect(by["Which platforms?"]!.answer).toEqual({ kind: "answer", selected: ["iOS", "Android"], other: null, text: null, note: null });
    expect(by["Which platforms?"]!.questionKind).toBe("multi");
    expect(by["Which platforms?"]!.askedBy?.host).toBe("codex");
    expect(by["Store?"]!.answer).toEqual({ kind: "answer", selected: [], other: "OPFS", text: null, note: null });
    expect(by["Name the flag?"]!.answer).toEqual({ kind: "skipped", note: "ask Bob Tully" });
    expect(by["Keep v1 for one release?"]!.answer).toEqual({ kind: "answer", selected: [], other: null, text: null, note: "Your call" });
    expect(by["Retry policy?"]!.target).toEqual({ kind: "question", messageId: "m_1", key: by["Retry policy?"]!.target.key });
    expect(by["Retry policy?"]!.askedAt).toBe(at("09:00"));
    expect(by["Retry policy?"]!.reply).toBeNull();
    expect(model.decided.count).toBe(6);
    expect(model.waiting.count).toBe(0);
  });

  test("a sent answer whose reply is not in the thread falls back to the pick's time", () => {
    const messages = [message(ROOT, PERSON, "08:00"), message("m_1", CLAUDE, "09:00", block("Ship it?"), (q) => sent(q, { selected: ["Yes"] }, "r_gone", "09:20"))];
    expect(threadPaneModel(input(messages)).decided.items[0]!.answeredAt).toBe(at("09:20"));
  });

  test("replaced, withdrawn, set aside, closed by the archive (a moved thread) and picked-not-sent questions are not decisions", () => {
    const messages = [
      message(ROOT, PERSON, "08:00"),
      message("m_1", CLAUDE, "09:00", [block("Replaced after its answer was sent?"), block("No longer applies?"), block("Set aside?"), block("Closed by the archive?"), block("Picked, not sent?")].join("\n\n"), (q, i) => {
        if (i === 0) return { ...sent(q, { selected: ["Yes"] }, "r_1"), state: "superseded", superseded_by: { message_id: "m_2", key: "q-new" } };
        if (i === 1) return { state: "superseded", superseded_by: { message_id: "m_2", key: null } };
        // Mark read: a skip the Inbox wrote, never sent.
        if (i === 2) return { state: "closed", answer: answer(q, { skipped: true }), revision: 1, sent_revision: 0, set_aside_at: at("09:40") };
        if (i === 3) return { state: "closed" };
        return { state: "picked", answer: answer(q, { selected: ["No"] }), revision: 1 };
      }),
      message("r_1", PERSON, "09:30", "Yes."),
    ];
    const model = threadPaneModel(input(messages));
    expect(model.decided.items).toEqual([]);
    expect(model.waiting.items.map((i) => i.prompt)).toEqual(["Picked, not sent?"]);
  });

  test("an answer sent before the thread was archived stays a decision", () => {
    const messages = [message(ROOT, PERSON, "08:00", "", () => ({}), { resolved_at: at("12:00") }), message("m_1", CLAUDE, "09:00", block("Ship it?"), (q) => ({ ...sent(q, { selected: ["Yes"] }, "r_1"), state: "closed" })), message("r_1", PERSON, "09:30", "Yes.")];
    const model = threadPaneModel({ ...input(messages), open: { questions: [], actions: [] } });
    expect(model.decided.items.map((d) => d.prompt)).toEqual(["Ship it?"]);
  });

  test("an answer the agent took from the person's reply is a decision with their sentence; Reopen sends it back to Waiting", () => {
    const marked = (q: InboxQuestion): Partial<InboxQuestion> => ({
      state: "answered_in_reply",
      answer: answer(q, { selected: ["No"] }),
      revision: 1,
      answered_in_reply: { reply_id: "r_1", quote: "Yes, a slim one at the top, not a modal.", message_id: "m_2", at: at("10:05") },
    });
    const ask = (patch: (q: InboxQuestion) => Partial<InboxQuestion>) => [
      message(ROOT, PERSON, "08:00"),
      message("m_1", CLAUDE, "09:00", block("Show a banner while offline?"), patch),
      message("r_1", PERSON, "09:02", "Yes, a slim one at the top, not a modal."),
      message("m_2", CLAUDE, "10:05", "Taking that as the answer."),
    ];
    const model = threadPaneModel(input(ask(marked)));
    expect(model.decided.items).toHaveLength(1);
    const [d] = model.decided.items;
    expect(d!.answer).toEqual({ kind: "in_reply", quote: "Yes, a slim one at the top, not a modal.", replyId: "r_1" });
    // The reply's time, not the moment the agent marked it.
    expect(d!.answeredAt).toBe(at("09:02"));
    expect(d!.reply).toEqual({ kind: "message", messageId: "r_1" });
    expect(model.waiting.count).toBe(0);

    // Reopen clears the mark: the question is as it was, its pick still a draft.
    const reopened = threadPaneModel(input(ask((q) => ({ state: "picked", answer: answer(q, { selected: ["No"] }), revision: 1, answered_in_reply: null }))));
    expect(reopened.decided.count).toBe(0);
    expect(reopened.waiting.items.map((i) => [i.prompt, i.draft])).toEqual([["Show a banner while offline?", true]]);
  });

  test("a marked question whose reply is not in the thread takes the mark's time", () => {
    const messages = [
      message(ROOT, PERSON, "08:00"),
      message("m_1", CLAUDE, "09:00", block("Banner?"), () => ({ state: "answered_in_reply", answered_in_reply: { reply_id: "r_gone", quote: "Yes.", message_id: "m_2", at: at("10:05") } })),
    ];
    expect(threadPaneModel(input(messages)).decided.items[0]!.answeredAt).toBe(at("10:05"));
  });

  test("questions of the person's own messages and kinds this build does not know are never decisions", () => {
    const messages = [
      message(ROOT, PERSON, "08:00", block("Mine?"), (q) => sent(q, { selected: ["Yes"] }, "r_1")),
      message("m_1", CLAUDE, "09:00", block("Future kind?"), (q) => ({ ...sent(q, { selected: ["Yes"] }, "r_1"), kind: "rank" as unknown as InboxQuestion["kind"] })),
      message("r_1", PERSON, "09:30", "Yes."),
    ];
    expect(threadPaneModel(input(messages)).decided.count).toBe(0);
  });
});

describe("parseThreadPaneDefaultTab", () => {
  test("accepts known tabs and falls back to last for missing, invalid or older values", () => {
    expect(parseThreadPaneDefaultTab("last")).toBe("last");
    expect(parseThreadPaneDefaultTab("working")).toBe("working");
    expect(parseThreadPaneDefaultTab("waiting")).toBe("waiting");
    expect(parseThreadPaneDefaultTab("decided")).toBe("decided");
    for (const bad of [undefined, null, "", "all", "Waiting on You", "WAITING", 1, true, {}, []]) {
      expect(parseThreadPaneDefaultTab(bad)).toBe("last");
    }
  });
});
