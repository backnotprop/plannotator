import { homedir, tmpdir } from "node:os";
import { INBOX_ACCOUNTS_HARD_LIMIT_MS } from "./inbox-accounts";
import { runUntilExit, type AgentEnvironment } from "./inbox-agents";
import type { InboxCloudSessionSend, InboxCloudSessionStart, InboxCloudSessionStartInput, InboxCloudSessionWaker } from "./inbox-cloud-session-wakers";
import { claudeAuthState } from "./inbox-launch-claude";
import { launchSpawnEnv, type LaunchEnv } from "./inbox-launch-env";

type ClaudeCloudExit = { kind: "exited"; code: number; stdout: string; stderr?: string };
/** `timeout`: it is not killed for being slow, so its answer may still come (`late`, null once it was killed as stuck). */
export type ClaudeCloudRun = (args: string[], stdin: string, timeoutMs: number, cwd?: string, terminal?: boolean) => Promise<ClaudeCloudExit | { kind: "timeout"; stdout?: string; late?: Promise<ClaudeCloudExit | null> } | { kind: "not_found" }>;

const RUN_URL = /^https:\/\/claude\.ai\/[A-Za-z0-9/_\-.?=&]+$/;
const SEND_FAILED = /^(?:Error:\s*)?failed to send message to cloud session \S+:\s*/i;
// The CLI's two documented answers for a session that is missing or archived. Any other error, no connection
// (ENOTFOUND) or a lapsed login say, is a failed send.
const MISSING = /^session not found\b/i;
const ARCHIVED = /\bis archived\b/i;
const SIGNED_OUT = /\bnot (?:logged|signed) in\b|\blog ?in expired\b|\bsession expired\b|\brun \/login\b|\bclaude auth login\b/i;
const TOO_OLD = /\bunknown option\b|\bnewer version of claude code\b|\bupdate claude code\b/i;
/** Linux refuses one argument over 128 KB. */
const ARGUMENT_BYTES = 100_000;
const NOT_FOUND = { kind: "failed", words: "Claude Code is not on this computer's PATH.", person: true } as const;
const SIGN_IN = { kind: "failed", words: "Claude Code is signed out on this computer. Run claude and sign in.", person: true } as const;

/** Claude's own words for the thread and the log: no key, token or signed link (a sign-in screen prints one). */
export function claudeWordsShown(words: string): string {
  return words
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/g, "$1")
    .replace(/plannotator-pairing-\S+|\bsk-[\w-]+|\b(?=[\w+=.-]*\d)(?=[\w+=.-]*[A-Za-z])[\w+=.-]{32,}/g, "…");
}

/** A run that failed: what only the person can fix is not tried again by itself. */
function failedWith(words: string): { kind: "failed"; words: string; person?: true } {
  if (SIGNED_OUT.test(words)) return SIGN_IN;
  if (TOO_OLD.test(words)) return { kind: "failed", words: `This computer's Claude Code is too old for cloud sessions. Update it. It said: ${claudeWordsShown(words).slice(0, 200)}`, person: true };
  return { kind: "failed", words: claudeWordsShown(words) };
}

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

function sendAnswerOf(ran: ClaudeCloudExit): InboxCloudSessionSend {
  const answer = claudeCloudAnswerOf(ran.stdout);
  if (answer?.ok) return typeof answer.url === "string" && RUN_URL.test(answer.url) ? { kind: "started", run_url: answer.url } : { kind: "started" };
  // Only the CLI's own JSON error says a session is gone. Any other output is a failed run, which is sent again.
  if (typeof answer?.error === "string") {
    const reason = answer.error.replace(SEND_FAILED, "");
    if (ARCHIVED.test(reason)) return { kind: "gone", archived: true };
    return MISSING.test(reason) ? { kind: "gone" } : failedWith(reason.slice(0, 300));
  }
  // A refused configuration (a login, an organization's policy) is on stderr alone.
  return failedWith(errorWordsOf(ran.stderr || ran.stdout).slice(0, 300) || `claude exited ${ran.code}.`);
}

async function sendToClaudeCodeSession(run: ClaudeCloudRun, id: string, text: string, timeoutMs: number): Promise<InboxCloudSessionSend> {
  // Run outside any project, or the CLI loads the settings and MCP servers of the folder the Inbox was started in.
  const ran = await run(["-p", "--cloud", id, "--output-format", "json"], text, timeoutMs, tmpdir());
  if (ran.kind === "timeout") return { kind: "timeout", ...(ran.late ? { late: ran.late.then((exit) => exit && sendAnswerOf(exit)) } : {}) };
  return ran.kind === "not_found" ? NOT_FOUND : sendAnswerOf(ran);
}

