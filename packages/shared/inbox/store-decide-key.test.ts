/**
 * A window reads `/decisions` again only when a row's `decide_key` moves. What this catches: anything a card shows that
 * can move while every key stands still, so a window keeps an old card: a question answered, reopened or picked in
 * another window, an action marked, a thread or project renamed, combined or archived, a snooze, a session that ended, a
 * folder whose repo is found later.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeRunner, random, SESSIONS, storeChanges } from "../../../tests/helpers/inbox-random-changes";
import { InboxStore } from "./store";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
  test(`the decisions move only with a row's key, over random changes (seed ${seed})`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-decide-key-"));
    dirs.push(dir);
    let clock = Date.parse("2026-12-24T12:00:00Z");
    const store = InboxStore.open(join(dir, "data"), { now: () => new Date(clock) });
    const next = random(seed);
    const live = new Set(SESSIONS);
    store.setDeliveryPresence({ connection: () => null, askerLive: (session: string) => live.has(session) } as never);
    const repos = new Map<string, { display: string; host: string } | null>();
    store.setProjectRepo((root) => repos.get(root));
    const { changes, counted } = storeChanges({ next, store: () => store, now: () => new Date(clock), dir, seed });
    const change = changeRunner(changes, next, new Map());
    const look = () => {
      const away = store.snoozedThreads();
      return {
        keys: JSON.stringify(store.listRows().filter((row) => row.decide_key && !away.has(row.thread_id)).map((row) => [row.thread_id, row.decide_key]).sort()),
        answer: JSON.stringify(store.openDecisions({ without: away })),
      };
    };
    let before = look();
    let moved = 0;
    let still = 0;
    for (let i = 0; i < 1_500; i++) {
      clock += 1_000 + Math.floor(next() * 60_000);
      let did = "a session comes or goes";
      if (next() < 0.05) {
        const session = SESSIONS[Math.floor(next() * SESSIONS.length)]!;
        if (!live.delete(session)) live.add(session);
      } else if (store.allProjects().length > 0 && next() < 0.05) {
        did = "a folder's repo is found or changes";
        const projects = store.allProjects();
        const { root } = projects[Math.floor(next() * projects.length)]!;
        repos.set(root, next() < 0.3 ? null : { display: `acme/${i}`, host: "github.com" });
        store.repoChanged(root);
      } else did = await change();
      counted();
      const now = look();
      if (now.answer !== before.answer) {
        moved += 1;
        if (now.keys === before.keys) throw new Error(`step ${i} (${did}) moved the decisions and no key`);
      } else if (now.keys === before.keys) still += 1;
      before = now;
    }
    expect(moved).toBeGreaterThan(50);
    expect(still).toBeGreaterThan(100);
  }, 60_000);
}
