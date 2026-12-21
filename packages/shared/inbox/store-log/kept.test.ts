/**
 * The record directory, the message indexes and the thread summaries (`InboxStore.kept()`) say what today's maps and
 * scans say, on generated Inboxes with deletions: while written, after a restart read a few bytes at a time, after
 * more writes, after a torn last line, and after a file out of seq order.
 *
 * The failures this guards: a directory entry that points at another line, seq or thread; an index a line forgot to
 * update; a summary a line changed without dropping it. Once reads move onto them, each serves a wrong record, sends
 * twice or never, or draws a wrong row.
 */
import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { InboxError, MESSAGES_FILE, INBOX_PROJECTS_DIR } from "../schema";
import { InboxStore } from "../store";
import { jsonlInboxLog } from "./jsonl-log";
import { keptAgainstToday } from "./kept-check";
import { type InboxWorld, writeInboxWorld } from "./world";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function same(store: InboxStore): void {
  const { kept, today } = keptAgainstToday(store);
  expect(kept).toEqual(today);
}

/** Work out every thread's summary, so the writes after it must drop the ones they change. */
function summarize(store: InboxStore): void {
  for (const id of store.threadIds()) store.kept().summary(id);
}

function refused(run: () => unknown): void {
  try {
    run();
  } catch (error) {
    if (!(error instanceof InboxError)) throw error;
  }
}

/**
 * Replies with questions, picks, Sends (one with comments only), looks, archives, 👍s that settle, a swarm, and a
 * thread started for a one-off session then sent to another: each line with every summary worked out before it.
 */
function writeMore(store: InboxStore, world: InboxWorld, round: number): void {
  const off = store.subscribe(() => summarize(store));
  const threads = store.threadIds();
  for (let i = 0; i < 10; i++) {
    const root = store.message(threads[(i * 7 + round) % threads.length]!)!;
    const agent = world.agents[i % world.agents.length]!;
    refused(() => store.sendMessage({ project_id: root.project_id, author: agent, body: `more ${round}.${i}\n\n:::question\nShip ${i}?\n\n- [ ] Yes\n- [ ] No\n:::`, reply_to: root.id, idempotency_key: `more-${round}-${i % 4}` }));
    const last = store.threadMessageIds(root.id).at(-1)!;
    const open = store.questionsOf(last).filter((q) => q.state === "open" && q.kind !== "action");
    if (open.length > 0) refused(() => store.savePicks(last, open.map((q) => ({ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["Yes"] } }))));
    if (i % 3 === 0) refused(() => store.sendReply(last, { words: "go", questions: store.questionsOf(last).filter((q) => q.state === "picked").map((q) => ({ key: q.key, revision: q.revision })), idempotency_key: `more-send-${round}-${i}` }));
    if (i % 4 === 1) refused(() => store.markSeen(root.id));
    if (i % 4 === 2) refused(() => store.resolveThread(root.id, true, "person"));
    if (i % 5 === 3) {
      refused(() => store.saveMessageAnnotation(last, { id: `more-c-${round}-${i}`, type: "COMMENT", originalText: "more", text: `a note ${i}` }));
      refused(() => store.sendReply(last, { questions: [], idempotency_key: `more-comments-${round}-${i}` }));
    }
    if (i % 3 === 1) {
      // A 👍 needs nothing waiting on the person: a new thread with no question.
      const plain = store.sendMessage({ project_id: root.project_id, author: agent, subject: `plain ${round}.${i}`, body: "done" });
      store.ackMessage(plain.message.id, true);
    }
  }
  // A session on a linked computer: one writes from there, another is tagged there, and a third is also here.
  const far = `ibx_${String(round).padStart(26, "0")}`;
  const farRoot = store.message(threads[(round + 3) % threads.length]!)!;
  refused(() => store.sendMessage({ project_id: farRoot.project_id, author: { kind: "agent", host: "claude-code", session: `ses_far_${round}`, name: null, machine: far }, body: "from far", reply_to: farRoot.id }));
  const farLast = store.threadMessageIds(farRoot.id).at(-1)!;
  refused(() => store.sendReply(farLast, { words: "both of you", questions: [], tags: [{ host: "pi", session: `ses_tagged_far_${round}`, wakes: true, machine: far }, { host: "pi", session: "ses_world_c", wakes: true, machine: far }], idempotency_key: `more-far-${round}` }));
  // A swarm line, with no message line beside it, still changes its thread's row.
  const swarmed = store.message(threads[round % threads.length]!)!;
  store.writeSwarm({ id: swarmed.id, thread_id: swarmed.id, project_id: swarmed.project_id, on: true, ghost_id: null, members: [] });
  // A 👍 taken back and given again comes after a later one in the pending set: the sweep still goes in log order.
  const project = store.message(threads[0]!)!.project_id;
  const first = store.sendMessage({ project_id: project, author: world.agents[0]!, subject: `order ${round}`, body: "done" }).message.id;
  const second = store.sendMessage({ project_id: project, author: world.agents[0]!, subject: `order ${round}b`, body: "done" }).message.id;
  store.ackMessage(first, true);
  store.ackMessage(second, true);
  store.ackMessage(first, false);
  store.ackMessage(first, true);
  expect(store.acksPending()).toBeGreaterThan(0);
  const settled = store.settleAcks(0).map((m) => m.id);
  expect(settled.indexOf(first)).toBeLessThan(settled.indexOf(second));
  expect(settled).toEqual([...settled].sort((a, b) => (store.messageCursor(a) ?? 0) - (store.messageCursor(b) ?? 0)));
  // An action item marked, then sent on the timer: it no longer waits.
  const asked = threads.flatMap((t) => store.threadMessageIds(t)).map((id) => ({ id, q: store.questionsOf(id).find((q) => q.kind === "action" && q.state === "open") })).find((x) => x.q);
  if (asked) refused(() => store.markAction(asked.id, asked.q!.key, { outcome: "done", note: "more" }));
  refused(() => store.settleActions(0));
  const started = store.startPersonThread({ project_id: store.message(threads[0]!)!.project_id, body: "for a one-off session", to: { host: "codex", session: `ses_more_${round}` }, idempotency_key: `more-start-${round}` });
  expect(store.wakingSessionsOfHost("codex").has(`ses_more_${round}`)).toBe(true);
  store.readdressMessage(started.message.id, { host: "pi", session: "ses_world_c" }, { askerEnded: true });
  expect(store.wakingSessionsOfHost("codex").has(`ses_more_${round}`)).toBe(false);
  off();
}

