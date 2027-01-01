/**
 * Take back a reply that sent answers (the owner's report: "Why am I not seeing take back here?"): while no agent has
 * it, the reply goes and the answers and action item marks it carried are the person's unsent picks again; its words
 * come back into the reply box. Failures to catch: a question left "sent" naming a reply that is gone (the agent
 * never gets it, the person cannot send it again); the pick lost; a skip by "Skip them" left skipped; an action
 * item's mark lost or its report in the words; a take-back after delivery that changes anything; a restart that reads
 * it differently. On a real store in a temp dir, through the route in-process (no server, no Inbox).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxActionInDraft, type InboxAuthor, type InboxQuestion, type InboxReplyDraft } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxTakeBack } from "./inbox-take-back";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_a", name: null };

const BODY = [
  "The ledger export is ready.",
  "",
  ":::question",
  "Which format?",
  "",
  "- [ ] CSV",
  "- [ ] Parquet",
  ":::",
  "",
  ":::question",
  "Keep the old endpoint?",
  "",
  "- [ ] Yes",
  "- [ ] No",
  ":::",
  "",
  ":::action",
  "Approve the deploy on Vercel",
  "The build passed.",
  ":::",
].join("\n");

function setup(dir = mkdtempSync(join(tmpdir(), "plannotator-take-back-answers-"))) {
  if (!roots.includes(dir)) roots.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const asked = store.sendMessage({ project_id: project.id, author: AGENT, body: BODY, wakes: true }).message;
  const all = store.questionsOf(asked.id);
  const [format, keep] = all.filter((q) => q.kind !== "action");
  const action = all.find((q) => q.kind === "action")!;
  const route = createInboxTakeBack({ store, serverSession: "s", readBody: async () => ({}), json: (body, status = 200) => Response.json(body, { status }) });
  const takeBack = async (id: string) => {
    const url = new URL(`http://127.0.0.1/api/inbox/messages/${id}/take-back`);
    try {
      const res = (await route.route(new Request(url, { method: "POST", body: "{}" }), url))!;
      return { status: res.status, body: (await res.json()) as { draft?: InboxReplyDraft | null; code?: string } };
    } catch (error) {
      // The server turns a store refusal into its JSON error (inbox.ts); here its code is enough.
      if (error instanceof InboxError) return { status: 409, body: { code: error.code } };
      throw error;
    }
  };
  return { store, dir, asked, format: format!, keep: keep!, action, takeBack };
}

const now = (store: InboxStore, messageId: string, key: string): InboxQuestion => store.questionsOf(messageId).find((q) => q.key === key)!;

const pick = (store: InboxStore, messageId: string, key: string, answer: Partial<InboxQuestion["answer"] & object>) => {
  const q = now(store, messageId, key);
  store.savePicks(messageId, [{ key, revision: q.revision, answer: { v: 1, key, kind: q.kind as "single", prompt: q.prompt, selected: [], ...answer } }]);
};

/**
 * What the person sees of a thread: its messages, its row (section, counts, "N questions wait"), its questions. The
 * row's reply draft time is left out: before the Send the words were in the box too (the window's draft), and the
 * take-back puts them back there.
 */
const seen = (store: InboxStore, threadId: string, messageId: string) => {
  // The card is back at a later revision, which moves its key.
  const { decide_key: _moved, ...row } = store.listRow(threadId)!;
  return { ...seenOf(store, threadId, messageId), row: { ...row, unsent: row.unsent ? { ...row.unsent, reply_at: null } : row.unsent } };
};
const seenOf = (store: InboxStore, threadId: string, messageId: string) => ({
  messages: store.thread(threadId)!.messages.map((m) => m.id),
  questions: store.questionsOf(messageId).map(({ key, state, answer, sent_reply_id }) => ({ key, state, answer, sent_reply_id })),
});

