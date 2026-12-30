/**
 * What a coordinator brought before the person, as the Inbox says it to every window (inbox-coordinator-brought.ts),
 * over a real store and a real coordinator record. What regresses if one fails: an answered question that stays
 * counted, a worker's question nobody brought up that is counted, a permission prompt with no card in the chat, or a
 * window never told that one moved.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxPermissionSession } from "@plannotator/core/inbox-permission";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import type { QuestionAnswer } from "@plannotator/core/question-block";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createCoordinatorBrought, PERMISSIONS_KEPT } from "./inbox-coordinator-brought";
import { createInboxCoordinators } from "./inbox-coordinators";

const undo: (() => void)[] = [];
afterEach(() => {
  for (const fn of undo.splice(0).reverse()) fn();
});

const LEAD: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_lead", name: "Claude Code" };
const WORKER: InboxAuthor = { kind: "agent", host: "codex", session: "ses_w", name: "Codex" };
const ASK = ":::question\nWhich rounding?\n\n- [ ] Half up\n- [ ] Half even\n:::";
const pickOf = (q: { m: { questions?: { prompt: string }[] | null }; key: string }, label: string): QuestionAnswer => ({ v: 1, key: q.key, kind: "single", prompt: q.m.questions![0]!.prompt, selected: [label] });
const settled = () => new Promise((done) => setTimeout(done, 20));

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-brought-"));
  const state = { now: Date.parse("2026-12-14T10:00:00Z"), heard: 0 };
  const store = InboxStore.open(dir, { now: () => new Date(state.now) });
  const coordinators = createInboxCoordinators(dir);
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const send = (author: InboxAuthor, body: string, reply_to?: string, permission = false) => {
    state.now += 1000;
    return store.sendMessage({ project_id: project.id, author, body, ...(permission ? { permission: true } : {}), ...(reply_to ? { reply_to } : { subject: body.slice(0, 30) }) }).message;
  };
  const chat = send(LEAD, "Release week");
  const worker = send(WORKER, "Rounding bug");
  const c = coordinators.make({ thread_id: chat.id, name: null });
  coordinators.add(c.id, { thread_id: worker.id, how: "adopted", from_message_id: null });
  const brought = createCoordinatorBrought({ on: () => true, store, settleMs: 1 });
  brought.subscribe(() => state.heard++);
  undo.push(() => rmSync(dir, { recursive: true, force: true }), () => brought.stop());
  const items = () => brought.withNow(coordinators.get(c.id)!).managed.flatMap((m) => m.passed_up ?? []);
  const ask = () => {
    const m = send(WORKER, ASK, worker.id);
    return { m, key: m.questions![0]!.key, id: `${m.id}/${m.questions![0]!.key}` };
  };
  const prompt = (what = "Codex wants to run a command") => {
    const m = send({ ...WORKER, session: inboxPermissionSession("ses_w") }, `:::question\n${what}\n\n- [ ] Allow once\n- [ ] Deny\n:::`, worker.id, true);
    return { m, key: m.questions![0]!.key, id: `${m.id}/${m.questions![0]!.key}` };
  };
  const passUp = (id: string) => coordinators.passUp(c.id, worker.id, [{ id, kind: "question", why: null, prompt: "Which rounding?", from_message_id: null }]);
  const answer = (q: { m: { id: string; questions?: { prompt: string }[] | null }; key: string }, label: string) => store.sendReply(q.m.id, { idempotency_key: crypto.randomUUID(), words: "", questions: [{ key: q.key, revision: store.questionsOf(q.m.id)[0]!.revision, answer: pickOf(q, label) }] });
  return { state, store, chat, worker, send, items, ask, prompt, passUp, answer };
}

describe("the questions brought before the person", () => {
  test("only what was passed up is there, it is waiting until it is answered, and the windows are told when it is", async () => {
    const w = setup();
    const mine = w.ask();
    w.ask();
    w.passUp(mine.id);
    expect(w.items().map((i) => [i.id, i.now?.state])).toEqual([[mine.id, "waiting"]]);
    w.answer(mine, "Half up");
    await settled();
    expect(w.state.heard).toBe(1);
    expect(w.items().map((i) => i.now)).toMatchObject([{ state: "answered", answered_by: "person" }]);
  });

  test("a pick saved on it moves its revision, and says so, while it still waits", async () => {
    const w = setup();
    const q = w.ask();
    w.passUp(q.id);
    const before = w.items()[0]!.now!.revision!;
    w.store.savePicks(q.m.id, [{ key: q.key, revision: before, answer: pickOf(q, "Half up") }]);
    await settled();
    expect(w.state.heard).toBe(1);
    expect(w.items()[0]!.now).toMatchObject({ state: "waiting", picked: { answer: { selected: ["Half up"] }, number: 1 } });
    expect(w.items()[0]!.now!.revision).toBeGreaterThan(before);
  });

  test("words in a held thread that move no item tell no window", async () => {
    const w = setup();
    w.passUp(w.ask().id);
    w.items();
    w.send(WORKER, "Still on it.", w.worker.id);
    await settled();
    expect(w.state.heard).toBe(0);
  });
});

describe("a held thread's permission prompt", () => {
  test("is put before the person at once, under the chat's last message then, and folds when it is answered", async () => {
    const w = setup();
    expect(w.items()).toEqual([]);
    const later = w.send(LEAD, "Two threads are running.", w.chat.id);
    const p = w.prompt();
    await settled();
    expect(w.state.heard).toBe(1);
    expect(w.items()).toMatchObject([{ id: p.id, permission: true, from_message_id: later.id, now: { state: "waiting" } }]);
    w.answer(p, "Allow once");
    await settled();
    expect(w.state.heard).toBe(2);
    expect(w.items()).toMatchObject([{ id: p.id, now: { state: "answered", answered_by: "person" } }]);
  });

  test("every waiting one is there; of the answered, the newest few", () => {
    const w = setup();
    const waiting = w.prompt();
    for (let i = 0; i < PERMISSIONS_KEPT + 3; i++) w.answer(w.prompt(`Run step ${i}`), "Allow once");
    const states = w.items().map((i) => i.now!.state);
    expect(w.items()[0]!.id).toBe(waiting.id);
    expect(states.filter((s) => s === "waiting")).toHaveLength(1);
    expect(states.filter((s) => s === "answered")).toHaveLength(PERMISSIONS_KEPT);
  });
});
