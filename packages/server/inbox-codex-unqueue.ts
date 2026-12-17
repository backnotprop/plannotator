/**
 * Takes an Inbox item back out of Codex's own queue once the thread has had it whole another way.
 *
 * `codex queue` puts the item in Codex's queue, which Codex starts as a turn only when the thread is idle. A busy
 * agent often reads the item itself first (read_thread), so the queued copy would run again when its long turn ends,
 * maybe an hour later and after a compaction, and lead the agent astray (the owner's report, 2026-12-17).
 *
 * Never lost beats never twice, so the copy goes only on proof that the thread had the whole item:
 * - the read showed it whole (`windowedThread`'s `whole`: its full text, its answers and comments with it), and its
 *   answer was small enough that Codex hands it to the model uncut (`codexAnswerFits`; Codex cuts long tool output
 *   in the middle);
 * - and Codex's own record of that call (the thread's rollout) holds the answer as the call's output
 *   (`codexRolloutShows`): it is in the thread's history, so the model has it. A read whose answer never got there
 *   (the call was cut, the turn stopped) proves nothing, and the copy runs as before.
 * Codex removes a queued item with `thread/queue/delete` on its app-server (the Codex app's "Send now" does the same);
 * the CLI has no command for it, so one short `codex app-server` takes the request. It works on a thread no Codex has
 * loaded, and the app sees the change in its queue.
 */

import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEnvironment } from "./inbox-agents";
import type { ToolResult } from "./inbox-mcp-result";

/** What `codex queue` prints on success (codex-rs `session_queue_commands.rs`): the queued item's own id. */
export function codexQueuedId(stdout: string): string | null {
  return /Queued message (\S+) for thread /.exec(stdout)?.[1] ?? null;
}

/** The most a read's answer may be (its text and its structured copy together) for Codex to hand it to the model whole. */
export const CODEX_WHOLE_ANSWER_BYTES = 8 * 1024;

export function codexAnswerFits(answer: ToolResult): boolean {
  const text = answer.content.map((part) => ("text" in part && typeof part.text === "string" ? part.text : "")).join("");
  const structured = answer.structuredContent ? JSON.stringify(answer.structuredContent) : "";
  return Buffer.byteLength(text) + Buffer.byteLength(structured) <= CODEX_WHOLE_ANSWER_BYTES;
}

/** The id Codex gave the tool call (`_meta.callId`), the one its rollout records the call's output under. */
export function codexCallIdOf(meta: unknown): string | null {
  const call = (meta as { callId?: unknown } | null | undefined)?.callId;
  return typeof call === "string" && call.trim() !== "" ? call : null;
}

/**
 * Whether the rollout, from byte `from` on, records `call`'s output carrying `itemId` (an interrupted call's stand-in
 * output does not carry it). `next`: where the next look starts (after the last whole line read).
 */
export async function codexRolloutShows(file: string, from: number, call: string, itemId: string): Promise<{ shown: boolean; next: number }> {
  let text: string;
  try {
    const bytes = new Uint8Array(await Bun.file(file).slice(from).arrayBuffer());
    const end = bytes.lastIndexOf(10) + 1;
    text = new TextDecoder().decode(bytes.subarray(0, end));
  } catch {
    return { shown: false, next: from };
  }
  const next = from + Buffer.byteLength(text);
  for (const line of text.split("\n")) {
    if (!line.includes(call) || !line.includes(itemId)) continue;
    try {
      const payload = (JSON.parse(line) as { payload?: { type?: unknown; call_id?: unknown } }).payload;
      if (payload?.type === "function_call_output" && payload.call_id === call) return { shown: true, next };
    } catch {
      // Not a record.
    }
  }
  return { shown: false, next };
}

/** How a removal went: taken out, no longer held (Codex had started it, or it was gone), a Codex without the request, or no answer. */
export type CodexUnqueued = "deleted" | "gone" | "unsupported" | "failed";

/**
 * Asks Codex to drop one queued item, on a `codex app-server` of its own run like every other Codex call. The
 * app-server drops a request whose input ends before it answered (seen on 0.177.4 and 0.178.0), so its input stays
 * open until the answer is in (at most 25 seconds).
 */
export async function codexUnqueue(environment: AgentEnvironment, cli: string, thread: string, queuedId: string, signal: AbortSignal, timeoutMs = 30_000): Promise<CodexUnqueued> {
  if (signal.aborted || environment.platform === "win32") return "failed";
  const answers = join(tmpdir(), `plannotator-codex-unqueue-${randomUUID()}.jsonl`);
  const stdin = [
    { id: 1, method: "initialize", params: { clientInfo: { name: "plannotator-inbox", version: "1" }, capabilities: { experimentalApi: true } } },
    { method: "initialized" },
    { id: 2, method: "thread/queue/delete", params: { threadId: thread, queuedSubmissionId: queuedId } },
  ]
    .map((message) => `${JSON.stringify(message)}\n`)
    .join("");
  const script = `{ cat; n=0; while [ "$n" -lt 250 ] && ! grep -q '"id":2' "$1" 2>/dev/null; do sleep 0.1; n=$((n+1)); done; } | "$0" app-server`;
  const run = await environment.run(["/bin/sh", "-c", script, cli, answers], { timeoutMs, signal, stdin, stdoutFile: answers });
  for (const line of run.stdout.split("\n")) {
    let answer: { id?: unknown; result?: { deleted?: unknown }; error?: { code?: unknown; message?: unknown } };
    try {
      answer = JSON.parse(line);
    } catch {
      continue;
    }
    if (answer.id !== 2) continue;
    if (answer.result) return answer.result.deleted === true ? "deleted" : "gone";
    return answer.error?.code === -32601 || /unknown variant|method not found/i.test(String(answer.error?.message ?? "")) ? "unsupported" : "failed";
  }
  return "failed";
}
