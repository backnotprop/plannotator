/**
 * Applies the Plannotator settings a project's `.env` files may give
 * (packages/shared/project-env.ts) to process.env, from the folder the binary
 * starts in. The FIRST import of apps/hook/server/index.ts, so it runs before
 * any other module reads process.env (apps/hook/server/entry-first-import.test.ts
 * keeps it first). Prints nothing; a file that is missing, unreadable, not a
 * regular file or over 64 KiB counts as absent.
 */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PROJECT_ENV_MAX_FILE_BYTES, projectEnvAssignments } from "@plannotator/shared/project-env";

function readStartFolderFile(name: string): string | null {
  const file = join(process.cwd(), name);
  const info = statSync(file, { throwIfNoEntry: false });
  if (!info?.isFile() || info.size > PROJECT_ENV_MAX_FILE_BYTES) return null;
  return readFileSync(file, "utf8");
}

try {
  for (const [key, value] of Object.entries(projectEnvAssignments({ env: process.env, readFile: readStartFolderFile }))) {
    process.env[key] = value;
  }
} catch {
  // A start folder that cannot be read (removed, no permission) gives no settings.
}
