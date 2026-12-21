/**
 * The record directory, the message indexes and the thread summaries (`InboxStore.kept()`) say what today's maps and
 * scans say, on generated Inboxes with deletions: while written, after a restart, after more writes, and after a
 * torn last line.
 *
 * The failures this guards: a directory entry that points at another line, seq or thread; an index a line forgot to
 * update; a summary a line changed without dropping it. Once reads move onto them, each serves a wrong record, sends
 * twice or never, or draws a wrong row.
 */
import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { InboxError, MESSAGES_FILE, INBOX_PROJECTS_DIR } from "../schema";
import { InboxStore } from "../store";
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

/** Replies with questions, picks, a Send, looks, archives and a comment, each after every summary was worked out. */
function writeMore(store: InboxStore, world: InboxWorld, round: number): void {
  const threads = store.threadIds();
  for (let i = 0; i < 10; i++) {
    summarize(store);
    const root = store.message(threads[(i * 7 + round) % threads.length]!)!;
    const agent = world.agents[i % world.agents.length]!;
    refused(() => store.sendMessage({ project_id: root.project_id, author: agent, body: `more ${round}.${i}\n\n:::question\nShip ${i}?\n\n- [ ] Yes\n- [ ] No\n:::`, reply_to: root.id, idempotency_key: `more-${round}-${i % 4}` }));
    summarize(store);
    const last = store.threadMessageIds(root.id).at(-1)!;
    const open = store.questionsOf(last).filter((q) => q.state === "open" && q.kind !== "action");
    if (open.length > 0) refused(() => store.savePicks(last, open.map((q) => ({ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["Yes"] } }))));
    summarize(store);
    if (i % 3 === 0) refused(() => store.sendReply(last, { words: "go", questions: store.questionsOf(last).filter((q) => q.state === "picked").map((q) => ({ key: q.key, revision: q.revision })), idempotency_key: `more-send-${round}-${i}` }));
    summarize(store);
    if (i % 4 === 1) refused(() => store.markSeen(root.id));
    if (i % 4 === 2) refused(() => store.resolveThread(root.id, true, "person"));
    if (i % 5 === 3) refused(() => store.saveMessageAnnotation(last, { id: `more-c-${round}-${i}`, type: "COMMENT", originalText: "more", text: "a note" }));
  }
}

test("the kept structures say what today's maps say, written, restarted and torn", () => {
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

      const restarted = InboxStore.open(dataDir, { now: world.now });
      same(restarted);
      writeMore(restarted, world, 1);
      same(restarted);

      // A torn last line: the next append starts on a fresh line, and every place after it counts the fragment.
      const project = restarted.allProjects().find((p) => restarted.threadIds().some((id) => restarted.message(id)?.project_id === p.id))!;
      appendFileSync(join(dataDir, "inbox", INBOX_PROJECTS_DIR, project.key, MESSAGES_FILE), '{"v":1,"seq":');
      const torn = InboxStore.open(dataDir, { now: world.now });
      writeMore(torn, world, 2);
      same(torn);
      same(InboxStore.open(dataDir, { now: world.now }));
    }),
    { numRuns: 4 },
  );
}, 180_000);
