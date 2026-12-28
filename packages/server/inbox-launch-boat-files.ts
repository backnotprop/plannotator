/**
 * The Inbox's files an agent on boat is told of. A message names each file it carries by its path in the Inbox's
 * folder (`Attached: shot.png (/Users/…/inbox/uploads/…/shot.png)`), which an agent here opens. One on boat can't, so
 * before such words go to its machine the file goes there, and the words name it there.
 *
 * A file of a thread on a linked computer comes with the command that fetches it (inbox-far-read.ts). There is no
 * `plannotator` on the machine: it is fetched here instead, and its place on the machine stands where the command did.
 *
 * Only a message's own files: what is under `blobs/` and `uploads/`, never anything else the Inbox keeps.
 */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, type Stats } from "node:fs";
import { join, posix, sep } from "node:path";
import { BLOBS_DIR } from "@plannotator/shared/inbox/attachments";
import { INBOX_UPLOADS_DIR } from "@plannotator/shared/inbox/uploads";
import { FETCHED_FILE_NAME_HEADER, FETCHED_FILE_SHA_HEADER, FETCHED_FILE_WORDS, fetchedNameOf, savedFileName } from "@plannotator/shared/inbox/saved-file";
import { boatMachine, type BoatFetch } from "./inbox-boat-machine";
import { FAR_READ_WORDS } from "./inbox-far-read";

/** Up to this size a file rides in a command's input; a larger one goes through boat's file URL. */
const INLINE = 1024 * 1024;
/** What can follow a path in the words (or their JSON): the longest file that ends at one of these is the one meant. */
const AFTER = /[)\]}"'`<>,;\\\s]|$/g;

/** `inboxAgentFetchCommand` in the words, or in their JSON. */
const FAR_COMMAND = /plannotator inbox call fetch_file '\{\\*"message_id\\*":\\*"(msg_[0-9A-Z]+)\\*",\\*"file\\*":\\*"([0-9A-Za-z_.]+)\\*"\}'/g;
/** The words that tell of a command after each file: they go, as each line then says where its copy is. */
const COMMAND_WORDS = new RegExp(FAR_READ_WORDS.files("\0").replace(/[.;]/g, "\\$&").replaceAll("\0", "[^\\n]{1,200}?"), "g");
/** What can stand in the words or their JSON as it is. */
const plain = (s: string) => s.replace(/["'\\\p{Cc}]+/gu, "_");

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

const windows = process.platform === "win32";
const asWritten = (path: string) => (windows ? path.replaceAll("\\", "\\\\") : path);

export type BoatFiles = (machine: string, text: string) => Promise<string>;

export function boatFiles(options: { key: string; fetch: BoatFetch; /** The Inbox's folder (`InboxStore.dir`). */ dir: string; home: (machine: string) => string; /** A linked computer's file, checked and streamed (inbox-machine-agent-read.ts `fetchFile`). */ far?: (file: { message_id: string; file: string }) => Promise<Response> }): BoatFiles {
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

  const put = async (machine: string, to: string, bytes: Uint8Array) => {
    const m = boatMachine(machine, options.key, options.fetch);
    if (bytes.byteLength > INLINE) {
      await m.run(`mkdir -p ${quote(posix.dirname(to))}`);
      await m.put(to, bytes);
    } else await m.run(`mkdir -p ${quote(posix.dirname(to))} && printf '%s' ${quote(Buffer.from(bytes).toString("base64"))} | base64 -d > ${quote(`${to}.new`)} && mv ${quote(`${to}.new`)} ${quote(to)}`);
  };
  const hasOf = (machine: string) => {
    let has = there.get(machine);
    if (!has) there.set(machine, (has = new Map()));
    return has;
  };

  /** The words with each linked computer's file on the machine, or why it did not come. */
  const withFar = async (machine: string, text: string): Promise<string> => {
    const commands = [...text.matchAll(FAR_COMMAND)];
    if (!options.far || commands.length === 0) return text;
    const has = hasOf(machine);
    const places = new Map<string, string>();
    for (const [command, message_id, file] of commands as unknown as [string, string, string][]) {
      if (places.has(command)) continue;
      const key = `${message_id}/${file}`;
      let to = has.get(key);
      if (!to) {
        let bytes: Uint8Array;
        let name: string;
        try {
          const got = await options.far({ message_id, file });
          name = fetchedNameOf(got.headers.get(FETCHED_FILE_NAME_HEADER));
          bytes = new Uint8Array(await got.arrayBuffer());
          const sha = createHash("sha256").update(bytes).digest("hex");
          if (sha !== got.headers.get(FETCHED_FILE_SHA_HEADER)) throw new Error(FETCHED_FILE_WORDS.mismatch(name, bytes.byteLength, sha));
        } catch (error) {
          places.set(command, plain(`it did not come: ${error instanceof Error ? error.message : String(error)}`));
          continue;
        }
        to = `${options.home(machine)}/.plannotator/files/linked/${key}/${plain(savedFileName(name))}`;
        await put(machine, to, bytes);
        has.set(key, to);
      }
      places.set(command, to);
    }
    return text.replace(FAR_COMMAND, (command) => places.get(command)!).replace(COMMAND_WORDS, "");
  };

  return async (machine, given) => {
    let text = await withFar(machine, given);
    if (!roots.some((root) => text.includes(asWritten(root)))) return text;
    const has = hasOf(machine);
    const files = found(text);
    for (const { path } of files) {
      if (has.has(path)) continue;
      const root = roots.find((r) => path.startsWith(r))!;
      const to = `${options.home(machine)}/.plannotator/files/${path.slice(root.length).replaceAll(sep, "/")}`;
      await put(machine, to, readFileSync(path));
      has.set(path, to);
    }
    // The longest first: one path can be the start of another.
    for (const { path } of files.sort((a, b) => b.path.length - a.path.length)) text = text.replaceAll(asWritten(path), has.get(path)!);
    return text;
  };
}
