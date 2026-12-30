/**
 * Your own Inbox's usage numbers for the last 7 finished UTC days, on this
 * computer only: the version-4 "keeping up" facts (open, waiting and idle threads, time
 * to answer, how cards were answered, questions withdrawn, agents' messages
 * that ask nothing, hours with an answer) and the Inbox's counts the usage
 * report already has, each as the raw count and as the bucket a report would
 * send. Numbers only: no message text, title, project or name is printed.
 *
 *   bun scripts/inbox-usage-week.ts            # the data dir Plannotator uses
 *   PLANNOTATOR_DATA_DIR=/some/dir bun scripts/inbox-usage-week.ts
 *
 * Read-only for your store: its log is read through a log that refuses every
 * write, and the store's side files (pins, drafts, snoozes, tag marks) point
 * at an empty scratch folder in the OS temp dir, so nothing under the data dir
 * is written. Those side files are not read, so unsent drafts, pinned
 * artifacts and tag marks are not shown; nor are linked computers, phones, the
 * switches, or the counts only a window keeps. Sends nothing.
 */
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { USAGE_KEEPING_UP_FACTS, usageFact, usageValueOf } from "../packages/core/usage-metrics";
import { inboxUsageFacts } from "../packages/server/inbox-usage-facts";
import { inboxKeepingUp, keepingUpFacts } from "../packages/server/inbox-usage-keeping-up";
import { getPlannotatorDataDir } from "../packages/shared/data-dir";
import { jsonlInboxLog } from "../packages/shared/inbox/store-log/jsonl-log";
import type { InboxLog } from "../packages/shared/inbox/store-log/log";
import { InboxStore } from "../packages/shared/inbox/store";

const DAY_MS = 86_400_000;

/** The store's log, read only: every write throws (and so never happens). */
function readOnlyLog(realInboxDir: string): () => InboxLog {
  const log = jsonlInboxLog(realInboxDir);
  const refuse = (): never => {
    throw new Error("inbox-usage-week is read-only");
  };
  return () => ({
    seqFloor: () => log.seqFloor(),
    replay: (apply, options) => log.replay(apply, options),
    keyTaken: (key) => log.keyTaken(key),
    cardLines: (project, cardId) => log.cardLines(project, cardId),
    usage: (project, onLine) => log.usage(project, onLine),
    append: refuse,
    createProject: refuse,
    deleteThreads: refuse,
    deleteProject: refuse,
  });
}

/** Facts the store's side files or another process hold: not shown. */
const NOT_READ = new Set(["inbox.drafts.open", "inbox.artifacts.pinned", "inbox.tags.marked", "inbox.devices.computers", "inbox.devices.phones"]);

/** The text the script prints for `dataDir`'s Inbox, the 7 UTC days before the day of `now`. */
export function inboxUsageWeekText(dataDir: string, now: number = Date.now()): string {
  const real = join(dataDir, "inbox");
  if (!existsSync(real)) return `No Inbox store in ${dataDir}.\n`;
  const scratch = mkdtempSync(join(tmpdir(), "inbox-usage-week-"));
  // Opened at `now`: the per-day counts keep the days a report on `now` asks (usageCountsFrom).
  const store = InboxStore.open(scratch, { log: readOnlyLog(real), now: () => new Date(now) });
  const today = Date.parse(`${new Date(now).toISOString().slice(0, 10)}T00:00:00Z`);
  const days = Array.from({ length: 7 }, (_, i) => new Date(today - (7 - i) * DAY_MS).toISOString().slice(0, 10));
  const deps = { store, config: () => ({}), links: () => [], devices: () => [], budgetMs: 60_000 };

  const rows = new Map<string, string[]>();
  const cell = (path: string, text: string) => {
    const row = rows.get(path) ?? [];
    row.push(text);
    rows.set(path, row);
  };
  for (const day of days) {
    const facts = inboxUsageFacts(day, deps);
    const k = inboxKeepingUp(day, store.usageDayInput());
    const raw = keepingUpFacts(k);
    for (const def of USAGE_KEEPING_UP_FACTS) {
      const shown = def.path === "inbox.messages.ask_nothing" ? `${k.askNothing}/${k.agentMessages}` : String(raw[def.path]);
      cell(def.path, `${shown} ${usageValueOf(def, raw[def.path]!)}`);
    }
    for (const [path, n] of Object.entries(facts)) {
      const def = usageFact(path);
      if (!def || def.kind !== "bucket" || def.computed || NOT_READ.has(path)) continue;
      cell(path, `${n} ${usageValueOf(def, n)}`);
    }
  }

  const name = (path: string) => path.replace(/^inbox\./, "");
  const width = Math.max(...[...rows.keys()].map((p) => name(p).length)) + 2;
  const col = Math.max(14, ...[...rows.values()].flat().map((c) => c.length + 2));
  const line = (label: string, cells: string[]) => `${label.padEnd(width)}${cells.map((c) => c.padEnd(col)).join("")}`.trimEnd();
  const out = [
    `Inbox usage on this computer, UTC days ${days[0]} to ${days.at(-1)}: each cell is the count, then the bucket a report sends. Nothing is sent.`,
    "",
    line("", days.map((d) => d.slice(5))),
    "Keeping up (report version 4)",
    ...USAGE_KEEPING_UP_FACTS.map((f) => line(`  ${name(f.path)}`, rows.get(f.path) ?? [])),
    "Counts the report already has",
    ...[...rows.keys()].filter((p) => !usageFact(p)?.computed).map((p) => line(`  ${name(p)}`, rows.get(p)!)),
    "",
    "ask_nothing is agents' messages that asked nothing / all agents' messages that day (under 10: few).",
  ];
  return `${out.join("\n")}\n`;
}

if (import.meta.main) process.stdout.write(inboxUsageWeekText(getPlannotatorDataDir()));
