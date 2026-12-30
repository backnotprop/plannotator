/**
 * `plannotator update --candidate [<tag>]`, `--release` and `--restore [<backup>]`: the candidate channel.
 *
 * A candidate is a GitHub pre-release `vX.Y.Z-rc.N` built by .github/workflows/candidate.yml. A switch, in order:
 * check (the install script's own binary, a release or candidate version, a candidate newer than what runs, or the
 * latest release), download and check the sha256, run the downloaded file with --version, stop the Inbox under its
 * start lock (`whileInboxStopped`, as `plannotator inbox restart`), back the data folder up (update-channel-data.ts),
 * swap the binary (the one it replaces stays as `<binary>.previous`), start the Inbox again as it ran, and check it
 * answers on the new version. Any failure puts the binary and the data back and starts the Inbox as it was.
 * Only the binary changes: skills, plugins and install-flags.json stay as the last release install left them.
 */
import { chmodSync, copyFileSync, linkSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { acquireUpdateLock, autoUpdatePaths, isManagedBinary, parseUpdateLockHolder, removeJudgedLock, thisLockMachine } from "@plannotator/server/auto-update";
import { isPidAlive } from "@plannotator/shared/inbox/registry";
import {
  fetchLatestFromPage,
  installCommandFor,
  isUpdatableVersion,
  normalizeStableVersion,
  parseCandidateVersion,
  readInstallFlags,
  releaseApiUrl,
  releasePageUrl,
} from "@plannotator/shared/update-check";
import { UPDATE_COMMAND_USAGE } from "./cli";
import type { InboxStoppedRun } from "./inbox-command";
import { backupData, cloneFile, defaultBackup, emptyTrash, listBackups, listRecreated, restoreData, settleUnfinishedRestore, type CopyFile, type Tick } from "./update-channel-data";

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
  /** `whileInboxStopped` (inbox-command.ts); tests pass a stand-in. */
  whileStopped?: <T>(
    dataDir: string,
    work: (keepFresh: Tick) => Promise<T> | T,
    options?: { start?: boolean; tailscale?: boolean; startIf?: (value: T) => boolean; command?: string[] },
  ) => Promise<InboxStoppedRun<T>>;
  /** What `<file> --version` prints, or null when it does not run. */
  probe?: (file: string) => string | null;
  copyFile?: CopyFile;
}

interface Asset { name: string; browser_download_url: string }
interface Release { tag_name: string; prerelease?: boolean; draft?: boolean; assets: Asset[] }

const defaultWhileStopped: NonNullable<ChannelDeps["whileStopped"]> = async (dataDir, work, options) => (await import("./inbox-command")).whileInboxStopped(dataDir, work, options);

