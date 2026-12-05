/**
 * An Antigravity conversation's own title, as the Inbox names the session by
 * it (issue #4349). Antigravity never polls the Inbox, so no `label` or
 * `title` comes with a poll as it does for Claude Code or Pi: the Inbox reads
 * the title itself.
 *
 *  - Live first: the language server that holds the conversation (the address
 *    and token the wake already holds for it, from a hub file or a hand-over)
 *    answers `ConversationService/GetConversation` over Connect HTTP+JSON:
 *    `annotations.title` is the title the person gave it (the session's
 *    `label`), `state.summary` the one Antigravity generated (its `title`).
 *    Loopback only, a short time limit, no redirect, a capped answer.
 *  - Then the product's files, read only when one of them changed since the
 *    last read (their size and time): `annotations/<id>.pbtxt`'s `title`, else
 *    `conversation_summaries.db`'s `title` (given), then `preview` (generated).
 *    The database is in WAL mode: opened read-only while its `-wal` is there,
 *    and only when there is none (read-only cannot open it then) from its bytes, in memory.
 *
 * Any failure is no title: nothing throws, nothing waits past the limit, and
 * nothing is logged (no token, no title). What is kept passes the same check
 * as a poll's label (`cleanInboxSessionLabel`: control characters out, trimmed,
 * capped).
 */

import { Database } from "bun:sqlite";
import { openSync, closeSync, existsSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { antigravityLoopbackAddress, isAntigravityConversationId, isAntigravityToken } from "@plannotator/core/inbox-types";
import { cleanInboxSessionLabel } from "./inbox-sessions";

/** A conversation's names: `label` the one the person gave it, `title` the one Antigravity generated. */
export interface AntigravityNames {
  label?: string;
  title?: string;
}

/** Where to read one conversation's title: the server that holds it (null: none known) and its product's data folders. */
export interface AntigravityTitleSource {
  server: { address: string; token: string } | null;
  dataDirs: readonly string[];
}

/** How long the live answer may take. */
export const INBOX_ANTIGRAVITY_TITLE_TIMEOUT_MS = 1_500;
/** The most of the live answer read. */
export const INBOX_ANTIGRAVITY_TITLE_MAX_BYTES = 2 * 1024 * 1024;
/** The most of a pbtxt read. */
const PBTXT_MAX_BYTES = 64 * 1024;
/** A summaries database larger than this is not read into memory when the server is away. */
const SUMMARIES_DB_MAX_BYTES = 64 * 1024 * 1024;
/** How long a name the live answer gave stands over the files while the live call fails (the files unchanged). */
export const INBOX_ANTIGRAVITY_LIVE_HOLD_MS = 5 * 60_000;
/** How long a conversation's names stand before the live answer is asked again. */
export const INBOX_ANTIGRAVITY_TITLE_TTL_MS = 20_000;

const SUMMARIES_DB = "conversation_summaries.db";

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** Two names, cleaned; empty when neither is text. */
function names(label: unknown, title: unknown): AntigravityNames {
  const l = cleanInboxSessionLabel(label);
  const t = cleanInboxSessionLabel(title);
  return { ...(l ? { label: l } : {}), ...(t ? { title: t } : {}) };
}

/** The answer's body as text, or null past `max` bytes. */
async function cappedText(response: Response, max: number): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      void reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** The live answer: the conversation's names, or null when the server did not answer as expected. */
export async function antigravityTitleLive(
  conversation: string,
  server: { address: string; token: string },
  options: { fetch?: FetchLike; timeoutMs?: number; maxBytes?: number } = {},
): Promise<AntigravityNames | null> {
  const address = antigravityLoopbackAddress(server.address);
  if (!address || !isAntigravityToken(server.token) || !isAntigravityConversationId(conversation)) return null;
  // This computer only: `localhost` is asked at 127.0.0.1, never resolved.
  const host = address.replace(/^localhost:/, "127.0.0.1:");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? INBOX_ANTIGRAVITY_TITLE_TIMEOUT_MS);
  try {
    const response = await (options.fetch ?? fetch)(`http://${host}/product.v1.ConversationService/GetConversation`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Connect-Protocol-Version": "1", "x-antigravity-csrf-token": server.token },
      body: JSON.stringify({ conversationId: conversation }),
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {});
      return null;
    }
    const text = await cappedText(response, options.maxBytes ?? INBOX_ANTIGRAVITY_TITLE_MAX_BYTES);
    if (text === null) return null;
    const answer = JSON.parse(text) as { annotations?: { title?: unknown }; state?: { summary?: unknown } } | null;
    if (!answer || typeof answer !== "object" || Array.isArray(answer)) return null;
    return names(answer.annotations?.title, answer.state?.summary);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Where the value of the top-level `title` field starts (its first quote): outside every `{ }` or `< >` block, string
 * and `#` comment. Null when there is none.
 */
function topLevelTitle(text: string): number | null {
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '"' || c === "'") {
      // Skip the string, escapes included.
      i++;
      while (i < text.length && text[i] !== c && text[i] !== "\n") i += text[i] === "\\" ? 2 : 1;
      i++;
    } else if (c === "#") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "{" || c === "<") {
      depth++;
      i++;
    } else if (c === "}" || c === ">") {
      depth = Math.max(0, depth - 1);
      i++;
    } else if (/[A-Za-z_]/.test(c)) {
      const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i, i + 64))![0];
      const field = depth === 0 && word === "title" ? /^[ \t]*:?[ \t]*(?=["'])/.exec(text.slice(i + word.length, i + word.length + 64)) : null;
      if (field) return i + word.length + field[0].length;
      i += word.length;
    } else i++;
  }
  return null;
}

