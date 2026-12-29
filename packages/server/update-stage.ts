/**
 * Background staging (owner's pick: "Download in the background, restart when
 * you press"). When the Inbox learns of a newer release it starts
 * `plannotator update-stage vX.Y.Z` at background priority, one at a time.
 * That run downloads exactly what Update now would (fetchUpdateFiles: the
 * install script and the pinned checksums, this binary's own fetch), then the
 * binary itself, checks it against the pinned checksum, runs it once with
 * `--version` (it must start; macOS's first-run check is per path, about
 * 1.4 s, so the installed path still pays it once), and only then renames the whole folder into place:
 *
 *   <data dir>/update-staged/<version>/   install.sh, expected-sha256, plannotator, staged.json
 *
 * A folder by a version's name is always complete; a killed, partial or
 * corrupt download only ever leaves `.partial-*`, which the next sweep removes.
 *
 * Every install (Update now, auto-update, a linked machine's Update,
 * `plannotator update`) runs `update-prepare`, which takes a complete stage
 * for its version (renamed to `.taken-*`, so two installs never share it) and
 * hands the binary to install.sh as PLANNOTATOR_STAGED_BINARY. install.sh
 * hashes it again and, on any mismatch, downloads as before. Without a stage
 * nothing changes.
 */

import { spawn } from "node:child_process";
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import { compareStableVersions, normalizeStableVersion } from "@plannotator/shared/update-check";
import { isUpdateLockHeld } from "./auto-update";
import { fetchUpdateFiles, normalizeReleaseTag, releaseDownloadUrl, type PrepareDeps } from "./update-prepare";

export const UPDATE_STAGE_COMMAND = "update-stage";
export const STAGED_DIR = "update-staged";
const LOCK = ".lock";
const FAILED = "failed.json";
const MANIFEST = "staged.json";
/** A stager that stopped touching its lock this long ago is gone. */
export const STAGE_LOCK_STALE_MS = 5 * 60_000;
const STAGE_HEARTBEAT_MS = 30_000;
/** A download that adds no byte for this long is given up (and retried later). */
export const STAGE_STALL_MS = 60_000;
/** The whole stage never runs longer than this. */
export const STAGE_DEADLINE_MS = 6 * 60 * 60_000;
/** After a failed stage: 10 min, 20, 40, ... at most 6 h. A newer release is tried at once. */
export function stageRetryMs(attempts: number): number {
  return Math.min(10 * 60_000 * 2 ** Math.max(0, attempts - 1), 6 * 60 * 60_000);
}

export interface StagedManifest {
  version: string;
  asset: string;
  sha256: string;
  size: number;
  stagedAt: number;
  scriptChecksPin: boolean;
}

export const stagedRoot = (dataDir: string) => join(dataDir, STAGED_DIR);

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/** The complete stage for `version` (or the newest one), checked against its manifest; null when there is none. */
export function readStaged(dataDir: string, version?: string): { dir: string; manifest: StagedManifest } | null {
  const root = stagedRoot(dataDir);
  let names: string[] = [];
  try {
    names = readdirSync(root);
  } catch {
    return null;
  }
  const versions = names
    .filter((n) => normalizeStableVersion(n) === n && (!version || n === normalizeStableVersion(version)))
    .sort((a, b) => compareStableVersions(b, a) ?? 0);
  for (const name of versions) {
    const dir = join(root, name);
    const m = readJson<StagedManifest>(join(dir, MANIFEST));
    if (!m || m.version !== name || !/^[0-9a-f]{64}$/.test(m.sha256)) continue;
    try {
      if (statSync(join(dir, "plannotator")).size !== m.size || !existsSync(join(dir, "install.sh"))) continue;
    } catch {
      continue;
    }
    return { dir, manifest: m };
  }
  return null;
}

export interface TakenStage {
  binary: string;
  script: string;
  expected: string;
  scriptChecksPin: boolean;
}

/**
 * update-prepare's half: claim the stage for `tag` by renaming it to
 * `.taken-<pid>-…`, so it is used once. The wrapper removes it after
 * install.sh; a killed install leaves it to the sweep.
 */
export function takeStaged(dataDir: string, tag: string): TakenStage | null {
  const version = normalizeStableVersion(tag);
  const staged = version ? readStaged(dataDir, version) : null;
  if (!staged) return null;
  const taken = join(stagedRoot(dataDir), `.taken-${process.pid}-${Date.now()}`);
  try {
    renameSync(staged.dir, taken);
    return {
      binary: join(taken, "plannotator"),
      script: readFileSync(join(taken, "install.sh"), "utf8"),
      expected: readFileSync(join(taken, "expected-sha256"), "utf8").trim(),
      scriptChecksPin: staged.manifest.scriptChecksPin,
    };
  } catch {
    rmSync(taken, { recursive: true, force: true });
    return null;
  }
}

