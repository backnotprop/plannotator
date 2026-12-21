/**
 * The server's reads that once walked every thread (inbox-store-walks.ts) answer as those walks did, on generated
 * Inboxes, with every thread held and after every thread is evicted (one thread kept in memory), and the evicted
 * store reads only the threads that can change the answer.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isAgentAuthor } from "@plannotator/core/inbox-types";
import { splitInboxSkillsBlock } from "@plannotator/core/skill-reference-block";
import { revealGrillMeGap, type GrillMeTipQuestion } from "@plannotator/shared/inbox/grill-me-tip";
import { revealHeavyUse } from "@plannotator/shared/inbox/reveals";
import { routinesIntroGoodDays, routinesIntroSend } from "@plannotator/shared/inbox/routines-intro";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { writeInboxWorld } from "@plannotator/shared/inbox/store-log/world";
import type { InboxAgentWork } from "./inbox-combine-suggestions";
import { inboxAgentWork, inboxGrillMeGap, inboxHeavyUse, inboxRoutinesGoodDays } from "./inbox-store-walks";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const DAY = 86_400_000;
const READ_BACK = { maxThreads: 1, maxBytes: 0, idleMs: 0 };

/** The walks as they were before the indexes (packages/server/inbox.ts at 1e9d6b3b93). */
const walks = {
  heavy(store: InboxStore, now: Date) {
    const reads = function* () {
      for (const threadId of store.threadIds()) {
        const seen = store.message(threadId)?.person_seen_seq;
        if (typeof seen !== "number") continue;
        for (const id of store.threadMessageIds(threadId)) {
          const message = store.message(id);
          const seq = store.messageCursor(id);
          if (message?.author.kind === "agent" && seq !== null && seq <= seen) yield { threadId, at: message.created_at };
        }
      }
    };
    return revealHeavyUse(reads(), now);
  },
  grillMe(store: InboxStore) {
    return revealGrillMeGap({
      questions: (function* (): Generator<GrillMeTipQuestion> {
        for (const question of store.allQuestionRecords()) if (store.message(question.message_id)) yield question;
      })(),
      skills: (function* () {
        for (const threadId of store.threadIds())
          for (const id of store.threadMessageIds(threadId)) {
            const message = store.message(id);
            if (message?.author.kind !== "person" || !message.body.includes("**Skills referenced**")) continue;
            for (const skill of splitInboxSkillsBlock(message.body)?.skills ?? []) yield skill.name;
          }
      })(),
      texts: (function* () {
        for (const threadId of store.threadIds()) {
          const root = store.message(threadId);
          yield root?.subject;
          yield root?.thread_name;
          for (const id of store.threadMessageIds(threadId)) {
            const message = store.message(id);
            if (message?.author.kind === "agent") yield message.body;
          }
        }
      })(),
    });
  },
  goodDays(store: InboxStore) {
    return routinesIntroGoodDays(
      (function* () {
        for (const threadId of store.threadIds())
          for (const id of store.threadMessageIds(threadId)) {
            const message = store.message(id);
            if (message && routinesIntroSend(message)) yield message.created_at;
          }
      })(),
    );
  },
  agentWork(store: InboxStore, projectId: string) {
    const byProject = new Map<string, InboxAgentWork[]>();
    for (const threadId of store.threadIds())
      for (const id of store.threadMessageIds(threadId)) {
        const message = store.message(id);
        if (!message || !isAgentAuthor(message.author)) continue;
        byProject.set(message.project_id, [...(byProject.get(message.project_id) ?? []), { session: message.author.session, folder: message.base_path ?? null }]);
      }
    return store.projectGroup(projectId).flatMap((id) => byProject.get(id) ?? []);
  },
};

const sorted = (work: readonly InboxAgentWork[]) => work.map((w) => `${w.session}\u0000${w.folder}`).sort();

/** A generated Inbox, then two days of agent replies the person looks at, and agents sending from folders inside a project. */
function world(seed: number, grill: boolean) {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-store-walks-"));
  roots.push(dataDir);
  const written = writeInboxWorld({ dataDir, seed, steps: 260 });
  let clock = written.now().getTime();
  const store = InboxStore.open(dataDir, { now: () => new Date(clock) });
  const agent = written.agents[0]!;
  const threads = store.threadIds().slice(-14);
  for (const day of [1, 2]) {
    clock += DAY;
    for (const threadId of threads.slice(day === 1 ? 0 : 3)) {
      const root = store.message(threadId)!;
      clock += 60_000;
      try {
        store.sendMessage({ project_id: root.project_id, author: agent, body: grill ? "Ran the grill-me interview." : "Done.", reply_to: threadId, base_path: day === 1 ? "/work/web/app" : null });
        store.markSeen(threadId);
      } catch (error) {
        if (!(error instanceof InboxError)) throw error;
      }
    }
  }
  return { dataDir, now: () => new Date(clock), store, projects: written.projects };
}

