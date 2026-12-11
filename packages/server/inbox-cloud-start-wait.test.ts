import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_CLOUD_START_WAIT_MS, createInboxCloudAgents, type InboxCloudAgent } from "./inbox-cloud-agents";
import type { InboxStore } from "./inbox-store";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const parent: InboxCloudAgent = { session: "cloud.000000000001", name: "Claude Code (Cloud)", preset: "claude-environment", url: null, key: null, project_id: null, created_at: "2026-12-01T00:00:00.000Z", key_set_at: null, key_rejected_at: null };

test.each<{ name: string; waitedMs: number; same: boolean }>([
  { name: "within the wait, a timed-out start's thread keeps its reservation", waitedMs: INBOX_CLOUD_START_WAIT_MS - 1, same: true },
  { name: "past the wait, a timed-out start's thread gets a new reservation", waitedMs: INBOX_CLOUD_START_WAIT_MS, same: false },
])("$name", ({ waitedMs, same }) => {
  const dataDir = mkdtempSync(join(tmpdir(), "start-wait-"));
  dirs.push(dataDir);
  let clock = Date.parse("2026-12-10T00:00:00.000Z");
  const agents = createInboxCloudAgents({ store: {} as InboxStore, dataDir, now: () => new Date(clock) });
  const first = agents.reserve(parent, "msg_thread", "/repo", "Thread");
  agents.startTimedOut(first.session);
  clock += waitedMs;
  const next = agents.reserve(parent, "msg_thread", "/repo", "Thread");
  expect(next.session === first.session).toBe(same);
});
