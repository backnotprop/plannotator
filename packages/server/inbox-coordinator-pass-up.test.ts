/**
 * The coordinator's verbs on a worker's questions and plans (inbox-coordinator-answer.ts: `pass-up`, `take-back`,
 * `answer`, `plan`), through its commands' route as the Inbox calls it, over a real Inbox store and a real coordinator
 * record in a temp data dir (no launch, no browser, no gh). What regresses if one fails: a pass-up that is lost, kept
 * twice, capped, or kept for what is not waiting on the person; a take-back of what was answered; the coordinator's
 * answer or plan press that does not close the question or start the plan exactly as the person's would, reads as
 * the person's own, is not delivered to the worker with the notice first, or reaches an agent the person stopped.
 */
import { ownDecided } from "./inbox-decided";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxPlanStates } from "@plannotator/core/inbox-actions";
import { lookBoundary } from "@plannotator/core/inbox-folding";
import { decisionRowOf } from "@plannotator/shared/inbox/decision-data";
import { agentAuthor, inboxFullReadAuthor } from "./inbox-mcp-read";
import { inboxPersonAnsweredSince, isInboxNote, type InboxAuthor, type InboxQuestion, type InboxRun } from "@plannotator/core/inbox-types";
import { ownWordsTime } from "../core/inbox-decision-rules";
import { passedUpNow } from "@plannotator/shared/inbox/coordinator-pass-up";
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
const STOPPED_BY_PERSON = { state: "stopped", stopped_by_person: true } as InboxRun;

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