// ---------------------------------------------------------------------------
// One stager at a time: update-staged/.lock holds its pid, touched every 30 s.
// ---------------------------------------------------------------------------

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The live stager's pid, or null (none, or one that died or stopped touching its lock). */
export function stagerPid(dataDir: string, now: number = Date.now()): number | null {
  const path = join(stagedRoot(dataDir), LOCK);
  try {
    const pid = Number(readFileSync(path, "utf8").trim());
    if (now - statSync(path).mtimeMs < STAGE_LOCK_STALE_MS && pidAlive(pid)) return pid;
  } catch {}
  return null;
}

function acquireStageLock(dataDir: string): boolean {
  const root = stagedRoot(dataDir);
  mkdirSync(root, { recursive: true });
  const path = join(root, LOCK);
  for (let i = 0; i < 2; i++) {
    try {
      writeFileSync(path, `${process.pid}\n`, { flag: "wx" });
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST" || stagerPid(dataDir) !== null) return false;
      rmSync(path, { force: true });
    }
  }
  return false;
}

function releaseStageLock(dataDir: string): void {
  const path = join(stagedRoot(dataDir), LOCK);
  try {
    if (readFileSync(path, "utf8").trim() === String(process.pid)) rmSync(path, { force: true });
  } catch {}
}

/** Update now and a linked machine's Update download in the foreground: the background one stops (its partial folder goes). */
export function stopStaging(dataDir: string): void {
  const pid = stagerPid(dataDir);
  if (pid === null || pid === process.pid) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {}
}

// ---------------------------------------------------------------------------
// Failures and the sweep
// ---------------------------------------------------------------------------

export interface StageFailure {
  version: string;
  at: number;
  attempts: number;
  error: string;
}

export function readStageFailure(dataDir: string): StageFailure | null {
  return readJson<StageFailure>(join(stagedRoot(dataDir), FAILED));
}

function noteFailure(dataDir: string, version: string, error: string, now: number): void {
  const before = readStageFailure(dataDir);
  const attempts = before?.version === version ? before.attempts + 1 : 1;
  try {
    writeFileSync(join(stagedRoot(dataDir), FAILED), `${JSON.stringify({ version, at: now, attempts, error: error.slice(0, 300) })}\n`);
  } catch {}
}

/**
 * Keep only what can still be used: the complete stage for `keep` (the newest
 * release, when it is newer than what runs and what is on disk); everything
 * else, and `.partial-*` / `.taken-*` folders no live process owns, goes.
 */
export function sweepStaged(dataDir: string, keep: string | null, now: number = Date.now()): void {
  const root = stagedRoot(dataDir);
  let names: string[] = [];
  try {
    names = readdirSync(root);
  } catch {
    return;
  }
  const live = stagerPid(dataDir, now);
  for (const name of names) {
    if (name === LOCK || name === FAILED || name === keep) continue;
    const partial = /^\.partial-(\d+)-/.exec(name);
    if (partial && Number(partial[1]) === live) continue;
    // A taken stage is its install's until the wrapper removes it: kept while an install holds update.lock, and its first hour.
    const taken = /^\.taken-\d+-(\d+)$/.exec(name);
    if (taken && (now - Number(taken[1]) < 60 * 60_000 || isUpdateLockHeld(dataDir))) continue;
    rmSync(join(root, name), { recursive: true, force: true });
  }
}

/** Whether the Inbox should start a stager for `version` now. */
export function stageDue(dataDir: string, version: string, now: number = Date.now()): boolean {
  if (readStaged(dataDir, version)) return false;
  if (stagerPid(dataDir, now) !== null) return false;
  const failed = readStageFailure(dataDir);
  if (failed && failed.version === version && now - failed.at < stageRetryMs(failed.attempts)) return false;
  return true;
}

/**
 * A command run at background priority (macOS: `taskpolicy -b`, background QoS for CPU, disk and network; Linux:
 * `nice -n 19` and the idle I/O class); elsewhere as it is.
 */
