/**
 * A later reply's delivery says nothing of an earlier one: what the person wrote first stays owed to its session until
 * that session gets it or reads it, and is never handed over again after that.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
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
