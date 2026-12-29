/**
 * The model, effort and context of an agent whose connection has no poll to say them (Codex), as its own program said
 * them in something that arrived anyway: a tool call's metadata, its app-server's notifications, its own record. In
 * memory only. A session that polls says its own (inbox-sessions.ts), which win.
 */
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { INBOX_CODEX_TURN_META_KEY } from "@plannotator/core/inbox-types";
import { codexRolloutFiles } from "./inbox-codex-wake";
import { contextPercentOf, effortLevelOf, modelIdOf } from "./inbox-sessions";

export interface HostFacts {
  model: string | null;
  effort: string | null;
  context: number | null;
}

/** As the program said it, unchecked; a field left out is unchanged, and null is no longer known. */
export type HostFactsSaid = Partial<Record<keyof HostFacts, unknown>>;

const KEPT = 500;

export function createHostFacts() {
  const all = new Map<string, HostFacts>();
  let version = 0;
  return {
    note(session: string, host: string, said: HostFactsSaid): void {
      const was = all.get(session);
      const next: HostFacts = {
        model: "model" in said ? modelIdOf(said.model) : (was?.model ?? null),
        effort: "effort" in said ? effortLevelOf(said.effort, host) : (was?.effort ?? null),
        context: "context" in said ? contextPercentOf(said.context) : (was?.context ?? null),
      };
      all.delete(session);
      all.set(session, next);
      if (all.size > KEPT) all.delete(all.keys().next().value!);
      const step = (one?: HostFacts) => (one?.context == null ? null : Math.floor(one.context / 5));
      if (was?.model !== next.model || was?.effort !== next.effort || step(was) !== step(next)) version += 1;
    },
    of: (session: string): HostFacts | null => all.get(session) ?? null,
    /** Moves when the windows should read the agents again. */
    version: () => version,
  };
}
export type HostFactsStore = ReturnType<typeof createHostFacts>;

const obj = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** The part of its window a Codex thread's latest answer used; undefined when Codex did not say both numbers. */
export function codexContextOf(tokens: unknown, window: unknown): number | undefined {
  return typeof tokens === "number" && typeof window === "number" && tokens >= 0 && window > 0 ? Math.min(100, Math.round((tokens / window) * 100)) : undefined;
}

/** What one line of a Codex thread's record says: the model and effort a turn began on, or how full its window is. */
export function codexRecordFacts(record: { type?: unknown; payload?: unknown }): HostFactsSaid | null {
  const payload = obj(record.payload);
  if (record.type === "turn_context") return { model: payload.model, effort: payload.effort };
  if (record.type !== "event_msg" || payload.type !== "token_count") return null;
  const info = obj(payload.info);
  const context = codexContextOf(obj(info.last_token_usage).total_tokens, info.model_context_window);
  return context === undefined ? null : { context };
}

/** The model and effort Codex names on each tool call it makes; null when the call does not say. */
export function codexCallFacts(meta: unknown): HostFactsSaid | null {
  const turn = obj(obj(meta)[INBOX_CODEX_TURN_META_KEY]);
  return typeof turn.model === "string" ? { model: turn.model, effort: turn.reasoning_effort } : null;
}

const TAIL_MAX = 256 * 1024;
const MISSED_MS = 10 * 60_000;
/** Codex calls a tool before it has written that answer's token count. */
const SETTLE_MS = 2_000;

/** How full a thread's window is, from the end of its own record: at most TAIL_MAX read, once for the calls within SETTLE_MS. */
export function createCodexContextReader(deps: { home(): string; note(thread: string, said: HostFactsSaid): void; now?(): number; settleMs?: number }) {
  const now = deps.now ?? Date.now;
  const files = new Map<string, { file: string | null; at: number }>();
  const looking = new Set<string>();
  const tail = (file: string): string => {
    const fd = openSync(file, "r");
    try {
      const { size } = fstatSync(fd);
      const chunk = Buffer.alloc(Math.min(size, TAIL_MAX));
      return chunk.toString("utf8", 0, readSync(fd, chunk, 0, chunk.length, size - chunk.length));
    } finally {
      closeSync(fd);
    }
  };
  return async (thread: string): Promise<void> => {
    if (looking.has(thread)) return;
    looking.add(thread);
    try {
      await new Promise<void>((done) => void setTimeout(done, deps.settleMs ?? SETTLE_MS).unref());
      let known = files.get(thread);
      if (!known || (!known.file && now() - known.at > MISSED_MS)) {
        const found = await codexRolloutFiles(deps.home(), thread).next();
        known = { file: found.value ?? null, at: now() };
        files.set(thread, known);
        if (files.size > KEPT) files.delete(files.keys().next().value!);
      }
      if (!known.file) return;
      for (const line of tail(known.file).split("\n").reverse()) {
        if (!line.includes('"token_count"')) continue;
        try {
          const said = codexRecordFacts(JSON.parse(line));
          if (said) return deps.note(thread, said);
        } catch {
          // Cut by the read's start.
        }
      }
    } catch {
      files.delete(thread);
    } finally {
      looking.delete(thread);
    }
  };
}
