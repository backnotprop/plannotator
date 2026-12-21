/**
 * The saved index (handbook decision on the Inbox memory design, piece 5): the store's summaries, record directory and
 * indexes written to one file, so a start reads it and replays only the lines written since, instead of every line.
 *
 * It is never a source of truth: the record files are. It is used only when all of these hold, else the store
 * rebuilds from the files as without it:
 * - the file reads whole: its length and checksum match (a torn or damaged write is caught);
 * - it has this build's shape (`INBOX_INDEX_SHAPE`: a hash of every source file the store imports), so the code that
 *   worked it out is the code that reads it, whichever release wrote it;
 * - every file it covered is still the same file (inode) at least as long, with the same bytes as then in blocks
 *   spread over it and at its covered end, and the same modified time when nothing was written to it since (a rewrite,
 *   a compaction swap, a deletion, a truncation or an edit is caught; an edit in place, of the same length, between
 *   the blocks of a file written to since, is the one change not seen); a file it never saw is read whole;
 * - every line after it has a later seq than any it covered.
 *
 * Written by a child of the Inbox (`packages/server/inbox-index.ts`) whole to a temporary file, synced and renamed
 * over the last one, zstd-compressed. State is a structured clone of the store's fields; class instances in it get
 * their prototype back (`inboxIndexClasses`), and one of any other class, or a function held in it, means no index is
 * written. A deletion removes it at once.
 */
import { closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/**
 * `bun:jsc` is loaded the first time the index is serialized or read, never at module load: node and the single-module
 * transpile a test or a browser spec uses cannot resolve it, and the store's import graph must load under both. It is
 * only ever reached under Bun, where the index is written and read.
 */
let jsc: { serialize: (value: unknown, options?: { binaryType?: string }) => Buffer; deserialize: (bytes: Uint8Array) => unknown } | undefined;
function bunJsc(): NonNullable<typeof jsc> {
  return (jsc ??= require("bun:jsc"));
}

export const INBOX_INDEX_VERSION = 1;
/** The compression level the index is written at. */
export const INBOX_INDEX_ZSTD = 1;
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
  shape: string;
  build: string;
  seq: number;
  files: InboxIndexFile[];
  savedAt: string;
  bytes: number;
  hash: string;
  zstd: boolean;
}

export function inboxIndexPath(dir: string): string {
  return join(dir, "index", "state.bin");
}

const hashOf = (bytes: Uint8Array): string => Bun.hash(bytes).toString(16);

function blocksOf(fd: number, end: number): string {
  const starts = new Set<number>();
  if (end > 0) {
    for (let i = 0; i < BLOCKS; i++) starts.add(Math.floor((Math.max(0, end - BLOCK_BYTES) * i) / BLOCKS));
    starts.add(Math.max(0, end - BLOCK_BYTES));
  }
  const bytes = Buffer.alloc(starts.size * BLOCK_BYTES);
  let used = 0;
  for (const start of starts) {
    const length = Math.min(BLOCK_BYTES, end - start);
    for (let at = 0; at < length; ) {
      const read = readSync(fd, bytes, used + at, length - at, start + at);
      if (read <= 0) break;
      at += read;
    }
    used += length;
  }
  return hashOf(bytes.subarray(0, used));
}

/** The bytes of a file up to its last newline before `size`: a torn last line is read again after it. */
function coveredOf(fd: number, size: number): number {
  const chunk = Buffer.alloc(Math.max(1, Math.min(size, 64 * 1024)));
  for (let end = size; end > 0; ) {
    const start = Math.max(0, end - chunk.length);
    readSync(fd, chunk, 0, end - start, start);
    const at = chunk.subarray(0, end - start).lastIndexOf(10);
    if (at >= 0) return start + at + 1;
    end = start;
  }
  return 0;
}

/** One file as an index covers it: read to `read.size` when the replay that built the state saw it (same inode), else to its end now. */
function fileOf(dir: string, path: string, read: { size: number; ino: number } | undefined): InboxIndexFile | null {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    if (read) throw new Error(`${path} was removed after it was read.`);
    return null;
  }
  try {
    const stat = fstatSync(fd);
    if (read && stat.ino !== read.ino) throw new Error(`${path} was replaced after it was read.`);
    const covered = coveredOf(fd, read ? Math.min(read.size, stat.size) : stat.size);
    return { path: relative(dir, path), covered, ino: stat.ino, mtimeMs: stat.mtimeMs, size: stat.size, blocks: blocksOf(fd, covered) };
  } finally {
    closeSync(fd);
  }
}

