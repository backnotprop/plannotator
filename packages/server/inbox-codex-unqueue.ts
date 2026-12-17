/**
 * Takes an Inbox item back out of Codex's own queue once the thread has it another way.
 *
 * `codex queue` puts the item in Codex's queue, which Codex starts as a turn only when the thread is idle. A busy
 * agent often reads the item itself first (read_thread: the thread lists as unread), so the queued copy would run
 * again when its long turn ends, maybe an hour later and after a compaction, and lead the agent astray (the owner's
 * report, 2026-12-17). Codex removes a queued item with `thread/queue/delete` on its app-server (the Codex app's own
 * "Send now" does the same after it steers one); the CLI has no command for it, so one short `codex app-server`
 * takes the request on stdin. It works on a thread no Codex has loaded, and the app sees the change in its queue.
 *
 * Only on proof that the session has the item itself: never a removal that could leave it with no copy at all.
 */

import type { InboxMessage } from "@plannotator/core/inbox-types";
import type { AgentEnvironment } from "./inbox-agents";

/** What `codex queue` prints on success (codex-rs `session_queue_commands.rs`): the queued item's own id. */
export function codexQueuedId(stdout: string): string | null {
  return /Queued message (\S+) for thread /.exec(stdout)?.[1] ?? null;
}

/** Whether `session` itself has `message`: delivered to it (not settled by another agent's read), or read by it. */
export function sessionHasItem(message: InboxMessage | null, session: string): boolean {
  if (!message) return false;
  const tag = message.tags?.find((t) => t.session === session);
  const delivery = tag ? tag.delivery : message.delivery;
  if (delivery && delivery.session === session && !delivery.read_by) return true;
  return !tag && message.read_by_agent?.session === session;
}

/**
 * Asks Codex to drop one queued item. Whether it did: false when it had already started it, was not reachable, or
 * the Inbox stopped (`signal`) first.
 * The request goes on a `codex app-server` of its own, kept open until it answered: one that reads end of input
 * before it answered drops the request (seen on 0.177.4 and 0.178.0).
 */
export async function codexUnqueue(environment: AgentEnvironment, cli: string, thread: string, queuedId: string, signal: AbortSignal, timeoutMs = 30_000): Promise<boolean> {
  if (signal.aborted) return false;
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(environment.env)) if (value !== undefined) env[name] = value;
  const proc = Bun.spawn([cli, "app-server"], { stdin: "pipe", stdout: "pipe", stderr: "ignore", env });
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  const stop = () => proc.kill();
  signal.addEventListener("abort", stop, { once: true });
  const send = (message: object) => {
    proc.stdin.write(`${JSON.stringify(message)}\n`);
    proc.stdin.flush();
  };
  try {
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "plannotator-inbox", version: "1" }, capabilities: { experimentalApi: true } } });
    let buffer = "";
    const decoder = new TextDecoder();
    for await (const chunk of proc.stdout) {
      buffer += decoder.decode(chunk, { stream: true });
      let end: number;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let answer: { id?: unknown; result?: { deleted?: unknown } };
        try {
          answer = JSON.parse(line);
        } catch {
          continue;
        }
        if (answer.id === 1) {
          send({ method: "initialized" });
          send({ id: 2, method: "thread/queue/delete", params: { threadId: thread, queuedSubmissionId: queuedId } });
        } else if (answer.id === 2) {
          return answer.result?.deleted === true;
        }
      }
    }
    return false;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    proc.stdin.end();
    proc.kill();
  }
}
