/**
 * Asks for the folders macOS asks the person about, so the Inbox's own thread never waits for that answer
 * (packages/shared/inbox/folder-asks.ts). A child of this same binary reads one entry of the folder: macOS shows its
 * dialog for that, and a read here after any answer, yes or no, returns at once. One child per folder, left waiting for
 * as long as the person takes, so there is never a second dialog. Other disks are not asked for.
 */
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { bodyFileLinks } from "./inbox-links-not-found";
import { INBOX_WORKING_FOLDER_META_KEY } from "@plannotator/shared/inbox/connection";
import { askFolders, folderUnansweredText, type FolderGate } from "@plannotator/shared/inbox/folder-asks";
import { inboxMessageShownFileRefsInOrder } from "@plannotator/shared/inbox/message-images";
import { FOLDER_READ_TIMEOUT_MS, spawnFolderChild } from "./inbox-folder-reader";

const ASKED = ["Desktop", "Documents", "Downloads", "Library/Mobile Documents"];
const CLOUD_STORAGE = "Library/CloudStorage";
const DATA_VOLUME = "/System/Volumes/Data";
const LINKS_MAX = 40;
/** A child killed before the answer is started again after this long, doubling up to the most. */
const AGAIN_MS = 500;
const AGAIN_MAX_MS = 60_000;

/** One read of a folder off this process, until it ends. */
export interface FolderProbe {
  /** False: it ended without an answer (killed while the dialog was up), and is asked again. */
  answered: Promise<boolean | void>;
  kill(): void;
}

export interface InboxFolderGate extends FolderGate {
  /** Resolves when the folder of `path` answered, however long that takes, or `off` gives up. */
  answered(path: string, off: () => boolean): Promise<void>;
  stop(): void;
}

const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

