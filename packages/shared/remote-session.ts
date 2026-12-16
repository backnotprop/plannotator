/**
 * Whether an environment makes a session remote. Pure and import-free, so the
 * CLI's startup loader (project-env.ts) can use it before anything else runs;
 * packages/server/remote.ts (`isRemoteSession`) reads process.env through it.
 */

/** PLANNOTATOR_REMOTE: true for `1` / `true`, false for `0` / `false` (either word in any case), null when unset or anything else. */
export function remoteOverride(value: string | undefined): boolean | null {
  if (value === undefined) return null;
  if (value === "1" || value.toLowerCase() === "true") return true;
  if (value === "0" || value.toLowerCase() === "false") return false;
  return null;
}

/** Remote when PLANNOTATOR_REMOTE says so; when it decides nothing, when SSH_TTY or SSH_CONNECTION is set. */
export function isRemoteSessionEnv(env: Readonly<Record<string, string | undefined>>): boolean {
  const override = remoteOverride(env.PLANNOTATOR_REMOTE);
  if (override !== null) return override;
  return Boolean(env.SSH_TTY || env.SSH_CONNECTION);
}