/**
 * The top-level `title` of a protobuf text file (`title: "…"`), its escapes read (`\n`, `\"`, octal and hex bytes,
 * `\u`); adjacent strings are one. Null when there is none.
 */
export function antigravityPbtxtTitle(text: string): string | null {
  const start = topLevelTitle(text);
  if (start === null) return null;
  let i = start;
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  const push = (s: string) => {
    for (const b of encoder.encode(s)) bytes.push(b);
  };
  let any = false;
  while (i < text.length && (text[i] === '"' || text[i] === "'")) {
    const quote = text[i++];
    let closed = false;
    while (i < text.length) {
      const c = text[i++]!;
      if (c === quote) {
        closed = true;
        break;
      }
      if (c === "\n") return null;
      if (c !== "\\") {
        const code = text.codePointAt(i - 1)!;
        if (code > 0xffff) i++;
        push(String.fromCodePoint(code));
        continue;
      }
      const e = text[i++];
      if (e === undefined) return null;
      const simple: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, "\\": 92, "'": 39, '"': 34, "?": 63 };
      if (e in simple) bytes.push(simple[e]!);
      else if (/[0-7]/.test(e)) {
        let digits = e;
        while (digits.length < 3 && /[0-7]/.test(text[i] ?? "")) digits += text[i++];
        bytes.push(parseInt(digits, 8) & 0xff);
      } else if (e === "x" || e === "X") {
        let digits = "";
        while (digits.length < 2 && /[0-9a-fA-F]/.test(text[i] ?? "")) digits += text[i++];
        if (!digits) return null;
        bytes.push(parseInt(digits, 16));
      } else if (e === "u" || e === "U") {
        const length = e === "u" ? 4 : 8;
        const digits = text.slice(i, i + length);
        if (!new RegExp(`^[0-9a-fA-F]{${length}}$`).test(digits)) return null;
        i += length;
        const code = parseInt(digits, 16);
        if (code > 0x10ffff) return null;
        push(String.fromCodePoint(code));
      } else return null;
    }
    if (!closed) return null;
    any = true;
    while (i < text.length && /[ \t\r\n]/.test(text[i]!)) i++;
  }
  return any ? new TextDecoder().decode(new Uint8Array(bytes)) : null;
}

/** A file's size and time as a key ("" when it is not there). */
function statKey(path: string, stat: (path: string) => { size: number; mtimeMs: number } | null): string {
  const s = stat(path);
  return s ? `${s.size}@${s.mtimeMs}` : "";
}

const defaultStat = (path: string) => {
  try {
    const s = statSync(path);
    return s.isFile() ? { size: s.size, mtimeMs: s.mtimeMs } : null;
  } catch {
    return null;
  }
};

const defaultReadText = (path: string, max: number): string | null => {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const buffer = Buffer.alloc(max + 1);
    const read = readSync(fd, buffer, 0, max + 1, 0);
    return read > max ? null : buffer.subarray(0, read).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
};

