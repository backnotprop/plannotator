import { basename } from "node:path";
import { inboxCloudSessionFromEnv, type InboxCloudSessionIdentity } from "@plannotator/core/inbox-cloud";

/** Runs git in `cwd` and returns its trimmed stdout, or null when it fails. */
export type GitRead = (args: string[], cwd: string) => string | null;

const readGit: GitRead = (args, cwd) => {
  try {
    const ran = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "ignore" });
    const text = ran.exitCode === 0 ? ran.stdout.toString().trim() : "";
    return text || null;
  } catch {
    return null;
  }
};

/** `owner/name` of a git remote address (https or scp-style), else its last path part. */
export function repoOfRemote(remote: string): string | null {
  const path = remote.replace(/\.git$/, "").replace(/^[a-z]+:\/\/[^/]+\//i, "").replace(/^[^@/]+@[^:]+:/, "");
  const parts = path.split("/").filter(Boolean);
  return parts.length >= 2 ? parts.slice(-2).join("/") : (parts[0] ?? null);
}

/** The cloud session this process runs in, labelled with `cwd`'s repository and branch. Null outside one. */
export function inboxCallCloudSession(env: Record<string, string | undefined>, cwd: string, git: GitRead = readGit): InboxCloudSessionIdentity | null {
  const session = inboxCloudSessionFromEnv(env);
  if (!session) return null;
  const remote = git(["remote", "get-url", "origin"], cwd);
  const top = git(["rev-parse", "--show-toplevel"], cwd);
  const repo = (remote ? repoOfRemote(remote) : null) ?? (top ? basename(top) : null);
  const branch = git(["branch", "--show-current"], cwd);
  return { ...session, ...(repo ? { repo } : {}), ...(branch ? { branch } : {}) };
}
