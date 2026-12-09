/**
 * Composio project API key storage for Super Threads (local-first, mirroring `inbox-linear-key.ts`).
 *
 * Stored at `<dataDir>/inbox/composio-key` (mode `0600`, atomic temp + rename) with fallback to
 * `COMPOSIO_API_KEY` from the environment. Never logged, never returned raw over HTTP.
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxComposioKeyState } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";

export const COMPOSIO_KEY_FILE = join("inbox", "composio-key");

const KEY_RE = /^[\x21-\x7e]{8,512}$/;

/** The Composio API key from the environment (`COMPOSIO_API_KEY`), or null. Never logged. */
export function composioApiKey(env: Record<string, string | undefined> = process.env): string | null {
  return env.COMPOSIO_API_KEY?.trim() || null;
}

/** The Composio API key saved under `<dataDir>/inbox/composio-key`, or null. */
export function savedComposioApiKey(dataDir: string): string | null {
  try {
    return readFileSync(join(dataDir, COMPOSIO_KEY_FILE), "utf8").trim() || null;
  } catch {
    return null;
  }
}

/** The active Composio API key: saved file takes precedence over `COMPOSIO_API_KEY`. */
export function readComposioApiKey(dataDir: string, env: Record<string, string | undefined> = process.env): string | null {
  return savedComposioApiKey(dataDir) ?? composioApiKey(env);
}

export interface ComposioKeyStore {
  apiKey(): string | null;
  state(): InboxComposioKeyState;
  save(rawKey: unknown): InboxComposioKeyState;
}

export function createComposioKeyStore(options: {
  dataDir: string;
  env?: Record<string, string | undefined>;
  changed?: () => void;
}): ComposioKeyStore {
  const keyPath = join(options.dataDir, COMPOSIO_KEY_FILE);
  const env = options.env ?? process.env;

  const writeKey = (key: string): void => {
    const dir = join(options.dataDir, "inbox");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(dir, 0o700);
    } catch {
      // Ignore on platforms without POSIX chmod.
    }
    const temp = `${keyPath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    writeFileSync(temp, `${key}\n`, { mode: 0o600 });
    try {
      chmodSync(temp, 0o600);
    } catch {
      // Ignore on platforms without POSIX chmod.
    }
    renameSync(temp, keyPath);
  };

  const state = (): InboxComposioKeyState => {
    const key = savedComposioApiKey(options.dataDir);
    if (key) return { source: "saved", last4: key.slice(-4) };
    return { source: composioApiKey(env) ? "env" : null, last4: null };
  };

  return {
    apiKey: () => readComposioApiKey(options.dataDir, env),
    state,
    save(rawKey: unknown): InboxComposioKeyState {
      if (rawKey === null) {
        rmSync(keyPath, { force: true });
      } else if (typeof rawKey === "string" && KEY_RE.test(rawKey.trim())) {
        writeKey(rawKey.trim());
      } else {
        throw new InboxError("validation_error", "key: that doesn't look like a Composio API key.", { field: "key" });
      }
      options.changed?.();
      return state();
    },
  };
}
