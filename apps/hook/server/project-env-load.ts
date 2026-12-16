/**
 * Applies the Plannotator settings a project's `.env` files may give
 * (packages/shared/project-env.ts) to process.env, from the folder the binary
 * starts in. The FIRST import of apps/hook/server/index.ts, so it runs before
 * any other module reads process.env (apps/hook/server/entry-first-import.test.ts
 * keeps it first). Prints nothing; a file that is missing, unreadable, not a
 * regular file or over 64 KiB counts as absent.
 */
import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { PROJECT_ENV_MAX_FILE_BYTES, projectEnvAssignments } from "@plannotator/shared/project-env";

function readStartFolderFile(name: string): string | null {
  const file = join(process.cwd(), name);
  // Checked before the open so a FIFO is never opened (that would wait for a writer).
  const info = statSync(file, { throwIfNoEntry: false });
  if (!info?.isFile() || info.size > PROJECT_ENV_MAX_FILE_BYTES) return null;
  const fd = openSync(file, "r");
  try {
    if (!fstatSync(fd).isFile()) return null;
    // The read itself is bounded: a file's reported size can be less than what
    // it gives (it grew, or the system reports 0), so one byte over the limit
    // means "too large" and the file counts as absent.
    const buffer = Buffer.allocUnsafe(PROJECT_ENV_MAX_FILE_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const got = readSync(fd, buffer, length, buffer.length - length, null);
      if (got === 0) break;
      length += got;
    }
    if (length > PROJECT_ENV_MAX_FILE_BYTES) return null;
    return buffer.toString("utf8", 0, length);
  } finally {
    closeSync(fd);
  }
}

try {
  for (const [key, value] of Object.entries(projectEnvAssignments({ env: process.env, readFile: readStartFolderFile }))) {
    process.env[key] = value;
  }
} catch {
  // A start folder that cannot be read (removed, no permission) gives no settings.
}
