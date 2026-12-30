/**
 * An agent-curated super thread's "brought to you" count (`counts.brought_today`): only the events its reading agent
 * brought. What this catches: events that landed as they are (the reader's session ended, or the person brought a
 * quiet one) counted as brought by the agent. The ledger alone, in a temp data dir; no server.
 */
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDayFileSuperLedger } from "./inbox-super-ledger";

test("brought_today counts only what the agent brought; today counts every event that reached the Inbox", () => {
  const ledger = createDayFileSuperLedger(mkdtempSync(join(tmpdir(), "super-brought-count-")));
  const at = new Date().toISOString();
  const event = (key: string) => ({ super_thread_id: "sch_harbor", source: "composio" as const, external_key: key, title: key, occurred_at: at });
  ledger.record({ ...event("a"), verdict: "surfaced", by: { agent: "claude-code", name: "Claude Code" } });
  ledger.record({ ...event("b"), verdict: "surfaced" });
  ledger.record({ ...event("c"), verdict: "surfaced" });
  const counts = ledger.counts("sch_harbor");
  expect(counts.today).toBe(3);
  expect(counts.brought_today).toBe(1);
});
