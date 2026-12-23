/**
 * A super thread's delete and the window's Undo (`restore`): the record comes back as it was, switch included, with
 * its ledger (its counts, quiet entries, what it has seen); a day on, a prune takes a deleted one's ledger. A temp data dir, an injected GitHub token and fetch: no real gh, no network, no Inbox.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import type { GitHubNotificationApiItem } from "./inbox-super-github";
import { createInboxSuperThreads } from "./inbox-super";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const ITEMS: GitHubNotificationApiItem[] = [
  {
    id: "n1",
    unread: true,
    reason: "review_requested",
    updated_at: "2026-12-08T12:00:00Z",
    subject: { title: "Fix the harbor build", url: "https://api.github.com/repos/acme/harbor/pulls/1", type: "PullRequest" },
    repository: { full_name: "acme/harbor" },
  },
];

function world() {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-super-restore-")));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const clock = { now: Date.parse("2026-12-08T12:00:00.000Z") };
  const store = InboxStore.open(dataDir);
  const engine = createInboxSuperThreads({
    dataDir,
    store,
    on: () => true,
    resolveProject: async (p) => store.ensureProject({ name: "harbor", root: p }),
    githubToken: async () => ({ token: "gho_test", via: "env" }),
    githubFetch: async () => new Response(JSON.stringify(ITEMS), { status: 200 }),
    now: () => clock.now,
  });
  cleanups.push(() => engine.stop());
  return { dataDir, clock, store, engine };
}

test("Undo brings a deleted super thread back as it was, its counts too", async () => {
  const { store, engine } = world();
  const row = await engine.create({ name: "harbor PRs", triggers: [{ kind: "github" }], reach: "every", grouping: "per_item" });
  await engine.pollNow(row.id);
  expect(store.listRows()).toHaveLength(1);
  const before = store.scheduledThread(row.id)!;
  const counts = engine.ledger.counts(row.id);
  expect(counts.surfaced).toBe(1);

  engine.remove(row.id);
  expect(store.scheduledThread(row.id)).toBeNull();
  const back = engine.restore(row.id);
  expect(back.id).toBe(row.id);
  const { updated_at: _a, ...was } = before;
  const { updated_at: _b, ...now } = store.scheduledThread(row.id)!;
  expect(now).toEqual(was);
  expect(engine.ledger.counts(row.id)).toEqual(counts);
});

test("a deleted one's ledger stays a day for the Undo (a late one comes back whole), and a prune past that takes it", async () => {
  const { dataDir, clock, engine } = world();
  const row = await engine.create({ name: "quill-docs mentions", triggers: [{ kind: "github" }], reach: "every", grouping: "per_item" });
  await engine.pollNow(row.id);
  const ledgerDir = join(dataDir, "inbox", "super", row.id);
  expect(existsSync(ledgerDir)).toBe(true);
  engine.remove(row.id);
  engine.tick();
  expect(existsSync(ledgerDir)).toBe(true);
  const counts = engine.ledger.counts(row.id);
  // An Undo held for a computer that was away lands hours later: what it has seen and its counts are still there.
  clock.now += 7 * 60 * 60 * 1000;
  engine.tick();
  expect(existsSync(ledgerDir)).toBe(true);
  engine.restore(row.id);
  expect(engine.ledger.counts(row.id)).toEqual(counts);
  engine.remove(row.id);
  clock.now += 25 * 60 * 60 * 1000;
  engine.tick();
  expect(existsSync(ledgerDir)).toBe(false);
});
