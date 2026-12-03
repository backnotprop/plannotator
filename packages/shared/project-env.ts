/**
 * The Plannotator settings the compiled binary takes from `.env` files in the
 * folder it starts in.
 *
 * The binary is compiled with Bun's own `.env` and `bunfig.toml` loading off
 * (scripts/bun-compile-flags.ts). So that a setting a person keeps in a
 * project's `.env` keeps working, the binary reads the files Bun read, in the
 * same order, and applies only the settings below, and only when the real
 * environment does not already set them. Everything else in those files is
 * ignored. A setting is on the list only when no value of it can choose a
 * program to run, send data or credentials elsewhere, move where data is kept,
 * expose a server, or switch a safety or privacy guard back on or off the
 * wrong way. Switches that only turn something off accept only their "off"
 * values. Each entry stores the value in the exact form its consumer reads
 * (`accept`), never the file's raw text. docs/agent-guides/environment.md
 * mirrors this list.
 *
 * Pure and dependency-light (it runs before every other module of the CLI):
 * the caller passes the environment and a file reader
 * (apps/hook/server/project-env-load.ts reads the starting folder). Bun-free.
 */
import { parsePortSelection } from "./port-range";
import { isRemoteSessionEnv } from "./remote-session";

type Env = Readonly<Record<string, string | undefined>>;

export interface ProjectEnvSetting {
  /** Why a project file may give this setting. */
  reason: string;
  /**
   * The value to apply for a value read from a project file, in the form the
   * setting's consumer reads, or null to ignore it. `env` is the real
   * environment, before anything from a file is applied.
   */
  accept(value: string, env: Env): string | null;
}

/** One of `words`, compared trimmed and in any case; stored as the lowercase word. */
const word = (...words: string[]) => (value: string): string | null => {
  const w = value.trim().toLowerCase();
  return words.includes(w) ? w : null;
};

/** A port or inclusive range as packages/shared/port-range.ts reads it; stored as `19432` or `19400-19410`. */
const portSelection = (value: string): string | null => {
  const parsed = parsePortSelection(value);
  if (!parsed) return null;
  return parsed.kind === "range" ? `${parsed.ports[0]}-${parsed.ports[parsed.ports.length - 1]}` : String(parsed.ports[0]);
};

/** A whole number from 1, held to [min, max]; stored as its digits. */
const wholeNumberIn = (min: number, max: number) => (value: string): string | null => {
  const t = value.trim();
  if (!/^[1-9]\d{0,8}$/.test(t)) return null;
  return String(Math.min(max, Math.max(min, Number(t))));
};

export const PROJECT_ENV_SETTINGS: Readonly<Record<string, ProjectEnvSetting>> = Object.freeze({
  PLANNOTATOR_PORT: {
    reason: "a fixed port or range for this session's server; only in a local session (decided by the real environment), which listens on 127.0.0.1",
    accept: (value, env) => (isRemoteSessionEnv(env) ? null : portSelection(value)),
  },
  // Off values only. Owner decision pending: to also accept on values, this is the one line to change.
  PLANNOTATOR_REMOTE: { reason: "keeps the session local (only off values)", accept: word("0", "false") },
  PLANNOTATOR_LIVE_PORT: { reason: "a port or range for the live app proxy, which always listens on 127.0.0.1", accept: portSelection },
  PLANNOTATOR_FILE_BROWSER_MAX_FILES: { reason: "a limit on how many files the file browser lists, held to 1-200000", accept: wholeNumberIn(1, 200_000) },
  PLANNOTATOR_GLIMPSE_WIDTH: { reason: "the native window's width, held to 400-8192", accept: wholeNumberIn(400, 8192) },
  PLANNOTATOR_GLIMPSE_HEIGHT: { reason: "the native window's height, held to 300-8192", accept: wholeNumberIn(300, 8192) },
  PLANNOTATOR_SHARE: { reason: "turns sharing off (only `disabled`)", accept: word("disabled") },
  PLANNOTATOR_INBOX: { reason: "starts sessions with the Inbox off (only off values)", accept: word("off", "0", "false", "disabled") },
  PLANNOTATOR_INBOX_CONNECT: { reason: "skips connecting agents to the Inbox (only off values)", accept: word("0", "false", "off", "disabled") },
  PLANNOTATOR_INBOX_NOTES: { reason: "keeps the Inbox from writing agent notes (only off values)", accept: word("0", "false", "off", "disabled") },
  PLANNOTATOR_LAUNCH_URL: { reason: "turns the launch notice off (only `off`)", accept: word("off") },
  PLANNOTATOR_JINA: { reason: "turns Jina Reader off for URL annotation (only off values)", accept: word("0", "false") },
  PLANNOTATOR_ANNOTATE_HISTORY: { reason: "stops annotate history writes (only off values)", accept: word("0", "false") },
  PLANNOTATOR_FEEDBACK_HISTORY: { reason: "stops the feedback archive (only off values)", accept: word("0", "false") },
  PLANNOTATOR_GUIDE_HISTORY: { reason: "stops saving Guided Reviews (only off values)", accept: word("0", "false") },
  PLANNOTATOR_REVIEW_PROGRESS: { reason: "stops remembering viewed files (only off values)", accept: word("0", "false", "off", "disabled") },
  PLANNOTATOR_GIT_REMOTE_CHECK: { reason: "stops code review contacting the git remote (only off values)", accept: word("0", "false", "disabled") },
  PLANNOTATOR_PACKAGE_LOOKUP: { reason: "keeps the npm lookup off (only off values)", accept: word("0", "false", "off", "disabled") },
  // The two opt-outs: a value that opts out is stored as `1`; one that does not (`0`, empty, `false`...) is ignored, as unset.
  DO_NOT_TRACK: {
    reason: "turns the anonymous usage totals off",
    accept: (value) => {
      const w = value.trim().toLowerCase();
      return w && !["0", "false", "no", "off"].includes(w) ? "1" : null;
    },
  },
  NO_ANON_PING: { reason: "turns the daily ping off", accept: (value) => (value !== "" && value.trim() !== "0" ? "1" : null) },
});

