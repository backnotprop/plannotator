/**
 * Composio project API key storage for Super Threads, backed by the Inbox's secret vault
 * (`inbox-secret-vault.ts`: macOS Keychain, Linux Secret Service, Windows DPAPI, or `0600` file fallback).
 *
 * Non-secret metadata (`saved`, `last4`, `store`) is cached at `<dataDir>/inbox/super/composio-key-meta.json`
 * (`0600`) so status reads stay synchronous and never touch the OS keychain until a key is actually saved.
 * Never reads `process.env.COMPOSIO_API_KEY` (paste-once flow; keeps tests completely isolated).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxComposioKeyState } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { fileVault, type InboxSecretStoreKind, type InboxSecretVault } from "./inbox-secret-vault";

export const COMPOSIO_VAULT_ACCOUNT = "super:composio:api_key";
export const COMPOSIO_KEY_META_FILE = join("inbox", "super", "composio-key-meta.json");

const KEY_RE = /^[\x21-\x7e]{8,512}$/;

interface KeyMeta {
  saved: boolean;
  last4: string | null;
  store: InboxSecretStoreKind | null;
}

export interface ComposioKeyStore {
  hasSavedKey(): boolean;
  apiKey(): Promise<string | null>;
  state(): InboxComposioKeyState;
  save(rawKey: unknown): Promise<InboxComposioKeyState>;
}

function writeMetaAtomic(dir: string, path: string, meta: KeyMeta): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Ignore on platforms without POSIX chmod.
  }
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(meta)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // Ignore on platforms without POSIX chmod.
  }
  renameSync(tmp, path);
}

export function createComposioKeyStore(options: {
  dataDir: string;
  vault?: InboxSecretVault;
  changed?: () => void;
}): ComposioKeyStore {
  const vault = options.vault ?? fileVault(join(options.dataDir, "inbox", "secrets"));
  const metaDir = join(options.dataDir, "inbox", "super");
  const metaPath = join(options.dataDir, COMPOSIO_KEY_META_FILE);

  const readMeta = (): KeyMeta => {
    if (!existsSync(metaPath)) return { saved: false, last4: null, store: null };
    try {
      const parsed = JSON.parse(readFileSync(metaPath, "utf8")) as Partial<KeyMeta>;
      if (parsed && parsed.saved === true && typeof parsed.last4 === "string" && parsed.last4.length > 0) {
        const store =
          parsed.store === "keychain" || parsed.store === "secret-service" || parsed.store === "dpapi" || parsed.store === "file"
            ? parsed.store
            : vault.kind;
        return { saved: true, last4: parsed.last4.slice(-4), store };
      }
    } catch {
      // Corrupt metadata recovers cleanly as unsaved.
    }
    return { saved: false, last4: null, store: null };
  };

  let cachedMeta: KeyMeta | null = null;
  const currentMeta = (): KeyMeta => {
    if (!cachedMeta) cachedMeta = readMeta();
    return cachedMeta;
  };

  const state = (): InboxComposioKeyState => {
    const meta = currentMeta();
    return meta.saved ? { source: "saved", last4: meta.last4, store: meta.store } : { source: null, last4: null, store: null };
  };

  return {
    hasSavedKey: () => currentMeta().saved,
    state,
    async apiKey(): Promise<string | null> {
      const meta = currentMeta();
      if (!meta.saved) return null;
      const secret = await vault.get(COMPOSIO_VAULT_ACCOUNT);
      const trimmed = secret?.trim() || null;
      if (!trimmed) {
        // Key was removed directly from the OS keychain: clear stale metadata.
        cachedMeta = { saved: false, last4: null, store: null };
        rmSync(metaPath, { force: true });
        return null;
      }
      return trimmed;
    },
    async save(rawKey: unknown): Promise<InboxComposioKeyState> {
      if (rawKey === null) {
        await vault.remove(COMPOSIO_VAULT_ACCOUNT);
        cachedMeta = { saved: false, last4: null, store: null };
        rmSync(metaPath, { force: true });
      } else if (typeof rawKey === "string" && KEY_RE.test(rawKey.trim())) {
        const trimmed = rawKey.trim();
        await vault.set(COMPOSIO_VAULT_ACCOUNT, trimmed);
        const next: KeyMeta = { saved: true, last4: trimmed.slice(-4), store: vault.kind };
        writeMetaAtomic(metaDir, metaPath, next);
        cachedMeta = next;
      } else {
        throw new InboxError("validation_error", "key: that doesn't look like a Composio API key.", { field: "key" });
      }
      options.changed?.();
      return state();
    },
  };
}