describe("Take back a reply that sent answers", () => {
  test("one answered question: open again with the pick kept as unsent, the words back in the box, the thread as before the Send", async () => {
    const { store, asked, format, takeBack } = setup();
    pick(store, asked.id, format.key, { selected: ["Parquet"], note: "zstd please" });
    const before = seen(store, asked.thread_id, asked.id);
    const { reply } = store.sendReply(asked.id, { idempotency_key: "k1", words: "Ship it Friday.", questions: [{ key: format.key, revision: now(store, asked.id, format.key).revision }] });
    expect(now(store, asked.id, format.key).state).toBe("sent");

    const taken = await takeBack(reply.id);
    expect(taken.status).toBe(200);
    expect(taken.body.draft?.body).toBe("Ship it Friday.");
    const q = now(store, asked.id, format.key);
    expect(q).toMatchObject({ state: "picked", sent_reply_id: null, answer: { selected: ["Parquet"], note: "zstd please" } });
    expect(seen(store, asked.thread_id, asked.id)).toEqual(before);
    // Sent again from its card, it goes as any pick does.
    const again = store.sendReply(asked.id, { idempotency_key: "k2", words: "", questions: [{ key: format.key, revision: q.revision }] }).reply;
    expect(now(store, asked.id, format.key)).toMatchObject({ state: "sent", sent_reply_id: again.id });
  });

  test("two questions, one with Other's words; a reply of answers only gives the box nothing back", async () => {
    const { store, asked, format, keep, takeBack } = setup();
    pick(store, asked.id, format.key, { selected: ["CSV"] });
    pick(store, asked.id, keep.key, { selected: [], other: "Only until March" });
    const before = seen(store, asked.thread_id, asked.id);
    const { reply } = store.sendReply(asked.id, {
      idempotency_key: "k1",
      words: "",
      questions: [format, keep].map((q) => ({ key: q.key, revision: now(store, asked.id, q.key).revision })),
    });
    const taken = await takeBack(reply.id);
    expect(taken.body.draft?.body ?? "").toBe("");
    expect(now(store, asked.id, keep.key)).toMatchObject({ state: "picked", answer: { other: "Only until March" } });
    expect(seen(store, asked.thread_id, asked.id)).toEqual(before);
  });

  test("a question the Send skipped with Skip them is open again, with no answer", async () => {
    const { store, asked, format, keep, takeBack } = setup();
    pick(store, asked.id, format.key, { selected: ["CSV"] });
    const before = seen(store, asked.thread_id, asked.id);
    const { reply } = store.sendReply(asked.id, { idempotency_key: "k1", words: "", questions: [{ key: format.key, revision: now(store, asked.id, format.key).revision }], skip: [keep.key] });
    expect(now(store, asked.id, keep.key).answer?.skipped).toBe(true);
    await takeBack(reply.id);
    expect(now(store, asked.id, keep.key)).toMatchObject({ state: "open", answer: null });
    expect(seen(store, asked.thread_id, asked.id)).toEqual(before);
  });

  test("an action item's mark waits in the draft again, its note kept; the box gets the words without the action items' report", async () => {
    const { store, asked, format, action, takeBack } = setup();
    store.markAction(asked.id, action.key, { outcome: "done", note: "Promoted at 3:12.", staged: true });
    pick(store, asked.id, format.key, { selected: ["CSV"] });
    const before = seen(store, asked.thread_id, asked.id);
    const { reply } = store.sendReply(asked.id, {
      idempotency_key: "k1",
      words: "Go ahead.",
      questions: [{ key: format.key, revision: now(store, asked.id, format.key).revision }],
      actions: [{ key: action.key }],
    });
    expect(now(store, asked.id, action.key).state).toBe("sent");
    const taken = await takeBack(reply.id);
    expect(taken.body.draft?.body).toBe("Go ahead.");
    const item = now(store, asked.id, action.key);
    expect(item).toMatchObject({ state: "picked", sent_reply_id: null, action_result: { outcome: "done", note: "Promoted at 3:12.", staged: true } });
    expect(inboxActionInDraft(item)).toBe(true);
    expect(seen(store, asked.thread_id, asked.id)).toEqual(before);
  });

  test("a report the timer sent: taken back, nothing sends it again by itself (a restart, another timed mark settling); the next Send sends it once", async () => {
    const { store, dir, asked, action, takeBack } = setup();
    // The phone door's Done: not staged, sent once its Undo window passes.
    store.markAction(asked.id, action.key, { outcome: "done", note: "Promoted at 3:12." });
    const [report] = store.settleActions(0);
    expect(now(store, asked.id, action.key)).toMatchObject({ state: "sent", sent_reply_id: report!.id });
    expect((await takeBack(report!.id)).status).toBe(200);
    const item = now(store, asked.id, action.key);
    expect(item).toMatchObject({ state: "picked", sent_reply_id: null, action_result: { outcome: "done", note: "Promoted at 3:12." } });
    expect(inboxActionInDraft(item)).toBe(true);

    expect(store.settleActions(0)).toEqual([]);
    expect(InboxStore.open(dir).settleActions(0)).toEqual([]);
    // Another message's timed Done settles: only its own report goes.
    const other = store.sendMessage({ project_id: asked.project_id, author: AGENT, body: ":::action\nRotate the key\n:::", wakes: true }).message;
    const otherItem = store.questionsOf(other.id)[0]!;
    store.markAction(other.id, otherItem.key, { outcome: "done" });
    expect(store.settleActions(0).map((r) => [r.reply_to, r.action_report?.length])).toEqual([[other.id, 1]]);
    expect(now(store, asked.id, action.key).state).toBe("picked");

    const again = store.sendReply(asked.id, { idempotency_key: "k2", words: "", actions: [{ key: action.key }] }).reply;
    expect(now(store, asked.id, action.key)).toMatchObject({ state: "sent", sent_reply_id: again.id });
    expect(store.settleActions(0)).toEqual([]);
    expect(InboxStore.open(dir).settleActions(0)).toEqual([]);
  });

  test("answered by an earlier Send and again by this one: the earlier Send's link stands, the new pick waits unsent, as before this Send", async () => {
    const { store, dir, asked, format, takeBack } = setup();
    pick(store, asked.id, format.key, { selected: ["CSV"] });
    const first = store.sendReply(asked.id, { idempotency_key: "k1", words: "", questions: [{ key: format.key, revision: now(store, asked.id, format.key).revision }] }).reply;
    const sentFirst = now(store, asked.id, format.key);
    // A pick on the sent question (the thread-state model takes one), then a second Send carrying it.
    pick(store, asked.id, format.key, { selected: ["Parquet"] });
    const beforeSecond = seen(store, asked.thread_id, asked.id);
    expect(beforeSecond.questions[0]).toMatchObject({ state: "picked", sent_reply_id: first.id, answer: { selected: ["Parquet"] } });
    const second = store.sendReply(asked.id, { idempotency_key: "k2", words: "Changed my mind.", questions: [{ key: format.key, revision: now(store, asked.id, format.key).revision }] }).reply;
    expect(now(store, asked.id, format.key)).toMatchObject({ state: "sent", sent_reply_id: second.id });

    expect((await takeBack(second.id)).status).toBe(200);
    expect(seen(store, asked.thread_id, asked.id)).toEqual(beforeSecond);
    expect(now(store, asked.id, format.key)).toMatchObject({ sent_reply_id: first.id, sent_revision: sentFirst.sent_revision });
    // A restart reads the same.
    expect(seenOf(InboxStore.open(dir), asked.thread_id, asked.id)).toEqual(seenOf(store, asked.thread_id, asked.id));
  });

  test("the earlier Send was taken back too: the record goes back past it, to unsent", async () => {
    const { store, asked, format, takeBack } = setup();
    pick(store, asked.id, format.key, { selected: ["CSV"] });
    const first = store.sendReply(asked.id, { idempotency_key: "k1", words: "First.", questions: [{ key: format.key, revision: now(store, asked.id, format.key).revision }] }).reply;
    pick(store, asked.id, format.key, { selected: ["Parquet"] });
    const second = store.sendReply(asked.id, { idempotency_key: "k2", words: "Second.", questions: [{ key: format.key, revision: now(store, asked.id, format.key).revision }] }).reply;
    // The first reply carries nothing now (the second sent the question): taken back as words.
    expect((await takeBack(first.id)).status).toBe(200);
    expect((await takeBack(second.id)).status).toBe(200);
    expect(now(store, asked.id, format.key)).toMatchObject({ state: "picked", sent_reply_id: null, sent_revision: 0, answer: { selected: ["Parquet"] } });
  });

  test("stopped between the second reply's line and its answers' lines: the next start names the earlier Send again", async () => {
    const { store, dir, asked, format, takeBack } = setup();
    pick(store, asked.id, format.key, { selected: ["CSV"] });
    const first = store.sendReply(asked.id, { idempotency_key: "k1", words: "", questions: [{ key: format.key, revision: now(store, asked.id, format.key).revision }] }).reply;
    pick(store, asked.id, format.key, { selected: ["Parquet"] });
    const second = store.sendReply(asked.id, { idempotency_key: "k2", words: "", questions: [{ key: format.key, revision: now(store, asked.id, format.key).revision }] }).reply;
    (store as unknown as { appendQuestion: () => void }).appendQuestion = () => {
      throw new Error("stopped");
    };
    await takeBack(second.id).catch(() => null);
    expect(now(InboxStore.open(dir), asked.id, format.key)).toMatchObject({ state: "picked", sent_reply_id: first.id, answer: { selected: ["Parquet"] } });
  });

  test("an answer's line fails to land: taken back all the same, the live store reads as a restart does, the words come back to the box", async () => {
    const { store, dir, asked, format, keep, takeBack } = setup();
    pick(store, asked.id, format.key, { selected: ["CSV"] });
    pick(store, asked.id, keep.key, { selected: ["No"] });
    const before = seen(store, asked.thread_id, asked.id);
    const { reply } = store.sendReply(asked.id, {
      idempotency_key: "k1",
      words: "Ship it.",
      questions: [format, keep].map((q) => ({ key: q.key, revision: now(store, asked.id, q.key).revision })),
    });
    // The first answer's line lands, the second's write fails.
    const writable = store as unknown as { appendQuestion: (...args: unknown[]) => void };
    const append = writable.appendQuestion.bind(store);
    let calls = 0;
    writable.appendQuestion = (...args: unknown[]) => {
      if (++calls === 2) throw new Error("disk full");
      append(...args);
    };
    const taken = await takeBack(reply.id);
    writable.appendQuestion = append;
    expect(taken.status).toBe(200);
    expect(taken.body.draft?.body).toBe("Ship it.");
    expect(seen(store, asked.thread_id, asked.id)).toEqual(before);
    expect(seenOf(InboxStore.open(dir), asked.thread_id, asked.id)).toEqual(seenOf(store, asked.thread_id, asked.id));
  });

  test("a later reply repeats an earlier reply's answer: once an agent gets or reads the later one, the earlier is read too", async () => {
    const world = () => {
      const s = setup();
      pick(s.store, s.asked.id, s.format.key, { selected: ["Parquet"] });
      const first = s.store.sendReply(s.asked.id, { idempotency_key: "k1", words: "", questions: [{ key: s.format.key, revision: now(s.store, s.asked.id, s.format.key).revision }] }).reply;
      pick(s.store, s.asked.id, s.keep.key, { selected: ["No"] });
      const second = s.store.sendReply(s.asked.id, { idempotency_key: "k2", words: "", questions: [{ key: s.keep.key, revision: now(s.store, s.asked.id, s.keep.key).revision }] }).reply;
      return { ...s, first, second };
    };
    const delivered = world();
    // The second reply's answers section carries the first's answer too.
    expect(delivered.second.body).toContain("Parquet");
    expect(delivered.store.takeBackable(delivered.first.id)).toBe(true);
    delivered.store.recordDelivery(delivered.second.id, { host: AGENT.host, session: AGENT.session! });
    expect(delivered.store.message(delivered.first.id)?.read_by_agent?.session).toBe(AGENT.session!);
    expect((await delivered.takeBack(delivered.first.id)).body.code).toBe("agent_has_it");

    const read = world();
    read.store.recordAgentRead([read.second.id], "ses_other");
    expect(read.store.message(read.first.id)?.read_by_agent).toBeTruthy();
    expect(read.store.takeBackable(read.first.id)).toBe(false);

    // A reply that repeats nothing leaves the earlier one the person's.
    const plain = setup();
    pick(plain.store, plain.asked.id, plain.format.key, { selected: ["CSV"] });
    const first = plain.store.sendReply(plain.asked.id, { idempotency_key: "k1", words: "", questions: [{ key: plain.format.key, revision: now(plain.store, plain.asked.id, plain.format.key).revision }] }).reply;
    const words = plain.store.sendReply(plain.asked.id, { idempotency_key: "k2", words: "Also: Friday." }).reply;
    plain.store.recordAgentRead([words.id], "ses_other");
    expect(plain.store.takeBackable(first.id)).toBe(true);
  });

  test("20 questions answered one per Send: one delivery and one read visit each reply once and mark each earlier reply once", () => {
    const N = 20;
    const dir = mkdtempSync(join(tmpdir(), "plannotator-take-back-chain-"));
    roots.push(dir);
    const store = InboxStore.open(dir);
    const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
    const body = Array.from({ length: N }, (_, i) => `:::question\nStep ${i + 1}?\n\n- [ ] Yes\n- [ ] No\n:::`).join("\n\n");
    const asked = store.sendMessage({ project_id: project.id, author: AGENT, body, wakes: true }).message;
    const replies = store.questionsOf(asked.id).map((q, i) => {
      pick(store, asked.id, q.key, { selected: ["Yes"] });
      return store.sendReply(asked.id, { idempotency_key: `k${i}`, words: "", questions: [{ key: q.key, revision: now(store, asked.id, q.key).revision }] }).reply.id;
    });
    const last = replies[N - 1]!;
    expect(store.message(last)!.body.match(/Yes/g)!.length).toBeGreaterThanOrEqual(N);

    const spy = store as unknown as { repliesRepeatedBy: (m: unknown) => string[]; appendMessage: (m: { id: string; read_by_agent?: unknown }, at: string) => void };
    const repeatedBy = spy.repliesRepeatedBy.bind(store);
    const append = spy.appendMessage.bind(store);
    let visits = 0;
    const marks = new Map<string, number>();
    spy.repliesRepeatedBy = (m) => {
      visits += 1;
      return repeatedBy(m);
    };
    spy.appendMessage = (m, at) => {
      if (m.read_by_agent) marks.set(m.id, (marks.get(m.id) ?? 0) + 1);
      append(m, at);
    };
    store.recordDelivery(last, { host: AGENT.host, session: AGENT.session! });
    // The delivered reply, then each earlier reply once.
    expect(visits).toBeLessThanOrEqual(N);
    expect([...marks.keys()].sort()).toEqual(replies.slice(0, N - 1).sort());
    expect([...marks.values()].every((count) => count === 1)).toBe(true);

    // A read that shows every reply after that: each visited once, nothing marked again.
    visits = 0;
    marks.clear();
    store.recordAgentRead(replies, AGENT.session!);
    expect(visits).toBeLessThanOrEqual(N);
    expect(marks.size).toBe(0);
  });

  test("after delivery: refused, the reply and its answers stay as they were", async () => {
    const { store, asked, format, takeBack } = setup();
    pick(store, asked.id, format.key, { selected: ["CSV"] });
    const { reply } = store.sendReply(asked.id, { idempotency_key: "k1", words: "Ship it.", questions: [{ key: format.key, revision: now(store, asked.id, format.key).revision }] });
    store.recordDelivery(reply.id, { host: AGENT.host, session: AGENT.session! });
    const before = seen(store, asked.thread_id, asked.id);
    const taken = await takeBack(reply.id);
    expect(taken.status).not.toBe(200);
    expect(taken.body.code).toBe("agent_has_it");
    expect(seen(store, asked.thread_id, asked.id)).toEqual(before);
    expect(now(store, asked.id, format.key)).toMatchObject({ state: "sent", sent_reply_id: reply.id });
  });

  test("a restart reads it as the live store did", async () => {
    const { store, dir, asked, format, keep, action, takeBack } = setup();
    store.markAction(asked.id, action.key, { outcome: "cant", note: "No access.", staged: true });
    pick(store, asked.id, format.key, { selected: ["Parquet"] });
    const { reply } = store.sendReply(asked.id, {
      idempotency_key: "k1",
      words: "See notes.",
      questions: [{ key: format.key, revision: now(store, asked.id, format.key).revision }],
      skip: [keep.key],
      actions: [{ key: action.key }],
    });
    await takeBack(reply.id);
    const live = { ...seen(store, asked.thread_id, asked.id), records: store.questionsOf(asked.id) };
    const replayed = InboxStore.open(dir);
    expect({ ...seen(replayed, asked.thread_id, asked.id), records: replayed.questionsOf(asked.id) }).toEqual(live);
    expect(replayed.message(reply.id)?.taken_back_at).toBeTruthy();
  });

  test("stopped between the reply's line and its answers' lines: the next start reads the answers unsent all the same", async () => {
    const { store, dir, asked, format, takeBack } = setup();
    pick(store, asked.id, format.key, { selected: ["CSV"] });
    const { reply } = store.sendReply(asked.id, { idempotency_key: "k1", words: "Ship it.", questions: [{ key: format.key, revision: now(store, asked.id, format.key).revision }] });
    const whole = setup();
    pick(whole.store, whole.asked.id, whole.format.key, { selected: ["CSV"] });
    const wholeReply = whole.store.sendReply(whole.asked.id, { idempotency_key: "k1", words: "Ship it.", questions: [{ key: whole.format.key, revision: now(whole.store, whole.asked.id, whole.format.key).revision }] }).reply;
    await whole.takeBack(wholeReply.id);
    // The process stops after the reply's line: no answer line is written.
    (store as unknown as { appendQuestion: () => void }).appendQuestion = () => {
      throw new Error("stopped");
    };
    await takeBack(reply.id).catch(() => null);
    const replayed = InboxStore.open(dir);
    const strip = ({ key, state, answer, revision, sent_revision, sent_reply_id }: InboxQuestion) => ({ key, state, answer, revision, sent_revision, sent_reply_id });
    expect(replayed.questionsOf(asked.id).map(strip)).toEqual(whole.store.questionsOf(whole.asked.id).map(strip));
    expect(now(replayed, asked.id, format.key)).toMatchObject({ state: "picked", sent_reply_id: null });
  });
});