export function atBackgroundPriority(own: readonly string[], platform: NodeJS.Platform = process.platform): string[] {
  return platform === "darwin" && existsSync("/usr/sbin/taskpolicy")
    ? ["/usr/sbin/taskpolicy", "-b", ...own]
    : platform === "linux"
      ? ["/bin/sh", "-c", 'command -v ionice >/dev/null 2>&1 && ionice -c 3 -p $$ >/dev/null 2>&1; exec nice -n 19 "$@"', "plannotator-background", ...own]
      : [...own];
}

/** Start the stager: this binary again, detached from requests, at background priority. */
export function spawnStager(version: string, invocation: { binary: string; entry: string }, platform: NodeJS.Platform = process.platform): void {
  const own = [invocation.binary, ...(invocation.entry ? [invocation.entry] : []), UPDATE_STAGE_COMMAND, version];
  const [file, ...args] = atBackgroundPriority(own, platform);
  const child = spawn(file!, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => {});
  child.unref();
}

// ---------------------------------------------------------------------------
// The stager
// ---------------------------------------------------------------------------

export interface StageDeps extends PrepareDeps {
  dataDir: string;
  now?: () => number;
  stallMs?: number;
  /** The staged binary's own answer to `--version` (default: run it). */
  probe?: (binary: string) => Promise<string | null>;
  signal?: AbortSignal;
}

export type StageResult = { ok: true; dir: string } | { ok: false; error: string };

async function download(url: string, file: string, f: typeof fetch, stallMs: number, signal: AbortSignal): Promise<string | null> {
  const stop = new AbortController();
  const both = AbortSignal.any([signal, stop.signal]);
  let timer = setTimeout(() => stop.abort(), stallMs);
  try {
    const res = await f(url, { redirect: "follow", headers: { "user-agent": "plannotator-update" }, signal: both });
    if (!res.ok || !res.body) return `HTTP ${res.status}`;
    const out = createWriteStream(file, { mode: 0o600 });
    const body = Readable.fromWeb(res.body as never);
    body.on("data", () => {
      clearTimeout(timer);
      timer = setTimeout(() => stop.abort(), stallMs);
    });
    await pipeline(body, out, { signal: both });
    return null;
  } catch (err) {
    return stop.signal.aborted ? "the download stalled" : (err instanceof Error ? err.message : String(err)).slice(0, 160);
  } finally {
    clearTimeout(timer);
  }
}

function run(file: string, args: string[], stdout?: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    let out = "";
    const child = spawn(file, args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    const sink = stdout ? createWriteStream(stdout, { mode: 0o600 }) : null;
    if (sink) child.stdout!.pipe(sink);
    else child.stdout!.on("data", (c) => (out += c));
    const timer = setTimeout(() => child.kill("SIGKILL"), 5 * 60_000);
    child.on("error", () => resolve({ code: -1, out }));
    child.on("close", (code) => {
      clearTimeout(timer);
      if (sink) sink.end(() => resolve({ code: code ?? -1, out }));
      else resolve({ code: code ?? -1, out });
    });
  });
}

