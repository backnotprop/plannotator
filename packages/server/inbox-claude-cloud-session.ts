import type { InboxCloudSessionSend, InboxCloudSessionWaker } from "./inbox-cloud-session-wakers";

/** One `claude` run: its arguments and stdin, ended after `timeoutMs`. */
export type ClaudeCloudRun = (args: string[], stdin: string, timeoutMs: number) => Promise<{ kind: "exited"; code: number; stdout: string } | { kind: "timeout" } | { kind: "not_found" }>;


const RUN_URL = /^https:\/\/claude\.ai\/[A-Za-z0-9/_\-.?=&]+$/;
// The session itself is missing, archived or no session at all: it reads ended, unlike a failed send, which may work later.
const GONE = /not.?found|no such|archiv|deleted|does not exist|invalid session|\b404\b|\b410\b/i;

interface ClaudeCloudAnswer {
  ok: boolean;
  url?: unknown;
  error?: unknown;
}

function isClaudeCloudAnswer(value: unknown): value is ClaudeCloudAnswer {
  return !!value && typeof value === "object" && "ok" in value && typeof value.ok === "boolean";
}

/** Its JSON answer: the first line of stdout that parses as one (the CLI prints its error words after it). */
export function claudeCloudAnswerOf(stdout: string): ClaudeCloudAnswer | null {
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const value: unknown = JSON.parse(trimmed);
      if (isClaudeCloudAnswer(value)) return value;
    } catch {
      continue;
    }
  }
  return null;
}

/** Queue `text` into Claude Code cloud session `id` through the person's own login on this computer. */
async function sendToClaudeCodeSession(run: ClaudeCloudRun, id: string, text: string, timeoutMs: number): Promise<InboxCloudSessionSend> {
  const ran = await run(["-p", "--cloud", id, "--output-format", "json"], text, timeoutMs);
  if (ran.kind === "timeout") return { kind: "timeout" };
  if (ran.kind === "not_found") return { kind: "failed", words: "Claude Code is not on this computer's PATH." };
  const answer = claudeCloudAnswerOf(ran.stdout);
  if (answer?.ok) return typeof answer.url === "string" && RUN_URL.test(answer.url) ? { kind: "started", run_url: answer.url } : { kind: "started" };
  const error = typeof answer?.error === "string" ? answer.error : ran.stdout.trim().split("\n").at(-1) ?? "";
  if (GONE.test(error)) return { kind: "gone" };
  return { kind: "failed", words: error.slice(0, 300) || `claude exited ${ran.code}.` };
}

export const runClaude: ClaudeCloudRun = async (args, stdin, timeoutMs) => {
  const path = Bun.which("claude");
  if (!path) return { kind: "not_found" };
  const child = Bun.spawn([path, ...args], { stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, timeoutMs);
  try {
    const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    return timedOut ? { kind: "timeout" } : { kind: "exited", code, stdout };
  } finally {
    clearTimeout(timer);
  }
};

/** Whether `claude` is on the Inbox's PATH, looked up each time, so installing it takes effect at the next wake. */
export function claudeOnPath(): boolean {
  return Bun.which("claude") !== null;
}

/** Claude Code's cloud sessions, woken through the person's own Claude login on this computer. */
export function createClaudeCodeSessionWaker(options: { run?: ClaudeCloudRun; onPath?: () => boolean } = {}): InboxCloudSessionWaker {
  const run = options.run ?? runClaude;
  return {
    available: options.onPath ?? (() => claudeOnPath()),
    through: "your Claude login on this computer",
    send: (target, text, timeoutMs) => sendToClaudeCodeSession(run, target.id, text, timeoutMs),
  };
}
