import type { InboxCloudSessionSend, InboxCloudSessionStart, InboxCloudSessionStartInput, InboxCloudSessionWaker } from "./inbox-cloud-session-wakers";

export type ClaudeCloudRun = (args: string[], stdin: string, timeoutMs: number, cwd?: string, terminal?: boolean) => Promise<{ kind: "exited"; code: number; stdout: string } | { kind: "timeout" } | { kind: "not_found" }>;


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

const CONTROL = /\x1b\[[0-9;?<>=]*[A-Za-z]|\x1b\][^\x07]*\x07|\x1b[()][A-Za-z0-9]|\x1b[78]|[\x00-\x09\x0b-\x1f]/g;
const CREATED = /Created cloud session[\s\S]*?\b(session_[A-Za-z0-9]{1,128})\b/;

/** What `claude --cloud "<task>"` printed to its terminal: the new session's id, else its last line as the reason. */
export function claudeCloudStartOf(output: string): { id: string } | { words: string } {
  const plain = output.replace(/\r/g, "\n").replace(CONTROL, "");
  const id = CREATED.exec(plain)?.[1];
  if (id) return { id };
  const last = plain.split("\n").map((line) => line.trim()).filter(Boolean).at(-1);
  return { words: (last ?? "").replace(/^Error:\s*/, "").slice(0, 300) };
}

/** `claude --cloud "<task>"` from the checkout. The CLI makes a session only on a terminal, which is why this one is a pseudo-terminal. */
async function startClaudeCodeSession(run: ClaudeCloudRun, input: InboxCloudSessionStartInput, timeoutMs: number): Promise<InboxCloudSessionStart> {
  const ran = await run(["--cloud", input.text], "", timeoutMs, input.cwd, true);
  if (ran.kind === "timeout") return { kind: "timeout" };
  if (ran.kind === "not_found") return { kind: "failed", words: "Claude Code is not on this computer's PATH." };
  const answer = claudeCloudStartOf(ran.stdout);
  if ("id" in answer) return { kind: "started", id: answer.id, run_url: `https://claude.ai/code/${answer.id}` };
  return { kind: "failed", words: answer.words || `claude exited ${ran.code}.` };
}

async function runOnTerminal(command: string[], timeoutMs: number, cwd: string | undefined): Promise<{ kind: "exited"; code: number; stdout: string } | { kind: "timeout" }> {
  const decoder = new TextDecoder();
  let stdout = "";
  let timedOut = false;
  let made: ReturnType<typeof setTimeout> | undefined;
  const child = Bun.spawn(command, {
    ...(cwd ? { cwd } : {}),
    terminal: {
      cols: 250,
      rows: 50,
      data(_terminal, chunk) {
        stdout += decoder.decode(chunk, { stream: true });
        // Once the id is printed the session is made, and a CLI still running after that is killed.
        if (!made && "id" in claudeCloudStartOf(stdout)) made = setTimeout(() => child.kill(), 3000);
      },
    },
  });
  child.terminal?.write("\x04");
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, timeoutMs);
  try {
    const code = await child.exited;
    return timedOut && !made ? { kind: "timeout" } : { kind: "exited", code, stdout };
  } finally {
    clearTimeout(timer);
    clearTimeout(made);
    child.terminal?.close();
  }
}

export const runClaudeAt = (find: () => string | null): ClaudeCloudRun => async (args, stdin, timeoutMs, cwd, terminal) => {
  const path = find();
  if (!path) return { kind: "not_found" };
  if (terminal) return runOnTerminal([path, ...args], timeoutMs, cwd);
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
    ...(process.platform === "win32" ? {} : { start: (input: InboxCloudSessionStartInput, timeoutMs: number) => startClaudeCodeSession(run, input, timeoutMs) }),
  };
}
