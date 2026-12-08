import type { InboxCloudSessionSend, InboxCloudSessionStart, InboxCloudSessionStartInput, InboxCloudSessionWaker } from "./inbox-cloud-session-wakers";

export type ClaudeCloudRun = (args: string[], stdin: string, timeoutMs: number, cwd?: string) => Promise<{ kind: "exited"; code: number; stdout: string } | { kind: "timeout" } | { kind: "not_found" }>;


const RUN_URL = /^https:\/\/claude\.ai\/[A-Za-z0-9/_\-.?=&]+$/;
// The session itself is missing, archived or no session at all: it reads ended, unlike a failed send, which may work later.
const GONE = /not.?found|no such|archiv|deleted|does not exist|invalid session/i;

interface ClaudeCloudAnswer {
  ok: boolean;
  session_id?: unknown;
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

async function sendToClaudeCodeSession(run: ClaudeCloudRun, id: string, text: string, timeoutMs: number): Promise<InboxCloudSessionSend> {
  const ran = await run(["-p", "--cloud", id, "--output-format", "json"], text, timeoutMs);
  if (ran.kind === "timeout") return { kind: "timeout" };
  if (ran.kind === "not_found") return { kind: "failed", words: "Claude Code is not on this computer's PATH." };
  const answer = claudeCloudAnswerOf(ran.stdout);
  if (answer?.ok) return typeof answer.url === "string" && RUN_URL.test(answer.url) ? { kind: "started", run_url: answer.url } : { kind: "started" };
  // Only the CLI's own JSON error says a session is gone. Any other output is a failed run, which is sent again.
  if (typeof answer?.error === "string") return GONE.test(answer.error) ? { kind: "gone" } : { kind: "failed", words: answer.error.slice(0, 300) };
  return { kind: "failed", words: ran.stdout.trim().split("\n").at(-1)?.slice(0, 300) || `claude exited ${ran.code}.` };
}

const SESSION_ID = /^(?:cse|session)_[A-Za-z0-9]{1,128}$/;

/** `claude -p --environment <ccpool_…>` from the checkout: the CLI's one scripted way to make a cloud session. */
async function startClaudeCodeSession(run: ClaudeCloudRun, input: InboxCloudSessionStartInput, timeoutMs: number): Promise<InboxCloudSessionStart> {
  const ran = await run(["-p", "--environment", input.environment, "--name", input.name, "--output-format", "json"], input.text, timeoutMs, input.cwd);
  if (ran.kind === "timeout") return { kind: "timeout" };
  if (ran.kind === "not_found") return { kind: "failed", words: "Claude Code is not on this computer's PATH." };
  const answer = claudeCloudAnswerOf(ran.stdout);
  if (answer?.ok && typeof answer.session_id === "string" && SESSION_ID.test(answer.session_id)) {
    return { kind: "started", id: answer.session_id, ...(typeof answer.url === "string" && RUN_URL.test(answer.url) ? { run_url: answer.url } : {}) };
  }
  if (typeof answer?.error === "string") return { kind: "failed", words: answer.error.slice(0, 300) };
  return { kind: "failed", words: ran.stdout.trim().split("\n").at(-1)?.slice(0, 300) || `claude exited ${ran.code}.` };
}

export const runClaudeAt = (find: () => string | null): ClaudeCloudRun => async (args, stdin, timeoutMs, cwd) => {
  const path = find();
  if (!path) return { kind: "not_found" };
  const child = Bun.spawn([path, ...args], { stdin: new Blob([stdin]), stdout: "pipe", stderr: "ignore", ...(cwd ? { cwd } : {}) });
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

export const runClaude = runClaudeAt(() => Bun.which("claude"));

/** Whether `claude` is on the Inbox's PATH, looked up each time, so installing it takes effect at the next wake. */
export function claudeOnPath(): boolean {
  return Bun.which("claude") !== null;
}

export function createClaudeCodeSessionWaker(options: { run?: ClaudeCloudRun; onPath?: () => boolean } = {}): InboxCloudSessionWaker {
  const run = options.run ?? runClaude;
  return {
    available: options.onPath ?? (() => claudeOnPath()),
    through: "your Claude login on this computer",
    send: (target, text, timeoutMs) => sendToClaudeCodeSession(run, target.id, text, timeoutMs),
    start: (input, timeoutMs) => startClaudeCodeSession(run, input, timeoutMs),
  };
}
