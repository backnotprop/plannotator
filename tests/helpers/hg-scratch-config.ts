import { spawnSync } from "node:child_process";

const hgConfig = {
  HGRCPATH: process.platform === "win32" ? "NUL" : "/dev/null",
  HGRCSKIPREPO: undefined,
  HGPLAIN: "1",
  HGPLAINEXCEPT: undefined,
  HGUSER: "Canary <canary@example.invalid>",
  HGMERGE: "internal:fail",
};

function setHgEnv(target: NodeJS.ProcessEnv, config: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(config)) {
    if (value === undefined) delete target[key];
    else target[key] = value;
  }
}

export function isolateHgConfig(): () => void {
  const saved = Object.fromEntries(Object.keys(hgConfig).map(key => [key, process.env[key]]));
  setHgEnv(process.env, hgConfig);
  return () => setHgEnv(process.env, saved);
}

function scratchEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  setHgEnv(env, hgConfig);
  return env;
}

export function hasHg(): boolean {
  return spawnSync("hg", ["--version"], { env: scratchEnv(), stdio: "ignore" }).status === 0;
}

export function scratchHg(cwd: string, args: string[], expected = 0): string {
  const result = spawnSync("hg", args, { cwd, env: scratchEnv(), encoding: "utf8" });
  if (result.status !== expected) throw new Error(`hg ${args.join(" ")}: ${result.stderr || result.error}`);
  return result.stdout.trim();
}
