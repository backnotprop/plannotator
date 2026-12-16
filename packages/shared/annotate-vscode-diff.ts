/**
 * The two files `POST /api/plan/vscode-diff` opens in an annotate session
 * (#4853): the stored version the page's diff is against, and the newest
 * stored version of the same file, which is the text the page's diff shows.
 * Shared by the Bun annotate server (packages/server/annotate.ts) and the Pi
 * one (apps/pi-extension/server/serverAnnotate.ts); each picks the history
 * slug (the session's own file, or a folder file named by `path`) and runs
 * its own `code --diff`.
 */
import { getPlanVersionPath, listVersions } from "./storage";

export type AnnotateVscodeDiffFiles =
  | { ok: true; basePath: string; currentPath: string }
  | { ok: false; status: 400 | 404; error: string };

export function annotateVscodeDiffFiles(
  project: string,
  slug: string | null,
  baseVersion: unknown,
): AnnotateVscodeDiffFiles {
  if (typeof baseVersion !== "number" || !Number.isInteger(baseVersion) || baseVersion < 1) {
    return { ok: false, status: 400, error: "Missing baseVersion" };
  }
  const latest = slug ? listVersions(project, slug).at(-1)?.version : undefined;
  if (!slug || latest === undefined) {
    return { ok: false, status: 404, error: "No version history" };
  }
  const basePath = getPlanVersionPath(project, slug, baseVersion);
  const currentPath = getPlanVersionPath(project, slug, latest);
  if (!basePath || !currentPath) {
    return { ok: false, status: 404, error: `Version ${baseVersion} not found` };
  }
  return { ok: true, basePath, currentPath };
}
