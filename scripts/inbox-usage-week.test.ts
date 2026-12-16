/**
 * scripts/inbox-usage-week.ts on a scratch store. Guards: it prints the right
 * raw counts and buckets for each day; it prints no word of the store; and it
 * writes nothing under the data dir (every file's size and time unchanged,
 * nothing added).
 */
import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "../packages/shared/inbox/store";
import { inboxUsageWeekText } from "./inbox-usage-week";

const SECRET = "Ada Novak harbor ledger";

/** Every file and folder under `dir`, with its size and modification time. */
function snapshot(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    const s = statSync(path);
    out.push(`${path} ${s.isDirectory() ? "dir" : s.size} ${s.mtimeMs} ${s.mode}`);
    if (s.isDirectory()) snapshot(path, out);
  }
  return out;
}

test("prints each day's counts and buckets for the local store, no words, and writes nothing under the data dir", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "inbox-usage-week-test-"));
  let clock = Date.parse("2026-11-19T10:00:00Z");
  const store = InboxStore.open(dataDir, { now: () => new Date(clock) });
  const project = store.ensureProject({ name: SECRET, root: "/src/harbor" });
  const agent = { kind: "agent" as const, host: "claude-code", session: "ses_secret", name: null };
  // A thread that goes quiet on the 19th: idle on the 30th (11 days).
  store.sendMessage({ project_id: project.id, author: agent, subject: SECRET, body: SECRET, reply_to: null, thread: "quiet" });
  // A thread on the 30th: an agent message with a question, one without, and the person's reply at 11:00.
  clock = Date.parse("2026-11-30T10:00:00Z");
  const root = store.sendMessage({ project_id: project.id, author: agent, subject: SECRET, body: `${SECRET}\n\n:::question\nWhich ${SECRET}?\n\n- [ ] Alpha\n- [ ] Beta\n:::`, reply_to: null, thread: "busy" }).message;
  clock = Date.parse("2026-11-30T10:30:00Z");
  const second = store.sendMessage({ project_id: project.id, author: agent, subject: null, body: SECRET, reply_to: root.id, thread: null }).message;
  clock = Date.parse("2026-11-30T11:00:00Z");
  store.sendReply(second.id, { words: SECRET, idempotency_key: "week-test-reply" });

  const before = snapshot(dataDir);
  const text = inboxUsageWeekText(dataDir, Date.parse("2026-12-01T09:00:00Z"));
  expect(snapshot(dataDir)).toEqual(before);

  const row = (name: string) => text.split("\n").find((l) => l.trimStart().startsWith(`${name} `))?.trim().split(/\s{2,}/);
  // Columns: the label, then 11-24 … 11-30 (the last is the 30th).
  expect(text).toContain("UTC days 2026-11-24 to 2026-11-30");
  expect(row("threads.open")?.at(-1)).toBe("2 1-5");
  expect(row("threads.open")?.[1]).toBe("1 1-5"); // the 24th: only the quiet thread existed
  expect(row("threads.idle_7d")?.at(-1)).toBe("1 1-5");
  expect(row("threads.idle_7d")?.[1]).toBe("0 0"); // the 24th: 5 days quiet
  expect(row("messages.ask_nothing")?.at(-1)).toBe("1/2 few");
  expect(row("answer_hours")?.at(-1)).toBe("1 1-3");
  expect(row("questions.asked")?.at(-1)).toBe("1 1");
  expect(row("threads.new")?.at(-1)).toBe("1 1");
  for (const word of ["Ada", "harbor", "ledger", "Alpha", "ses_secret", "/src"]) expect(text).not.toContain(word);
});

test("no Inbox store: says so and writes nothing", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "inbox-usage-week-test-"));
  expect(inboxUsageWeekText(dataDir)).toContain("No Inbox store");
  expect(readdirSync(dataDir)).toEqual([]);
});
