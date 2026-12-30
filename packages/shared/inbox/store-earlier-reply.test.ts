/**
 * A later reply's delivery says nothing of an earlier one: what the person wrote first stays owed to its session until
 * that session gets it or reads it, and is never handed over again after that.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const SESSION = "ses_owner";
const by = { host: "claude-code", session: SESSION };

function open(body = "Ship it?") {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-earlier-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const asked = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: SESSION, name: null }, body, wakes: true }).message;
  const reply = (words: string) => store.sendReply(asked.id, { words, idempotency_key: words }).reply;
  return { dir, store, asked, reply };
}
const owed = (store: InboxStore) => store.pendingReplies(SESSION).map((m) => m.own_words ?? m.body);

test("a later delivery leaves the earlier reply owed, over a restart too, and its own delivery settles both", () => {
  const { dir, store, reply, asked } = open();
  const first = reply("first");
  const second = reply("second");
  store.recordDelivery(second.id, by);
  expect(owed(store)).toEqual(["first"]);
  const again = InboxStore.open(dir);
  expect(owed(again)).toEqual(["first"]);
  again.recordDelivery(first.id, by);
  expect(owed(again)).toEqual([]);
  expect(again.message(asked.thread_id)?.agent_checked_seq).toBe(again.messageCursor(second.id)!);
});

test("the agent's own read of the thread still settles what it showed", () => {
  const { store, reply, asked } = open();
  reply("first");
  store.recordDelivery(reply("second").id, by);
  store.markAgentChecked(asked.thread_id, undefined, undefined, SESSION);
  expect(owed(store)).toEqual([]);
});

test("a reply taken back holds no mark, and one an older version's mark passed is not sent again", () => {
  const { store, reply, asked } = open();
  const gone = reply("gone");
  store.takeBack(gone.id);
  const second = reply("second");
  store.recordDelivery(second.id, by);
  expect(store.message(asked.thread_id)?.agent_checked_seq).toBe(store.messageCursor(second.id)!);
  reply("passed");
  const later = reply("later");
  // What a version before this one wrote: the mark on the later one.
  store.markAgentChecked(asked.thread_id, store.messageCursor(later.id)!);
  store.recordDelivery(later.id, by);
  expect(owed(store)).toEqual([]);
});

test("answers a later reply repeated to the agent are not sent a second time; words written with them are", () => {
  const TWO = ":::question\nWhich port?\n- [ ] 80\n- [ ] 81\n:::\n\n:::question\nWhich host?\n- [ ] a\n- [ ] b\n:::";
  for (const words of ["", "and mind the proxy"]) {
    const { store, asked } = open(TWO);
    const [port, host] = store.questionsOf(asked.id);
    const answer = (q: typeof port, words: string, key: string) =>
      store.sendReply(asked.id, { words, idempotency_key: key, questions: [{ key: q!.key, revision: 0, answer: { v: 1, key: q!.key, kind: q!.kind, prompt: q!.prompt, selected: [q!.key === port!.key ? "80" : "a"] } }] }).reply;
    answer(port, words, "k1");
    store.recordDelivery(answer(host, "", "k2").id, by);
    expect(store.pendingReplies(SESSION)).toHaveLength(words ? 1 : 0);
  }
});

const ask = (prompt: string, a: string, b: string) => `:::question\n${prompt}\n- [ ] ${a}\n- [ ] ${b}\n:::`;
let sends = 0;
/** A Send of picks only (`message_id` when it is another message's), as the window posts it. */
function picks(store: InboxStore, to: string, list: [question: ReturnType<InboxStore["questionsOf"]>[number], pick: string][], extra: { feedback?: string } = {}) {
  const questions = list.map(([q, pick]) => ({ key: q.key, revision: q.revision, message_id: q.message_id, answer: { v: 1 as const, key: q.key, kind: q.kind as "single", prompt: q.prompt, selected: [pick] } }));
  return store.sendReply(to, { words: "", idempotency_key: `picks-${sends++}`, questions, ...extra }).reply;
}
const ids = (store: InboxStore, session = SESSION) => store.pendingReplies(session).map((m) => m.id);

test("a changed answer: the old one never goes after the new one, and is owed again if the new one is taken back", () => {
  const { store, asked } = open(ask("Which port?", "80", "81"));
  const port = () => store.questionsOf(asked.id)[0]!;
  const old = picks(store, asked.id, [[port(), "80"]]);
  const changed = picks(store, asked.id, [[port(), "81"]]);
  expect(ids(store)).toEqual([changed.id]);
  store.takeBack(changed.id);
  expect(ids(store)).toEqual([old.id]);
  const last = picks(store, asked.id, [[port(), "81"]]);
  store.recordDelivery(last.id, by);
  expect(ids(store)).toEqual([]);
});

