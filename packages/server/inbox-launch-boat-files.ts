/**
 * The Inbox's files an agent on boat is told of. A message names each file it carries by its path in the Inbox's
 * folder (`Attached: shot.png (/Users/…/inbox/uploads/…/shot.png)`), which an agent here opens. One on boat can't, so
 * before such words go to its machine the file goes there, and the words name it there.
 *
 * Only a message's own files: what is under `blobs/` and `uploads/`, never anything else the Inbox keeps.
 */
import { lstatSync, readFileSync, realpathSync, type Stats } from "node:fs";
import { join, posix, sep } from "node:path";
import { BLOBS_DIR } from "@plannotator/shared/inbox/attachments";
import { INBOX_UPLOADS_DIR } from "@plannotator/shared/inbox/uploads";
import { boatMachine, type BoatFetch } from "./inbox-boat-machine";

/** Up to this size a file rides in a command's input; a larger one goes through boat's file URL. */
const INLINE = 1024 * 1024;
/** What can follow a path in the words (or their JSON): the longest file that ends at one of these is the one meant. */
const AFTER = /[)\]}"'`<>,;\\\s]|$/g;

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

const windows = process.platform === "win32";
const asWritten = (path: string) => (windows ? path.replaceAll("\\", "\\\\") : path);

export type BoatFiles = (machine: string, text: string) => Promise<string>;

export function boatFiles(options: { key: string; fetch: BoatFetch; /** The Inbox's folder (`InboxStore.dir`). */ dir: string; home: (machine: string) => string }): BoatFiles {
  const roots = [...new Set([options.dir, realpathSync(options.dir)])].flatMap((dir) => [BLOBS_DIR, INBOX_UPLOADS_DIR].map((name) => join(dir, name) + sep));
  /** What each machine has, by its path here. */
  const there = new Map<string, Map<string, string>>();

  const fileAt = (path: string): Stats | null => {
    try {
      const stat = lstatSync(path);
      return stat.isFile() && !path.split(sep).includes("..") ? stat : null;
    } catch {
      return null;
    }
  };
  const found = (text: string): { path: string; size: number }[] => {
    const files = new Map<string, number>();
    for (const root of roots) {
      const written = asWritten(root);
      for (let at = text.indexOf(written); at >= 0; at = text.indexOf(written, at + written.length)) {
        const line = windows ? text.slice(at, at + 1024).replaceAll("\\\\", "/") : text.slice(at, at + 1024);
        let best: { path: string; size: number } | null = null;
        for (const end of line.matchAll(AFTER)) {
          if (end.index <= root.length) continue;
          const path = windows ? line.slice(0, end.index).replaceAll("/", "\\") : line.slice(0, end.index);
          const stat = fileAt(path);
          if (stat) best = { path, size: stat.size };
          if (end[0] === "\\" || end[0] === '"') break;
        }
        if (best) files.set(best.path, best.size);
      }
    }
    return [...files].map(([path, size]) => ({ path, size }));
  };

  return async (machine, text) => {
    if (!roots.some((root) => text.includes(asWritten(root)))) return text;
    let has = there.get(machine);
    if (!has) there.set(machine, (has = new Map()));
    const files = found(text);
    const m = boatMachine(machine, options.key, options.fetch);
    for (const { path, size } of files) {
      if (has.has(path)) continue;
      const root = roots.find((r) => path.startsWith(r))!;
      const to = `${options.home(machine)}/.plannotator/files/${path.slice(root.length).replaceAll(sep, "/")}`;
      const bytes = readFileSync(path);
      if (size > INLINE) {
        await m.run(`mkdir -p ${quote(posix.dirname(to))}`);
        await m.put(to, bytes);
      } else await m.run(`mkdir -p ${quote(posix.dirname(to))} && printf '%s' ${quote(bytes.toString("base64"))} | base64 -d > ${quote(`${to}.new`)} && mv ${quote(`${to}.new`)} ${quote(to)}`);
      has.set(path, to);
    }
    // The longest first: one path can be the start of another.
    for (const { path } of files.sort((a, b) => b.path.length - a.path.length)) text = text.replaceAll(asWritten(path), has.get(path)!);
    return text;
  };
}
