/**
 * The coordinator's verbs on a worker's questions and plans (inbox-coordinator-answer.ts: `pass-up`, `take-back`,
 * `answer`, `plan`), through its commands' route as the Inbox calls it, over a real Inbox store and a real coordinator
 * record in a temp data dir (no launch, no browser, no gh). What regresses if one fails: a pass-up that is lost, kept
 * twice, capped, or kept for what is not waiting on the person; a take-back of what was answered; the coordinator's
 * answer or plan press that does not close the question or start the plan exactly as the person's would, reads as
 * the person's own, is not delivered to the worker with the notice first, or reaches an agent the person stopped.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxPlanStates } from "@plannotator/core/inbox-actions";
import { isInboxNote, type InboxAuthor, type InboxQuestion } from "@plannotator/core/inbox-types";
import { inboxWakeText } from "@plannotator/shared/inbox/connection";
import { coordinatorWakeOf } from "@plannotator/shared/inbox/coordinator-words";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createCoordinatorAgentRoute, INBOX_COORDINATOR_AGENT_ROUTE } from "./inbox-coordinator-agent";
import { createCoordinatorAnswer } from "./inbox-coordinator-answer";
import { createInboxCoordinators } from "./inbox-coordinators";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const T0 = Date.parse("2026-12-14T10:00:00Z");
const WORKER: InboxAuthor = { kind: "agent", host: "codex", session: "ses_w", name: "Codex" };
const OTHER: InboxAuthor = { kind: "agent", host: "pi", session: "ses_o", name: "Pi" };

const SINGLE = ":::question\nRound half up or half even?\n\n- [ ] Half up\n- [ ] Half even\n\nRecommended: Half even\n:::";
const MULTI = ":::question-multi\nWhich platforms ship first?\n\n- [ ] macOS\n- [ ] Linux\n- [ ] Windows\n:::";
const TEXT = ":::question-text\nWhat should the release be called?\n:::";
const PLAN = [
  "Here is the plan.",
  "",
  ":::plan",
  "Move harbor's nightly backup from 01:30 to 04:00, after the ledger import ends.",
  "1. Check the import window",
  "2. Move the cron entry to 04:00",
  "3. Push the retention sweep to 05:30",
  ":::",
].join("\n");

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-coordinator-pass-up-"));
  dirs.push(dir);
  const state = { now: T0, stopped: new Set<string>() };
  const store = InboxStore.open(dir, { now: () => new Date(state.now) });
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const send = (body: string, author: InboxAuthor = WORKER, reply_to?: string) => {
    state.now += 1000;
    return store.sendMessage({ project_id: project.id, author, body, ...(reply_to ? { reply_to } : { subject: "Ledger rounding bug" }) }).message;
  };
  // The worker's thread: three questions in its root, then a plan.
  const asked = send(`Three questions.\n\n${SINGLE}\n\n${MULTI}\n\n${TEXT}`);
  const thread = asked.thread_id;
  const plan = send(PLAN, WORKER, asked.id);
  // A thread the coordinator does not hold.
  const away = send(`Elsewhere.\n\n${SINGLE}`, OTHER);
  const coordinators = createInboxCoordinators(dir);
  const c = coordinators.make({ thread_id: "msg_chat", name: "Release week" });
  coordinators.add(c.id, { thread_id: thread, how: "adopted", from_message_id: null });
  const owner = (id: string) => (id === "msg_chat" ? { host: "claude-code", session: "ses_coord" } : store.threadOwner(id));
  const answers = createCoordinatorAnswer({
    coordinators,
    thread: (id) => store.windowThread(id),
    threadOfMessage: (id) => store.message(id)?.thread_id ?? null,
    threadOwner: owner,
    reply: (id, input) => store.sendReply(id, input),
    run: (id) => (state.stopped.has(id) ? { run: { state: "stopped", stopped_by_person: true } as never } : null),
    now: () => state.now,
  });
  const route = createCoordinatorAgentRoute({
    on: () => true,
    coordinators,
    threadOwner: owner,
    thread: (id) => store.windowThread(id),
    threadOfMessage: (id) => store.message(id)?.thread_id ?? null,
    list: () => ({ rows: [], agents: [] }),
    steps: () => null,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    answers,
    now: () => state.now,
  });
  const call = async (body: Record<string, unknown>) => {
    state.now += 1000;
    const req = new Request(`http://127.0.0.1:4100${INBOX_COORDINATOR_AGENT_ROUTE}`, { method: "POST", headers: { host: "127.0.0.1:4100", "content-type": "application/json" }, body: JSON.stringify({ by: { host: "claude-code", session: "ses_coord" }, ...body }) });
    const res = await route(req, new URL(req.url), false);
    return { status: res!.status, json: (await res!.json()) as Record<string, any> };
  };
  const questions = (messageId: string): InboxQuestion[] => store.windowThread(store.message(messageId)!.thread_id)!.messages.find((m) => m.id === messageId)!.questions ?? [];
  const q = (kind: "single" | "multi" | "text", messageId = asked.id) => questions(messageId).find((x) => x.kind === kind)!;
  const qid = (kind: "single" | "multi" | "text", messageId = asked.id) => `${messageId}/${q(kind, messageId).key}`;
  const entry = () => coordinators.get(c.id)!.managed.find((m) => m.thread_id === thread)!;
  /** The person's own Send of an answer, as the window's reply route writes it. */
  const personAnswers = (kind: "single" | "multi" | "text", answer: Record<string, unknown>) => {
    const x = q(kind);
    store.sendReply(asked.id, { idempotency_key: `person-${x.key}`, words: "", questions: [{ key: x.key, revision: x.revision, answer: { v: 1, key: x.key, kind: x.kind, prompt: x.prompt, ...answer } }] });
  };
  return { state, store, project, send, asked, thread, plan, away, coordinators, c, call, questions, q, qid, entry, personAnswers, dir };
}

