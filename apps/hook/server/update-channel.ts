/**
 * `plannotator update --candidate [<tag>]`, `--release` and `--restore [<name>]`: the candidate channel.
 *
 * A candidate is a GitHub pre-release `vX.Y.Z-rc.N` built by .github/workflows/candidate.yml. Moving onto one
 * swaps only this binary (checksum checked), the way the installer's binary step does, and leaves skills, plugins
 * and install-flags.json as the last release install wrote them. Before the swap the Inbox's data is copied to
 * `<data dir>/backups/<time>-<version>/` (the newest 3 are kept). `--release` puts the latest release's binary
 * back the same way; `--restore` puts a backup's data back (the data it replaces is kept beside the backups).
 * A running Inbox is stopped and started again on the new binary, as the window's Restart does.
 */
import { chmodSync, copyFileSync, constants, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { readInboxRegistry, stopInbox } from "@plannotator/shared/inbox/registry";
import { parseCandidateVersion, parseStableVersion, releaseApiUrl } from "@plannotator/shared/update-check";
import { UPDATE_COMMAND_USAGE } from "./cli";

export interface ChannelDeps {
  currentVersion: string | undefined;
  dataDir: string;
  out: (text: string) => void;
  err: (text: string) => void;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  now: () => number;
  execPath?: string;
  arch?: string;
  fetchImpl?: typeof fetch;
  /** Stop a running Inbox and start it on the binary on disk. Answers whether one was running. */
  restartInbox?: (dataDir: string) => Promise<boolean>;
}

/** How many backups are kept; the oldest goes when a new one is made. */
export const CANDIDATE_BACKUPS_KEPT = 3;
/** What a backup holds: the Inbox's folder and the settings files beside it. */
const BACKED_UP = ["inbox", "config.json", "state.json"];

interface Release { tag_name: string; prerelease: boolean; draft: boolean; assets: { name: string; browser_download_url: string }[] }

function apiBase(env: NodeJS.ProcessEnv): string {
  return releaseApiUrl(env).replace(/\/+$/, "").replace(/\/[^/]*$/, "");
}

async function getJson(fetchImpl: typeof fetch, url: string): Promise<unknown> {
  const res = await fetchImpl(url, { headers: { Accept: "application/vnd.github+json", "User-Agent": "plannotator-cli" } });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

/** The release to install: a named tag, the newest candidate, or (`release`) the latest stable release. */
async function findRelease(fetchImpl: typeof fetch, env: NodeJS.ProcessEnv, want: { tag?: string; release?: boolean }): Promise<Release> {
  const base = apiBase(env);
  if (want.release) return (await getJson(fetchImpl, `${base}/latest`)) as Release;
  if (want.tag) return (await getJson(fetchImpl, `${base}/tags/${want.tag.startsWith("v") ? want.tag : `v${want.tag}`}`)) as Release;
  const list = (await getJson(fetchImpl, `${base}?per_page=30`)) as Release[];
  const newest = list.find((r) => !r.draft && parseCandidateVersion(r.tag_name));
  if (!newest) throw new Error("there is no candidate release yet");
  return newest;
}

function assetName(platform: NodeJS.Platform, arch: string): string {
  return `plannotator-${platform === "win32" ? "win32" : platform}-${arch}${platform === "win32" ? ".exe" : ""}`;
}

function sizeOf(path: string): number {
  const st = statSync(path);
  if (!st.isDirectory()) return st.size;
  return readdirSync(path).reduce((n, name) => n + sizeOf(join(path, name)), 0);
}

/** Copy a file or folder; on APFS each file is a clone, so a backup costs almost no space until files change. */
function copyTree(from: string, to: string): void {
  if (statSync(from).isDirectory()) {
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) copyTree(join(from, name), join(to, name));
  } else copyFileSync(from, to, constants.COPYFILE_FICLONE);
}

export function backupsDir(dataDir: string): string {
  return join(dataDir, "backups");
}

/** Copy the Inbox's data into a new backup and keep the newest CANDIDATE_BACKUPS_KEPT. Answers its folder and size. */
export function backupInboxData(dataDir: string, version: string, now: number): { path: string; bytes: number } {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
  const path = join(backupsDir(dataDir), `${stamp}-${version}`);
  mkdirSync(path, { recursive: true });
  for (const name of BACKED_UP) if (existsSync(join(dataDir, name))) copyTree(join(dataDir, name), join(path, name));
  const all = readdirSync(backupsDir(dataDir)).filter((n) => !n.startsWith("replaced-")).sort();
  for (const old of all.slice(0, Math.max(0, all.length - CANDIDATE_BACKUPS_KEPT))) rmSync(join(backupsDir(dataDir), old), { recursive: true, force: true });
  return { path, bytes: sizeOf(path) };
}

async function defaultRestart(dataDir: string): Promise<boolean> {
  if (!readInboxRegistry(dataDir)) return false;
  const stopped = await stopInbox(dataDir);
  if (stopped.state !== "stopped") return false;
  const { ensureInboxRunning } = await import("./inbox-command");
  await ensureInboxRunning(dataDir);
  return true;
}

function mb(bytes: number): string {
  return `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;
}

export async function runChannelCommand(args: string[], deps: ChannelDeps): Promise<number> {
  const { out, err, dataDir, env } = deps;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const restart = deps.restartInbox ?? defaultRestart;
  const mode = args.includes("--restore") ? "restore" : args.includes("--release") ? "release" : "candidate";
  const rest = args.filter((a) => a !== "--candidate" && a !== "--release" && a !== "--restore");
  if (rest.length > 1 || rest.some((a) => a.startsWith("-")) || (mode === "release" && rest.length > 0)) {
    err(`${UPDATE_COMMAND_USAGE}\n`);
    return 2;
  }
  const current = deps.currentVersion ?? "dev";

  if (mode === "restore") {
    const names = existsSync(backupsDir(dataDir)) ? readdirSync(backupsDir(dataDir)).filter((n) => !n.startsWith("replaced-")).sort() : [];
    const name = rest[0] ?? names.at(-1);
    if (!name || !names.includes(name)) {
      err(names.length ? `No backup ${name}. Backups: ${names.join(", ")}\n` : `No backups in ${backupsDir(dataDir)}.\n`);
      return 1;
    }
    const wasRunning = readInboxRegistry(dataDir) ? await stopInbox(dataDir).then((r) => r.state === "stopped") : false;
    const aside = join(backupsDir(dataDir), `replaced-${new Date(deps.now()).toISOString().replace(/[:.]/g, "-")}`);
    mkdirSync(aside, { recursive: true });
    for (const item of BACKED_UP) {
      if (existsSync(join(dataDir, item))) renameSync(join(dataDir, item), join(aside, item));
      if (existsSync(join(backupsDir(dataDir), name, item))) copyTree(join(backupsDir(dataDir), name, item), join(dataDir, item));
    }
    if (wasRunning) await restart(dataDir);
    out(`Restored the Inbox's data from ${name}${wasRunning ? " and restarted the Inbox" : ""}. The data it replaced is in ${aside}\n`);
    return 0;
  }

  let release: Release;
  try {
    release = await findRelease(fetchImpl, env, mode === "release" ? { release: true } : { tag: rest[0] });
  } catch (error) {
    err(`Could not find the ${mode === "release" ? "latest release" : "candidate"}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  const version = release.tag_name.replace(/^v/, "");
  const name = assetName(deps.platform, deps.arch ?? process.arch);
  const asset = release.assets.find((a) => a.name === name);
  const sum = release.assets.find((a) => a.name === `${name}.sha256`);
  if (!asset || !sum) {
    err(`${release.tag_name} has no ${name} for this computer.\n`);
    return 1;
  }
  let bytes: Uint8Array;
  try {
    const [bin, digest] = await Promise.all([
      fetchImpl(asset.browser_download_url).then(async (r) => (r.ok ? new Uint8Array(await r.arrayBuffer()) : Promise.reject(new Error(`download answered ${r.status}`)))),
      fetchImpl(sum.browser_download_url).then(async (r) => (r.ok ? (await r.text()).trim().split(/\s+/)[0] : Promise.reject(new Error(`checksum answered ${r.status}`)))),
    ]);
    if (createHash("sha256").update(bin).digest("hex") !== digest) throw new Error("the download didn't match its checksum");
    bytes = bin;
  } catch (error) {
    err(`Couldn't download ${release.tag_name}: ${error instanceof Error ? error.message : String(error)}. ${current} is still installed.\n`);
    return 1;
  }

  // Before a candidate's first start: a copy of the data as this version left it.
  const backup = parseCandidateVersion(version) && version !== current && existsSync(join(dataDir, "inbox")) ? backupInboxData(dataDir, current, deps.now()) : null;

  const target = deps.execPath ?? process.execPath;
  const staged = join(dirname(target), `.plannotator-${version}-${process.pid}`);
  writeFileSync(staged, bytes);
  if (deps.platform !== "win32") chmodSync(staged, 0o755);
  renameSync(staged, target);

  const restarted = await restart(dataDir);
  const kind = parseStableVersion(version) ? "release" : "candidate";
  out(
    `Plannotator ${version} (${kind}) is installed, was ${current}.` +
      (restarted ? " The Inbox restarted on it." : "") +
      (backup ? ` Data backed up to ${backup.path} (${mb(backup.bytes)}); put it back with: plannotator update --restore` : "") +
      (kind === "candidate" ? " Back to the release: plannotator update --release" : "") +
      "\n",
  );
  return 0;
}
