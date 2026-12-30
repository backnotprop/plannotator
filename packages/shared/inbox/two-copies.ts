/**
 * A small file of the Inbox's folder kept in two copies (`x.json`, `x.copy.json`), written one after the other with a
 * count `n`: the readable copy with the higher `n` stands, so one damaged, lost or old copy changes nothing. 0600.
 */
import { chmodSync, closeSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { InboxError } from "./schema";
import { syncDir } from "./store-log/jsonl-log";

/** `unread`: the system would not give it (too many open files, no permission), which says nothing of what it holds. */
type SideFile = { state: "missing" | "bad" | "newer" | "unread" } | { state: "ok"; value: Record<string, unknown> };
/** Why a file is not to be written: a newer Plannotator's, or one that could not be read. */
export type InboxFileBlocked = "newer" | "unread" | null;

export const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const copyOf = (file: string): string => file.replace(/\.json$/, ".copy.json");
const RETRY_MS = 1000;

export function readSide(file: string, version: number): SideFile {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    return { state: (e as NodeJS.ErrnoException)?.code === "ENOENT" ? "missing" : "unread" };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { state: "bad" };
  }
  if (!plain(value) || typeof value.v !== "number") return { state: "bad" };
  if (value.v > version) return { state: "newer" };
  return value.v === version ? { state: "ok", value } : { state: "bad" };
}

function refuse(blocked: InboxFileBlocked): void {
  if (blocked === "newer") throw new InboxError("inboxes_newer", "A newer Plannotator wrote the Inboxes; update Plannotator to change them.");
  if (blocked === "unread") throw new InboxError("inboxes_unread", "The Inboxes could not be read from this computer's disk, so nothing was changed. Try again.");
}

/** `flush`: a power cut after this never takes the write back. */
export function writeSide(file: string, version: number, value: object, flush: boolean): void {
  const { state } = readSide(file, version);
  if (state === "newer" || state === "unread") refuse(state);
  if (state === "bad") renameSync(file, `${file}.unreadable-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ v: version, ...value })}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  const fd = openSync(temp, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, file);
  if (flush) syncDir(dirname(file));
}

export class TwoCopies {
  private n = 0;
  private readAt = 0;
  value: Record<string, unknown> | null = null;
  blocked: InboxFileBlocked = null;

  constructor(
    private readonly file: string,
    private readonly version: number,
  ) {
    this.read();
  }

  private read(): void {
    const both = [this.file, copyOf(this.file)].map((path) => readSide(path, this.version));
    this.blocked = both.some((one) => one.state === "newer") ? "newer" : both.some((one) => one.state === "unread") ? "unread" : null;
    this.readAt = Date.now();
    this.n = 0;
    this.value = null;
    for (const one of both) {
      if (one.state !== "ok" || !Number.isSafeInteger(one.value.n) || (one.value.n as number) <= this.n) continue;
      this.n = one.value.n as number;
      this.value = one.value;
    }
  }

  /** Reads again a file that could not be read; true when `value` may be another. `now`: before a write, else once a second. */
  reread(now: boolean): boolean {
    if (this.blocked !== "unread" || (!now && Date.now() - this.readAt < RETRY_MS)) return false;
    this.read();
    return true;
  }

  /** Made once the first copy is written; a second copy that fails is made good by the next write. */
  write(value: object, flush: boolean): void {
    refuse(this.blocked);
    const next = { n: this.n + 1, ...value };
    writeSide(this.file, this.version, next, flush);
    this.n = next.n;
    try {
      writeSide(copyOf(this.file), this.version, next, false);
    } catch {
      // The first copy stands.
    }
  }
}
