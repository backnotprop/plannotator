import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { childEnv } from "./child-env";
import type { ReviewHgRuntime } from "./hg-core";

// Repository ownership must not fall through to a containing Git checkout
// when Hg is unavailable or the nearest Hg checkout cannot run commands.
async function getRoot(cwd?: string) {
  let dir = await realpath(cwd ?? process.cwd()).catch(() => null);
  if (!dir) return null;
  for (;;) {
    if (await stat(join(dir, ".hg")).then(info => info.isDirectory(), () => false)) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export const hgRuntime: ReviewHgRuntime = {
  getRoot,
  async runHg(args, cwd, maxOutputBytes = 32 * 1024 * 1024) {
    return new Promise(resolve => {
      execFile("hg", args, {
        cwd, windowsHide: true, encoding: "buffer", maxBuffer: maxOutputBytes, timeout: 15_000,
        env: childEnv({ HGPLAIN: "1", HGPLAINEXCEPT: undefined, HGENCODING: "UTF-8" }),
      }, (error, stdout, stderr) => {
        if (error) {
          resolve({
            stdout: "", stderr: error.code === "ENOENT" ? "hg executable not found" : stderr.toString("utf8") || error.message,
            exitCode: typeof error.code === "number" ? error.code : 1,
            truncated: error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
          });
          return;
        }
        try {
          const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stdout);
          resolve({ stdout: text, stderr: stderr.toString("utf8"), exitCode: 0 });
        } catch {
          resolve({ stdout: "", stderr: "Mercurial output is not valid UTF-8", exitCode: 1 });
        }
      });
    });
  },
};