function defaultProbe(file: string): string | null {
  const r = spawnSync(file, ["--version"], { encoding: "utf8", timeout: 30_000, env: process.env, windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : null;
}

async function getJson(fetchImpl: typeof fetch, url: string): Promise<unknown> {
  const res = await fetchImpl(url, { headers: { Accept: "application/vnd.github+json", "User-Agent": "plannotator-cli" } });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

function apiBase(env: NodeJS.ProcessEnv): string {
  return releaseApiUrl(env).replace(/\/+$/, "").replace(/\/[^/]*$/, "");
}

/** -1, 0, 1: a release or candidate version against another; a candidate sorts before its release. */
function compareVersions(a: string, b: string): number {
  const key = (v: string): number[] => {
    const c = parseCandidateVersion(v);
    if (c) return [...c.release, 0, c.rc];
    return [...(normalizeStableVersion(v) ?? "0.0.0").split(".").map(Number), 1, 0];
  };
  const x = key(a);
  const y = key(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! < y[i]! ? -1 : 1;
  return 0;
}

/** The newest candidate, or the named one. Throws with the reason a person reads. */
async function findCandidate(fetchImpl: typeof fetch, env: NodeJS.ProcessEnv, tag: string | undefined): Promise<Release> {
  const base = apiBase(env);
  if (tag) {
    const named = tag.startsWith("v") ? tag : `v${tag}`;
    if (!parseCandidateVersion(named)) throw new Error(`${named} is not a candidate (vX.Y.Z-rc.N). Back to the release: plannotator update --release`);
    const r = (await getJson(fetchImpl, `${base}/tags/${named}`)) as Release;
    if (!r.prerelease || r.draft) throw new Error(`${named} is not a published pre-release`);
    return r;
  }
  const list = (await getJson(fetchImpl, `${base}?per_page=50`)) as Release[];
  const all = list.filter((r) => r.prerelease && !r.draft && parseCandidateVersion(r.tag_name));
  const newest = all.reduce<Release | null>((best, r) => (!best || compareVersions(r.tag_name, best.tag_name) > 0 ? r : best), null);
  if (!newest) throw new Error("there is no candidate yet");
  return newest;
}

/** The latest release: GitHub's API, else the release page's redirect (as `plannotator update` reads it). */
async function findLatestRelease(fetchImpl: typeof fetch, env: NodeJS.ProcessEnv, asset: string): Promise<Release> {
  try {
    return (await getJson(fetchImpl, `${apiBase(env)}/latest`)) as Release;
  } catch (apiError) {
    const page = releasePageUrl(env);
    const found = await fetchLatestFromPage(page, fetchImpl);
    if (!found.ok || !page) throw apiError;
    const dl = (name: string) => page.replace(/\/latest\/?$/, `/download/v${found.release.tag}/${name}`);
    return { tag_name: `v${found.release.tag}`, assets: [asset, `${asset}.sha256`].map((name) => ({ name, browser_download_url: dl(name) })) };
  }
}

async function download(fetchImpl: typeof fetch, release: Release, name: string): Promise<Uint8Array> {
  const asset = release.assets.find((a) => a.name === name);
  const sum = release.assets.find((a) => a.name === `${name}.sha256`);
  if (!asset || !sum) throw new Error(`${release.tag_name} has no ${name} for this computer`);
  const [bin, digest] = await Promise.all([
    fetchImpl(asset.browser_download_url).then(async (r) => (r.ok ? new Uint8Array(await r.arrayBuffer()) : Promise.reject(new Error(`the download answered ${r.status}`)))),
    fetchImpl(sum.browser_download_url).then(async (r) => (r.ok ? (await r.text()).trim().split(/\s+/)[0] : Promise.reject(new Error(`the checksum answered ${r.status}`)))),
  ]);
  if (createHash("sha256").update(bin).digest("hex") !== digest) throw new Error("the download didn't match its checksum");
  return bin;
}

/** After going back to a release: how to put back the data as a release last left it, when the person wants that. */
function restoreHint(dataDir: string): string {
  const b = defaultBackup(dataDir);
  return b ? ` The data as ${b.version} left it before the candidate is backup ${b.name}: plannotator update --restore` : "";
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** `<to>` becomes a second name of `<from>`'s file (a copy where links do not work): the install path never goes missing. */
function keepAs(from: string, to: string): void {
  rmSync(to, { force: true });
  try {
    linkSync(from, to);
  } catch {
    copyFileSync(from, to);
  }
}

/** This process's group (Linux: /proc; macOS: ps), or null when it cannot be read. */
function processGroup(): number | null {
  try {
    const stat = readFileSync("/proc/self/stat", "utf8");
    const group = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2]);
    if (Number.isSafeInteger(group) && group > 1) return group;
  } catch {
    // Not Linux.
  }
  const r = spawnSync("/bin/ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8", timeout: 5_000, env: process.env, windowsHide: true });
  const group = Number(r.stdout?.trim());
  return Number.isSafeInteger(group) && group > 1 ? group : null;
}

/**
 * update.lock, as `plannotator update` takes it: no installer (auto-update or the person's) runs while a switch or a
 * restore does, and neither starts while one installs. Run as its group's leader (from a terminal), it names that group
 * and the machine (as the installer's wrapper does), so a switch that crashed or was killed releases it at once.
 * Answers its release, or null when an install holds it.
 */
export function takeUpdateLock(dataDir: string): (() => void) | null {
  const lock = autoUpdatePaths(dataDir).lock;
  // Only as its group's leader (a terminal's job): a group this process merely joined may outlive it, and a holder
  // line whose group lives keeps the lock past the hour. Otherwise the bare pid and the hour's rule, as before.
  const m = thisLockMachine();
  const holder = processGroup() === process.pid ? `pid=${process.pid} group=${process.pid} host=${m.host} boot=${m.boot} pidns=${m.pidns}` : String(process.pid);
  if (!acquireUpdateLock(lock, holder) && !(reapDeadLeader(lock) && acquireUpdateLock(lock, holder))) return null;
  return () => {
    try {
      if (readFileSync(lock, "utf8").trim() === holder) unlinkSync(lock);
    } catch {
      // Gone already.
    }
  };
}

/**
 * A holder line of this machine whose holder led its own group, and whose pid and group are both gone (a killed
 * switch or installer wrapper): released at once, without the handoff grace (a live pid, reused or not, keeps it).
 */
function reapDeadLeader(lock: string): boolean {
  try {
    const content = readFileSync(lock, "utf8");
    const h = parseUpdateLockHolder(content.trim());
    const m = thisLockMachine();
    if (!h || h.pid !== h.group || h.host !== m.host || h.boot !== m.boot || h.pidns !== m.pidns || isPidAlive(h.pid)) return false;
    try {
      process.kill(-h.group, 0);
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") return false;
    }
    return removeJudgedLock(lock, { ino: statSync(lock).ino, content });
  } catch {
    return false;
  }
}

/** Why update.lock is held, with the way out, for a refusal. */
function updateLockBusy(dataDir: string): string {
  const lock = autoUpdatePaths(dataDir).lock;
  let content = "";
  try {
    content = readFileSync(lock, "utf8").trim();
  } catch {}
  const pid = parseUpdateLockHolder(content)?.pid ?? (/^\d+$/.test(content) ? Number(content) : null);
  const who = pid && isPidAlive(pid) ? `an update or switch is running (process ${pid})` : "an update or switch holds the update lock";
  return `${who}. Try again when it finishes (${autoUpdatePaths(dataDir).log}); if no Plannotator update is running, delete ${lock} and try again`;
}

/** Under the start lock, first thing: undo a restore killed partway and move a killed copy's leftovers to the trash. */
function settle(dataDir: string, out: (text: string) => void, tick: Tick): void {
  const said = settleUnfinishedRestore(dataDir, tick);
  if (said) out(`${said}\n`);
}

/** Files a killed switch left beside the binary: a staged download whose process is gone, and a failed candidate. */
function removeLeftovers(target: string): void {
  const dir = dirname(target);
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const staged = /^\.plannotator-.+-(\d+)$/.exec(name);
    if ((staged && Number(staged[1]) !== process.pid && !isPidAlive(Number(staged[1]))) || join(dir, name) === `${target}.failed`) rmSync(join(dir, name), { force: true });
  }
}

/**
 * A Ctrl-C (SIGINT), SIGTERM or SIGHUP while a channel command runs: never mid-step. Before the Inbox is stopped the
 * command stops there and changes nothing; once it is stopped, the step under way (all synchronous) finishes and the
 * Inbox is started again, so nothing is ever left between renames. A kill (SIGKILL) is undone by the journal.
 */
function deferSignals(err: (text: string) => void): { arm: () => void; asked: () => string | null; done: () => void } {
  let asked: string | null = null;
  let armed = false;
  const on = (signal: NodeJS.Signals) => {
    if (!asked) err(`${signal}: stopping safely after the step under way…\n`);
    asked = signal;
  };
  const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
  return {
    // Before this (the download), a signal ends the command at once: nothing has changed yet.
    arm: () => {
      if (!armed) for (const s of signals) process.on(s, on);
      armed = true;
    },
    asked: () => asked,
    done: () => {
      if (armed) for (const s of signals) process.off(s, on);
    },
  };
}

export async function runChannelCommand(args: string[], deps: ChannelDeps): Promise<number> {
  const { out, err, dataDir, env, platform } = deps;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const whileStopped = deps.whileStopped ?? defaultWhileStopped;
  const copyFile = deps.copyFile ?? cloneFile;
  const mode = args.includes("--restore") ? "restore" : args.includes("--release") ? "release" : "candidate";
  const rest = args.filter((a) => a !== "--candidate" && a !== "--release" && a !== "--restore");
  if (rest.length > 1 || rest.some((a) => a.startsWith("-")) || (mode === "release" && rest.length > 0) || args.filter((a) => /^--(candidate|release|restore)$/.test(a)).length > 1) {
    err(`${UPDATE_COMMAND_USAGE}\n`);
    return 2;
  }
  const flags = readInstallFlags(dataDir).flags;
  const installer = installCommandFor(platform, flags);
  const current = deps.currentVersion;
  const execPath = deps.execPath ?? process.execPath;
  if (platform === "win32") {
    err("Candidates work on macOS and Linux only for now.\n");
    return 1;
  }
  if (!current || !isUpdatableVersion(current) || !isManagedBinary(execPath, platform, env, env.HOME || homedir())) {
    err(`Only a Plannotator the install script installed can switch to a candidate or back; this one ${current && isUpdatableVersion(current) ? "lives elsewhere" : "is a development build"}.\nTo install a release: ${installer}\n`);
    return 1;
  }

  const signals = deferSignals(err);
  try {
    const code = await runChannel(mode, rest, deps, { current, execPath, installer, flags, copyFile, whileStopped, fetchImpl, asked: signals.asked, arm: signals.arm });
    return code;
  } finally {
    signals.done();
    // After both locks are released: what the work moved to the trash (old backups, leftovers) is deleted now.
    emptyTrash(dataDir);
  }
}

interface ChannelRun {
  current: string;
  execPath: string;
  installer: string;
  flags: string[];
  copyFile: CopyFile;
  whileStopped: NonNullable<ChannelDeps["whileStopped"]>;
  fetchImpl: typeof fetch;
  asked: () => string | null;
  arm: () => void;
}

async function runChannel(mode: "restore" | "release" | "candidate", rest: string[], deps: ChannelDeps, run_: ChannelRun): Promise<number> {
  const { out, err, dataDir, env, platform } = deps;
  const { current, execPath, installer, flags, copyFile, whileStopped, fetchImpl, asked, arm } = run_;
  const stopped = () => `stopped by ${asked()} before anything changed`;
  removeLeftovers(realpathSync(execPath));

  if (mode === "restore") {
    const all = listBackups(dataDir);
    const chosen = rest[0] ? all.find((b) => b.name === rest[0]) : defaultBackup(dataDir);
    if (!chosen) {
      const kept = listRecreated(dataDir);
      // Not backups: what an undone restore kept, for copying back by hand.
      const keptLine = kept.length ? `\nKept by restores that were undone (files written again while they ran, not backups): ${kept.map((n) => join(dataDir, "backups", n)).join(", ")}` : "";
      err(`${all.length ? `${rest[0] ? `No backup ${rest[0]}.` : "No backup a release wrote; name one."} Backups: ${all.map((b) => b.name).join(", ")}` : `No backups in ${join(dataDir, "backups")}.`}${keptLine}\n`);
      return 1;
    }
    arm();
    const unlock = takeUpdateLock(dataDir);
    if (!unlock) {
      err(`Nothing was restored: ${updateLockBusy(dataDir)}.\n`);
      return 1;
    }
    const run = await whileStopped(
      dataDir,
      (keepFresh) => {
        try {
          if (asked()) throw new Error(stopped());
          settle(dataDir, out, keepFresh);
          out(`Restoring ${chosen.name}, the Inbox is stopped…\n`);
          const done = restoreData(dataDir, chosen.name, current, deps.now(), copyFile, keepFresh);
          for (const line of done.left) out(`${line}\n`);
          return { aside: done.aside, error: null };
        } catch (error) {
          return { aside: null, error: message(error) };
        }
      },
      { command: [realpathSync(execPath)] },
    ).finally(unlock);
    if (!run.ok) {
      err(`Nothing was restored: ${run.line}\n`);
      return 1;
    }
    if (run.value.error) {
      err(`Nothing was restored: ${run.value.error}.${run.wasRunning ? (run.started ? " The Inbox runs as before." : ` The Inbox did not start again: ${run.startError}`) : ""}\n`);
      return 1;
    }
    out(
      `Restored the data written by ${chosen.version} (backup ${chosen.name}).` +
        (run.wasRunning ? (run.started ? " The Inbox restarted on it." : ` The Inbox did not start again: ${run.startError}`) : "") +
        ` What it replaced is backup ${run.value.aside}.\n`,
    );
    return run.wasRunning && !run.started ? 1 : 0;
  }

  if (mode === "release" && !parseCandidateVersion(current)) {
    out(`Plannotator ${current} is a release; plannotator update installs newer releases.\n`);
    return 0;
  }
  if (flags.includes("verify-attestation")) {
    err(`Your install verifies build attestations, which ${mode === "release" ? "this command does not" : "candidates do not have"}.${mode === "release" ? ` To go back to the release, run:\n  ${installer}` : ""}\n`);
    return 1;
  }
  const name = `plannotator-${platform}-${deps.arch ?? process.arch}`;
  let release: Release;
  let bytes: Uint8Array;
  try {
    release = mode === "release" ? await findLatestRelease(fetchImpl, env, name) : await findCandidate(fetchImpl, env, rest[0]);
    const version = release.tag_name.replace(/^v/, "");
    if (mode === "candidate" && compareVersions(version, current) <= 0) {
      if (version === current) out(`Plannotator ${current} is already installed.\n`);
      else err(`${release.tag_name} is older than ${current}, so it is not installed: an older binary never opens data a newer one wrote.\n`);
      return version === current ? 0 : 1;
    }
    bytes = await download(fetchImpl, release, name);
  } catch (error) {
    err(`Nothing was changed: ${message(error)}. ${current} is still installed.\n`);
    return 1;
  }
  const version = release.tag_name.replace(/^v/, "");

  // The new binary beside the old one, proven to run before anything is stopped.
  const target = realpathSync(execPath);
  const staged = join(dirname(target), `.plannotator-${version}-${process.pid}`);
  const previous = `${target}.previous`;
  try {
    writeFileSync(staged, bytes, { mode: 0o755 });
    chmodSync(staged, 0o755);
    const said = (deps.probe ?? defaultProbe)(staged);
    if (!said?.includes(version)) throw new Error(`the downloaded ${version} did not run here (${said ?? "no answer"})`);
  } catch (error) {
    rmSync(staged, { force: true });
    err(`Nothing was changed: ${message(error)}. ${current} is still installed.\n`);
    return 1;
  }

  arm();
  const unlock = takeUpdateLock(dataDir);
  if (!unlock) {
    rmSync(staged, { force: true });
    err(`Nothing was changed: ${updateLockBusy(dataDir)}.\n`);
    return 1;
  }
  try {
    // The Inbox starts from the install path by name: never from this process's own path, which now names the old file.
    const command = [target];
    const swap = await whileStopped(
      dataDir,
      (keepFresh) => {
        let backup: ReturnType<typeof backupData> | null = null;
        try {
          if (asked()) throw new Error(stopped());
          settle(dataDir, out, keepFresh);
          out("Backing up, the Inbox is stopped…\n");
          backup = backupData(dataDir, current, deps.now(), copyFile, keepFresh);
          for (const line of backup.left) out(`${line}\n`);
          keepFresh(true);
          keepAs(target, previous);
          try {
            keepFresh(true);
            renameSync(staged, target);
          } catch (error) {
            rmSync(previous, { force: true });
            throw error;
          }
          return { backup, error: null };
        } catch (error) {
          return { backup, error: message(error) };
        }
      },
      { command },
    );
    if (!swap.ok || swap.value.error) {
      rmSync(staged, { force: true });
      err(`Nothing was changed: ${swap.ok ? swap.value.error : swap.line}. ${current} is still installed${swap.ok && swap.wasRunning ? (swap.started ? " and the Inbox runs as before" : `; the Inbox did not start again: ${swap.startError}`) : ""}.\n`);
      return 1;
    }
    const backup = swap.value.backup!;
    const answered = !swap.wasRunning || swap.started?.version === version;
    if (!answered) {
      // Put back the binary and the data as they were, and start the Inbox on them.
      const why = swap.startError ?? `it answered as ${swap.started?.version}`;
      const back = await whileStopped(
        dataDir,
        (keepFresh) => {
          let binaryBack = false;
          try {
            keepFresh(true);
            keepAs(target, `${target}.failed`);
            renameSync(previous, target);
            binaryBack = true;
            out(`Putting back ${current} and its data, the Inbox is stopped…\n`);
            restoreData(dataDir, backup.name, version, deps.now(), copyFile, keepFresh);
            return null;
          } catch (error) {
            return { binaryBack, error: message(error) };
          }
        },
        { start: true, tailscale: swap.tailscale, command },
      );
      const restoreAgain = `plannotator update --restore ${backup.name}`;
      // The binary is back but its data is not: the release runs on the candidate's data (the round trip each candidate
      // passes before it is published proves a release opens it). Said as it is, never as "the data is back".
      if (back.ok && back.value?.binaryBack) {
        const running = back.started?.version === current ? `${current} is running on it` : `the Inbox did not start again (${back.startError ?? `it answered as ${back.started?.version}`})`;
        err(
          `${version} did not start (${why}). ${current} is installed again, but putting its data back failed (${back.value.error}): the candidate's data was kept and ${running}. ` +
            `Your data from before the candidate is backup ${backup.name}; to put it back: ${restoreAgain}\n`,
        );
        return 1;
      }
      // What answers must be what was put back: a candidate still booting is stopped by the start, never taken for it.
      if (!back.ok || back.value || back.started?.version !== current) {
        const what = back.ok ? (back.value?.error ?? back.startError ?? `the Inbox answered as ${back.started?.version}`) : back.line;
        err(
          `${version} did not start (${why}) and putting ${current} back failed: ${what}.\n` +
            `Your data from before is backup ${backup.name}. To get a working release: ${installer}\nthen: ${restoreAgain}\n`,
        );
        return 1;
      }
      err(`${version} did not start (${why}), so ${current} and its data are back and the Inbox runs on them. Details: ${join(dataDir, "inbox", "inbox.log")}\n`);
      return 1;
    }
    const kind = parseCandidateVersion(version) ? "candidate" : "release";
    out(
      `Plannotator ${version} (${kind}) is installed, was ${current}.` +
        (swap.wasRunning ? " The Inbox restarted on it." : "") +
        ` Data as ${current} left it: backup ${backup.name}.` +
        (kind === "candidate" ? " Back: plannotator update --release" : restoreHint(dataDir)) +
        "\n",
    );
    return 0;
  } finally {
    unlock();
  }
}
