/**
 * The threads of this computer that joined a coordinator on a linked one (`coordinators join`): that
 * coordinator then reaches each as one it started here (inbox-coordinator-linked.ts `startedByLinked`). One holder per
 * thread; the newest hand replaces it. `inbox/coordinator-handed.json`, `{ v: 1, held: { <thread>: { machine,
 * coordinator, at } } }`, written whole then renamed, 0600; a file that cannot be read counts as empty and is moved aside.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ulid } from "@plannotator/core/inbox-types";

export interface CoordinatorHanded {
  machine: string;
  coordinator: string;
  at: string;
}

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 200;

export function createCoordinatorHanded(dir: string) {
  const path = join(dir, "coordinator-handed.json");
  let held: Map<string, CoordinatorHanded> | null = null;
  const load = (): Map<string, CoordinatorHanded> => {
    if (held) return held;
    held = new Map();
    if (!existsSync(path)) return held;
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as { v?: unknown; held?: Record<string, Partial<CoordinatorHanded>> };
      if (parsed?.v !== 1 || !parsed.held || typeof parsed.held !== "object") throw new Error("not this build's file");
      for (const [thread, one] of Object.entries(parsed.held)) if (isText(one?.machine) && isText(one?.coordinator) && isText(one?.at)) held.set(thread, { machine: one.machine, coordinator: one.coordinator, at: one.at });
    } catch {
      try {
        renameSync(path, `${path}.unreadable-${Date.now()}`);
      } catch {
        // Left where it is; the next write replaces it whole.
      }
    }
    return held;
  };
  const save = () => {
    try {
      mkdirSync(dir, { recursive: true });
      const temp = `${path}.${process.pid}.${ulid()}.tmp`;
      writeFileSync(temp, `${JSON.stringify({ v: 1, held: Object.fromEntries(load()) })}\n`, { mode: 0o600 });
      chmodSync(temp, 0o600);
      renameSync(temp, path);
    } catch {
      // A read-only folder: kept in memory.
    }
  };
  return {
    of: (thread: string): CoordinatorHanded | null => load().get(thread) ?? null,
    has: (thread: string, machine: string, coordinator: string): boolean => {
      const one = load().get(thread);
      return !!one && one.machine === machine && one.coordinator === coordinator;
    },
    add(thread: string, machine: string, coordinator: string, at = new Date()): void {
      load().set(thread, { machine, coordinator, at: at.toISOString() });
      save();
    },
  };
}

export type CoordinatorHandedStore = ReturnType<typeof createCoordinatorHanded>;
