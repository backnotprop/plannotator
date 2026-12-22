import { statSync } from "node:fs";
import { isAbsolute, join, resolve, win32 } from "node:path";
import { findCli } from "@plannotator/shared/cli-lookup";
import { envPathOf, pathFoldersOf } from "./env-path";

const WINDOWS_PROGRAMS = [".exe", ".cmd", ".bat"] as const;

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** An agent's command on `env`'s PATH, never one in `folder` (the project it starts in) or the Inbox's own folder. */
export function findLaunchCli(bin: string, platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>, folder?: string): string | null {
  const folders = pathFoldersOf(envPathOf(env, platform), platform);
  if (platform === "win32") {
    const place = (path: string) => win32.resolve(path).toLowerCase();
    const skipped = new Set([process.cwd(), ...(folder ? [folder] : [])].map(place));
    for (const entry of folders) {
      if (!win32.isAbsolute(entry) || skipped.has(place(entry))) continue;
      for (const extension of WINDOWS_PROGRAMS) {
        const file = win32.join(entry, `${bin}${extension}`);
        if (isFile(file)) return file;
      }
    }
    return null;
  }
  const project = folder && isAbsolute(folder) ? resolve(folder) : null;
  const pathValue = folders.filter((entry) => !project || !isAbsolute(entry) || resolve(entry) !== project).join(":");
  return findCli(bin, { platform, pathValue, loginFolders: [], folders: [] })?.file ?? null;
}

/** Where agents install themselves, searched after PATH: on Windows an Inbox that was running before the install still has the old PATH. */
export function agentInstallFolders(home: string, env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== "win32") return [join(home, ".local", "bin"), join(home, ".claude", "local")];
  const local = env.LOCALAPPDATA || win32.join(home, "AppData", "Local");
  const roaming = env.APPDATA || win32.join(home, "AppData", "Roaming");
  return [
    win32.join(home, ".local", "bin"),
    win32.join(home, ".claude", "local"),
    win32.join(roaming, "npm"),
    win32.join(local, "Microsoft", "WinGet", "Links"),
    win32.join(local, "agy", "bin"),
    win32.join(home, ".grok", "bin"),
    win32.join(local, "Programs", "muse"),
    win32.join(local, "Kiro-Cli"),
    ...(env.ProgramFiles ? [win32.join(env.ProgramFiles, "Kiro-Cli")] : []),
    win32.join(local, "GitHubCopilotCLI"),
    win32.join(local, "devin", "cli", "bin"),
    win32.join(home, "bin"),
  ];
}
