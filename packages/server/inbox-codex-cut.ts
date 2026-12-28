/**
 * Whether Codex got an item whose `codex queue` call an Inbox never saw end (it was killed, or stopped, in between).
 *
 * Codex holds the item in its queue until a turn starts with it, then records it as that turn's words in the thread's
 * rollout. So the queue is asked first and the record read after it: an item on its way from one to the other is
 * missed by neither. What makes a "no" wrong is waited for, as `unknown`:
 * - the call itself outlives a killed Inbox, and may still queue the item: no process with it runs any more;
 * - Codex takes an item off its queue once its turn started, and records the words later (its MCP servers start, and a
 *   full thread is compacted, first): no turn is open whose words are not recorded, nor began and ended so since the claim.
 * The claim's time and Codex's are one clock, which may have been set back in between: the words are looked for in the
 * whole record, and an open turn counts whenever it says it began. (A record older than its claim says nothing by
 * itself: that is every reply to a thread nobody has open.)
 */

import { existsSync, createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import type { AgentEnvironment } from "./inbox-agents";
import { codexRequest } from "./inbox-codex-unqueue";

export type CodexHas = { has: "queued"; id: string | null } | { has: "taken" } | { has: "no" } | { has: "unknown" };

/** The most items Codex queues for one thread (codex-rs `MAX_QUEUE_ITEMS`): one page holds them all. */
const QUEUE_PAGE = 100;
const OUTPUT_CAP = 32 * 1024 * 1024;
/** A folder's time and Codex's clock may differ by a tick. */
const CLOCK_SLACK_MS = 1_000;
const STEP_BACK_BYTES = 4 * 1024 * 1024;

/** Whether `words` are the wake of `itemId`: its first line ends with the id, which later wakes only mention further down. */
const isItem = (words: unknown, itemId: string): boolean => {
  const first = typeof words === "string" ? words.split("\n", 1)[0]!.trimEnd() : "";
  return first.startsWith("Plannotator Inbox: ") && first.endsWith(`(${itemId})`);
};
const texts = (content: unknown): unknown[] => (Array.isArray(content) ? content.map((part) => (part as { text?: unknown } | null)?.text) : []);

/** Whether a `codex queue` with the item still runs; null when the processes cannot be listed. */
async function stillQueueing(environment: AgentEnvironment, thread: string, itemId: string, signal: AbortSignal): Promise<boolean | null> {
  const ps = ["/bin/ps", "/usr/bin/ps"].find((path) => existsSync(path)) ?? "ps";
  const run = await environment.run([ps, "-axww", "-o", "args="], { timeoutMs: 10_000, signal, outputCap: OUTPUT_CAP });
  if (run.exitCode !== 0 || run.timedOut || run.stdout.trim() === "" || run.stdout.length >= OUTPUT_CAP) return null;
  return run.stdout.split("\n").some((line) => line.includes(`--thread=${thread}`) && line.includes(`(${itemId})`));
}

/** Codex's queue: the item in it, not in it (null), or no whole answer. */
async function queueHolds(environment: AgentEnvironment, cli: string, thread: string, itemId: string, signal: AbortSignal): Promise<{ id: string | null } | null | "unknown"> {
  const answer = await codexRequest(environment, cli, "thread/queue/list", { threadId: thread, limit: QUEUE_PAGE }, signal, 30_000, OUTPUT_CAP);
  const { data, nextCursor } = (answer?.result ?? {}) as { data?: unknown; nextCursor?: unknown };
  if (!Array.isArray(data)) return "unknown";
  const held = (data as { id?: unknown; input?: unknown }[]).find((one) => texts(one?.input).some((text) => isItem(text, itemId)));
  if (held) return { id: typeof held.id === "string" ? held.id : null };
  return nextCursor ? "unknown" : null;
}

/** Where the item is first named, by bytes; -1: nowhere. */
async function firstNamed(file: string, size: number, itemId: string): Promise<number> {
  for (let at = 0; at < size; at += STEP_BACK_BYTES) {
    const found = Buffer.from(await Bun.file(file).slice(at, at + STEP_BACK_BYTES + itemId.length).arrayBuffer()).indexOf(itemId);
    if (found >= 0) return at + found;
  }
  return -1;
}

/** Where to start reading, line by line: a rollout runs to hundreds of MB, so before its first naming of the item and the claim (`since`), not at its start. */
async function startOf(file: string, size: number, itemId: string, since: number): Promise<number> {
  const named = await firstNamed(file, size, itemId);
  const recent = await claimedAt(file, size, since);
  return named < 0 ? recent : Math.max(0, Math.min(recent, named - 64 * 1024));
}

/** At least the record's last STEP_BACK_BYTES, and back to `since` by its own times. */
async function claimedAt(file: string, size: number, since: number): Promise<number> {
  for (let at = size - STEP_BACK_BYTES; at > 0; at -= STEP_BACK_BYTES) {
    const stamp = /\n\{"timestamp":"([^"]+)"/.exec(await Bun.file(file).slice(at, at + 64 * 1024).text())?.[1];
    if (stamp && Date.parse(stamp) < since) return at;
  }
  return 0;
}

