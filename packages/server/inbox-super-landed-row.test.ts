/**
 * A curated super thread's list row says `super.landed` only for an event no agent read (the fail-safe brought it as
 * it is). What this catches: the agent's bring, or the person's own Bring to Inbox, marked as landed (it would move
 * out of "Brought to you"), or a fail-safe event not marked. Store and engine in process, a temp data dir; no server.
 */
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxSuperIncomingEvent } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxSuperThreads } from "./inbox-super";

const event = (i: number): InboxSuperIncomingEvent => ({
  source: "github",
  external_key: `gh:acme/harbor#${i}`,
  version: `2026-12-09T12:0${i}:00.000Z`,
  title: `PR #${i}: Fix the uploader`,
  body: `PR #${i} wants your review.`,
  repo: "acme/harbor",
  url: `https://github.com/acme/harbor/pull/${i}`,
  occurred_at: `2026-12-09T12:0${i}:00.000Z`,
  reason: "review_requested",
});

test("only a fail-safe event's row is landed; the agent's and the person's brings are not", async () => {
  const dir = mkdtempSync(join(tmpdir(), "super-landed-row-"));
  const store = InboxStore.open(dir);
  let nowMs = Date.parse("2026-12-09T12:00:00.000Z");
  const ids: string[] = [];
  const engine = createInboxSuperThreads({
    dataDir: dir,
    store,
    on: () => true,
    resolveProject: async (p) => store.ensureProject({ name: "harbor", root: p }),
    curateSessionBatchMs: 60_000,
    curateTimeoutMs: 10 * 60_000,
    curateSessionDeliver: async ({ promptText }) => {
      for (const m of promptText.matchAll(/"event_id":\s*"(sev_[^"]+)"/g)) ids.push(m[1]!);
      return { ok: true };
    },
    now: () => nowMs,
  });
  try {
    const row = await engine.create({ name: "Harbor PRs", triggers: [{ kind: "github", repos: ["acme/harbor"] }], reach: "needs_me", reader: { kind: "session", host: "claude-code", session: "ses-live" }, prompt: "Reviews." });
    engine.ingest(row.id, [event(1)]);
    await Bun.sleep(5);
    engine.ingest(row.id, [event(2), event(3)]);
    await Bun.sleep(5);
    nowMs += 61_000;
    await engine.curator.tick();
    expect(ids.length).toBe(3);
    const [one, two] = ids as [string, string, string];
    const agent = engine.applyVerdict({ action: "bring", event_id: one, why: "Needs your review." }).thread_id!;
    engine.applyVerdict({ action: "quiet", event_id: two, why: "A bot bump." });
    const person = engine.promoteQuiet(row.id, two).thread_id;
    nowMs += 11 * 60_000;
    await engine.curator.tick();
    const rows = store.listRows();
    expect(rows.length).toBe(3);
    const landed = rows.filter((r) => r.super?.landed).map((r) => r.thread_id);
    expect(landed.length).toBe(1);
    expect(landed).not.toContain(agent);
    expect(landed).not.toContain(person);
  } finally {
    engine.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
