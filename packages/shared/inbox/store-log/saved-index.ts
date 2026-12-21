/**
 * The saved index (handbook decision on the Inbox memory design, piece 5): the store's summaries, record directory and
 * indexes written to one file, so a start reads it and replays only the lines written since, instead of every line.
 *
 * It is never a source of truth: the record files are. It is used only when all of these hold, else the store
 * rebuilds from the files as without it:
 * - the file reads whole: its length and checksum match (a torn or damaged write is caught);
 * - it was written by this exact build (`inboxIndexBuild`): the code that worked it out is the code that reads it;
 * - every file it covered is still the same file (inode) at least as long, with the same bytes as then in blocks
 *   spread over it and at its covered end, and the same modified time when nothing was written to it since (a rewrite,
 *   a compaction swap, a deletion, a truncation or an edit is caught; an edit in place, of the same length, between
 *   the blocks of a file written to since, is the one change not seen); a file it never saw is read whole;
 * - every line after it has a later seq than any it covered.
 *
 * Written whole to a temporary file, synced and renamed over the last one. State is a structured clone of the store's
 * fields; class instances in it get their prototype back from `INDEX_CLASSES`, and one of any other class, or a
 * function held in it, means no index is written.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { deserialize, serialize } from "bun:jsc";

export const INBOX_INDEX_VERSION = 1;
const MAGIC = Buffer.from("PNINDEX1");
/** What a start compares of each covered file: blocks of this size, spread over it and at its covered end. */
const BLOCK_BYTES = 4096;
const BLOCKS = 16;

export interface InboxIndexFile {
  /** Relative to the Inbox folder. */
  path: string;
  covered: number;
  ino: number;
  mtimeMs: number;
  size: number;
  blocks: string;
}

export interface InboxIndexMeta {
  version: number;
  build: string;
  seq: number;
  files: InboxIndexFile[];
  savedAt: string;
  bytes: number;
  hash: string;
}

export function inboxIndexPath(dir: string): string {
  return join(dir, "index", "state.bin");
}

const hashOf = (bytes: Uint8Array): string => Bun.hash(bytes).toString(16);

function blocksOf(path: string, end: number): string {
  const starts = new Set<number>();
  if (end > 0) {
    for (let i = 0; i < BLOCKS; i++) starts.add(Math.floor((Math.max(0, end - BLOCK_BYTES) * i) / BLOCKS));
    starts.add(Math.max(0, end - BLOCK_BYTES));
  }
  const bytes = Buffer.alloc(starts.size * BLOCK_BYTES);
  let used = 0;
  const fd = openSync(path, "r");
  try {
    for (const start of starts) {
      const length = Math.min(BLOCK_BYTES, end - start);
      for (let at = 0; at < length; ) {
        const read = readSync(fd, bytes, used + at, length - at, start + at);
        if (read <= 0) break;
        at += read;
      }
      used += length;
    }
  } finally {
    closeSync(fd);
  }
  return hashOf(bytes.subarray(0, used));
}

/** The bytes of a file up to its last newline: a torn last line is read again after it. */
function coveredOf(path: string, size: number): number {
  if (size === 0) return 0;
  const fd = openSync(path, "r");
  try {
    const chunk = Buffer.alloc(Math.min(size, 64 * 1024));
    for (let end = size; end > 0; ) {
      const start = Math.max(0, end - chunk.length);
      readSync(fd, chunk, 0, end - start, start);
      const at = chunk.subarray(0, end - start).lastIndexOf(10);
      if (at >= 0) return start + at + 1;
      end = start;
    }
    return 0;
  } finally {
    closeSync(fd);
  }
}

/** Each file as it stands now, as an index covers it. */
export function inboxIndexFiles(dir: string, files: readonly string[]): InboxIndexFile[] {
  const out: InboxIndexFile[] = [];
  for (const path of files) {
    if (!existsSync(path)) continue;
    const stat = statSync(path);
    const covered = coveredOf(path, stat.size);
    out.push({ path: relative(dir, path), covered, ino: stat.ino, mtimeMs: stat.mtimeMs, size: stat.size, blocks: blocksOf(path, covered) });
  }
  return out;
}