function setup(opts: { wakes?: boolean; mayWake?: (threadId: string, session: string) => boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-coordinator-pass-up-"));
  dirs.push(dir);
  // Each thread's launches, oldest first, as the launch engine lists them (`threadRuns`).
  const state = { now: T0, runs: new Map<string, { run: InboxRun | null }[]>() };
  const store = InboxStore.open(dir, { now: () => new Date(state.now) });
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const send = (body: string, author: InboxAuthor = WORKER, reply_to?: string) => {
    state.now += 1000;
    return store.sendMessage({ project_id: project.id, author, body, ...(opts.wakes ? { wakes: true } : {}), ...(reply_to ? { reply_to } : { subject: "Ledger rounding bug" }) }).message;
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
    runs: (id) => state.runs.get(id) ?? [],
    delivery: (id) => store.listRow(id)?.delivery ?? null,
    ...(opts.mayWake ? { mayWake: opts.mayWake } : {}),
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
    expect(show.json.json.passed_up.map((p: { id: string; state: string }) => [p.id, p.state])).toEqual([
      [w.qid("single"), "waiting"],
      [w.plan.id, "waiting"],
    ]);
    expect(show.json.text).toContain(`passed up question ${w.qid("single")}, waiting on the person: Round half up or half even?`);
  });

  test("a message with no open plan passes up every open question in it", async () => {
    const w = setup();
    const all = await w.call({ verb: "pass-up", item: w.asked.id });
    expect(all.json.json.added).toEqual([w.qid("single"), w.qid("multi"), w.qid("text")]);
    expect(w.entry().passed_up!.map((p) => p.kind)).toEqual(["question", "question", "question"]);
  });

  test("a question passed up with no --why says to check that it stands alone, and is passed up all the same; with one, or a plan, it says nothing", async () => {
    const w = setup();
    const bare = await w.call({ verb: "pass-up", item: w.qid("single") });
    expect(bare.json.json.added).toEqual([w.qid("single")]);
    expect(bare.json.text).toContain(`For: ${w.qid("single")}`);
    for (const call of [{ item: w.qid("multi"), why: "The download page offers macOS only today." }, { item: w.plan.id }]) expect((await w.call({ verb: "pass-up", ...call })).json.text).not.toContain("For:");
  });

  test("pictures outside the block are named in the answer, with a --why too; none there, or inside the block, says nothing", async () => {
    const w = setup();
    const ask = (body: string) => {
      const m = w.send(body, WORKER, w.asked.id);
      return `${m.id}/${w.questions(m.id)[0]!.key}`;
    };
    const lost = ask(`![The new start](https://pictures.test/1.png)\n\n[Click through it](https://pictures.test/a) ![After](https://pictures.test/2.png)\n\n${SINGLE}`);
    const said = (await w.call({ verb: "pass-up", item: lost, why: "You asked for it." })).json.text as string;
    expect(said).toContain("The new start, After");
    expect(said).toContain(`For: ${lost}`);
    const inside = ask(SINGLE.replace("Recommended:", "Shows: ![Today](https://pictures.test/3.png)\nRecommended:"));
    expect((await w.call({ verb: "pass-up", item: inside, why: "You asked for it." })).json.text).not.toContain("For:");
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

  test("no text cap: a long prompt and a long why are kept whole, over a fresh read of the file too", async () => {
    const w = setup();
    const prompt = `Which of these refunds should the fix correct, ${"counting every partial refund and every chargeback reversal on the way, ".repeat(8)}in the end?`;
    const why = `It changes statements customers already have, ${"and the support team has to explain each corrected line to the customer who asks, ".repeat(5)}so it is yours.`;
    expect(prompt.length).toBeGreaterThan(400);
    expect(why.length).toBeGreaterThan(280);
    const m = w.send(`Long.\n\n:::question\n${prompt}\n\n- [ ] Only new refunds\n- [ ] Everything since January\n:::`, WORKER, w.asked.id);
    const id = `${m.id}/${w.questions(m.id)[0]!.key}`;
    expect((await w.call({ verb: "pass-up", item: id, why })).status).toBe(200);
    expect(w.entry().passed_up!.map((p) => [p.prompt, p.why])).toEqual([[prompt, why]]);
    const fresh = createInboxCoordinators(w.dir).get(w.c.id)!.managed.find((x) => x.thread_id === w.thread)!;
    expect(fresh.passed_up!.map((p) => [p.prompt, p.why])).toEqual([[prompt, why]]);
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

describe("a question answered on an older Inbox", () => {
  test("the card reads a sent pick stored without a picker id as the person's answer", () => {
    const q = { key: "q-1", state: "sent", picked_by: { kind: "person", name: "Alice" } };
    const item = { kind: "question", id: "msg_1/q-1", thread_id: "thr_1" } as never;
    const thread = { messages: [{ id: "msg_1", questions: [q] }] } as never;
    expect(passedUpNow(item, thread)).toMatchObject({ state: "answered", answered_by: "person" });
  });
});

describe("a closed question and a plan answered in words", () => {
  test("Mark read's close reads closed, never answered by the person, and can be taken back", async () => {
    const w = setup();
    await w.call({ verb: "pass-up", item: w.qid("single") });
    w.store.markRead(w.thread, true);
    expect(w.q("single").state).toBe("closed");
    const show = await w.call({ verb: "show", thread: w.thread });
    expect(show.json.json.passed_up[0].state).toBe("closed");
    expect(show.json.json.passed_up[0].answered_by).toBeUndefined();
    expect((await w.call({ verb: "take-back", item: w.qid("single") })).json.json.taken_back).toEqual([w.qid("single")]);
  });

  test("a plan the person replied to in words no longer waits: answered by them, and pass-up and plan refuse it", async () => {
    const w = setup();
    await w.call({ verb: "pass-up", item: w.plan.id });
    w.store.sendReply(w.plan.id, { idempotency_key: "person-words", words: "Hold off, the schema is changing.", questions: [] });
    const show = await w.call({ verb: "show", thread: w.thread });
    expect(show.json.json.passed_up[0]).toMatchObject({ state: "answered", answered_by: "person" });
    expect(await w.call({ verb: "plan", message: w.plan.id, outcome: "start" })).toMatchObject({ status: 409, json: { code: "plan_settled" } });
    expect(await w.call({ verb: "plan", message: w.plan.id, outcome: "send_back", comments: "Go." })).toMatchObject({ status: 409, json: { code: "plan_settled" } });
    expect(await w.call({ verb: "pass-up", item: w.plan.id })).toMatchObject({ status: 409, json: { code: "plan_settled" } });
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
    expect(person.json.json.passed_up.find((p: { id: string }) => p.id === w.qid("single"))).toMatchObject({ state: "answered", answered_by: "person" });
    // The whole message: only the one nobody answered goes.
    expect((await w.call({ verb: "take-back", item: w.asked.id })).json.json.taken_back).toEqual([w.qid("text")]);
    expect(w.entry().passed_up!.map((p) => p.id)).toEqual([w.qid("single")]);
  });
});

describe("answer", () => {
  test("agent decisions point to the coordinator's sent answer and identify its chat", async () => {
    const w = setup();
    const query = { limit: 20, before: null, project: null, inbox: "all" as const };
    expect(ownDecided(w.store, query)).toEqual([]);
    await w.call({ verb: "answer", question: w.qid("single"), pick: ["Half even"] });
    const q = w.q("single");
    expect(ownDecided(w.store, query)).toMatchObject([{
      coordinator: w.c.id, agent: { name: "Release week" }, text: q.prompt + " Half even",
      message_id: q.sent_reply_id, thread: { id: w.thread },
    }]);
    const when = w.store.message(q.sent_reply_id!)!.created_at;
    expect(ownDecided(w.store, { ...query, before: when })).toEqual([]);
  });

  test("is not the person acting: a snooze they set on the worker's thread stays", async () => {
    const w = setup();
    const until = new Date(w.state.now + 3 * 3_600_000).toISOString();
    w.store.setSnooze(w.thread, until);
    expect((await w.call({ verb: "answer", question: w.qid("single"), pick: ["Half even"] })).status).toBe(200);
    expect(w.store.snoozes().find((s) => s.thread_id === w.thread)?.until).toBe(until);
  });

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
    // Its why stays with the answer, so its own decisions read with their reasons in its inbox (coordinator-item-read.ts).
    expect(reply.coordinator_note).toEqual({ coordinator: w.c.id, name: "Release week", host: "claude-code", kind: "answer", why: "The ledger spec says banker's rounding." });
    expect(isInboxNote(reply)).toBe(false);
    // Delivered to the session that asked, as the person's reply is.
    expect(w.store.pendingReplies("ses_w").map((m) => m.id)).toContain(reply.id);
    const wake = coordinatorWakeOf(reply, reply.body, "Claude Code")!;
    const text = inboxWakeText({ type: "reply", id: reply.id, thread_id: w.thread, reply_to: w.asked.id, subject: "Ledger rounding bug", body: wake.body, moved: true, notice: wake.notice } as never);
    expect(text.split("\n")[1]).toBe("The person's coordinator (Claude Code) answered this for them; the person did not write it. Go on with it as their answer.");
    expect(text.indexOf("Half even")).toBeGreaterThan(text.indexOf("answered this for them"));
    expect((w.coordinators.get(w.c.id)!.activity ?? []).filter((a) => a.kind === "answered").map((a) => a.text)).toEqual([expect.stringMatching(/^Answered "(?!msg_).+": Half even\. Why: The ledger spec says banker's rounding\.$/)]);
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
    const asked = (id: string) => person.json.past_questions.find((x: { id: string }) => x.id === id);
    expect(asked(w.qid("single"))).toMatchObject({ state: "sent", answered_by: "coordinator" });
    expect(asked(w.qid("multi"))).toMatchObject({ state: "sent", answered_by: "person" });
    expect(person.json.would_wonder).toEqual(['They answered "Linux" 3 h ago. Nothing since.']);
    expect(person.text).toContain(`question ${w.qid("single")} sent by you`);
  });

  test("an agent the person stopped is not answered (a reply would start it again); a thread it does not hold neither", async () => {
    const w = setup();
    w.state.runs.set(w.thread, [{ run: STOPPED_BY_PERSON }]);
    expect(await w.call({ verb: "answer", question: w.qid("single"), pick: ["Half up"] })).toMatchObject({ status: 409, json: { code: "stopped_by_person" } });
    expect(await w.call({ verb: "plan", message: w.plan.id, outcome: "start" })).toMatchObject({ status: 409, json: { code: "stopped_by_person" } });
    expect(w.q("single").state).toBe("open");
    expect(w.store.pendingReplies("ses_w")).toEqual([]);
    const away = `${w.away.id}/${w.questions(w.away.id)[0]!.key}`;
    expect((await w.call({ verb: "answer", question: away, pick: ["Half up"] })).json.code).toBe("thread_not_managed");
  });

  test("an older launch in the thread the person stopped refuses too: the reply starts every launch there, not only the newest", async () => {
    const w = setup();
    // The person stopped the first session; a later one in the thread is live and idle (its run line says nothing).
    w.state.runs.set(w.thread, [{ run: STOPPED_BY_PERSON }, { run: null }]);
    expect(await w.call({ verb: "answer", question: w.qid("single"), pick: ["Half up"] })).toMatchObject({ status: 409, json: { code: "stopped_by_person" } });
    expect(await w.call({ verb: "plan", message: w.plan.id, outcome: "start" })).toMatchObject({ status: 409, json: { code: "stopped_by_person" } });
    expect(w.q("single").state).toBe("open");
  });

  test("refused: a pick the person has not sent yet, and a permission prompt (only the person answers those)", async () => {
    const w = setup();
    const x = w.q("single");
    w.store.savePicks(w.asked.id, [{ key: x.key, revision: x.revision, answer: { v: 1, key: x.key, kind: "single", prompt: x.prompt, selected: ["Half up"] } }]);
    expect(w.q("single").state).toBe("picked");
    expect(await w.call({ verb: "answer", question: w.qid("single"), pick: ["Half even"] })).toMatchObject({ status: 409, json: { code: "question_picked" } });
    expect(w.q("single")).toMatchObject({ state: "picked", picked_by: { id: "person" } });
    const permission = w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: "claude-code", session: "perm:ses_x", name: "Claude Code" }, body: `Allow it?\n\n${SINGLE}`, reply_to: w.asked.id, permission: true }).message;
    const id = `${permission.id}/${w.questions(permission.id)[0]!.key}`;
    const res = await w.call({ verb: "answer", question: id, pick: ["Half up"] });
    expect(res).toMatchObject({ status: 409, json: { code: "permission_prompt" } });
    expect(w.questions(permission.id)[0]!.state).toBe("open");
  });

  test("its session ended: the reply is saved for it as the person's would be, and the answer says so, never \"queued\"", async () => {
    const w = setup({ wakes: true });
    // The asking session stopped polling and is past the grace: the person's own reply reads "Saved for Codex. That session has ended".
    w.store.setDeliveryPresence({ connection: () => null, askerLive: () => false });
    const res = await w.call({ verb: "answer", question: w.qid("single"), pick: ["Half even"] });
    expect(res.status).toBe(200);
    expect(res.json.json).toMatchObject({ delivered: "saved", delivery: "ended" });
    expect(res.json.text).toBe(`Answered ${w.qid("single")} for the person: Half even. Saved for Codex. That session has ended; it gets this only if it's resumed.`);
    // Kept for that session, as the person's reply is: it gets it if it is resumed.
    expect(w.store.pendingReplies("ses_w").map((m) => m.id)).toContain(res.json.json.reply);
    const plan = await w.call({ verb: "plan", message: w.plan.id, outcome: "start" });
    expect(plan.json.json).toMatchObject({ delivered: "saved", delivery: "ended" });
    expect(plan.json.text.endsWith("Saved for Codex. That session has ended; it gets this only if it's resumed.")).toBe(true);
    // Live and waiting: queued for its next turn.
    const live = setup({ wakes: true });
    live.store.setDeliveryPresence({ connection: () => ({ busy: null, idle_since: null, send_now: false }) as never, askerLive: () => true });
    const queued = await live.call({ verb: "answer", question: live.qid("single"), pick: ["Half even"] });
    expect(queued.json.json.delivered).toBe("queued");
  });
});

describe("the coordinator's reply is not the person's", () => {
  test("no look, no act, no send of theirs: unseen stays, Recent activity and Last sent stay, the row reads New, not Waiting on you", async () => {
    const w = setup();
    const before = w.store.listRow(w.thread)!;
    expect(before.unseen).toBe(2);
    expect(before.section).toBe("waiting");
    await w.call({ verb: "answer", question: w.qid("single"), pick: ["Half even"] });
    await w.call({ verb: "answer", question: w.qid("multi"), pick: ["Linux"] });
    await w.call({ verb: "answer", question: w.qid("text"), words: "Harbor 2" });
    // Its answers to the questions are no reply of the person's to the plan: the plan still waits on them.
    expect(w.store.listRow(w.thread)).toMatchObject({ plan_waiting: true, section: "waiting", unseen: 2 });
    await w.call({ verb: "plan", message: w.plan.id, outcome: "start" });
    const row = w.store.listRow(w.thread)!;
    // Nothing waits on the person any more, but they have not seen the two agent messages.
    expect(row.waiting_since).toBeNull();
    expect(row.plan_waiting).toBeUndefined();
    expect(row.unseen).toBe(2);
    expect(row.section).toBe("new");
    expect(w.store.personActedAt(w.thread)).toBeNull();
    expect(w.store.personLastSent(w.thread)).toBeNull();
    expect(lookBoundary(w.store.windowThread(w.thread)!)).toBe(0);
    // The coordinator's own view: the person still has 2 new, and the last activity is the coordinator's.
    const show = (await w.call({ verb: "show", thread: w.thread })).json.json;
    expect(show.last_activity.by).toBe("coordinator");
    // The person's look then covers them, and its take-back gives the newest back.
    expect(w.store.markSeen(w.thread).unseen).toBe(0);
    const back = w.store.takeLookBack(w.thread);
    expect(back.wrote).toBe(true);
    expect(back.thread.unseen).toBe(1);
  });

  test("a worker reading its thread through MCP reads the answer and the plan press as the coordinator's, never the person's", async () => {
    const w = setup();
    const a = await w.call({ verb: "answer", question: w.qid("single"), pick: ["Half even"] });
    const p = await w.call({ verb: "plan", message: w.plan.id, outcome: "start" });
    for (const id of [a.json.json.reply, p.json.json.reply]) {
      const reply = w.store.message(id)!;
      expect(agentAuthor(reply.author, "ses_w", reply.coordinator_note)).toEqual({ kind: "agent", name: "the person's coordinator (Claude Code)" });
      expect(inboxFullReadAuthor(reply).author).toEqual({ kind: "agent", name: "the person's coordinator (Claude Code)" });
    }
  });

  test("Decision data and the decision export leave the coordinator's answers out of the person's decisions; the person's own stay", async () => {
    const w = setup();
    await w.call({ verb: "answer", question: w.qid("single"), pick: ["Half even"] });
    w.personAnswers("multi", { selected: ["Linux"] });
    const byId = new Map(w.store.windowThread(w.thread)!.messages.map((m) => [m.id, w.store.message(m.id)!]));
    const rowOf = (kind: "single" | "multi") => decisionRowOf(w.store.questionRecord(w.qid(kind))!, byId, (x) => x, () => false);
    expect(rowOf("single")).toBeNull();
    expect(rowOf("multi")).toMatchObject({ fate: "answered" });
  });

  test("its answer clears a step that waited since the checklist was set, its Send back does not, and neither is the person's own words", async () => {
    const w = setup();
    const since = new Date(w.state.now).toISOString();
    const b = await w.call({ verb: "plan", message: w.plan.id, outcome: "send_back", comments: "Keep the retention sweep at 03:00." });
    expect(inboxPersonAnsweredSince(w.store.windowThread(w.thread)!.messages, since)).toBe(false);
    const a = await w.call({ verb: "answer", question: w.qid("single"), pick: ["Half even"] });
    expect(inboxPersonAnsweredSince(w.store.windowThread(w.thread)!.messages, since)).toBe(true);
    expect(ownWordsTime(w.store.message(b.json.json.reply)!, new Set([a.json.json.reply]))).toBeNull();
    w.personAnswers("multi", { selected: ["Linux"] });
    expect(inboxPersonAnsweredSince(w.store.windowThread(w.thread)!.messages, since)).toBe(true);
  });

  test("the person takes back the coordinator's answer: the question is open again, theirs to answer or the coordinator's, and the person's Send records the person", async () => {
    const w = setup();
    const res = await w.call({ verb: "answer", question: w.qid("single"), pick: ["Half even"] });
    w.store.takeBack(res.json.json.reply);
    expect(w.q("single")).toMatchObject({ state: "open", answer: null, picked_by: null });
    // The coordinator may answer it again; the person too, and then the pick is theirs.
    const again = await w.call({ verb: "answer", question: w.qid("single"), pick: ["Half up"] });
    expect(again.status).toBe(200);
    w.store.takeBack(again.json.json.reply);
    w.personAnswers("single", { selected: ["Half even"] });
    expect(w.q("single")).toMatchObject({ state: "sent", picked_by: { id: "person" } });
  });

  test("the person's Send of a pick the coordinator made and did not send records the person as the picker", async () => {
    const w = setup();
    const x = w.q("single");
    // A coordinator's pick left unsent on the record (as a take-back did before it cleared one).
    const record = w.store.questionRecord(w.qid("single"))!;
    const at = new Date(w.state.now).toISOString();
    (w.store as unknown as { appendQuestion: (r: unknown, at: string) => void }).appendQuestion({ ...record, answer: { v: 1, key: x.key, kind: "single", prompt: x.prompt, selected: ["Half even"] }, revision: record.revision + 1, picked_by: { id: w.c.id, name: "Release week" }, picked_at: at }, at);
    expect(w.q("single").state).toBe("picked");
    // The person's Send carries the stored pick (no answer of its own).
    w.store.sendReply(w.asked.id, { idempotency_key: "person-send", words: "", questions: [{ key: x.key, revision: w.q("single").revision }] });
    expect(w.q("single")).toMatchObject({ state: "sent", picked_by: { id: "person" } });
    expect(w.store.personActedAt(w.thread)).not.toBeNull();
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

  test("a plan its agent replaced with a newer one is refused, and nothing is written", async () => {
    const w = setup();
    const newer = w.send(PLAN.replace("04:00, after", "04:30, after"), WORKER, w.plan.id);
    const res = await w.call({ verb: "plan", message: w.plan.id, outcome: "start" });
    expect(res).toMatchObject({ status: 409, json: { code: "plan_superseded" } });
    const states = inboxPlanStates(w.store.windowThread(w.thread)!.messages, isInboxNote);
    expect([states.get(w.plan.id)?.state, states.get(newer.id)?.state]).toEqual(["superseded", "open"]);
    expect(w.store.pendingReplies("ses_w")).toEqual([]);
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

  test("no text cap: a long text answer and long send-back comments go whole", async () => {
    const w = setup();
    const long = (lead: string) => `${lead} ${"every refund line since January has to be checked against the processor's own export, ".repeat(100)}end.`;
    const words = long("Round half even;");
    const comments = long("Split the backfill;");
    expect(words.length).toBeGreaterThan(8000);
    expect((await w.call({ verb: "answer", question: w.qid("text"), words })).status).toBe(200);
    expect(w.q("text").answer?.text).toBe(words);
    const res = await w.call({ verb: "plan", message: w.plan.id, outcome: "send_back", comments });
    expect(res.status).toBe(200);
    expect(w.store.message(res.json.json.reply)!.body).toContain(comments);
  });
});

test("an answer and a plan's Start go to an agent they would start again only while starting agents is on", async () => {
  let running = false;
  const asked: string[] = [];
  const w = setup({ mayWake: (_thread, session) => (asked.push(session), running) });
  const answer = () => w.call({ verb: "answer", question: w.qid("multi"), words: "Both." });
  const plan = () => w.call({ verb: "plan", message: w.plan.id, outcome: "start" });
  for (const refused of [await answer(), await plan()]) expect([refused.status, refused.json.code]).toEqual([409, "launch_off"]);
  expect(asked).toEqual([WORKER.session!, WORKER.session!]);
  expect(w.q("multi").state).toBe("open");
  running = true;
  for (const sent of [await answer(), await plan()]) expect(sent.status).toBe(200);
  expect(w.q("multi").state).not.toBe("open");
});
