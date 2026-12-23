/**
 * What lets the Codex wake take a queued copy out of Codex's queue (inbox-codex-unqueue.ts): a read that showed the
 * message whole (`windowedThread`'s `whole`), and Codex's own record of that read (`codexRolloutShows`). What
 * regresses: a message whose answers, comments or text the read showed only in part counted as whole (the copy would
 * be taken out and the rest lost); a rollout of hundreds of MB read at once, or a rollout being written, replaced or
 * missing taken as proof.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, openSync, closeSync, ftruncateSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { CODEX_ROLLOUT_LOOK_BYTES, codexRolloutShows } from "./inbox-codex-unqueue";
import { windowedThread } from "./inbox-mcp-read";

const roots: string[] = [];
let savedDataDir: string | undefined;
beforeAll(() => {
  savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-codex-whole-data-")));
  roots.push(sandbox);
  process.env.PLANNOTATOR_DATA_DIR = sandbox;
});
afterAll(() => {
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const scratch = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-codex-whole-")));
  roots.push(root);
  return root;
};

const AGENT: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "codex", session: "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a5b", name: null };
const QUESTION = ["The ledger export is ready.", "", ":::question", "Which format?", "", "- [ ] CSV", "- [ ] Parquet", ":::"].join("\n");

function inbox() {
  const store = InboxStore.open(join(scratch(), "data"));
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  return { store, project };
}
const wholeOf = (store: InboxStore, threadId: string, limit?: number) => [...windowedThread(store, threadId, { caller: AGENT.session, ...(limit ? { limit } : {}) }, "").whole];

describe("a read shows a message whole only with everything its wake carries", () => {
  test("an answer to a question: whole only when the question's message is shown in full with it", () => {
    const { store, project } = inbox();
    const asked = store.sendMessage({ project_id: project.id, author: AGENT, body: QUESTION, wakes: true }).message;
    const q = store.questionsOf(asked.id)[0]!;
    store.savePicks(asked.id, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: ["Parquet"] } }]);
    const revision = store.questionsOf(asked.id).find((one) => one.key === q.key)!.revision;
    const { reply } = store.sendReply(asked.id, { idempotency_key: "k1", words: "Ship it Friday.", questions: [{ key: q.key, revision }] });
    expect(store.questionsOf(asked.id)[0]!.sent_reply_id).toBe(reply.id);
    // The question's message as one line: the answer is shown only in part, so its copy must stay.
    expect(wholeOf(store, asked.thread_id, 1)).not.toContain(reply.id);
    expect(wholeOf(store, asked.thread_id)).toContain(reply.id);
  });

  test("a review's lead: whole only with every comment of its batch shown in full", () => {
    const { store, project } = inbox();
    const lead = store.startPersonThread({ project_id: project.id, body: "3 comments on the page.", to: { host: "codex", session: AGENT.session }, review_batch: { id: "rb_x", lead: true }, idempotency_key: "rev" }).message;
    for (let i = 0; i < 3; i++) store.sendReply(lead.id, { words: `Comment ${i}.`, idempotency_key: `c${i}`, review_batch: { id: "rb_x", lead: false } });
    expect(wholeOf(store, lead.thread_id, 2)).not.toContain(lead.id);
    expect(wholeOf(store, lead.thread_id)).toContain(lead.id);
  });

  test("a reply cut at 16 KB (its words, the file comments it carries) is not whole; the short one after it is", () => {
    const { store, project } = inbox();
    const asked = store.sendMessage({ project_id: project.id, author: AGENT, body: "Which region?", wakes: true }).message;
    const long = store.sendReply(asked.id, { idempotency_key: "k1", words: `Notes on the files. ${"detail ".repeat(3_000)}END` }).reply;
    const short = store.sendReply(asked.id, { idempotency_key: "k2", words: "And one more thing." }).reply;
    const whole = wholeOf(store, asked.thread_id);
    expect(whole).not.toContain(long.id);
    expect(whole).toContain(short.id);
  });
});

describe("Codex's record of the read (its rollout), looked at in bounded steps", () => {
  const CALL = "call_x1";
  const ITEM = "msg_01MA0000000000000000000001";
  const record = `${JSON.stringify({ type: "response_item", payload: { type: "function_call_output", call_id: CALL, output: `[${ITEM}] us-east.` } })}\n`;

  test("a rollout of hundreds of MB: each look reads at most its share and lets the server run; the record near its end is found", async () => {
    const file = join(scratch(), "rollout.jsonl");
    const fd = openSync(file, "w");
    ftruncateSync(fd, 300 * 1024 * 1024);
    closeSync(fd);
    appendFileSync(file, `\n${record}`);
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);
    try {
      // From its start: one look never goes past its share, so a whole read of it takes many looks.
      let from = 0;
      let looks = 0;
      let shown = false;
      while (!shown && looks < 200) {
        const seen = await codexRolloutShows(file, from, CALL, ITEM);
        expect(seen.next - from).toBeLessThanOrEqual(CODEX_ROLLOUT_LOOK_BYTES);
        shown = seen.shown;
        from = seen.next;
        looks++;
        await Bun.sleep(0);
      }
      expect(shown).toBe(true);
      expect(looks).toBeGreaterThan(70);
      expect(ticks).toBeGreaterThan(0);
      // A read that came before its rollout was known (-1): its first look is near the end, where the answer lands.
      expect((await codexRolloutShows(file, -1, CALL, ITEM)).shown).toBe(true);
    } finally {
      clearInterval(timer);
    }
  }, 60_000);

  test("a record still being written is read once its line ends; a stand-in output without the item proves nothing", async () => {
    const file = join(scratch(), "rollout.jsonl");
    writeFileSync(file, `${JSON.stringify({ type: "session_meta", payload: {} })}\n`);
    const half = record.slice(0, 60);
    appendFileSync(file, half);
    const first = await codexRolloutShows(file, 0, CALL, ITEM);
    expect(first.shown).toBe(false);
    appendFileSync(file, record.slice(60));
    expect((await codexRolloutShows(file, first.next, CALL, ITEM)).shown).toBe(true);
    const aborted = join(scratch(), "rollout.jsonl");
    writeFileSync(aborted, `${JSON.stringify({ type: "response_item", payload: { type: "function_call_output", call_id: CALL, output: "aborted" } })}\n`);
    expect((await codexRolloutShows(aborted, 0, CALL, ITEM)).shown).toBe(false);
  });

  test("a rollout replaced by a shorter one is looked at near its new end; a missing one proves nothing", async () => {
    const dir = scratch();
    const file = join(dir, "rollout.jsonl");
    writeFileSync(file, record);
    expect((await codexRolloutShows(file, 5 * 1024 * 1024, CALL, ITEM)).shown).toBe(true);
    expect(await codexRolloutShows(join(dir, "gone.jsonl"), 0, CALL, ITEM)).toEqual({ shown: false, next: 0, gone: true });
  });
});
