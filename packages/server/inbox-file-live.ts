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
/** An edit nobody spoke of again for this long is over: its agent stopped. */
const EDITING_MS = 20_000;
/** The disk's news of a save comes at most this long after it (measured: 52 ms), and an agent's word of it at most this long after that: any later, they are not the same edit. */
const AUTHOR_MS = 150;

export interface FileLiveAgent {
  host: string;
  name: string;
}
export type FileLiveSaid =
  // `first`: what the file is as the watch starts, or said again; not a save that just happened.
  | { state: "saved"; sha256: string; size: number; mtime: string; agent?: FileLiveAgent; first?: true }
  | { state: "editing"; agent: FileLiveAgent; old?: string }
  | { state: "still" };
export interface FileLiveFrame {
  launch_id: string;
  file: FileLiveSaid;
}
export interface FileEditReport {
  path: string;
  agent: FileLiveAgent;
  /** The text the edit replaces, once the agent said it. */
  old?: string;
  done?: boolean;
}

interface Watched {
  id: string;
  attachment: InboxAttachment;
  last: { sha256: string; size: number; mtime: string; closed: boolean } | null;
  timer: ReturnType<typeof setTimeout> | null;
  touchedAt: number | null;
  doubted: boolean;
  editing: ReturnType<typeof setTimeout> | null;
  author: { agent: FileLiveAgent; since: number; until: number } | null;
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

export function createFileLive(deps: { dir: string; attachment(id: string): InboxAttachment | null }) {
  const files = new Map<string, Watched>();
  const folders = new Map<string, FSWatcher>();
  const listeners = new Map<(frame: FileLiveFrame) => void, ((id: string) => boolean) | undefined>();

  const say = (id: string, file: FileLiveSaid): void => {
    for (const [listener, wants] of listeners) if (!wants || wants(id)) listener({ launch_id: id, file });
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
    const known = author && touched !== null && touched >= author.since - AUTHOR_MS && touched <= author.until;
    say(entry.id, { state: "saved", sha256: now.sha256, size: now.size, mtime: now.mtime, ...(before ? {} : { first: true as const }), ...(known ? { agent: author.agent } : {}) });
  };

  const touch = (entry: Watched): void => {
    const now = Date.now();
    entry.touchedAt ??= now;
    entry.doubted = false;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => void look(entry), Math.max(0, Math.min(QUIET_MS, entry.touchedAt + BUSY_MS - now)));
  };

  const still = (entry: Watched): void => {
    if (!entry.editing) return;
    clearTimeout(entry.editing);
    entry.editing = null;
    say(entry.id, { state: "still" });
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
        if (entry.editing) clearTimeout(entry.editing);
        files.delete(id);
      }
      for (const id of wanted) {
        if (files.has(id)) continue;
        const attachment = deps.attachment(id);
        if (!attachment) continue;
        const entry: Watched = { id, attachment, last: null, timer: null, touchedAt: null, doubted: false, editing: null, author: null };
        files.set(id, entry);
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
      const last = files.get(id)?.last;
      if (last) say(id, { state: "saved", sha256: last.sha256, size: last.size, mtime: last.mtime, first: true });
    },
    /** An agent says it is editing a file. False: nobody shows it, and nothing happens. */
    editing(report: FileEditReport): boolean {
      let shown = false;
      for (const entry of files.values()) {
        if (!isFile(entry.attachment.path, report.path)) continue;
        shown = true;
        const now = Date.now();
        const same = entry.author && entry.author.agent.name === report.agent.name && entry.author.until >= now;
        entry.author = { agent: report.agent, since: same ? entry.author!.since : now, until: now + (report.done ? AUTHOR_MS : EDITING_MS) };
        if (report.done) still(entry);
        else {
          if (entry.editing) clearTimeout(entry.editing);
          entry.editing = setTimeout(() => still(entry), EDITING_MS);
          say(entry.id, { state: "editing", agent: report.agent, ...(report.old ? { old: report.old } : {}) });
        }
      }
      return shown;
    },
    subscribe(listener: (frame: FileLiveFrame) => void, wants?: (id: string) => boolean): () => void {
      listeners.set(listener, wants);
      return () => listeners.delete(listener);
    },
    stop(): void {
      this.want([]);
    },
  };
}
export type FileLive = ReturnType<typeof createFileLive>;
