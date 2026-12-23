/**
 * Claude Code's restart verdicts, read off the event loop (based on #4217).
 *
 * Judging a Claude Code session (`claudeSessionOutdated`, inbox-restart.ts) needs Claude Code's plugin registry
 * (`<CLAUDE_CONFIG_DIR>/plugins/installed_plugins.json`), the real path of every folder it compares and when the
 * install folder last changed. Every list read, the 5 s restart watch and every poll answer ask for every live
 * session's verdict, so reading those synchronously held every other request for as long as the disk took: a slow
 * disk, a large plugins folder, or a session started on another machine whose folders go through the automount
 * (#3623).
 *
 * Here the verdicts are published, never computed on the way to a request:
 *  - `get` answers at once with the verdict last published for the session (null until the first one lands: the
 *    verdict is unknown, so nothing is shown, never a wrong "restart needed"), and asks for a new one in the
 *    background when it is older than `INSTALL_FRESH_MS`.
 *  - One background read at a time: the registry, then every path the queued judgments compare (each resolved once
 *    until the registry's text changes), then the install folders' times, then the judgments. A judgment asked for
 *    while a read runs goes into the next read; simultaneous asks share one.
 *  - `settle` lets a route that acts on a verdict (the thread's session line, Settings → Agents, the auto-reload
 *    offer in a poll answer) wait for a read no older than `INSTALL_FRESH_MS`, without holding the event loop, and
 *    at most `SETTLE_MAX_MS`: past that it answers with the last verdicts, and the read publishes when it lands.
 *  - `onChange` runs once per read whose verdicts changed, so the sidebar's count is pushed when the read lands.
 *
 * Every file system call goes through `PluginVerdictFs` (asynchronous; injected in tests). Nothing here resolves a
 * path synchronously: a judgment compares only paths its own read resolved.
 */

import * as fsp from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { guardedFs } from "@plannotator/shared/inbox/folder-guard";
import type { InboxSessionOutdated } from "@plannotator/core/inbox-types";
import { AGENT_FILE_MAX_BYTES } from "./agent-files";
import { claudeConfigDir, type AgentEnvironment } from "./inbox-agents";
import { claudeSessionOutdated, INSTALL_FRESH_MS, parseClaudePluginInstalls, userRecord, type ClaudePluginInstall, type LoadedPlugin } from "./inbox-restart";

/** The file system calls a read makes, all asynchronous. */
export interface PluginVerdictFs {
  /** A regular file's UTF-8 text, at most `AGENT_FILE_MAX_BYTES`, BOM dropped, symlinks followed; null otherwise. */
  readText: (path: string) => Promise<string | null>;
  realpath: (path: string) => Promise<string>;
  stat: (path: string) => Promise<{ mtimeMs: number }>;
  lstat: (path: string) => Promise<{ mtimeMs: number }>;
}

/** The registry as `readAgentFile` read it: a regular UTF-8 file under its size limit, else none. */
async function readText(path: string): Promise<string | null> {
  try {
    const info = await fsp.stat(path);
    if (!info.isFile() || info.size > AGENT_FILE_MAX_BYTES) return null;
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await fsp.readFile(path));
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } catch {
    return null;
  }
}

export const pluginVerdictFs: PluginVerdictFs = {
  readText,
  realpath: guardedFs("plugin-verdicts").realpath,
  stat: (path) => fsp.stat(path),
  lstat: (path) => fsp.lstat(path),
};

/** `realish` (inbox-restart.ts) asynchronously: the real path of the path's deepest existing part, the rest joined on. */
export async function realishAsync(path: string, realpath: PluginVerdictFs["realpath"]): Promise<string> {
  let head = resolve(path);
  const rest: string[] = [];
  for (;;) {
    try {
      const real = await realpath(head);
      return rest.length ? join(real, ...rest.reverse()) : real;
    } catch {
      const up = dirname(head);
      if (up === head) return resolve(path);
      rest.push(basename(head));
      head = up;
    }
  }
}

/** `pluginFolderChangedAt` (inbox-restart.ts) asynchronously: plugin.json, else the folder; null when neither exists. */
export async function pluginFolderChangedAtAsync(installPath: string, fs: PluginVerdictFs): Promise<number | null> {
  for (const path of [join(installPath, ".claude-plugin", "plugin.json"), installPath]) {
    try {
      const [file, link] = await Promise.all([fs.stat(path), fs.lstat(path)]);
      return Math.max(file.mtimeMs, link.mtimeMs);
    } catch {
      // Next.
    }
  }
  return null;
}

/** At most this many real paths are kept: two per live session, and the records'. */
const REAL_PATHS_MAX = 1024;
/** At most this many verdicts are kept: one per session's plugin, live or just gone. */
const VERDICTS_MAX = 1024;
/** The longest `settle` waits for a read before the route answers with the verdicts last published. */
export const SETTLE_MAX_MS = 2_000;

/** A session as its verdict is judged: what it loaded (null: its poll sent no `plugin`) and where it started. */
export interface ClaudeVerdictInput {
  loaded: LoadedPlugin | null;
  folder: string | null;
}

const keyOf = ({ loaded, folder }: ClaudeVerdictInput): string =>
  JSON.stringify([folder, loaded === null ? null : [loaded.version, loaded.root, loaded.loadedAt]]);

