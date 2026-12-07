import { spawnSync } from "node:child_process";

export const hgScratchEnv = {
  ...process.env,
  HGRCPATH: process.platform === "win32" ? "NUL" : "/dev/null",
  HGPLAIN: "1",
  HGUSER: "Canary <canary@example.invalid>",
  HGMERGE: "internal:fail",
};
delete hgScratchEnv.HGPLAINEXCEPT;

export function hasHg(): boolean {
  return spawnSync("hg", ["--version"], { env: hgScratchEnv, stdio: "ignore" }).status === 0;
}

export function scratchHg(cwd: string, args: string[], expected = 0): string {
  const result = spawnSync("hg", args, { cwd, env: hgScratchEnv, encoding: "utf8" });
  if (result.status !== expected) throw new Error(`hg ${args.join(" ")}: ${result.stderr || result.error}`);
  return result.stdout.trim();
}
