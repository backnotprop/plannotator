/**
 * The few boat calls a move needs (https://docs.boat.dev, REST v1): make a machine with none of the account's secrets
 * (`noEnv`), wait for it, put and get files through signed URLs, run a command, delete it. Making and deleting need
 * a key that may make machines; the rest works with a key for that one machine.
 */
import { INBOX_BOAT_LABEL } from "@plannotator/core/inbox-cloud-accounts";

const API = "https://boat.dev/api/v1";
const UP = new Set(["ready", "idle", "running"]);
const DOWN = new Set(["error", "cancelled", "archiving", "archived"]);

export type BoatFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface BoatMachine {
  id: string;
  put(path: string, body: Uint8Array | string): Promise<void>;
  get(path: string): Promise<Uint8Array>;
  /** Runs `script` with bash; throws with its last error line when it fails. */
  run(script: string, timeoutSeconds?: number): Promise<string>;
}

export interface BoatAccount {
  make(name: string): Promise<string>;
  remove(id: string): Promise<void>;
}

async function call(f: BoatFetch, key: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<any> {
  const res = await f(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "User-Agent": "plannotator-inbox", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`boat: ${json?.message ?? json?.error?.message ?? `HTTP ${res.status}`}`);
  return json;
}

export function boatAccount(key: string, f: BoatFetch = fetch, wait = (ms: number) => Bun.sleep(ms)): BoatAccount {
  return {
    async make(name) {
      const made = await call(f, key, "POST", "/sandboxes", {
        noEnv: true,
        type: "small",
        name,
        labels: { [INBOX_BOAT_LABEL.key]: INBOX_BOAT_LABEL.value },
      });
      const id: string = made.sandbox.id;
      for (let tries = 0; tries < 120; tries++) {
        const state: string = (await call(f, key, "GET", `/sandboxes/${id}`)).sandbox?.state ?? "";
        if (UP.has(state)) return id;
        if (DOWN.has(state)) {
          await this.remove(id).catch(() => {});
          throw new Error(`boat: the machine stopped while starting (${state}).`);
        }
        await wait(2_000);
      }
      await this.remove(id).catch(() => {});
      throw new Error("boat: the machine took too long to start.");
    },
    // boat deletes only with the id repeated in this header.
    async remove(id) {
      await call(f, key, "DELETE", `/sandboxes/${id}`, undefined, { "X-Ascii-Confirm-Delete": id });
    },
  };
}

export function boatMachine(id: string, key: string, f: BoatFetch = fetch): BoatMachine {
  return {
    id,
    async put(path, body) {
      const { url } = await call(f, key, "POST", `/sandboxes/${id}/files/upload-url`, { path });
      const res = await f(url, { method: "PUT", body: body as BodyInit });
      if (!res.ok) throw new Error(`boat: upload failed (HTTP ${res.status}).`);
    },
    async get(path) {
      const { url } = await call(f, key, "POST", `/sandboxes/${id}/files/download-url`, { path });
      const res = await f(url, { method: "GET" });
      if (!res.ok) throw new Error(`boat: download failed (HTTP ${res.status}).`);
      return new Uint8Array(await res.arrayBuffer());
    },
    async run(script, timeoutSeconds = 300) {
      const done = await call(f, key, "POST", `/sandboxes/${id}/commands`, { command: "bash -s", stdin: script, timeoutSeconds });
      if (done.exitCode !== 0 || done.timedOut) {
        const last = String(done.stderr ?? "").trim().split("\n").pop() || (done.timedOut ? "it took too long" : `exit ${done.exitCode}`);
        throw new Error(`boat: ${last}`);
      }
      return String(done.stdout ?? "");
    },
  };
}
