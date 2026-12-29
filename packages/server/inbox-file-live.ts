/**
 * The files some window shows, watched while it does: a save on disk tells the window there is newer text, and an
 * agent's word that it is editing one says where. Which files: the ids (`att_…`) among what the windows and linked
 * machines name in `steps-watch`, and the frames go on the same `run-steps` event (inbox-machine-run-steps.ts), so a
 * linked machine's file works the same way and an older Inbox skips both.
 */
import { realpathSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import type { InboxAttachment } from "@plannotator/core/inbox-types";
import { isInboxTextKind } from "@plannotator/core/inbox-types";
import { inboxAttachmentCurrentInfo, readInboxAttachmentText } from "@plannotator/shared/inbox/attachments";

/** A file is read once nothing touched it for this long. */
const QUIET_MS = 80;
/** A file touched without a pause is read this long after the first touch. */
const BUSY_MS = 1_000;
/** A file that looks cut short (emptied, halved, its last line open) is read again after this before anyone is told. */
const DOUBT_MS = 700;
/** A file is being worked on until this long after the last sign of it: an edit named, a save, a read. */
const WORK_MS = 35_000;
/** The disk's news of a save comes at most this long after it (measured: 52 ms), and an agent's word of it at most this long after that: any later, they are not the same edit. */
const AUTHOR_MS = 150;

export interface FileLiveAgent {
  host: string;
  name: string;
}
export type FileLiveSaid =
  // `first`: what the file is as the watch starts, or said again; not a save that just happened.
  // `left`: worked on for that long yet (ms), by `agent` when known.
  | { state: "saved"; sha256: string; size: number; mtime: string; agent?: FileLiveAgent; left?: number; first?: true }
  // `reads`: all it did so far is read the file.
  | { state: "working"; agent?: FileLiveAgent; left: number; reads?: true; old?: string }
  | { state: "still" };
export interface FileLiveFrame {
  launch_id: string;
  file: FileLiveSaid;
}
/** What an agent does with a file. `done`: that edit's call ended. */
export interface FileWorkReport {
  /** The session, launch or subagent. */
  by: string;
  path: string;
  agent: FileLiveAgent;
  does: "read" | "edit" | "done";
  /** The text the edit replaces, once the agent said it. */
  old?: string;
}

interface Watched {
  id: string;
  attachment: InboxAttachment;
  last: { sha256: string; size: number; mtime: string; closed: boolean } | null;
  timer: ReturnType<typeof setTimeout> | null;
  touchedAt: number | null;
  doubted: boolean;
  author: { by: string; agent: FileLiveAgent; since: number; until: number } | null;
}

/** Who works on a file, the last heard last; `null`: somebody, not known who. Kept with no window too: one that opens again shows it. */
interface Work {
  by: Map<string | null, { agent?: FileLiveAgent; reads?: true; until: number }>;
}

function isFile(known: string, said: string): boolean {
  if (known === said) return true;
  if (basename(known) !== basename(said)) return false;
  try {
    return realpathSync(said) === known;
  } catch {
    return false;
  }
}

export function createFileLive(deps: {
  dir: string;
  attachment(id: string): InboxAttachment | null;
  /** The file's own agent is known to rest: a save nobody named is then the person's. */
  resting(id: string): boolean;
}) {
  const files = new Map<string, Watched>();
  const work = new Map<string, Work>();
  /** When the last agent on a file ended its turn: a save from before that, read after, starts nothing. */
  const ended = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const folders = new Map<string, FSWatcher>();
  const listeners = new Map<(frame: FileLiveFrame) => void, ((id: string) => boolean) | undefined>();

  const say = (id: string, file: FileLiveSaid): void => {
    for (const [listener, wants] of listeners) if (!wants || wants(id)) listener({ launch_id: id, file });
  };

  const lastOn = (path: string) => [...(work.get(path)?.by.values() ?? [])].at(-1);
  const workingOn = (path: string): { left: number; agent?: FileLiveAgent; reads?: true } | null => {
    const by = [...(work.get(path)?.by.values() ?? [])];
    const left = Math.max(0, ...by.map((one) => one.until)) - Date.now();
    const { agent, reads } = by.at(-1) ?? {};
    return left > 0 ? { left, ...(agent ? { agent } : {}), ...(reads ? { reads } : {}) } : null;
  };
  const sayWork = (path: string, old?: string): void => {
    const now = workingOn(path);
    for (const entry of files.values()) if (entry.attachment.path === path) say(entry.id, now ? { state: "working", ...now, ...(old ? { old } : {}) } : { state: "still" });
  };
  /** One timer for every file: at the next end. */
  const arm = (): void => {
    if (timer) clearTimeout(timer);
    const next = Math.min(...[...work.values()].flatMap(({ by }) => [...by.values()].map((one) => one.until)));
    timer = Number.isFinite(next) ? setTimeout(() => drop((_by, one) => one.until <= Date.now()), Math.max(0, next - Date.now()) + 5) : null;
  };
  const drop = (over: (by: string | null, one: { until: number }, all: ReadonlySet<string | null>) => boolean): string[] => {
    const paths: string[] = [];
    for (const [path, { by }] of work) {
      const before = lastOn(path);
      let gone = false;
      const all = new Set(by.keys());
      for (const [key, one] of by) if (over(key, one, all)) gone = by.delete(key);
      if (!gone) continue;
      paths.push(path);
      if (by.size === 0) work.delete(path);
      if (lastOn(path) !== before) sayWork(path);
    }
    arm();
    return paths;
  };
  const sign = (path: string, by: string | null, agent?: FileLiveAgent, read = false): void => {
    const on = work.get(path) ?? { by: new Map() };
    const before = on.by.get(by);
    const reads = read && (!before || before.reads);
    if (by !== null) on.by.delete(null);
    on.by.delete(by);
    on.by.set(by, { ...(agent ? { agent } : {}), ...(reads ? { reads } : {}), until: Date.now() + WORK_MS });
    work.set(path, on);
    arm();
  };

  const look = async (entry: Watched): Promise<void> => {
    entry.timer = null;
    const touched = entry.touchedAt;
    const text = isInboxTextKind(entry.attachment.kind);
    const read = await (text ? readInboxAttachmentText(deps.dir, entry.attachment, "current") : inboxAttachmentCurrentInfo(entry.attachment, { hash: "small" })).catch(() => null);
    if (files.get(entry.id) !== entry || entry.timer || !read?.ok) return;
    const now = { sha256: read.sha256, size: read.size, mtime: read.mtime, closed: "bytes" in read && read.size > 0 && read.bytes[read.size - 1] === 10 };
    const before = entry.last;
    if (before?.sha256 === now.sha256) {
      if (entry.touchedAt === touched) entry.touchedAt = null;
      return;
    }
    if (before && !entry.doubted && (now.size < before.size / 2 || (before.closed && !now.closed))) {
      entry.doubted = true;
      entry.timer = setTimeout(() => void look(entry), DOUBT_MS);
      return;
    }
    entry.last = now;
    entry.touchedAt = null;
    entry.doubted = false;
    const { author } = entry;
    const { path } = entry.attachment;
    const saved = { state: "saved" as const, sha256: now.sha256, size: now.size, mtime: now.mtime };
    if (!before) {
      say(entry.id, { ...saved, first: true });
      return;
    }
    const at = touched ?? 0;
    if (at > (ended.get(path) ?? -Infinity) + AUTHOR_MS) {
      const on = work.get(path)?.by;
      const known = author && at >= author.since - AUTHOR_MS && at <= author.until ? author.by : ([...(on ?? [])].findLast(([, one]) => !one.reads)?.[0] ?? null);
      if (known !== null || !deps.resting(entry.id)) sign(path, known, on?.get(known)?.agent ?? (known === author?.by ? author?.agent : undefined));
    }
    const { left, agent } = workingOn(path) ?? {};
    say(entry.id, { ...saved, ...(left ? { left } : {}), ...(agent ? { agent } : {}) });
  };

  const touch = (entry: Watched): void => {
    const now = Date.now();
    entry.touchedAt ??= now;
    entry.doubted = false;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => void look(entry), Math.max(0, Math.min(QUIET_MS, entry.touchedAt + BUSY_MS - now)));
  };

  const watchFolder = (folder: string): void => {
    if (folders.has(folder)) return;
    try {
      const watcher = watch(folder, { persistent: false }, (_event, name) => {
        for (const entry of files.values()) if (dirname(entry.attachment.path) === folder && (name === null || basename(entry.attachment.path) === name)) touch(entry);
      });
      watcher.on("error", () => {
        watcher.close();
        if (folders.get(folder) === watcher) folders.delete(folder);
      });
      folders.set(folder, watcher);
    } catch {
      // A folder that cannot be watched: the file is read when it opens, as before.
    }
  };

  return {
    /** Every file shown now, replacing the last set. */
    want(ids: Iterable<string>): void {
      const wanted = new Set(ids);
      for (const [id, entry] of files) {
        if (wanted.has(id)) continue;
        if (entry.timer) clearTimeout(entry.timer);
        files.delete(id);
      }
      for (const id of wanted) {
        if (files.has(id)) continue;
        const attachment = deps.attachment(id);
        if (!attachment) continue;
        const entry: Watched = { id, attachment, last: null, timer: null, touchedAt: null, doubted: false, author: null };
        files.set(id, entry);
        const now = workingOn(attachment.path);
        if (now) say(id, { state: "working", ...now });
        watchFolder(dirname(attachment.path));
        void look(entry);
      }
      const used = new Set([...files.values()].map((entry) => dirname(entry.attachment.path)));
      for (const [folder, watcher] of folders)
        if (!used.has(folder)) {
          watcher.close();
          folders.delete(folder);
        }
    },
    /** What a file is now, said again: a window or a linked machine that missed frames compares it with what it shows. */
    again(id: string): void {
      const entry = files.get(id);
      if (!entry) return;
      if (entry.last) say(id, { state: "saved", sha256: entry.last.sha256, size: entry.last.size, mtime: entry.last.mtime, first: true });
      const now = workingOn(entry.attachment.path);
      say(id, now ? { state: "working", ...now } : { state: "still" });
    },
    /** An agent says what it does with a file. False: nobody shows it, and nothing happens. */
    working({ by, path: said, agent, does, old }: FileWorkReport): boolean {
      const shown = [...files.values()].filter((entry) => isFile(entry.attachment.path, said));
      if (shown.length === 0) return false;
      const { path } = shown[0]!.attachment;
      const now = Date.now();
      if (does !== "read")
        for (const entry of shown) {
          const same = entry.author?.by === by && entry.author.until >= now;
          entry.author = { by, agent, since: same ? entry.author!.since : now, until: now + (does === "done" ? AUTHOR_MS : WORK_MS) };
        }
      if (does !== "done") sign(path, by, agent, does === "read");
      if (workingOn(path)) sayWork(path, old);
      return true;
    },
    /** Its turn ended, or it was stopped: it works on nothing. */
    over(by: string): void {
      // A save nobody named beside it ends with it.
      for (const path of drop((key, _one, all) => key === by || (key === null && all.has(by)))) if (!work.has(path)) ended.set(path, Date.now());
      for (const [path, at] of ended) if (Date.now() - at > BUSY_MS + DOUBT_MS * 2) ended.delete(path);
    },
    subscribe(listener: (frame: FileLiveFrame) => void, wants?: (id: string) => boolean): () => void {
      listeners.set(listener, wants);
      return () => listeners.delete(listener);
    },
    stop(): void {
      work.clear();
      arm();
      this.want([]);
    },
  };
}
export type FileLive = ReturnType<typeof createFileLive>;