export function createInboxFolderGate(options: {
  home: string;
  probe?: (root: string) => FolderProbe;
  timeoutMs?: number;
  /** A folder something was told to wait for has answered. */
  onAnswered?: (root: string) => void;
}): InboxFolderGate {
  const timeoutMs = options.timeoutMs ?? FOLDER_READ_TIMEOUT_MS;
  const homes = [...new Set([options.home, realOr(options.home)])];
  const answered = new Set<string>();
  const asking = new Map<string, { since: number; probe: FolderProbe; done: Promise<void>; told: boolean }>();

  /** The folder macOS asks about that `path` is in, as written. */
  const at = (written: string): string | null => {
    const path = under(written, DATA_VOLUME) ? written.slice(DATA_VOLUME.length) || "/" : written;
    const low = path.toLowerCase();
    const home = homes.find((one) => under(low, one.toLowerCase()));
    if (!home) return null;
    const inside = low.slice(home.length + 1);
    const name = ASKED.find((one) => under(inside, one.toLowerCase()));
    if (name) return join(homes[0]!, name);
    const cloud = `${CLOUD_STORAGE.toLowerCase()}/`;
    const account = inside.startsWith(cloud) ? path.slice(home.length + 1 + cloud.length).split("/")[0] : "";
    return account ? join(homes[0]!, CLOUD_STORAGE, account) : null;
  };

  /** The same with every link on the way followed, by `lstat` and `readlink`, which open nothing. */
  const through = (path: string): string | null => {
    if (!isAbsolute(path)) return null;
    let parts = resolve(path).split("/").filter(Boolean);
    let here = "/";
    for (let links = 0; parts.length > 0 && links <= LINKS_MAX; ) {
      const next = join(here, parts.shift()!);
      const found = at(next);
      if (found) return found;
      try {
        if (lstatSync(next).isSymbolicLink()) {
          links += 1;
          const target = readlinkSync(next);
          parts = [...target.split("/").filter(Boolean), ...parts];
          if (isAbsolute(target)) here = "/";
          continue;
        }
      } catch {
        return at(join(next, ...parts));
      }
      here = next;
    }
    return null;
  };

  const start = (root: string) => {
    const running = asking.get(root);
    if (running) return running;
    const ask = options.probe ?? probeFolder;
    const entry = { since: Date.now(), probe: ask(root), told: false, done: Promise.resolve() };
    asking.set(root, entry);
    const waiting = () => asking.get(root) === entry;
    entry.done = (async () => {
      for (let again = AGAIN_MS; (await entry.probe.answered) === false; again = Math.min(again * 2, AGAIN_MAX_MS)) {
        if (waiting()) await Bun.sleep(again);
        if (!waiting()) return;
        entry.probe = ask(root);
      }
      if (!waiting()) return;
      asking.delete(root);
      answered.add(root);
      if (entry.told) options.onAnswered?.(root);
    })();
    return entry;
  };

  return {
    async ask(path) {
      const root = through(path);
      if (!root || answered.has(root)) return null;
      const entry = start(root);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<true>((done) => (timer = setTimeout(() => done(true), Math.max(0, entry.since + timeoutMs - Date.now()))));
      const waits = await Promise.race([entry.done.then(() => false), late]);
      clearTimeout(timer);
      if (!waits) return null;
      entry.told = true;
      return basename(root) === "Mobile Documents" ? "iCloud Drive" : basename(root);
    },
    held(path, quiet) {
      const root = at(path);
      if (!root || answered.has(root)) return false;
      if (!quiet) start(root).told = true;
      return true;
    },
    async answered(path, off) {
      const root = through(path);
      if (!root || answered.has(root)) return;
      const { done } = start(root);
      while (!off() && asking.has(root)) await Promise.race([done, Bun.sleep(1_000)]);
    },
    stop() {
      for (const { probe } of asking.values()) probe.kill();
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

/** One entry of the folder, read by a child. A refused read is an answer too, and a child that never ran asks nothing: both read here, as ever, so no folder stays shut for good. */
function probeFolder(root: string): FolderProbe {
  let child: ReturnType<typeof spawnFolderChild>;
  try {
    child = spawnFolderChild(`const f=require("node:fs");f.writeSync(1,"r");try{const d=f.opendirSync(${JSON.stringify(root)});d.readSync();d.closeSync()}catch{}`);
  } catch {
    return { answered: Promise.resolve(), kill: () => {} };
  }
  const { exited, stdout } = child;
  const answered = async () => {
    const ran = await new Response(stdout).text().catch(() => "");
    return (await exited) === 0 || ran === "";
  };
  return { answered: answered(), kill: () => child.kill("SIGKILL") };
}

/**
 * An agent's tool call that names a path whose folder hasn't answered: refused whole, before anything of it runs or is
 * saved. Null: go ahead. `replyRoot`: the project folder a reply's relative paths start at when the call names none.
 */
export async function unansweredToolCall(body: unknown, replyRoot: (replyTo: string) => string | null): Promise<object | null> {
  const call = body as { id?: unknown; method?: unknown; params?: { arguments?: Record<string, unknown>; _meta?: Record<string, unknown> } } | null | undefined;
  if (call?.method !== "tools/call" || call.id === undefined) return null;
  const args = call.params?.arguments ?? {};
  const text = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value : null);
  const list = (value: unknown) => (Array.isArray(value) ? value : []);
  const working = text(call.params?._meta?.[INBOX_WORKING_FOLDER_META_KEY]);
  const project = text(args.project_path);
  const replyTo = text(args.reply_to);
  const base = [working, project].find((path) => path && isAbsolute(path)) ?? (replyTo && replyRoot(replyTo));
  const words = text(args.body) ?? "";
  const named: [string, unknown][] = [
    ["project_path", project],
    ["project_path", base],
    ...list(args.attachments).map((path, i): [string, unknown] => [`attachments[${i}]`, path]),
    ["approval", args.approval],
    ...list(args.key).map((path): [string, unknown] => ["key", path]),
    ...list(args.archive).map((path): [string, unknown] => ["archive", path]),
    ...[...inboxMessageShownFileRefsInOrder(words), ...bodyFileLinks(words).map((link) => link.path)].map((path): [string, unknown] => ["body", path]),
  ];
  const waits = await Promise.all(
    named.map(async ([field, value]) => {
      const path = text(value);
      const full = path && (isAbsolute(path) ? path : base ? resolve(base, path) : null);
      return full && (await askFolders([full])) ? folderUnansweredText(field, full) : null;
    }),
  );
  const refused = waits.find((line) => line !== null);
  return refused ? { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: `validation_error: ${refused}` }], isError: true } } : null;
}