/**
 * Where a start reads each file from, when every file the index covered is still the same file: its covered end, or
 * the start of a file it never saw. Null when any covered file was rewritten, cut or removed.
 */
export function inboxIndexCoverage(dir: string, saved: readonly InboxIndexFile[], files: readonly string[]): Map<string, number> | null {
  const covered = new Map(saved.map((file) => [resolve(dir, file.path), file] as const));
  const from = new Map<string, number>();
  for (const path of files) {
    const file = covered.get(resolve(path));
    covered.delete(resolve(path));
    if (!file) {
      from.set(path, 0);
      continue;
    }
    if (!existsSync(path)) {
      if (file.covered > 0) return null;
      continue;
    }
    const stat = statSync(path);
    if (stat.ino !== file.ino || stat.size < file.covered || (stat.size === file.size && stat.mtimeMs !== file.mtimeMs)) return null;
    if (blocksOf(path, file.covered) !== file.blocks) return null;
    from.set(path, file.covered);
  }
  for (const file of covered.values()) if (file.covered > 0) return null;
  return from;
}

const SOURCE_ROOTS = ["packages/shared/inbox", "packages/core"];

/**
 * This build, as an index records it: a compiled binary by its file, a bundle by its own file, and a source checkout
 * by every source file of the store and the shared types (path, size, time). An index from any other build is not read.
 */
export function inboxIndexBuild(): string {
  const parts: string[] = [`v${INBOX_INDEX_VERSION}`];
  const here = import.meta.path;
  const marker = `${join("packages", "shared", "inbox")}`;
  const at = here.lastIndexOf(marker);
  if (at >= 0 && existsSync(here)) {
    const root = here.slice(0, at);
    const walk = (folder: string) => {
      let names: string[];
      try {
        names = readdirSync(folder).sort();
      } catch {
        return;
      }
      for (const name of names) {
        const path = join(folder, name);
        if (name === "node_modules") continue;
        const stat = statSync(path);
        if (stat.isDirectory()) walk(path);
        else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) parts.push(`${relative(root, path)}:${stat.size}:${stat.mtimeMs}`);
      }
    };
    for (const folder of SOURCE_ROOTS) walk(join(root, folder));
  } else {
    for (const path of [here, process.execPath]) {
      try {
        const stat = statSync(path);
        parts.push(`${path}:${stat.size}:${stat.mtimeMs}`);
        break;
      } catch {
        // Not a file on disk (a compiled binary's own modules): the binary below.
      }
    }
  }
  return hashOf(Buffer.from(parts.join("\n")));
}

const PLAIN = new Set<object | null>([Object.prototype, Array.prototype, Map.prototype, Set.prototype, null]);

/** Every object in `state`, once each, to `visit`; its contents after it. A function in it goes to `fn`. */
function eachObject(state: Record<string, unknown>, visit: (value: object) => void, fn: (path: string) => void = () => {}): void {
  const seen = new Set<object>();
  const stack: [unknown, string][] = Object.entries(state).map(([k, v]) => [v, k]);
  while (stack.length > 0) {
    const [value, path] = stack.pop()!;
    if (typeof value === "function") fn(path);
    if (value === null || typeof value !== "object" || seen.has(value)) continue;
    seen.add(value);
    visit(value);
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) continue;
    if (value instanceof Map) for (const [k, v] of value) stack.push([k, path], [v, `${path}[]`]);
    else if (value instanceof Set || Array.isArray(value)) for (const v of value as Iterable<unknown>) stack.push([v, `${path}[]`]);
    else for (const key of Object.keys(value)) stack.push([(value as Record<string, unknown>)[key], `${path}.${key}`]);
  }
}