describe("pass-up", () => {
  test("a question and a plan are kept on the thread's entry as they are, with a line of activity; show says each still waits", async () => {
    const w = setup();
    const one = await w.call({ verb: "pass-up", item: w.qid("single"), why: "It changes every refund." });
    expect(one.status).toBe(200);
    expect(one.json.json.added).toEqual([w.qid("single")]);
    const plan = await w.call({ verb: "pass-up", item: w.plan.id });
    expect(plan.status).toBe(200);
    expect(w.entry().passed_up).toEqual([
      { id: w.qid("single"), kind: "question", why: "It changes every refund.", prompt: "Round half up or half even?", from_message_id: null, at: expect.any(String) },
      { id: w.plan.id, kind: "plan", why: null, prompt: "Move harbor's nightly backup from 01:30 to 04:00, after the ledger import ends.", from_message_id: null, at: expect.any(String) },
    ]);
    expect((w.coordinators.get(w.c.id)!.activity ?? []).filter((a) => a.kind === "passed_up").map((a) => a.text)).toEqual([`Passed up question ${w.qid("single")}: It changes every refund.`, `Passed up plan ${w.plan.id}`]);
    const show = await w.call({ verb: "show", thread: w.thread });
    expect(show.json.json.passed_up.map((p: { id: string; state: string; answered: boolean }) => [p.id, p.state, p.answered])).toEqual([
      [w.qid("single"), "waiting", false],
      [w.plan.id, "waiting", false],
    ]);
    expect(show.json.text).toContain(`passed up question ${w.qid("single")}, waiting on the person: Round half up or half even?`);
  });

  test("a message with no open plan passes up every open question in it", async () => {
    const w = setup();
    const all = await w.call({ verb: "pass-up", item: w.asked.id });
    expect(all.json.json.added).toEqual([w.qid("single"), w.qid("multi"), w.qid("text")]);
    expect(w.entry().passed_up!.map((p) => p.kind)).toEqual(["question", "question", "question"]);
  });

  test("the same item twice answers the one kept: nothing added, no second activity line", async () => {
    const w = setup();
    await w.call({ verb: "pass-up", item: w.qid("single"), why: "First." });
    const again = await w.call({ verb: "pass-up", item: w.qid("single"), why: "Second." });
    expect(again.status).toBe(200);
    expect(again.json.json).toMatchObject({ added: [], already: [w.qid("single")] });
    expect(w.entry().passed_up!.map((p) => p.why)).toEqual(["First."]);
    expect((w.coordinators.get(w.c.id)!.activity ?? []).filter((a) => a.kind === "passed_up")).toHaveLength(1);
  });

  test("no count cap: 12 questions passed up in one thread are all kept, over a fresh read of the file too", async () => {
    const w = setup();
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      const m = w.send(`Question ${i}.\n\n${SINGLE}`, { ...w.asked.author } as InboxAuthor, w.asked.id);
      const id = `${m.id}/${w.questions(m.id)[0]!.key}`;
      ids.push(id);
      expect((await w.call({ verb: "pass-up", item: id })).status).toBe(200);
    }
    expect(w.entry().passed_up!.map((p) => p.id)).toEqual(ids);
    const fresh = createInboxCoordinators(w.dir).get(w.c.id)!.managed.find((m) => m.thread_id === w.thread)!;
    expect(fresh.passed_up!.map((p) => p.id)).toEqual(ids);
  });

  test("refusals: a thread it does not hold, no such question or plan, one not waiting on the person, a plan already started", async () => {
    const w = setup();
    const away = `${w.away.id}/${w.questions(w.away.id)[0]!.key}`;
    expect((await w.call({ verb: "pass-up", item: away })).json.code).toBe("thread_not_managed");
    expect(await w.call({ verb: "pass-up", item: `${w.asked.id}/q-nope` })).toMatchObject({ status: 404, json: { code: "question_not_found" } });
    expect(await w.call({ verb: "pass-up", item: "msg_nothere" })).toMatchObject({ status: 404, json: { code: "plan_not_found" } });
    w.personAnswers("single", { selected: ["Half up"] });
    expect(await w.call({ verb: "pass-up", item: w.qid("single") })).toMatchObject({ status: 409, json: { code: "question_not_open" } });
    w.store.sendReply(w.plan.id, { idempotency_key: "person-start", words: "", questions: [], plan: { outcome: "start" } });
    expect(await w.call({ verb: "pass-up", item: w.plan.id })).toMatchObject({ status: 409, json: { code: "plan_settled" } });
    // The thread's root, which holds no plan: its questions still open are passed up.
    expect((await w.call({ verb: "pass-up", item: w.asked.id })).json.json.added).toEqual([w.qid("multi"), w.qid("text")]);
    expect(await w.call({ verb: "pass-up", item: "msg_bad/../x" })).toMatchObject({ status: 422, json: { field: "item" } });
  });
});