/** One row of the summaries database, or null when it cannot be read. `wal`: its `-wal` file is there. */
export function antigravitySummaryRow(path: string, conversation: string, wal: boolean): { title: string; preview: string } | null {
  const read = (db: Database) => {
    try {
      const row = db.query("SELECT title, preview FROM conversation_summaries WHERE conversation_id = ?").get(conversation) as { title?: unknown; preview?: unknown } | null;
      // No row: this database does not know the conversation (another product's folder may).
      if (!row) return null;
      return { title: typeof row?.title === "string" ? row.title : "", preview: typeof row?.preview === "string" ? row.preview : "" };
    } finally {
      db.close();
    }
  };
  // With no `-wal` (cleanly checkpointed) the file is read from its bytes, and only then: a read-only open of a WAL
  // database either fails there (SQLITE_CANTOPEN, macOS) or makes a `-shm` beside it (Linux), and this must never
  // write in another program's folder. With a `-wal` there, the bytes would miss what is not checkpointed yet, so it
  // is read read-only (the `-shm` is already there); a busy or locked database is being written and is left alone.
  // A rollback journal beside it means a write is under way (or was cut short): the bytes would be a half-written file.
  if (!wal && existsSync(`${path}-journal`)) return null;
  try {
    if (wal) return read(new Database(path, { readonly: true }));
    // The file's bytes, read into memory: the same on every platform (a `file:` address with `immutable=1` is not
    // understood by every SQLite build), and nothing is opened in the folder. A database in WAL mode is refused in
    // memory, so the copy's header says rollback mode (bytes 18 and 19); with no `-wal` its pages are complete.
    if (statSync(path).size > SUMMARIES_DB_MAX_BYTES) return null;
    const bytes = readFileSync(path);
    if (bytes.length < 100) return null;
    bytes[18] = 1;
    bytes[19] = 1;
    return read(Database.deserialize(bytes));
  } catch {
    return null;
  }
}

/** Reads conversations' titles, live first, then the files (read only after they change). */
export function createAntigravityTitles(
  options: {
    fetch?: FetchLike;
    timeoutMs?: number;
    maxBytes?: number;
    stat?: (path: string) => { size: number; mtimeMs: number } | null;
    readText?: (path: string, max: number) => string | null;
    summaryRow?: (path: string, conversation: string, wal: boolean) => { title: string; preview: string } | null;
    now?: () => number;
  } = {},
) {
  const stat = options.stat ?? defaultStat;
  const readText = options.readText ?? defaultReadText;
  const summaryRow = options.summaryRow ?? antigravitySummaryRow;
  const now = options.now ?? Date.now;
  /** The last file read per conversation and folder, by the files' key. */
  const read = new Map<string, { key: string; names: AntigravityNames | null }>();
  /** The last live answer with a name per conversation, and the files' keys then. */
  const lastLive = new Map<string, { at: number; names: AntigravityNames; files: string }>();

  /** The files' sizes and times for one conversation in one data folder: pbtxt | database | its -wal. */
  const keyOf = (dataDir: string, conversation: string): string => {
    const db = join(dataDir, SUMMARIES_DB);
    return `${statKey(join(dataDir, "annotations", `${conversation}.pbtxt`), stat)}|${statKey(db, stat)}|${statKey(`${db}-wal`, stat)}`;
  };
  const filesKey = (dirs: readonly string[], conversation: string): string => {
    try {
      return dirs.map((dir) => keyOf(dir, conversation)).join("\n");
    } catch {
      return "";
    }
  };

  /** One data folder's answer: null when none of its files says anything about the conversation. */
  const fromFiles = (dataDir: string, conversation: string): AntigravityNames | null => {
    const pbtxt = join(dataDir, "annotations", `${conversation}.pbtxt`);
    const db = join(dataDir, SUMMARIES_DB);
    const key = keyOf(dataDir, conversation);
    const walKey = key.slice(key.lastIndexOf("|") + 1);
    const cacheKey = `${dataDir}\n${conversation}`;
    const last = read.get(cacheKey);
    if (last && last.key === key) return last.names;
    let found: AntigravityNames | null = null;
    const text = key.startsWith("|") ? null : readText(pbtxt, PBTXT_MAX_BYTES);
    const given = text === null ? null : cleanInboxSessionLabel(antigravityPbtxtTitle(text));
    if (given) found = { label: given };
    else if (statKey(db, stat)) {
      const row = summaryRow(db, conversation, walKey !== "");
      if (row) found = names(row.title, row.preview);
    }
    read.set(cacheKey, { key, names: found });
    // Bounded: a conversation is a session the Inbox heard from.
    while (read.size > 500) read.delete(read.keys().next().value as string);
    return found;
  };

  return {
    /**
     * The conversation's names: live, else its files; null when no name could be read (an answer with no name never
     * clears one). A name the live answer gave stands over the files for INBOX_ANTIGRAVITY_LIVE_HOLD_MS after it,
     * unless the files changed since: a live call that sometimes runs out of time does not flip the name to theirs.
     * Never throws.
     */
    async titleOf(conversation: string, source: AntigravityTitleSource): Promise<AntigravityNames | null> {
      if (!isAntigravityConversationId(conversation)) return null;
      const named = (n: AntigravityNames | null): n is AntigravityNames => !!n && !!(n.label || n.title);
      if (source.server) {
        const live = await antigravityTitleLive(conversation, source.server, options);
        if (named(live)) {
          lastLive.delete(conversation);
          lastLive.set(conversation, { at: now(), names: live, files: filesKey(source.dataDirs, conversation) });
          while (lastLive.size > 500) lastLive.delete(lastLive.keys().next().value as string);
          return live;
        }
      }
      const held = lastLive.get(conversation);
      if (held && now() - held.at < INBOX_ANTIGRAVITY_LIVE_HOLD_MS && held.files === filesKey(source.dataDirs, conversation)) return held.names;
      for (const dir of source.dataDirs) {
        try {
          const found = fromFiles(dir, conversation);
          if (named(found)) return found;
        } catch {
          // Not readable: no title from it.
        }
      }
      return null;
    },
  };
}