/**
 * The classes a new store's state holds, then `made` (those it makes only as lines are applied), in one fixed order:
 * what an index may hold and gives back.
 */
export function inboxIndexClasses(state: Record<string, unknown>, made: readonly { prototype: object }[]): object[] {
  const classes: object[] = [];
  eachObject(state, (value) => {
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return;
    const proto = Object.getPrototypeOf(value) as object | null;
    if (proto && !PLAIN.has(proto) && !classes.includes(proto)) classes.push(proto);
  });
  for (const { prototype } of made) if (!classes.includes(prototype)) classes.push(prototype);
  return classes;
}

/** Serialized: `state` with every class instance in it listed by its class's place in `classes`. */
export function serializeInboxIndex(state: Record<string, unknown>, classes: readonly object[]): Buffer {
  const instances: object[] = [];
  const kinds: number[] = [];
  eachObject(state, (value) => {
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return;
    const proto = Object.getPrototypeOf(value) as object | null;
    if (PLAIN.has(proto)) return;
    const kind = classes.indexOf(proto!);
    if (kind < 0) throw new Error(`The store's state holds a ${(proto as { constructor?: { name?: string } }).constructor?.name ?? "class"} a new store does not.`);
    instances.push(value);
    kinds.push(kind);
  }, (path) => {
    throw new Error(`A function is held in the store's state: ${path}.`);
  });
  return serialize({ state, instances, kinds }, { binaryType: "nodebuffer" }) as Buffer;
}

export function deserializeInboxIndex(payload: Uint8Array, classes: readonly object[]): Record<string, unknown> {
  const { state, instances, kinds } = deserialize(payload) as { state: Record<string, unknown>; instances: object[]; kinds: number[] };
  instances.forEach((instance, i) => Object.setPrototypeOf(instance, classes[kinds[i]!]!));
  return state;
}

export function writeInboxIndex(dir: string, meta: Omit<InboxIndexMeta, "bytes" | "hash">, payload: Buffer): void {
  const path = inboxIndexPath(dir);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const head = Buffer.from(JSON.stringify({ ...meta, bytes: payload.length, hash: hashOf(payload) }));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(head.length);
  const temp = `${path}.${process.pid}.tmp`;
  const fd = openSync(temp, "w", 0o600);
  try {
    for (const part of [MAGIC, size, head, payload]) {
      for (let at = 0; at < part.length; ) at += writeSync(fd, part, at, part.length - at);
    }
    fsyncSync(fd);
  } catch (err) {
    closeSync(fd);
    rmSync(temp, { force: true });
    throw err;
  }
  closeSync(fd);
  renameSync(temp, path);
}

/** The index as written, or null when there is none, it is torn or damaged, or another build or version wrote it. */
export function readInboxIndex(dir: string, build: string): { meta: InboxIndexMeta; payload: Uint8Array } | null {
  let bytes: Buffer;
  try {
    bytes = readFileSync(inboxIndexPath(dir));
  } catch {
    return null;
  }
  if (bytes.length < MAGIC.length + 4 || !bytes.subarray(0, MAGIC.length).equals(MAGIC)) return null;
  const headLength = bytes.readUInt32LE(MAGIC.length);
  const headEnd = MAGIC.length + 4 + headLength;
  if (headEnd > bytes.length) return null;
  let meta: InboxIndexMeta;
  try {
    meta = JSON.parse(bytes.subarray(MAGIC.length + 4, headEnd).toString("utf8"));
  } catch {
    return null;
  }
  if (meta.version !== INBOX_INDEX_VERSION || meta.build !== build) return null;
  const payload = bytes.subarray(headEnd);
  if (payload.length !== meta.bytes || hashOf(payload) !== meta.hash) return null;
  return { meta, payload };
}

export function removeInboxIndex(dir: string): void {
  rmSync(inboxIndexPath(dir), { force: true });
}