describe("take-back", () => {
  test("takes back what nobody answered; refuses one not passed up and one already answered", async () => {
    const w = setup();
    await w.call({ verb: "pass-up", item: w.asked.id });
    expect(await w.call({ verb: "take-back", item: w.plan.id })).toMatchObject({ status: 404, json: { code: "passed_up_not_found" } });
    const back = await w.call({ verb: "take-back", item: w.qid("multi") });
    expect(back.status).toBe(200);
    expect(w.entry().passed_up!.map((p) => p.id)).toEqual([w.qid("single"), w.qid("text")]);
    w.personAnswers("single", { selected: ["Half even"] });
    expect(await w.call({ verb: "take-back", item: w.qid("single") })).toMatchObject({ status: 409, json: { code: "passed_up_answered" } });
    // The person's answer reads on the item, never stored on it.
    const person = await w.call({ verb: "person", thread: w.thread });
    expect(person.json.json.passed_up.find((p: { id: string }) => p.id === w.qid("single"))).toMatchObject({ state: "answered", answered: true, answered_by: "person" });
    // The whole message: only the one nobody answered goes.
    expect((await w.call({ verb: "take-back", item: w.asked.id })).json.json.taken_back).toEqual([w.qid("text")]);
    expect(w.entry().passed_up!.map((p) => p.id)).toEqual([w.qid("single")]);
  });
});

