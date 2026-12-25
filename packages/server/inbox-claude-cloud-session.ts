import { tmpdir } from "node:os";
import { childEnv, childPath } from "@plannotator/shared/child-env";
import type { InboxCloudSessionSend, InboxCloudSessionStart, InboxCloudSessionStartInput, InboxCloudSessionWaker } from "./inbox-cloud-session-wakers";

export type ClaudeCloudRun = (args: string[], stdin: string, timeoutMs: number, cwd?: string, terminal?: boolean) => Promise<{ kind: "exited"; code: number; stdout: string; stderr?: string } | { kind: "timeout" } | { kind: "not_found" }>;

const RUN_URL = /^https:\/\/claude\.ai\/[A-Za-z0-9/_\-.?=&]+$/;
const SEND_FAILED = /^(?:Error:\s*)?failed to send message to cloud session \S+:\s*/i;
// The CLI's two documented answers for a session that is missing or archived: it reads ended. Any other error, no
// connection (ENOTFOUND) or a lapsed login say, is a failed send.
const GONE = /^session not found\b|\bis archived\b/i;
/** Linux refuses one argument over 128 KB. */
const ARGUMENT_BYTES = 100_000;
const spawnFailed = (error: unknown) => ({ kind: "exited" as const, code: 1, stdout: `Could not run claude: ${error instanceof Error ? error.message : "error"}` });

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
  // Run outside any project, or the CLI loads the settings and MCP servers of the folder the Inbox was started in.
  const ran = await run(["-p", "--cloud", id, "--output-format", "json"], text, timeoutMs, tmpdir());
  if (ran.kind === "timeout") return { kind: "timeout" };
  if (ran.kind === "not_found") return { kind: "failed", words: "Claude Code is not on this computer's PATH." };
  const answer = claudeCloudAnswerOf(ran.stdout);
  if (answer?.ok) return typeof answer.url === "string" && RUN_URL.test(answer.url) ? { kind: "started", run_url: answer.url } : { kind: "started" };
  // Only the CLI's own JSON error says a session is gone. Any other output is a failed run, which is sent again.
  if (typeof answer?.error === "string") {
    const reason = answer.error.replace(SEND_FAILED, "");
    return GONE.test(reason) ? { kind: "gone" } : { kind: "failed", words: reason.slice(0, 300) };
  }
  // A refused configuration (a login, an organization's policy) is on stderr alone.
  return { kind: "failed", words: errorWordsOf(ran.stderr || ran.stdout).slice(0, 300) || `claude exited ${ran.code}.` };
}

// Its link or its resume command, never a word of the task that only looks like an id ("session_id").
const SESSION_ID = /(?:claude\.ai\/code\/|--teleport\s+)(session_[A-Za-z0-9]{1,128})\b/g;
// The CLI draws its folder trust prompt with cursor moves between words, and the text arrives without spaces.
const TRUST_PROMPT = /trustthisfolder/i;
const UNTRUSTED = "Claude Code hasn’t been opened in this folder yet. Run claude there once and trust the folder.";
// What the CLI prints once it made the session, matched without spaces as the trust prompt is.
const CREATED = /createdcloudsession/i;
const CREATED_LINE = /created\s*cloud\s*session/i;

function errorWordsOf(plain: string): string {
  const lines = plain.split("\n").map((line) => line.replace(/[\x00-\x1f\x7f]/g, "").replace(/\s+/g, " ").trim()).filter(Boolean);
  const error = lines.findLastIndex((line) => line.includes("Error:"));
  const words = error >= 0 ? lines.slice(error).join(" ").slice(lines[error]!.indexOf("Error:") + "Error:".length) : (lines.at(-1) ?? "");
  return words.trim();
}

