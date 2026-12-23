/**
 * The folders this process may read itself, and when (packages/shared/inbox/folder-guard.ts).
 *
 * - The folders macOS asks about in home (Documents, Desktop, Downloads, iCloud Drive, each CloudStorage account): the
 *   first read of each, every time the Inbox starts, is a child's. Its yes holds until the Inbox stops; its no for
 *   `FOLDER_NO_KEEP_MS`. A child past the time limit is left to wait for the person's answer, one per folder, so no
 *   second dialog comes and a late yes counts.
 * - Another disk (`/Volumes/…` on macOS, a network drive on Linux) can stop answering at any time, so its yes holds only
 *   `FOLDER_DISK_KEEP_MS`, and a child it holds is killed. The folder browser and a Send to one read it wholly in the
 *   child (`createFolderReader`).
 *
 * The folders that said yes are kept on disk for one thing only: background work may ask a child about those again.
 */
import { lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { FolderAsk, FolderGuard } from "@plannotator/shared/inbox/folder-guard";
import { driveOf, FOLDER_READ_TIMEOUT_MS, spawnFolderChild } from "./inbox-folder-reader";
import { syncSection } from "./inbox-perf";

export const FOLDER_NO_KEEP_MS = 10 * 60_000;
export const FOLDER_DISK_KEEP_MS = 30_000;
const FOLDER_DISK_SLOW_MS = 10_000;

const HOME_FOLDERS = ["Desktop", "Documents", "Downloads", "Library/Mobile Documents"];
const CLOUD_STORAGE = "Library/CloudStorage";
const DATA_VOLUME = "/System/Volumes/Data";
const LINKS_MAX = 40;

/** `gone`: it isn't there. `failed`: the child itself did not run. */
export type FolderAnswer = "yes" | "no" | "gone" | "failed";
/** One read of a folder off this process, and its end. */
export interface FolderProbe {
  answer: Promise<FolderAnswer>;
  kill: () => void;
}

interface Folder {
  root: string;
  disk: boolean;
}
interface Known {
  answer: "yes" | "no";
  until: number;
}

const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

export interface InboxFolderGate extends FolderGuard {
  /** The guarded folder of `path` that didn't answer in time, by its name; null when it answered (or needs no asking). */
  slow(path: string): Promise<string | null>;
  stop(): void;
}

export function createInboxFolderGate(options: {
  home: string;
  dataDir: string;
  platform?: string;
  /** Network drives mounted now (Linux). */
  networkDrives?: () => Promise<readonly string[]>;
  probe?: (root: string) => FolderProbe;
  timeoutMs?: number;
  now?: () => number;
  /** A folder that had not said yes since this start did. */
  onOpened?: (root: string) => void;
}): InboxFolderGate {
  const platform = options.platform ?? process.platform;
  const mac = platform === "darwin";
  const timeoutMs = options.timeoutMs ?? FOLDER_READ_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const probe = options.probe ?? probeFolder;
  const file = join(options.dataDir, "inbox", "folders-answered.json");
  const fold = (path: string) => (mac ? path.toLowerCase() : path);
  const homes = [...new Set([options.home, realOr(options.home)])];
  // The Inbox's own files: it could not have started without them.
  const data = [...new Set([options.dataDir, realOr(options.dataDir)])];
  const known = new Map<string, Known>();
  const asking = new Map<string, { answer: Promise<void>; since: number; probe: FolderProbe }>();
  let network: readonly string[] = [];
  let before: Set<string> | null = null;

  const saidYes = (): Set<string> => {
    if (before) return before;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as { folders?: unknown };
      before = new Set(Array.isArray(saved.folders) ? saved.folders.filter((one): one is string => typeof one === "string") : []);
    } catch {
      before = new Set();
    }
    return before;
  };
  const keep = (root: string, yes: boolean) => {
    const all = saidYes();
    if (all.has(root) === yes) return;
    if (yes) all.add(root);
    else all.delete(root);
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file, JSON.stringify({ v: 1, folders: [...all] }), { mode: 0o600 });
    } catch {
      // Only background work after the next start misses it.
    }
  };

  /** The guarded folder `path` is in as written, or null. */
  const guardedAt = (written: string): Folder | null => {
    const path = mac && under(written, DATA_VOLUME) ? written.slice(DATA_VOLUME.length) || "/" : written;
    if (mac) {
      for (const home of homes) {
        if (!under(fold(path), fold(home))) continue;
        const inside = path.slice(home.length + 1);
        for (const name of HOME_FOLDERS) if (under(fold(inside), fold(name))) return { root: join(home, name), disk: false };
        const [cloud, account] = [inside.slice(0, CLOUD_STORAGE.length), inside.slice(CLOUD_STORAGE.length + 1).split("/")[0]];
        return account && fold(cloud) === fold(CLOUD_STORAGE) ? { root: join(home, CLOUD_STORAGE, account), disk: false } : null;
      }
    }
    const disk = mac ? (/^\/Volumes\/[^/]+/i.exec(path)?.[0] ?? null) : (network.find((drive) => under(path, drive)) ?? null);
    return disk && !homes.some((home) => under(home, disk)) ? { root: disk, disk: true } : null;
  };

  /** The same with every link on the way followed, by `lstat` and `readlink`, which open nothing; it stops at a guarded folder. */
  const guardedOf = (path: string): Folder | null => {
    if (!isAbsolute(path) || (!mac && network.length === 0) || data.some((dir) => under(path, dir))) return null;
    let parts = resolve(path).split("/").filter(Boolean);
    let at = "/";
    for (let links = 0; parts.length > 0; ) {
      const next = join(at, parts.shift()!);
      const found = guardedAt(next);
      if (found) return found;
      try {
        if (lstatSync(next).isSymbolicLink()) {
          if (++links > LINKS_MAX) return null;
          const target = readlinkSync(next);
          parts = [...target.split("/").filter(Boolean), ...parts];
          if (isAbsolute(target)) at = "/";
          continue;
        }
      } catch {
        return guardedAt(join(next, ...parts));
      }
      at = next;
    }
    return null;
  };

  const isOpen = (folder: Folder) => {
    const said = known.get(folder.root);
    return said?.answer === "yes" && said.until > now();
  };

  const start = (folder: Folder) => {
    const reading = probe(folder.root);
    const entry = {
      since: now(),
      probe: reading,
      answer: reading.answer
        .catch((): FolderAnswer => "failed")
        .then((answer) => {
          if (asking.get(folder.root) !== entry) return;
          asking.delete(folder.root);
          const first = known.get(folder.root)?.answer !== "yes";
          // A folder that isn't there has nothing to ask about: the caller's own read says so.
          if (answer === "no" || answer === "failed") known.set(folder.root, { answer: "no", until: now() + (folder.disk || answer === "failed" ? FOLDER_DISK_SLOW_MS : FOLDER_NO_KEEP_MS) });
          else known.set(folder.root, { answer: "yes", until: folder.disk || answer === "gone" ? now() + FOLDER_DISK_KEEP_MS : Infinity });
          if (answer === "yes" || answer === "no") keep(folder.root, answer === "yes");
          if (answer === "yes" && first) options.onOpened?.(folder.root);
        }),
    };
    asking.set(folder.root, entry);
    return entry;
  };

  const askOne = async (folder: Folder, why: FolderAsk, again = false): Promise<boolean> => {
    if (isOpen(folder)) return true;
    if (why === "background" && !saidYes().has(folder.root)) return false;
    const said = known.get(folder.root);
    if (!again && said?.answer === "no" && said.until > now()) return false;
    const running = asking.get(folder.root);
    // Already waited for as long as anyone waits: the answer opens the folder when it comes.
    if (running && !again && now() - running.since >= timeoutMs) return false;
    const { answer, probe: child } = running ?? start(folder);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = await Promise.race([answer.then(() => false), new Promise<boolean>((done) => (timer = setTimeout(() => done(true), timeoutMs)))]);
    clearTimeout(timer);
    if (late && folder.disk && asking.get(folder.root)?.probe === child) {
      asking.delete(folder.root);
      known.set(folder.root, { answer: "no", until: now() + FOLDER_DISK_SLOW_MS });
      child.kill();
    }
    return isOpen(folder);
  };

  if (!mac) void options.networkDrives?.().then((drives) => (network = drives), () => {});

  const foldersOf = async (paths: readonly string[]): Promise<Folder[]> => {
    if (!mac && options.networkDrives) network = await options.networkDrives().catch(() => network);
    const found = new Map<string, Folder>();
    for (const path of paths) {
      const folder = guardedOf(path);
      if (folder) found.set(folder.root, folder);
    }
    return [...found.values()];
  };

  return {
    closed(path) {
      const folder = guardedOf(path);
      return folder !== null && !isOpen(folder);
    },
    async ask(paths, why) {
      const answers = await Promise.all((await foldersOf(paths)).map((folder) => askOne(folder, why)));
      return answers.every(Boolean);
    },
    async slow(path) {
      for (const folder of await foldersOf([path])) {
        if ((await askOne(folder, "call", true)) || known.get(folder.root)?.answer === "no") continue;
        return folder.disk ? driveOf(folder.root).name : basename(folder.root) === "Mobile Documents" ? "iCloud Drive" : basename(folder.root);
      }
      return null;
    },
    timed: syncSection,
    stop() {
      for (const { probe: child } of asking.values()) child.kill();
      asking.clear();
    },
  };
}

function realOr(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** One entry of the folder read by a child of this same binary: enough for macOS to ask, or for a dead disk to hold. */
function probeFolder(root: string): FolderProbe {
  const child = spawnFolderChild(
    `const{opendirSync}=require("node:fs");let r="yes";try{const d=opendirSync(${JSON.stringify(root)});d.readSync();d.closeSync()}catch(e){r=e.code==="ENOENT"||e.code==="ENOTDIR"?"gone":"no"}process.stdout.write(r)`,
  );
  const answer = Promise.all([new Response(child.stdout).text(), child.exited]).then(([out]): FolderAnswer => (out === "yes" || out === "gone" || out === "no" ? out : "failed"));
  return { answer, kill: () => child.kill("SIGKILL") };
}