describe("answer", () => {
  test("closes the worker's question as the person's Send does, picked by the coordinator, and is delivered to the worker with the notice first", async () => {
    const w = setup();
    await w.call({ verb: "pass-up", item: w.qid("single") });
    const res = await w.call({ verb: "answer", question: w.qid("single"), pick: ["  half EVEN "], why: "The ledger spec says banker's rounding." });
    expect(res.status).toBe(200);
    const after = w.q("single");
    expect(after.state).toBe("sent");
    expect(after.answer?.selected).toEqual(["Half even"]);
    expect(after.picked_by).toEqual({ id: w.c.id, name: "Release week" });
    const reply = w.store.message(after.sent_reply_id!)!;
    expect(reply.id).toBe(res.json.json.reply);
    expect(reply.coordinator_note).toEqual({ coordinator: w.c.id, name: "Release week", host: "claude-code", kind: "answer" });
    expect(isInboxNote(reply)).toBe(false);
    // Delivered to the session that asked, as the person's reply is.
    expect(w.store.pendingReplies("ses_w").map((m) => m.id)).toContain(reply.id);
    const wake = coordinatorWakeOf(reply, reply.body, "Claude Code")!;
    const text = inboxWakeText({ type: "reply", id: reply.id, thread_id: w.thread, reply_to: w.asked.id, subject: "Ledger rounding bug", body: wake.body, moved: true, notice: wake.notice } as never);
    expect(text.split("\n")[1]).toBe("The person's coordinator (Claude Code) answered this for them; the person did not write it. Go on with it as their answer.");
    expect(text.indexOf("Half even")).toBeGreaterThan(text.indexOf("answered this for them"));
    expect((w.coordinators.get(w.c.id)!.activity ?? []).filter((a) => a.kind === "answered").map((a) => a.text)).toEqual([`Answered ${w.qid("single")}: The ledger spec says banker's rounding.`]);
    // The pass-up reads answered, by the coordinator.
    const show = await w.call({ verb: "show", thread: w.thread });
    expect(show.json.json.passed_up[0]).toMatchObject({ state: "answered", answered_by: "coordinator" });
    // Not open any more: a second answer is refused.
    expect(await w.call({ verb: "answer", question: w.qid("single"), pick: ["Half up"] })).toMatchObject({ status: 409, json: { code: "question_not_open" } });
  });

  test("by label: several picks on a multi question, written words on a text question, words as Other on a choice question", async () => {
    const w = setup();
    expect((await w.call({ verb: "answer", question: w.qid("multi"), pick: ["linux", "macOS"] })).status).toBe(200);
    expect(w.q("multi").answer?.selected.slice().sort()).toEqual(["Linux", "macOS"]);
    expect((await w.call({ verb: "answer", question: w.qid("text"), words: "Harbor 2" })).status).toBe(200);
    expect(w.q("text").answer).toMatchObject({ selected: [], text: "Harbor 2" });
    expect((await w.call({ verb: "answer", question: w.qid("single"), words: "Round to the cent, then half even." })).status).toBe(200);
    expect(w.q("single").answer).toMatchObject({ selected: [], other: "Round to the cent, then half even." });
  });

  test("refused, with nothing written: two picks on a single question, a label it does not have, picks on a text question, neither or both", async () => {
    const w = setup();
    expect(await w.call({ verb: "answer", question: w.qid("single"), pick: ["Half up", "Half even"] })).toMatchObject({ status: 422, json: { field: "pick" } });
    const wrong = await w.call({ verb: "answer", question: w.qid("single"), pick: ["Banker's"] });
    expect(wrong).toMatchObject({ status: 422, json: { field: "pick" } });
    expect(wrong.json.error).toContain("Half up, Half even");
    expect(await w.call({ verb: "answer", question: w.qid("text"), pick: ["Harbor 2"] })).toMatchObject({ status: 422, json: { field: "pick" } });
    expect(await w.call({ verb: "answer", question: w.qid("single") })).toMatchObject({ status: 422, json: { field: "answer" } });
    expect(await w.call({ verb: "answer", question: w.qid("single"), pick: ["Half up"], words: "x" })).toMatchObject({ status: 422, json: { field: "answer" } });
    expect(w.questions(w.asked.id).map((x) => x.state)).toEqual(["open", "open", "open"]);
  });

  test("person: the coordinator's own answer is never read as the person's (no \"They answered … Nothing since.\")", async () => {
    const w = setup();
    await w.call({ verb: "answer", question: w.qid("single"), pick: ["Half up"] });
    w.personAnswers("multi", { selected: ["Linux"] });
    w.state.now += 3 * 3_600_000;
    const person = (await w.call({ verb: "person", thread: w.thread })).json;
    const asked = (id: string) => person.json.questions.find((x: { id: string }) => x.id === id);
    expect(asked(w.qid("single"))).toMatchObject({ state: "sent", answered_by: "coordinator" });
    expect(asked(w.qid("multi"))).toMatchObject({ state: "sent", answered_by: "person" });
    expect(person.json.would_wonder).toEqual(['They answered "Linux" 3 h ago. Nothing since.']);
    expect(person.text).toContain(`question ${w.qid("single")} sent by you`);
  });

  test("an agent the person stopped is not answered (a reply would start it again); a thread it does not hold neither", async () => {
    const w = setup();
    w.state.stopped.add(w.thread);
    expect(await w.call({ verb: "answer", question: w.qid("single"), pick: ["Half up"] })).toMatchObject({ status: 409, json: { code: "stopped_by_person" } });
    expect(await w.call({ verb: "plan", message: w.plan.id, outcome: "start" })).toMatchObject({ status: 409, json: { code: "stopped_by_person" } });
    expect(w.q("single").state).toBe("open");
    expect(w.store.pendingReplies("ses_w")).toEqual([]);
    const away = `${w.away.id}/${w.questions(w.away.id)[0]!.key}`;
    expect((await w.call({ verb: "answer", question: away, pick: ["Half up"] })).json.code).toBe("thread_not_managed");
  });
});

