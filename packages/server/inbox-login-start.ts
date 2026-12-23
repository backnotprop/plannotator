/**
 * An Inbox started at login (inbox-start-at-login.ts): launchd and systemd give it none of the person's shell settings, so
 * each such start reads their login shell first and runs as if started from a terminal. Nothing of it is saved. A Restart
 * keeps the mark and reads again.
 */
import { homedir } from "node:os";
import { applyManagedEnv, parseTelemetryEnvOff } from "@plannotator/shared/config";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createLoginEnv, LOGIN_ENV_FALLBACKS } from "./inbox-launch-env";

/** The mark: the item sets `1`; a start passes what it read on, as a LoginStart. */
export const LOGIN_START_ENV = "PLANNOTATOR_INBOX_AT_LOGIN";

type Env = Readonly<Record<string, string | undefined>>;
export type ReadLoginShell = (base: Env, timeoutMs: number) => Promise<Env | null>;
/** `names`: what the start put into its environment, taken out again before the next read. */
export interface LoginStart {
  read: boolean;
  names: string[];
}

const READ_MS = 5_000;
const RETRY_READ_MS = 60_000;
const RETRY_FIRST_MS = 10_000;
const RETRY_MAX_MS = 60 * 60_000;
/** The shell's own, and what the item decides. */
const NOT_SETTINGS = new Set(["_", "PWD", "OLDPWD", "SHLVL", "PLANNOTATOR_DATA_DIR", LOGIN_START_ENV]);

export function loginStartOf(value: string | undefined): LoginStart | null {
  if (!value) return null;
  try {
    const { read, names } = JSON.parse(value) as Partial<LoginStart>;
    if (Array.isArray(names)) return { read: read === true, names: names.filter((name) => typeof name === "string") };
  } catch {}
  return { read: false, names: [] };
}

const readLoginShell: ReadLoginShell = async (base, timeoutMs) => {
  const env = await createLoginEnv({
    run: (argv, o) => createAgentEnvironmentFor({ platform: process.platform, homeDir: homedir(), env: o.env }).run(argv, { timeoutMs: o.timeoutMs }),
    env: () => base,
    timeoutMs,
    bashrc: true,
  })();
  return LOGIN_ENV_FALLBACKS.has(env) ? null : env;
};

const without = (env: Env, names: readonly string[]): Record<string, string | undefined> =>
  Object.fromEntries(Object.entries(env).filter(([name]) => name !== LOGIN_START_ENV && !names.includes(name)));

function settingsOf(shell: Env, base: Env): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(shell).filter(([name, value]) => !NOT_SETTINGS.has(name) && value !== base[name]));
}

/**
 * The environment of the Inbox about to start. A shell that does not answer in time: no ping or usage totals and no
 * sharing, since the person's opt-outs are not known, until `retryLoginStart` has read it.
 */
export async function loginStartEnv(env: Env, start: LoginStart, read: ReadLoginShell = readLoginShell): Promise<Record<string, string | undefined>> {
  const base = without(env, start.names);
  const shell = await read(base, READ_MS);
  const set = shell ? settingsOf(shell, base) : { ...(parseTelemetryEnvOff(base as NodeJS.ProcessEnv) ? {} : { NO_ANON_PING: "1" }), PLANNOTATOR_SHARE: "disabled" };
  return { ...base, ...set, [LOGIN_START_ENV]: JSON.stringify({ read: shell !== null, names: Object.keys(set) } satisfies LoginStart) };
}

/** In the running Inbox, after a start that could not read the shell: reads until it answers, then puts its values into `env`. */
export async function retryLoginStart(
  env: NodeJS.ProcessEnv,
  start: LoginStart,
  read: ReadLoginShell = readLoginShell,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()),
): Promise<LoginStart> {
  for (let ms = RETRY_FIRST_MS; ; ms = Math.min(ms * 2, RETRY_MAX_MS)) {
    await wait(ms);
    const base = without(env, start.names);
    const shell = await read(base, RETRY_READ_MS).catch(() => null);
    if (!shell) continue;
    const set = settingsOf(shell, base);
    for (const name of start.names) delete env[name];
    Object.assign(env, set);
    applyManagedEnv(env);
    return { read: true, names: Object.keys(set) };
  }
}