/**
 * Each file as an index covers it. With `read` (what the replay that built the state read of each file, when other
 * writers append meanwhile), only those files, each to where it was read; a file replaced since means no index.
 */
export function inboxIndexFiles(dir: string, files: readonly string[], read?: ReadonlyMap<string, { size: number; ino: number }>): InboxIndexFile[] {
  const out: InboxIndexFile[] = [];
  for (const path of files) {
    if (read && !read.has(path)) continue;
    const file = fileOf(dir, path, read?.get(path));
    if (file) out.push(file);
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
    let fd: number;
    try {
      fd = openSync(path, "r");
    } catch {
      if (file.covered > 0) return null;
      continue;
    }
    try {
      const stat = fstatSync(fd);
      if (stat.ino !== file.ino || stat.size < file.covered || (stat.size === file.size && stat.mtimeMs !== file.mtimeMs)) return null;
      if (blocksOf(fd, file.covered) !== file.blocks) return null;
    } finally {
      closeSync(fd);
    }
    from.set(path, file.covered);
  }
  for (const file of covered.values()) if (file.covered > 0) return null;
  return from;
}

/**
 * The shape of the state this build works out (`index-shape.ts`, carried in the build): an index of another shape is
 * not read. The hash comes from `index-shape-built.ts` through a `require` that the Bun bundler fills with the
 * build-time literal and Bun from source computes live; where neither can (node, a single-module transpile), it falls
 * back to `v<version>:unavailable`, a sentinel no real build ever produces (its hash half is 32 hex digits), so a
 * start with no real shape replays every line rather than read an index as the wrong state.
 */
function builtShapeHash(): string {
  try {
    return (require("./index-shape-built") as { INBOX_INDEX_SHAPE_HASH: string }).INBOX_INDEX_SHAPE_HASH;
  } catch {
    return "unavailable";
  }
}
export const INBOX_INDEX_SHAPE: string = `v${INBOX_INDEX_VERSION}:${builtShapeHash()}`;

/** Which binary or checkout wrote an index: recorded for a reader, never checked (the shape is). */
export function inboxIndexWriter(): string {
  return process.execPath === import.meta.path ? process.execPath : `${process.execPath} ${import.meta.path}`;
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
  return bunJsc().serialize({ state, instances, kinds }, { binaryType: "nodebuffer" }) as Buffer;
}

export function deserializeInboxIndex(payload: Uint8Array, classes: readonly object[]): Record<string, unknown> {
  const { state, instances, kinds } = bunJsc().deserialize(payload) as { state: Record<string, unknown>; instances: object[]; kinds: number[] };
  instances.forEach((instance, i) => Object.setPrototypeOf(instance, classes[kinds[i]!]!));
  return state;
}

/** Write the index; `zstd` is the compression level (0: none). Returns the bytes written. */
export function writeInboxIndex(dir: string, meta: Omit<InboxIndexMeta, "bytes" | "hash" | "zstd">, state: Buffer, zstd = INBOX_INDEX_ZSTD): number {
  const path = inboxIndexPath(dir);
  // Never the Inbox folder itself: one removed while the Inbox runs stays removed.
  if (!existsSync(dirname(path))) mkdirSync(dirname(path), { mode: 0o700 });
  for (const name of readdirSync(dirname(path))) if (name.endsWith(".tmp")) rmSync(join(dirname(path), name), { force: true });
  const payload = zstd > 0 ? Bun.zstdCompressSync(state, { level: zstd }) : state;
  const head = Buffer.from(JSON.stringify({ ...meta, bytes: payload.length, hash: hashOf(payload), zstd: zstd > 0 }));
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
  return MAGIC.length + size.length + head.length + payload.length;
}

/** The index as written, or null when there is none, it is torn or damaged, or of another shape or version. */
export function readInboxIndex(dir: string, shape: string = INBOX_INDEX_SHAPE): { meta: InboxIndexMeta; payload: Uint8Array } | null {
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
  if (meta.version !== INBOX_INDEX_VERSION || meta.shape !== shape) return null;
  const payload = bytes.subarray(headEnd);
  if (payload.length !== meta.bytes || hashOf(payload) !== meta.hash) return null;
  try {
    return { meta, payload: meta.zstd ? Bun.zstdDecompressSync(payload) : payload };
  } catch {
    return null;
  }
}

export function inboxIndexBytes(dir: string): number {
  return statSync(inboxIndexPath(dir), { throwIfNoEntry: false })?.size ?? 0;
}

export function removeInboxIndex(dir: string): void {
  rmSync(inboxIndexPath(dir), { force: true });
}