/** What the thread's rollout says of the item since its claim (`since`, ms). */
export async function codexRecordSays(file: string, itemId: string, since: number): Promise<"taken" | "no" | "unknown"> {
  let unread = false;
  let recent = false;
  let turn: "none" | "open" | "ended" = "none";
  try {
    const { size } = await stat(file);
    if (size === 0) return "unknown";
    const start = await startOf(file, size, itemId, since - 60_000);
    let partial = start > 0;
    for await (const line of createInterface({ input: createReadStream(file, { start, end: size - 1 }), crlfDelay: Infinity })) {
      if (partial) {
        partial = false;
        continue;
      }
      const named = line.includes(itemId);
      if (!named && !/"(?:task_started|turn_started|task_complete|turn_complete|turn_aborted|user_message|UserMessage)"/.test(line)) continue;
      let record: { timestamp?: unknown; type?: unknown; payload?: { type?: unknown; role?: unknown; content?: unknown; message?: unknown; item?: { type?: unknown; content?: unknown } } };
      try {
        record = JSON.parse(line);
      } catch {
        unread ||= named;
        continue;
      }
      const said = record.payload;
      const prompt = record.type === "event_msg" && (said?.type === "user_message" || (said?.type === "item_completed" && said.item?.type === "UserMessage"));
      const words = prompt ? [said!.message, ...texts(said!.item?.content)] : record.type === "response_item" && said?.type === "message" && said.role === "user" ? texts(said.content) : [];
      if (named && words.some((text) => isItem(text, itemId))) return "taken";
      if (prompt) turn = "none";
      else if (record.type !== "event_msg") continue;
      else if (said?.type === "task_started" || said?.type === "turn_started") {
        turn = "open";
        recent = Date.parse(String(record.timestamp)) >= since - CLOCK_SLACK_MS;
      } else if (turn === "open") turn = "ended";
    }
  } catch {
    return "unknown";
  }
  return unread || turn === "open" || (turn === "ended" && recent) ? "unknown" : "no";
}

export async function codexHasItem(options: {
  environment: AgentEnvironment;
  cli: string;
  thread: string;
  itemId: string;
  /** When the item was claimed (ms). */
  since: number;
  /** The thread's rollouts. */
  files: () => AsyncIterable<string>;
  signal: AbortSignal;
}): Promise<CodexHas> {
  const { environment, cli, thread, itemId, since, signal } = options;
  if ((await stillQueueing(environment, thread, itemId, signal)) !== false) return { has: "unknown" };
  const held = await queueHolds(environment, cli, thread, itemId, signal);
  if (held !== null && held !== "unknown") return { has: "queued", id: held.id };
  const said = new Set<string>();
  for await (const file of options.files()) said.add(await codexRecordSays(file, itemId, since));
  if (said.has("taken")) return { has: "taken" };
  return { has: held === null && said.size === 1 && said.has("no") ? "no" : "unknown" };
}