/**
 * Keeps each Antigravity session named by its conversation's title: on its calls and when a wake finds it, at most
 * once per `ttlMs` per conversation. `note` keeps the names past the session (session-labels.json); `name` gives them
 * to the live wake-only session. A name the person gave in the Inbox (Rename…) is read over both in the window.
 */
export function createAntigravityNames(options: {
  titleOf: (conversation: string) => Promise<AntigravityNames | null>;
  note: (session: string, label: string | null, title: string | null) => void;
  name: (session: string, label: string | null, title: string | null) => void;
  now?: () => number;
  ttlMs?: number;
}) {
  const now = options.now ?? Date.now;
  const ttl = options.ttlMs ?? INBOX_ANTIGRAVITY_TITLE_TTL_MS;
  const fresh = new Map<string, { at: number; names: AntigravityNames | null }>();
  const applied = new Map<string, { label: string | null; title: string | null }>();
  const running = new Map<string, Promise<void>>();

  const apply = (session: string, names: AntigravityNames) => {
    const label = names.label ?? null;
    const title = names.title ?? null;
    const last = applied.get(session);
    if (last ? last.label !== label || last.title !== title : label !== null || title !== null) {
      // "" clears a kept name the conversation no longer has.
      options.note(session, label ?? "", title ?? "");
      applied.delete(session);
      applied.set(session, { label, title });
      while (applied.size > 500) applied.delete(applied.keys().next().value as string);
    }
    options.name(session, label, title);
  };

  return {
    /** Read the conversation's title (unless read a moment ago) and name its session by it. Never throws. */
    refresh(session: string): Promise<void> {
      const going = running.get(session);
      if (going) return going;
      const last = fresh.get(session);
      if (last && now() - last.at < ttl) {
        try {
          if (last.names) apply(session, last.names);
        } catch {}
        return Promise.resolve();
      }
      const run = (async () => {
        try {
          const names = await options.titleOf(session);
          fresh.set(session, { at: now(), names });
          while (fresh.size > 500) fresh.delete(fresh.keys().next().value as string);
          // Nothing could be read (the server away, no files): the name it had stays.
          if (names) apply(session, names);
        } catch {
          // No title.
        } finally {
          running.delete(session);
        }
      })();
      running.set(session, run);
      return run;
    },
  };
}