/** What `claude --cloud "<task>"` printed to its terminal: the new session's id, named after "Created cloud session", else its last line as the reason. */
export function claudeCloudStartOf(output: string): { id: string } | { words: string } {
  // The CLI places each word with a cursor move to its column (ESC[<n>G). Each move stands for a space.
  const plain = Bun.stripANSI(output.replace(/\x1b\[\d*G/g, " ")).replace(/\r/g, "\n");
  const created = plain.search(CREATED_LINE);
  const id = created < 0 ? undefined : [...plain.slice(created).matchAll(SESSION_ID)].at(-1)?.[1];
  if (id) return { id };
  if (TRUST_PROMPT.test(plain.replace(/\s+/g, ""))) return { words: UNTRUSTED };
  return { words: errorWordsOf(plain).slice(0, 600) };
}

/** `claude --cloud "<task>"` from the checkout. The CLI makes a session only on a terminal, which is why this one is a pseudo-terminal. */
async function startClaudeCodeSession(run: ClaudeCloudRun, input: InboxCloudSessionStartInput, timeoutMs: number): Promise<InboxCloudSessionStart> {
  const bytes = new TextEncoder().encode(input.text);
  const text = bytes.length > ARGUMENT_BYTES ? new TextDecoder().decode(bytes.slice(0, ARGUMENT_BYTES)).replace(/\uFFFD+$/, "") : input.text;
  const ran = await run(["--cloud", text], "", timeoutMs, input.root, true);
  if (ran.kind === "timeout") return { kind: "timeout" };
  if (ran.kind === "not_found") return { kind: "failed", words: "Claude Code is not on this computer's PATH." };
  const answer = claudeCloudStartOf(ran.stdout);
  if ("id" in answer) return { kind: "started", id: answer.id, run_url: `https://claude.ai/code/${answer.id}` };
  if (answer.words === UNTRUSTED) return { kind: "failed", words: `Claude Code hasn’t been opened in ${input.root} yet. Run claude there once and trust the folder.` };
  // It made a session (it exited 0, or said so) but its id was not read: uncertain, never started again, or each retry makes another.
  if (ran.code === 0 || CREATED.test(Bun.stripANSI(ran.stdout).replace(/\s+/g, ""))) return { kind: "timeout" };
  return { kind: "failed", words: answer.words || `claude exited ${ran.code}.` };
}

async function runOnTerminal(command: string[], timeoutMs: number, cwd: string | undefined): Promise<{ kind: "exited"; code: number; stdout: string } | { kind: "timeout" }> {
  const decoder = new TextDecoder();
  let stdout = "";
  let timedOut = false;
  let made: ReturnType<typeof setTimeout> | undefined;
  let child: Bun.Subprocess;
  try {
    child = spawnOnTerminal();
  } catch (error) {
    return spawnFailed(error);
  }
  function spawnOnTerminal() {
    return Bun.spawn(command, {
    ...(cwd ? { cwd } : {}),
    env: childEnv(),
    windowsHide: true,
    terminal: {
      cols: 250,
      rows: 50,
      data(_terminal, chunk) {
        stdout += decoder.decode(chunk, { stream: true });
        // Once the id is printed the session is made, and a CLI still running after that is killed.
        const seen = claudeCloudStartOf(stdout);
        if (!made && "id" in seen) made = setTimeout(() => child.kill(), 3000);
        else if (!made && "words" in seen && seen.words === UNTRUSTED) made = setTimeout(() => child.kill(), 0);
      },
    },
    });
  }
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
  let child: Bun.Subprocess<Blob, "pipe", "pipe">;
  try {
    child = Bun.spawn([path, ...args], { stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe", ...(cwd ? { cwd } : {}), env: childEnv(), windowsHide: true });
  } catch (error) {
    return spawnFailed(error);
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return timedOut ? { kind: "timeout" } : { kind: "exited", code, stdout, ...(code !== 0 && stderr ? { stderr } : {}) };
  } finally {
    clearTimeout(timer);
  }
};

export const runClaude = runClaudeAt(() => Bun.which("claude", { PATH: childPath() }));

const ON_PATH_TTL_MS = 30_000;
let onPathSeen: { at: number; found: boolean } | null = null;

/** Whether `claude` is on the Inbox's PATH, looked up at most every 30 s, so installing it takes effect within that. */
export function claudeOnPath(nowMs = Date.now()): boolean {
  if (!onPathSeen || nowMs - onPathSeen.at >= ON_PATH_TTL_MS) onPathSeen = { at: nowMs, found: Bun.which("claude", { PATH: childPath() }) !== null };
  return onPathSeen.found;
}

export function createClaudeCodeSessionWaker(options: { run?: ClaudeCloudRun; onPath?: () => boolean } = {}): InboxCloudSessionWaker {
  const run = options.run ?? runClaude;
  return {
    blocked: () => ((options.onPath ?? claudeOnPath)() ? null : "Claude Code isn’t on this computer’s PATH"),
    through: "your Claude login on this computer",
    send: (target, text, timeoutMs) => sendToClaudeCodeSession(run, target.id, text, timeoutMs),
    ...(process.platform === "win32" ? {} : { start: (input: InboxCloudSessionStartInput, timeoutMs: number) => startClaudeCodeSession(run, input, timeoutMs) }),
  };
}