test("the kept structures say what today's maps say, written, restarted, torn and out of order", () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 2 ** 31 - 1 }), (seed) => {
      const dataDir = mkdtempSync(join(tmpdir(), "plannotator-kept-"));
      roots.push(dataDir);
      let lines = 0;
      const world = writeInboxWorld({
        dataDir,
        seed,
        steps: 220,
        onOpen: (store) => {
          store.subscribe(() => {
            if (++lines % 5 === 0) summarize(store);
          });
        },
      });
      same(world.store);

      const restarted = InboxStore.open(dataDir, { now: world.now, log: (dir) => jsonlInboxLog(dir, { readBytes: 97 }) });
      same(restarted);
      writeMore(restarted, world, 1);
      same(restarted);

      // A torn last line: the next append starts on a fresh line, and every place after it counts the fragment.
      const project = restarted.allProjects().find((p) => restarted.threadIds().some((id) => restarted.message(id)?.project_id === p.id))!;
      const messages = join(dataDir, "inbox", INBOX_PROJECTS_DIR, project.key, MESSAGES_FILE);
      appendFileSync(messages, '{"v":1,"seq":');
      const torn = InboxStore.open(dataDir, { now: world.now });
      writeMore(torn, world, 2);
      same(torn);
      same(InboxStore.open(dataDir, { now: world.now }));

      // A file out of seq order: the store reads every line again, sorted, and the places still point at each line.
      writeFileSync(messages, `${readFileSync(messages, "utf8").split("\n").filter(Boolean).reverse().join("\n")}\n`);
      same(InboxStore.open(dataDir, { now: world.now }));
    }),
    { numRuns: 4 },
  );
}, 180_000);