const stores = (dataDir: string, now: () => Date) => {
  const held = InboxStore.open(dataDir, { now });
  const evicted = InboxStore.open(dataDir, { now, threadCache: READ_BACK });
  evicted.kept().cache.evictAll();
  return { held, evicted };
};

/** `read` on the evicted store, and how many threads it read from disk. */
function reading<T>(store: InboxStore, read: () => T): { value: T; reads: number } {
  const { cache } = store.kept();
  cache.evictAll();
  const before = cache.stats().reads;
  const value = read();
  return { value, reads: cache.stats().reads - before };
}

test.each([1, 7, 42, 1234])("seed %i: heavy use, the grill-me gap, good days and agent work answer as the walks did, and read only what can answer", (seed) => {
  for (const grill of [false, true]) {
    const w = world(seed, grill);
    const { held, evicted } = stores(w.dataDir, w.now);
    const total = held.threadIds().length;
    expect(total).toBeGreaterThan(20);

    for (const at of [w.now(), new Date(w.now().getTime() - DAY), new Date(w.now().getTime() + 6 * DAY), new Date(w.now().getTime() + 30 * DAY)]) {
      const expected = walks.heavy(held, at);
      expect(inboxHeavyUse(held, at)).toBe(expected);
      const { value, reads } = reading(evicted, () => inboxHeavyUse(evicted, at));
      expect(value).toBe(expected);
      const from = at.getTime() - 7 * DAY;
      const candidates = held.threadIds().filter((id) => held.rootSeenSeq(id) !== null && (held.agentLatestAt(id) ?? -Infinity) >= from).length;
      expect(reads).toBeLessThanOrEqual(candidates);
    }
    expect(walks.heavy(held, w.now())).toBe(true);

    const gap = walks.grillMe(held);
    expect(inboxGrillMeGap(held)).toBe(gap);
    const grilled = reading(evicted, () => inboxGrillMeGap(evicted));
    expect(grilled.value).toBe(gap);
    expect(grilled.reads).toBeLessThanOrEqual(new Set(held.grillMeMessages().map((m) => m.thread_id)).size);

    const goodDays = walks.goodDays(held);
    expect(inboxRoutinesGoodDays(held)).toBe(goodDays);
    const days = reading(evicted, () => inboxRoutinesGoodDays(evicted));
    expect(days).toEqual({ value: goodDays, reads: 0 });

    const workHeld = inboxAgentWork(held);
    const workEvicted = inboxAgentWork(evicted);
    for (const project of w.projects) {
      const expected = sorted(walks.agentWork(held, project.id));
      expect(sorted(workHeld(project.id))).toEqual(expected);
      const { value, reads } = reading(evicted, () => workEvicted(project.id));
      expect(sorted(value)).toEqual(expected);
      const own = new Set(held.projectGroup(project.id).flatMap((id) => [...held.agentProjectThreads(id)]));
      expect(reads).toBeLessThanOrEqual(own.size);
      // Kept until one of its threads changes: asked again, nothing is read.
      expect(reading(evicted, () => workEvicted(project.id)).reads).toBe(0);
    }
  }
});

test("the grill-me gap opens with three answers and no sign of grill-me, and a sign closes it, the same held and evicted", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-store-walks-gap-"));
  roots.push(dataDir);
  let clock = Date.parse("2026-10-01T09:00:00.000Z");
  const now = () => new Date((clock += 1000));
  const store = InboxStore.open(dataDir, { now });
  const project = store.ensureProject({ name: "web", root: "/work/web" });
  const author = { kind: "agent" as const, host: "claude-code", session: "ses_gap", name: null };
  const ask = (i: number) => {
    const sent = store.sendMessage({ project_id: project.id, author, subject: `Choice ${i}`, body: `Pick.\n\n:::question\nShip ${i}?\n\n- [ ] Yes\n- [ ] No\n:::` }).message;
    const q = store.questionsOf(sent.id)[0]!;
    store.savePicks(sent.id, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["Yes"] } as never }]);
    store.sendReply(sent.id, { idempotency_key: `r-${i}`, questions: [{ key: q.key, revision: q.revision + 1 }] });
    return sent;
  };
  for (let i = 0; i < 8; i++) store.sendMessage({ project_id: project.id, author, subject: `Note ${i}`, body: "Nothing to pick." });
  for (let i = 0; i < 3; i++) ask(i);
  const check = (expected: boolean) => {
    const { held, evicted } = stores(dataDir, () => new Date(clock));
    expect(walks.grillMe(held)).toBe(expected);
    expect(inboxGrillMeGap(held)).toBe(expected);
    const { value, reads } = reading(evicted, () => inboxGrillMeGap(evicted));
    expect(value).toBe(expected);
    expect(reads).toBeLessThanOrEqual(1);
  };
  check(true);
  const later = store.sendMessage({ project_id: project.id, author, subject: "Later", body: "Plain." }).message;
  store.sendReply(later.id, { idempotency_key: "skills", words: "Go.\n\n**Skills referenced** (the person is asking you to invoke these skills when acting on this reply):\n- `grill-me`" });
  check(false);
});
