/**
 * Applies the Plannotator settings a project's `.env` files may give
 * (packages/shared/project-env.ts) to process.env, from the folder the binary
 * starts in. The FIRST import of apps/hook/server/index.ts, so it runs before
 * any other module reads process.env. Prints nothing; a file that is missing,
 * unreadable, not a regular file or over 1 MiB counts as absent.
 */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { projectEnvAssignments } from "@plannotator/shared/project-env";

const MAX_BYTES = 1024 * 1024;

function readStartFolderFile(name: string): string | null {
  const file = join(process.cwd(), name);
  const info = statSync(file, { throwIfNoEntry: false });
  if (!info?.isFile() || info.size > MAX_BYTES) return null;
  return readFileSync(file, "utf8");
}

try {
  for (const [key, value] of Object.entries(projectEnvAssignments({ env: process.env, readFile: readStartFolderFile }))) {
    process.env[key] = value;
  }
} catch {
  // A start folder that cannot be read (removed, no permission) gives no settings.
}