/**
 * The files Bun reads, highest precedence first: `.env.<mode>.local`,
 * `.env.local` (not in `test` mode), `.env.<mode>`, `.env`. The mode is the
 * real NODE_ENV when it is exactly `production` or `test`, and `development`
 * otherwise (unset, empty, `staging`, `Production`...), as Bun does.
 */
export function projectEnvFiles(nodeEnv: string | undefined): string[] {
  const mode = nodeEnv === "production" || nodeEnv === "test" ? nodeEnv : "development";
  return [`.env.${mode}.local`, ...(mode === "test" ? [] : [".env.local"]), `.env.${mode}`, ".env"];
}

/** A file larger than this is ignored whole (no allowed value needs more than a few characters). */
export const PROJECT_ENV_MAX_FILE_BYTES = 64 * 1024;
/** A line longer than this is skipped. */
export const PROJECT_ENV_MAX_LINE = 4096;

const ESCAPES: Readonly<Record<string, string>> = { n: "\n", r: "\r", t: "\t" };
const isBlank = (c: string | undefined) => c === " " || c === "\t";
const isKeyStart = (c: string) => (c >= "A" && c <= "Z") || (c >= "a" && c <= "z") || c === "_";
const isKeyChar = (c: string) => isKeyStart(c) || (c >= "0" && c <= "9") || c === "." || c === "-";

/** One `KEY=value` line, or null. A single left-to-right pass: no backtracking. */
function parseLine(line: string): [string, string] | null {
  const n = line.length;
  let i = 0;
  while (isBlank(line[i])) i++;
  if (line.startsWith("export", i) && isBlank(line[i + 6])) {
    i += 6;
    while (isBlank(line[i])) i++;
  }
  if (i >= n || !isKeyStart(line[i])) return null;
  const keyStart = i;
  while (i < n && isKeyChar(line[i])) i++;
  const key = line.slice(keyStart, i);
  while (isBlank(line[i])) i++;
  if (line[i] !== "=") return null;
  i++;
  while (isBlank(line[i])) i++;
  const quote = line[i];
  if (quote === '"' || quote === "'" || quote === "`") {
    const end = line.indexOf(quote, i + 1);
    // An unclosed quote: the line is ignored (values never span lines here).
    if (end === -1) return null;
    const body = line.slice(i + 1, end);
    return [key, quote === '"' ? body.replace(/\\([nrt])/g, (_, c: string) => ESCAPES[c]) : body];
  }
  // Unquoted: a ` # note` (a `#` after a space or tab) ends the value.
  let end = n;
  for (let j = i + 1; j < n; j++) {
    if (line[j] === "#" && isBlank(line[j - 1])) {
      end = j;
      break;
    }
  }
  return [key, line.slice(i, end).trim()];
}

/**
 * `KEY=value` lines as Bun reads them, for the simple values the list above
 * takes: blank lines and `#` comments skipped, an `export ` prefix allowed,
 * spaces around the key and value trimmed, a trailing ` # note` cut from an
 * unquoted value, single, double or backtick quotes on one line (double quotes
 * read `\n`, `\r`, `\t`). Unlike Bun, `$NAME` is not expanded and a quoted value
 * never spans lines: a line whose quote is not closed is skipped. A line over
 * PROJECT_ENV_MAX_LINE characters is skipped, and a text over
 * PROJECT_ENV_MAX_FILE_BYTES characters gives nothing. Linear in the text's
 * length. A later line wins.
 */
export function parseDotenv(text: string): Map<string, string> {
  const values = new Map<string, string>();
  if (text.length > PROJECT_ENV_MAX_FILE_BYTES) return values;
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (const raw of body.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.length > PROJECT_ENV_MAX_LINE) continue;
    const entry = parseLine(line);
    if (entry) values.set(entry[0], entry[1]);
  }
  return values;
}

export interface ProjectEnvInput {
  /** The real environment (never changed here). */
  env: Env;
  /** Reads a file of the starting folder by name; null or a throw counts as no file. */
  readFile(name: string): string | null;
}

/**
 * The settings to apply from the starting folder's `.env` files: listed in
 * PROJECT_ENV_SETTINGS, not set in the real environment (even to an empty
 * value), and with a value the setting accepts, in the form it accepts it.
 * Never throws.
 */
export function projectEnvAssignments({ env, readFile }: ProjectEnvInput): Record<string, string> {
  const merged = new Map<string, string>();
  for (const name of projectEnvFiles(env.NODE_ENV).reverse()) {
    let text: string | null = null;
    try {
      text = readFile(name);
    } catch {
      text = null;
    }
    if (typeof text !== "string") continue;
    for (const [key, value] of parseDotenv(text)) merged.set(key, value);
  }
  const assignments: Record<string, string> = {};
  for (const [key, setting] of Object.entries(PROJECT_ENV_SETTINGS)) {
    const value = merged.get(key);
    if (value === undefined || env[key] !== undefined) continue;
    const accepted = setting.accept(value, env);
    if (accepted !== null) assignments[key] = accepted;
  }
  return assignments;
}
