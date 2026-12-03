/**
 * The Plannotator settings the compiled binary takes from `.env` files in the
 * folder it starts in.
 *
 * The binary is compiled with Bun's own `.env` and `bunfig.toml` loading off
 * (scripts/bun-compile-flags.ts). So that a setting a person keeps in a
 * project's `.env` keeps working, the binary reads the same files Bun read, in
 * the same order, and applies only the settings below, and only when the real
 * environment does not already set them. Everything else in those files is
 * ignored. A setting is on the list only when no value of it can choose a
 * program to run, send data or credentials elsewhere, move where data is kept,
 * expose a server, or switch a safety or privacy guard back on or off the
 * wrong way. Switches that only turn something off accept only their "off"
 * values. docs/agent-guides/environment.md mirrors this list.
 *
 * Pure: the caller passes the environment and a file reader
 * (apps/hook/server/project-env-load.ts reads the starting folder). Bun-free.
 */

export interface ProjectEnvSetting {
  /** Why a project file may give this setting. */
  reason: string;
  /** Whether a value from a project file is applied. */
  accepts(value: string): boolean;
}

const oneOf = (...words: string[]) => (value: string) => words.includes(value.trim().toLowerCase());
const port = (value: string) => /^\d{1,5}$/.test(value.trim()) && Number(value) <= 65535;
const portOrRange = (value: string) => {
  const parts = value.trim().split("-");
  return parts.length <= 2 && parts.every(port);
};
const positiveInteger = (value: string) => /^[1-9]\d{0,8}$/.test(value.trim());
const anyValue = () => true;

export const PROJECT_ENV_SETTINGS: Readonly<Record<string, ProjectEnvSetting>> = Object.freeze({
  PLANNOTATOR_PORT: { reason: "a fixed port for this session's server; where it listens is decided by settings a project cannot give", accepts: port },
  PLANNOTATOR_LIVE_PORT: { reason: "a port or range for the live app proxy, which always listens on 127.0.0.1", accepts: portOrRange },
  PLANNOTATOR_FILE_BROWSER_MAX_FILES: { reason: "a limit on how many files the file browser lists", accepts: positiveInteger },
  PLANNOTATOR_GLIMPSE_WIDTH: { reason: "the native window's width", accepts: positiveInteger },
  PLANNOTATOR_GLIMPSE_HEIGHT: { reason: "the native window's height", accepts: positiveInteger },
  PLANNOTATOR_SHARE: { reason: "turns sharing off (only `disabled`)", accepts: oneOf("disabled") },
  PLANNOTATOR_INBOX: { reason: "starts sessions with the Inbox off (only off values)", accepts: oneOf("off", "0", "false", "disabled") },
  PLANNOTATOR_INBOX_CONNECT: { reason: "skips connecting agents to the Inbox (only off values)", accepts: oneOf("0", "false", "off", "disabled") },
  PLANNOTATOR_INBOX_NOTES: { reason: "keeps the Inbox from writing agent notes (only off values)", accepts: oneOf("0", "false", "off", "disabled") },
  PLANNOTATOR_LAUNCH_URL: { reason: "turns the launch notice off (only `off`)", accepts: oneOf("off") },
  PLANNOTATOR_JINA: { reason: "turns Jina Reader off for URL annotation (only off values)", accepts: oneOf("0", "false") },
  PLANNOTATOR_ANNOTATE_HISTORY: { reason: "stops annotate history writes (only off values)", accepts: oneOf("0", "false") },
  PLANNOTATOR_FEEDBACK_HISTORY: { reason: "stops the feedback archive (only off values)", accepts: oneOf("0", "false") },
  PLANNOTATOR_GUIDE_HISTORY: { reason: "stops saving Guided Reviews (only off values)", accepts: oneOf("0", "false") },
  PLANNOTATOR_REVIEW_PROGRESS: { reason: "stops remembering viewed files (only off values)", accepts: oneOf("0", "false", "off", "disabled") },
  PLANNOTATOR_GIT_REMOTE_CHECK: { reason: "stops code review contacting the git remote (only off values)", accepts: oneOf("0", "false", "disabled") },
  PLANNOTATOR_PACKAGE_LOOKUP: { reason: "keeps the npm lookup off (only off values)", accepts: oneOf("0", "false", "off", "disabled") },
  DO_NOT_TRACK: { reason: "turns the anonymous usage totals off; no value turns them on", accepts: anyValue },
  NO_ANON_PING: { reason: "turns the daily ping off; no value turns it on", accepts: anyValue },
});

/**
 * The files Bun read, highest precedence first: `.env.<mode>.local`,
 * `.env.local` (not when the mode is `test`), `.env.<mode>`, `.env`, where the
 * mode is NODE_ENV from the real environment, `development` when unset.
 */
export function projectEnvFiles(nodeEnv: string | undefined): string[] {
  const mode = nodeEnv || "development";
  if (!/^[\w-]+$/.test(mode)) return [".env.local", ".env"];
  return [`.env.${mode}.local`, ...(mode === "test" ? [] : [".env.local"]), `.env.${mode}`, ".env"];
}

const ESCAPES: Readonly<Record<string, string>> = { n: "\n", r: "\r", t: "\t" };

/**
 * `KEY=value` lines as Bun reads them: blank lines and `#` comments skipped,
 * an `export ` prefix allowed, spaces around the key and value trimmed, a
 * trailing ` # note` cut from an unquoted value, single, double or backtick
 * quotes (double and backtick may span lines; double quotes read `\n`, `\r`,
 * `\t`). Unlike Bun, `$NAME` is not expanded. A line that is none of these is
 * skipped. A later line wins.
 */
export function parseDotenv(text: string): Map<string, string> {
  const values = new Map<string, string>();
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(lines[i]);
    if (!match) continue;
    const [, key, rest] = match;
    const quote = rest[0];
    if (quote === '"' || quote === "'" || quote === "`") {
      let body = rest.slice(1);
      let end = body.indexOf(quote);
      while (end === -1 && quote !== "'" && i + 1 < lines.length) {
        body += `\n${lines[++i]}`;
        end = body.indexOf(quote);
      }
      if (end === -1) continue;
      body = body.slice(0, end);
      values.set(key, quote === '"' ? body.replace(/\\([nrt])/g, (_, c: string) => ESCAPES[c]) : body);
    } else {
      values.set(key, rest.replace(/\s+#.*$/, "").trim());
    }
  }
  return values;
}

export interface ProjectEnvInput {
  /** The real environment (never changed here). */
  env: Readonly<Record<string, string | undefined>>;
  /** Reads a file of the starting folder by name; null or a throw counts as no file. */
  readFile(name: string): string | null;
}

/**
 * The settings to apply from the starting folder's `.env` files: listed in
 * PROJECT_ENV_SETTINGS, not set in the real environment (even to an empty
 * value), and with a value the setting accepts. Never throws.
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
    if (setting.accepts(value)) assignments[key] = value;
  }
  return assignments;
}
