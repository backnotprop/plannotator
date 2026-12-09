import { basename } from "node:path";
import { childEnv } from "@plannotator/shared/child-env";
import { inboxCloudSessionFromEnv, inboxRepoOfRemote, type InboxCloudSessionIdentity } from "@plannotator/core/inbox-cloud";

/** Runs git in `cwd` and returns its trimmed stdout, or null when it fails. */
export type GitRead = (args: string[], cwd: string) => string | null;

const readGit: GitRead = (args, cwd) => {
  try {
    const ran = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "ignore", env: childEnv(), windowsHide: true });
    const text = ran.exitCode === 0 ? ran.stdout.toString().trim() : "";
    return text || null;
  } catch {
    return null;
  }
};

/** The cloud session this process runs in, labelled with `cwd`'s repository and branch. Null outside one. */
export function inboxCallCloudSession(env: Record<string, string | undefined>, cwd: string, git: GitRead = readGit, started?: string | null): InboxCloudSessionIdentity | null {
  const session = inboxCloudSessionFromEnv(env);
  if (!session) return null;
  const remote = git(["remote", "get-url", "origin"], cwd);
  const top = git(["rev-parse", "--show-toplevel"], cwd);
  const repo = (remote ? inboxRepoOfRemote(remote) : null) ?? (top ? basename(top) : null);
  const branch = git(["branch", "--show-current"], cwd);
  return { ...session, ...(repo ? { repo } : {}), ...(branch ? { branch } : {}), ...(started ? { started } : {}) };
}