describe("plan", () => {
  test("start: the plan reads started and its steps become the worker's checklist, as after the person's Start", async () => {
    const w = setup();
    await w.call({ verb: "pass-up", item: w.plan.id });
    const res = await w.call({ verb: "plan", message: w.plan.id, outcome: "start" });
    expect(res.status).toBe(200);
    const messages = w.store.windowThread(w.thread)!.messages;
    expect(inboxPlanStates(messages, isInboxNote).get(w.plan.id)?.state).toBe("started");
    expect(w.store.stepsOf(w.thread, "ses_w")!.steps.map((s) => [s.step, s.status])).toEqual([
      ["Check the import window", "todo"],
      ["Move the cron entry to 04:00", "todo"],
      ["Push the retention sweep to 05:30", "todo"],
    ]);
    const reply = w.store.message(res.json.json.reply)!;
    expect(reply.plan_result).toMatchObject({ message_id: w.plan.id, outcome: "start", checklist: true });
    expect(reply.coordinator_note?.kind).toBe("plan");
    expect(w.store.pendingReplies("ses_w").map((m) => m.id)).toContain(reply.id);
    const wake = coordinatorWakeOf(reply, reply.body, "Claude Code")!;
    expect(wake.notice).toBe("The person's coordinator (Claude Code) answered your plan for them; the person did not press it. Go on as the line below says.");
    expect(wake.body.startsWith(`The person approved your plan (message ${w.plan.id}, version 1): start now.`)).toBe(true);
    expect((await w.call({ verb: "show", thread: w.thread })).json.json.passed_up[0]).toMatchObject({ state: "answered", answered_by: "coordinator" });
    // Once started, a second press is the store's own refusal.
    expect(await w.call({ verb: "plan", message: w.plan.id, outcome: "start" })).toMatchObject({ status: 409, json: { code: "plan_settled" } });
  });

  test("send-back with comments reads sent back, its words to the worker; without comments it is refused", async () => {
    const w = setup();
    expect(await w.call({ verb: "plan", message: w.plan.id, outcome: "send_back" })).toMatchObject({ status: 422, json: { field: "comments" } });
    const res = await w.call({ verb: "plan", message: w.plan.id, outcome: "send_back", comments: "Keep the retention sweep at 03:00." });
    expect(res.status).toBe(200);
    expect(inboxPlanStates(w.store.windowThread(w.thread)!.messages, isInboxNote).get(w.plan.id)?.state).toBe("sent_back");
    const reply = w.store.message(res.json.json.reply)!;
    expect(reply.body).toContain("Keep the retention sweep at 03:00.");
    expect(w.store.stepsOf(w.thread, "ses_w")).toBeNull();
    expect(await w.call({ verb: "plan", message: w.asked.id, outcome: "start" })).toMatchObject({ status: 404, json: { code: "plan_not_found" } });
  });
});