// Its link or its resume command, never a word of the task that only looks like an id ("session_id").
const SESSION_ID = /(?:claude\.ai\/code\/|--teleport\s+)(session_[A-Za-z0-9]{1,128})\b/g;
// The CLI draws its screens with cursor moves between words, and the text arrives without spaces.
const TRUST_PROMPT = /trustthisfolder/i;
const SIGN_IN_PROMPT = /selectloginmethod|pastecodehere|browserdidn[’']topen/i;
const OTHER_PROMPT = /entertoconfirm|pressentertocontinue|esctocancel|\(y\/n\)/i;
const UNTRUSTED = "Claude Code hasn’t been opened in this folder yet. Run claude there once and trust the folder.";
// What the CLI prints once it made the session, matched without spaces as the trust prompt is.
const CREATED = /createdcloudsession/i;
const CREATED_LINE = /created\s*cloud\s*session/i;

const linesOf = (plain: string) => plain.split("\n").map((line) => line.replace(/[\x00-\x1f\x7f]/g, "").replace(/\s+/g, " ").trim()).filter(Boolean);
const squashed = (text: string) => text.replace(/\s+/g, "");
/** The terminal's text: the CLI places each word with a cursor move to its column (ESC[<n>G), and each move stands for a space. */
const plainOf = (output: string) => Bun.stripANSI(output.replace(/\x1b\[\d*G/g, " ")).replace(/\r/g, "\n");

/** What waits for a person on the screen, if anything. A task that holds a prompt's own words never reads as one. */
function askedOnScreen(output: string, task: string): "trust" | "sign_in" | "other" | null {
  const screen = squashed(plainOf(output));
  const words = squashed(task);
  const shows = (prompt: RegExp) => prompt.test(screen) && !prompt.test(words);
  return shows(TRUST_PROMPT) ? "trust" : shows(SIGN_IN_PROMPT) ? "sign_in" : shows(OTHER_PROMPT) ? "other" : null;
}

/** The screen's own lines, without the echoed task. */
const screenLines = (output: string, task: string) => {
  const words = squashed(task);
  return linesOf(plainOf(output)).filter((line) => /[A-Za-z]{2}/.test(line) && !words.includes(squashed(line)));
};

const UNPUSHED = /not pushed to origin|(?:commits|changes)\b.*\bonly on this machine|unpushed|uncommitted/i;
const UPLOADED = /upload(?:ed|ing) (?:your|this) (?:working tree|repository|directory|checkout)/i;
const uploadedBy = (output: string, task: string): boolean => screenLines(output, task).some((line) => UPLOADED.test(line));
/** What Claude says it left out of the session, or took from this computer, in the thread's words. */
function startNoteOf(output: string, task: string): string | undefined {
  const lines = screenLines(output, task);
  const notes: string[] = [];
  if (lines.some((line) => /not pushed to origin/i.test(line))) notes.push("Your branch isn’t on GitHub, so it started from the default branch.");
  else for (const line of lines) if (UNPUSHED.test(line)) notes.push(claudeWordsShown(line).slice(0, 240));
  if (lines.some((line) => UPLOADED.test(line))) notes.push("Claude uploaded this folder to start.");
  return notes.length > 0 ? [...new Set(notes)].slice(0, 3).join(" ") : undefined;
}

function errorWordsOf(plain: string): string {
  const lines = linesOf(plain);
  const error = lines.findLastIndex((line) => line.includes("Error:"));
  const words = error >= 0 ? lines.slice(error).join(" ").slice(lines[error]!.indexOf("Error:") + "Error:".length) : (lines.at(-1) ?? "");
  return words.trim();
}

/** What `claude --cloud "<task>"` printed to its terminal: the new session's id, named after "Created cloud session", else its last line as the reason. */
export function claudeCloudStartOf(output: string): { id: string } | { words: string } {
  const plain = plainOf(output);
  const created = plain.search(CREATED_LINE);
  const id = created < 0 ? undefined : [...plain.slice(created).matchAll(SESSION_ID)].at(-1)?.[1];
  if (id) return { id };
  if (TRUST_PROMPT.test(squashed(plain))) return { words: UNTRUSTED };
  return { words: errorWordsOf(plain).slice(0, 600) };
}

function startAnswerOf(ran: ClaudeCloudExit, input: InboxCloudSessionStartInput): InboxCloudSessionStart {
  const answer = claudeCloudStartOf(ran.stdout);
  if ("id" in answer) {
    const note = startNoteOf(ran.stdout, input.text);
    return { kind: "started", id: answer.id, run_url: `https://claude.ai/code/${answer.id}`, ...(note ? { note } : {}), ...(uploadedBy(ran.stdout, input.text) ? { uploaded: true as const } : {}) };
  }
  const asked = askedOnScreen(ran.stdout, input.text);
  if (asked === "trust") return { kind: "failed", words: `Claude Code hasn’t been opened in ${input.root} yet. Run claude there once and trust the folder.`, person: true };
  if (asked === "sign_in") return SIGN_IN;
  const shown = claudeWordsShown(screenLines(ran.stdout, input.text).slice(-3).join(" ")).slice(0, 240);
  if (asked === "other") return { kind: "failed", words: `Claude Code is waiting for an answer in ${input.root}. Run claude there once and answer it. It shows: ${shown}`, person: true };
  // It made a session (it exited 0, or said so) but its id was not read: uncertain, never started again, or each retry makes another.
  if (ran.code === 0 || CREATED.test(squashed(plainOf(ran.stdout)))) return { kind: "timeout", ...(shown ? { words: shown } : {}) };
  return failedWith(answer.words || `claude exited ${ran.code}.`);
}

/** `claude --cloud "<task>"` from the checkout. The CLI makes a session only on a terminal, which is why this one is a pseudo-terminal. */
async function startClaudeCodeSession(run: ClaudeCloudRun, input: InboxCloudSessionStartInput, timeoutMs: number): Promise<InboxCloudSessionStart> {
  const bytes = new TextEncoder().encode(input.text);
  const text = bytes.length > ARGUMENT_BYTES ? new TextDecoder().decode(bytes.slice(0, ARGUMENT_BYTES)).replace(/\uFFFD+$/, "") : input.text;
  const ran = await run(["--cloud", text], "", timeoutMs, input.root, true);
  if (ran.kind === "not_found") return NOT_FOUND;
  if (ran.kind === "exited") return startAnswerOf(ran, input);
  const shown = claudeWordsShown(screenLines(ran.stdout ?? "", input.text).at(-1) ?? "").slice(0, 240);
  return { kind: "timeout", ...(shown ? { words: shown } : {}), ...(ran.late ? { late: ran.late.then((exit) => exit && startAnswerOf(exit, input)) } : {}) };
}

/** How long after the id is printed the CLI's last lines (its warnings) are waited for, and how long a question must stand. */
const LAST_LINES_MS = 3_000;
const QUESTION_STANDS_MS = 1_500;

/**
 * Answers once it exits, its session's id is on the screen, a question stands there, or `timeoutMs` passed. It goes on
 * by itself after that, as it may be saving a renewed login, and is killed only as stuck (as `runUntilExit`).
 */
function runOnTerminal(command: string[], env: LaunchEnv, timeoutMs: number, cwd: string | undefined): Promise<ClaudeCloudExit | { kind: "timeout"; stdout: string; late: Promise<ClaudeCloudExit | null> }> {
  return new Promise((resolve) => {
    const decoder = new TextDecoder();
    const task = command.at(-1)!;
    let stdout = "";
    let made: ReturnType<typeof setTimeout> | undefined;
    let asked: ReturnType<typeof setTimeout> | undefined;
    let child: Bun.Subprocess;
    try {
      child = Bun.spawn(command, {
        ...(cwd ? { cwd } : {}),
        env,
        windowsHide: true,
        terminal: {
          cols: 250,
          rows: 50,
          data(_terminal, chunk) {
            stdout += decoder.decode(chunk, { stream: true });
            clearTimeout(asked);
            if (made) return;
            if ("id" in claudeCloudStartOf(stdout)) made = setTimeout(() => answer({ kind: "exited", code: 0, stdout }), LAST_LINES_MS);
            else if (askedOnScreen(stdout, task)) asked = setTimeout(() => answer({ kind: "exited", code: 1, stdout }), QUESTION_STANDS_MS);
          },
        },
      });
    } catch (error) {
      resolve({ kind: "exited", code: 1, stdout: `Could not run claude: ${error instanceof Error ? error.message : "error"}` });
      return;
    }
    let killed = false;
    const stuck = setTimeout(() => {
      killed = true;
      child.kill("SIGKILL");
    }, Math.max(timeoutMs, INBOX_ACCOUNTS_HARD_LIMIT_MS));
    const late = child.exited.then((code): ClaudeCloudExit | null => {
      clearTimeout(stuck);
      child.terminal?.close();
      return killed ? null : { kind: "exited", code, stdout };
    });
    const slow = setTimeout(() => answer({ kind: "timeout", stdout, late }), timeoutMs);
    const answer = (value: Parameters<typeof resolve>[0]) => {
      clearTimeout(slow);
      clearTimeout(made);
      clearTimeout(asked);
      child.unref();
      stuck.unref?.();
      resolve(value);
    };
    void late.then((exit) => answer(exit ?? { kind: "timeout", stdout, late }));
    child.terminal?.write("\x04");
  });
}

export const runClaudeAt = (find: () => string | null, environment?: Pick<AgentEnvironment, "platform" | "env" | "which">): ClaudeCloudRun => async (args, stdin, timeoutMs, cwd, terminal) => {
  const path = find();
  if (!path) return { kind: "not_found" };
  const env = launchSpawnEnv(Object.fromEntries(Object.entries(environment?.env ?? process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")));
  if (terminal) return runOnTerminal([path, ...args], env, timeoutMs, cwd);
  const late = runUntilExit([path, ...args], env, Math.max(timeoutMs, INBOX_ACCOUNTS_HARD_LIMIT_MS), {
    ...(cwd ? { cwd } : {}),
    ...(environment ? { platform: environment.platform, which: environment.which } : {}),
    stdin,
    keepStderr: true,
  }).then((ran): ClaudeCloudExit | null => (ran.timedOut ? null : { kind: "exited", code: ran.exitCode, stdout: ran.stdout, ...(ran.exitCode !== 0 && ran.stderr ? { stderr: ran.stderr } : {}) }));
  let slow: ReturnType<typeof setTimeout> | undefined;
  const answer = await Promise.race([late, new Promise<"slow">((resolve) => (slow = setTimeout(() => resolve("slow"), timeoutMs)))]);
  clearTimeout(slow);
  if (answer === "slow") return { kind: "timeout", late };
  return answer ?? { kind: "timeout" };
};

const ON_PATH_TTL_MS = 30_000;

/** `environment`: where `claude` is found and what it runs with (inbox-claude-cli.ts `claudeBeyondPath`). */
export function createClaudeCodeSessionWaker(options: { environment?: () => AgentEnvironment; run?: ClaudeCloudRun; onPath?: () => boolean; signedOut?: () => Promise<boolean> }): InboxCloudSessionWaker {
  const find = () => options.environment?.().which("claude") ?? null;
  let seen: { at: number; found: boolean } | null = null;
  /** A found one is looked up at most every 30 s. */
  const onPath = options.onPath ?? (() => {
    if (!seen?.found || Date.now() - seen.at >= ON_PATH_TTL_MS) seen = { at: Date.now(), found: find() !== null };
    return seen.found;
  });
  const run: ClaudeCloudRun = options.run ?? ((...given) => runClaudeAt(find, options.environment?.())(...given));
  const signedOut = options.signedOut ?? (async () => {
    if (options.run) return false;
    const path = find();
    // `claude auth status` may renew the login too: never killed for being slow.
    const ran = path ? await runClaudeAt(() => path, options.environment?.())(["auth", "status"], "", 10_000, homedir()) : null;
    return ran?.kind === "exited" && claudeAuthState({ exitCode: ran.code, timedOut: false, stdout: ran.stdout, stderr: ran.stderr ?? "" }) === "signed_out";
  });
  return {
    blocked: () => (onPath() ? null : "Claude Code isn’t on this computer’s PATH"),
    through: "your Claude login on this computer",
    send: (target, text, timeoutMs) => sendToClaudeCodeSession(run, target.id, text, timeoutMs),
    ...(process.platform === "win32" ? {} : { start: async (input: InboxCloudSessionStartInput, timeoutMs: number) => ((await signedOut()) ? SIGN_IN : startClaudeCodeSession(run, input, timeoutMs)) }),
  };
}
