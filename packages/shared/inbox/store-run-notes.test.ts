/**
 * The report of a command the person ran (or a secret they saved) reaches the agent and is never a message anyone
 * sees (core inbox-run-note.ts). What regresses: the report listed in the thread, counted in "N messages", taken as
 * the row's last line or time, or found by search; the agent not getting it, or getting it twice; the notes 0.29.38
 * and 0.29.39 already wrote still drawn; the "Don't ask again" note (also `run_note`) hidden with them.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxRunReportText, inboxSecretSavedText } from "@plannotator/core/inbox-run-guide";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxSearchIndex } from "./search";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const START = Date.parse("2026-12-17T09:00:00.000Z");
const AGENT: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_a", name: null };

const report = (command: string, i: number) =>
  inboxRunReportText({
    title: "Set up the docs",
    command,
    action: { position: 0, prompt: "Set up the docs" },
    folder: "~/harbor",
    outcome: "exited",
    exit_code: 0,
    signal: null,
    duration_ms: 400 + i,
    tail: [`zebrafinch step ${i} ok`],
    total_lines: 1,
    waited_for_input: false,
  });

test("three runs' reports go to the agent once each, and the thread, its row and search show none of them", async () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-run-notes-"));
  roots.push(dir);
  const clock = { now: START };
  const store = InboxStore.open(dir, { now: () => new Date(clock.now) });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const asked = store.sendMessage({ project_id: project.id, author: AGENT, body: "Run the three setup scripts, then tell me." }).message;
  const before = store.listRow(asked.thread_id)!;

  const notes = ["./scripts/sync.sh", "./scripts/link.sh", "./scripts/sign-in.sh"].map((command, i) => {
    clock.now = START + (i + 1) * 1_000;
    return store.appendPersonNote(asked.id, report(command, i));
  });
  clock.now = START + 5_000;
  const secret = store.appendPersonNote(asked.id, inboxSecretSavedText("FERN_TOKEN", false));
  // The "Don't ask again" note is the person's word to the agent, drawn as before.
  const dontAsk = store.appendPersonNote(asked.id, 'The person doesn\'t want to be asked "Deploy now?" again.');

  // The agent gets each report, once.
  const pending = store.pendingReplies("ses_a").map((m) => m.id);
  for (const note of [...notes, secret]) expect(pending.filter((id) => id === note.id)).toEqual([note.id]);

  // Nobody sees them: not in the thread, nor counted, nor the row's last line or time.
  const listed = store.thread(asked.thread_id)!.messages.map((m) => m.id);
  expect(listed).toEqual([asked.id, dontAsk.id]);
  // An agent that is not woken reads the thread: they are there for it.
  expect(store.agentThread(asked.thread_id, "ses_a")!.messages.map((m) => m.id)).toEqual([asked.id, ...notes.map((n) => n.id), secret.id, dontAsk.id]);
  const row = store.listRow(asked.thread_id)!;
  expect(row.message_count).toBe(before.message_count + 1);
  expect(row.latest_preview ?? "").not.toContain("Command you asked");

  // Nor found by search.
  const index = new InboxSearchIndex(store);
  await index.ensureBuilt();
  const found = (q: string) => Object.values(index.search({ q }).totals ?? {}).reduce((a, b) => a + b, 0);
  expect(found("setup")).toBeGreaterThan(0);
  expect(found("zebrafinch")).toBe(0);

  // A restart reads them the same: still owed to the agent once, still not listed.
  const again = InboxStore.open(dir, { now: () => new Date(clock.now) });
  expect(again.thread(asked.thread_id)!.messages.map((m) => m.id)).toEqual([asked.id, dontAsk.id]);
  expect(again.pendingReplies("ses_a").filter((m) => notes.some((n) => n.id === m.id)).length).toBe(3);
});

test("a run's report written last leaves the row on the last message the person sees, with its time and tick", () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-run-row-"));
  roots.push(dir);
  const clock = { now: START };
  const store = InboxStore.open(dir, { now: () => new Date(clock.now) });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const asked = store.sendMessage({ project_id: project.id, author: AGENT, body: "Run the setup script, then tell me." }).message;
  clock.now = START + 1_000;
  const reply = store.sendReply(asked.id, { idempotency_key: "r1", words: "Running it now." }).reply!;
  const before = store.listRow(asked.thread_id)!;
  expect(before.latest_preview).toContain("Running it now");

  clock.now = START + 60_000;
  store.appendPersonNote(asked.id, report("./scripts/sync.sh", 0));
  const row = store.listRow(asked.thread_id)!;
  expect(row.latest_preview).toBe(before.latest_preview);
  expect(row.last_at).toBe(reply.created_at);
  expect(row.sent).toEqual(before.sent);
  expect(row.section).toBe(before.section);
});