export function createClaudeRestartVerdicts(
  environment: AgentEnvironment,
  options: { cliVersion: string; now?: () => number; fs?: PluginVerdictFs; onChange?: () => void; settleMaxMs?: number },
) {
  const now = options.now ?? Date.now;
  const settleMaxMs = options.settleMaxMs ?? SETTLE_MAX_MS;
  const fs = options.fs ?? pluginVerdictFs;
  /** Claude Code's plugin folder as configured: resolved by a read under this key, and judged by it. */
  const pluginsDir = () => join(claudeConfigDir(environment), "plugins");

  let registryAt: number | null = null;
  let registryText: string | null = null;
  let records: ClaudePluginInstall[] = [];
  const reals = new Map<string, string>();
  const changed = new Map<string, { at: number; value: number | null }>();
  const verdicts = new Map<string, { at: number; value: InboxSessionOutdated | null }>();
  /** Judgments asked for since the read running now took its own. */
  const queue = new Map<string, ClaudeVerdictInput>();
  let wantRegistry = false;
  let running: Promise<void> | null = null;

  const registryStale = () => registryAt === null || now() - registryAt >= INSTALL_FRESH_MS;

  const realOf = async (path: string): Promise<string> => {
    const hit = reals.get(path);
    if (hit !== undefined) return hit;
    const value = await realishAsync(path, fs.realpath);
    reals.set(path, value);
    if (reals.size > REAL_PATHS_MAX) reals.delete(reals.keys().next().value!);
    return value;
  };

  /** One read: the registry when stale, the paths and folder times the queued judgments need, then the judgments. */
  const pass = async (): Promise<boolean> => {
    const inputs = [...queue];
    queue.clear();
    wantRegistry = false;
    if (registryStale()) {
      const text = await fs.readText(join(pluginsDir(), "installed_plugins.json"));
      // An install or update moves plugin folders and rewrites the registry: resolve everything again.
      if (text !== registryText) {
        reals.clear();
        changed.clear();
      }
      registryText = text;
      records = text === null ? [] : parseClaudePluginInstalls(text);
      registryAt = now();
    }
    // Every path a judgment compares, resolved for this read: the judgment looks only here.
    const paths = new Set<string>([pluginsDir()]);
    for (const record of records) {
      if (record.installPath) paths.add(record.installPath);
      if (record.projectPath) paths.add(record.projectPath);
    }
    for (const [, input] of inputs) {
      if (input.loaded?.root) paths.add(input.loaded.root);
      if (input.folder) paths.add(input.folder);
    }
    const resolved = new Map<string, string>();
    for (const path of paths) resolved.set(path, await realOf(path));
    for (const record of records) {
      if (!record.installPath) continue;
      const hit = changed.get(record.installPath);
      if (hit && now() - hit.at < INSTALL_FRESH_MS) continue;
      changed.set(record.installPath, { at: now(), value: await pluginFolderChangedAtAsync(record.installPath, fs) });
    }
    let moved = false;
    for (const [key, input] of inputs) {
      const value = claudeSessionOutdated({
        loaded: input.loaded,
        records,
        folder: input.folder,
        cliVersion: options.cliVersion,
        pluginsDir: pluginsDir(),
        changedAt: (installPath) => changed.get(installPath)?.value ?? null,
        // Every path judged was resolved above; a lexical fallback keeps a miss off the disk.
        realPath: (path) => resolved.get(path) ?? resolve(path),
      });
      const before = verdicts.get(key);
      verdicts.delete(key);
      verdicts.set(key, { at: now(), value });
      if (verdicts.size > VERDICTS_MAX) verdicts.delete(verdicts.keys().next().value!);
      if (JSON.stringify(before?.value ?? null) !== JSON.stringify(value)) moved = true;
    }
    return moved;
  };

  /** Start a read unless one runs; it keeps reading while judgments are queued. At most one in flight. */
  const kick = (): void => {
    if (running) return;
    let moved = false;
    running = (async () => {
      // Every ask made in this same turn of the loop (a list read asks for each live session) joins this read.
      await null;
      while (queue.size > 0 || wantRegistry) moved = (await pass()) || moved;
    })()
      .catch(() => {
        // A read that failed publishes nothing new: the last verdicts stand, and the next ask reads again.
        queue.clear();
        wantRegistry = false;
      })
      .finally(() => {
        running = null;
        // Told after the read is done, so what `onChange` asks for starts the next read.
        try {
          if (moved) options.onChange?.();
        } catch {
          // A listener's failure is not the read's.
        }
        if (queue.size > 0) kick();
      });
  };

  return {
    /** The verdict last published for this session; null while none has landed (unknown) or it is up to date. Never reads a file. */
    get(input: ClaudeVerdictInput): InboxSessionOutdated | null {
      const key = keyOf(input);
      const hit = verdicts.get(key);
      if (!hit || now() - hit.at >= INSTALL_FRESH_MS) {
        queue.set(key, input);
        kick();
      }
      return hit?.value ?? null;
    },
    /**
     * Wait, off the event loop, until every verdict asked for so far is published and the registry is no older than
     * `INSTALL_FRESH_MS`. A route that acts on a verdict asks for its sessions' verdicts (`get`), then holds here.
     */
    async settle(): Promise<void> {
      if (registryStale()) {
        wantRegistry = true;
        kick();
      }
      if (!running) return;
      // At most `settleMaxMs`: a file call that hangs (a dead network home folder) must not hold the route. It then
      // answers with the verdicts last published; the read goes on, and its verdicts are published (and pushed) when it lands.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const capped = new Promise<void>((done) => {
        timer = setTimeout(done, settleMaxMs);
        (timer as { unref?: () => void }).unref?.();
      });
      try {
        await Promise.race([
          (async () => {
            while (running) await running;
          })(),
          capped,
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    /** Read the registry now, in the background (the Inbox's start, before any session polls). */
    warm(): void {
      wantRegistry = true;
      kick();
    },
    /** The user-scope record of the last read (Settings → Agents' `installed`); null before the first read lands. */
    installed: (): ClaudePluginInstall | null => (registryAt === null ? null : userRecord(records)),
  };
}

export type ClaudeRestartVerdicts = ReturnType<typeof createClaudeRestartVerdicts>;