async function sha256File(path: string): Promise<string> {
  const hash = new Bun.CryptoHasher("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function probeVersion(binary: string): Promise<string | null> {
  const r = await run(binary, ["--version"]);
  const m = /^plannotator\s+(\S+)/.exec(r.out.trim());
  return r.code === 0 && m ? m[1]! : null;
}

/** Download, check and stage one release. Never throws; a failure leaves no complete stage. */
export async function stageUpdate(deps: StageDeps): Promise<StageResult> {
  const tag = normalizeReleaseTag(deps.version);
  const version = normalizeStableVersion(deps.version);
  if (!tag || !version) return { ok: false, error: `not a release version: ${deps.version}` };
  const signal = deps.signal ?? new AbortController().signal;
  const files = await fetchUpdateFiles(deps);
  if (!files.ok) return { ok: false, error: files.error };
  const sha = new RegExp(`(?:^| )${files.native}=([0-9a-f]{64})`).exec(files.expected)?.[1];
  if (!sha) return { ok: false, error: "no checksum for this machine's binary" };
  const root = stagedRoot(deps.dataDir);
  mkdirSync(root, { recursive: true });
  const partial = mkdtempSync(join(root, `.partial-${process.pid}-`));
  const onAbort = () => rmSync(partial, { recursive: true, force: true });
  signal.addEventListener("abort", onAbort);
  try {
    const f = deps.fetchImpl ?? fetch;
    const stall = deps.stallMs ?? STAGE_STALL_MS;
    const url = `${releaseDownloadUrl(deps.env ?? process.env)}/${tag}/${files.native}`;
    const binary = join(partial, "plannotator");
    let got = false;
    let lastError = "";
    // The smallest copy this machine can unpack first, as install.sh does, then the plain binary.
    const tries: [string, (archive: string) => Promise<boolean>][] = [
      [".tar.xz", async (a) => (await run("tar", ["-xJOf", a, files.native], binary)).code === 0],
      [".gz", async (a) => pipeline(createReadStream(a), createGunzip(), createWriteStream(binary, { mode: 0o600 })).then(() => true, () => false)],
      ["", async () => true],
    ];
    const xz = process.platform === "darwin" || Bun.which("xz", { PATH: process.env.PATH }) !== null;
    for (const [suffix, unpack] of tries) {
      if (signal.aborted) break;
      if (suffix === ".tar.xz" && !xz) continue;
      const target = suffix ? join(partial, `download${suffix}`) : binary;
      const error = await download(url + suffix, target, f, stall, signal);
      if (error) {
        lastError = `${files.native}${suffix}: ${error}`;
        rmSync(target, { force: true });
        continue;
      }
      const unpacked = await unpack(target);
      if (suffix) rmSync(target, { force: true });
      if (unpacked && (await sha256File(binary)) === sha) {
        got = true;
        break;
      }
      lastError = `${files.native}${suffix}: doesn't match the checksum Plannotator fetched`;
      rmSync(binary, { force: true });
    }
    if (signal.aborted) return { ok: false, error: "stopped" };
    if (!got) return { ok: false, error: lastError || "the download failed" };
    chmodSync(binary, 0o755);
    const answered = await (deps.probe ?? probeVersion)(binary);
    if (answered !== version) return { ok: false, error: `the downloaded binary answered ${answered ?? "nothing"} to --version` };
    writeFileSync(join(partial, "install.sh"), files.script, { mode: 0o600 });
    writeFileSync(join(partial, "expected-sha256"), files.expected, { mode: 0o600 });
    const manifest: StagedManifest = {
      version,
      asset: files.native,
      sha256: sha,
      size: statSync(binary).size,
      stagedAt: (deps.now ?? Date.now)(),
      scriptChecksPin: files.scriptChecksPin,
    };
    writeFileSync(join(partial, MANIFEST), `${JSON.stringify(manifest)}\n`, { mode: 0o600 });
    const dir = join(root, version);
    rmSync(dir, { recursive: true, force: true });
    renameSync(partial, dir);
    return { ok: true, dir };
  } catch (err) {
    return { ok: false, error: (err instanceof Error ? err.message : String(err)).slice(0, 160) };
  } finally {
    signal.removeEventListener("abort", onAbort);
    if (existsSync(partial)) rmSync(partial, { recursive: true, force: true });
  }
}

/**
 * `plannotator update-stage <version>` (internal; the Inbox starts it). Exit 0
 * when the stage is there (made now, already there, or another stager has
 * it), 1 on a failure (recorded in failed.json for the back-off).
 */
export async function runUpdateStageCommand(args: string[], deps: Omit<StageDeps, "version">): Promise<number> {
  const version = normalizeStableVersion(args[0]);
  if (!version || args.length !== 1) return 2;
  if (readStaged(deps.dataDir, version)) return 0;
  if (!acquireStageLock(deps.dataDir)) return 0;
  const lockPath = join(stagedRoot(deps.dataDir), LOCK);
  const heartbeat = setInterval(() => {
    try {
      const t = new Date();
      utimesSync(lockPath, t, t);
    } catch {}
  }, STAGE_HEARTBEAT_MS);
  const stop = new AbortController();
  const deadline = setTimeout(() => stop.abort(), STAGE_DEADLINE_MS);
  let signalled = false;
  const onSignal = () => {
    signalled = true;
    stop.abort();
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
  try {
    const result = await stageUpdate({ ...deps, version, signal: stop.signal });
    const now = (deps.now ?? Date.now)();
    if (result.ok) {
      rmSync(join(stagedRoot(deps.dataDir), FAILED), { force: true });
      sweepStaged(deps.dataDir, version, now);
      return 0;
    }
    // Stopped for Update now: not a failure of the download.
    if (!signalled) noteFailure(deps.dataDir, version, result.error, now);
    return 1;
  } finally {
    clearInterval(heartbeat);
    clearTimeout(deadline);
    process.off("SIGTERM", onSignal);
    process.off("SIGINT", onSignal);
    releaseStageLock(deps.dataDir);
  }
}