test("an answer a later reply repeated is not sent again once the words before both go", () => {
  const { store, asked, reply } = open(`${ask("Which port?", "80", "81")}\n\n${ask("Which host?", "a", "b")}`);
  const [port, host] = store.questionsOf(asked.id);
  const words = reply("words first");
  picks(store, asked.id, [[port!, "80"]]);
  store.recordDelivery(picks(store, asked.id, [[host!, "a"]]).id, by);
  expect(ids(store)).toEqual([words.id]);
  store.recordDelivery(words.id, by);
  expect(ids(store)).toEqual([]);
});

test("a reply stays owed while a later one repeated only some of it: file comments, or an answer on another message", () => {
  const { store, asked } = open(`${ask("Which port?", "80", "81")}\n\n${ask("Which host?", "a", "b")}`);
  const [port, host] = store.questionsOf(asked.id);
  const comments = picks(store, asked.id, [[port!, "80"]], { feedback: "## Comments on plan.md\n\nLine 3: drop this step" });
  store.recordDelivery(picks(store, asked.id, [[host!, "a"]]).id, by);
  expect(ids(store)).toEqual([comments.id]);

  const two = open(ask("Which port?", "80", "81"));
  const next = two.store.sendMessage({ project_id: two.asked.project_id, reply_to: two.asked.id, author: { kind: "agent", host: "claude-code", session: SESSION, name: null }, body: `${ask("Which host?", "a", "b")}\n\n${ask("Which disk?", "x", "y")}`, wakes: true }).message;
  const [hostThere, disk] = two.store.questionsOf(next.id);
  const both = picks(two.store, next.id, [[two.store.questionsOf(two.asked.id)[0]!, "80"], [hostThere!, "a"]]);
  two.store.recordDelivery(picks(two.store, next.id, [[disk!, "x"]]).id, by);
  expect(ids(two.store)).toEqual([both.id]);
});

test("a delivery whose mark passes another agent's reply leaves that reply its own reader and time", async () => {
  const { store, asked, reply } = open();
  const codex = store.sendMessage({ project_id: asked.project_id, reply_to: asked.id, author: { kind: "agent", host: "codex", session: "ses_codex", name: null }, body: "Codex here", wakes: true }).message;
  const toClaude = reply("to claude");
  const toCodex = store.sendReply(codex.id, { words: "to codex", idempotency_key: "to codex" }).reply;
  store.recordDelivery(toCodex.id, { host: "codex", session: "ses_codex" });
  const row = () => store.listRows()[0]!;
  const before = row();
  await Bun.sleep(5);
  store.recordDelivery(toClaude.id, by);
  expect(store.message(asked.id)?.agent_checked_seq).toBe(store.messageCursor(toCodex.id)!);
  expect(row().sent).toEqual(before.sent);
  expect(row().sent?.read_by).toBeUndefined();
});

test("a move takes along what the ended session was owed, never a reply that may have gone to it", () => {
  const { dir, store, reply } = open();
  const unsure = reply("may have gone");
  mkdirSync(join(dir, "inbox", "codex-queue", `${unsure.id}.${SESSION}`), { recursive: true });
  store.recordDelivery(reply("went").id, by);
  const waited = reply("waited");
  const moved = reply("moved");
  store.readdressMessage(moved.id, { host: "claude-code", session: "ses_new" }, { askerEnded: true, claimAbandoned: () => false });
  expect(ids(store, "ses_new")).toEqual([waited.id, moved.id]);
  expect(ids(store)).toEqual([unsure.id]);
});

test("a new answer taken back leaves the old one owed, though a later reply went meanwhile, over a restart too", () => {
  const { dir, store, asked, reply } = open(ask("Which port?", "80", "81"));
  const port = () => store.questionsOf(asked.id)[0]!;
  const old = picks(store, asked.id, [[port(), "80"]]);
  const changed = picks(store, asked.id, [[port(), "81"]]);
  store.recordDelivery(reply("words").id, by);
  expect(ids(store)).toEqual([changed.id]);
  store.takeBack(changed.id);
  expect(ids(store)).toEqual([old.id]);
  expect(ids(InboxStore.open(dir))).toEqual([old.id]);
});

test("picking again never says a later reply repeated an answer it left out", () => {
  const { dir, store, asked } = open(`${ask("Which port?", "80", "81")}\n\n${ask("Which host?", "a", "b")}`);
  const q = (at: number) => store.questionsOf(asked.id)[at]!;
  const pick = (sel: string) => store.savePicks(asked.id, [{ key: q(0).key, revision: q(0).revision, answer: { v: 1, key: q(0).key, kind: q(0).kind as "single", prompt: q(0).prompt, selected: [sel] } }]);
  const old = picks(store, asked.id, [[q(0), "80"]]);
  pick("81");
  store.recordDelivery(picks(store, asked.id, [[q(1), "a"]]).id, by);
  expect(ids(store)).toEqual([old.id]);
  pick("80");
  expect(ids(store)).toEqual([old.id]);
  expect(ids(InboxStore.open(dir))).toEqual([old.id]);
});
