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

/** boat's refusal: its words, its code (`limit_reached`) and, on a 429, how long it asks to wait. */
export class BoatError extends Error {
  constructor(message: string, readonly status: number, readonly code: string | null = null, readonly retryAfterMs: number | null = null) {
    super(message);
  }
}

/** The line to boat failed: no answer came, or not all of it. The same again may well go through. */
export class BoatLineError extends Error {}
const onLine = <T>(asked: Promise<T>): Promise<T> => asked.catch((error) => Promise.reject(error instanceof BoatLineError ? error : new BoatLineError(error instanceof Error ? error.message : String(error), { cause: error })));

/** Nothing can be done for a launch until the account that has its machine is linked. */
export class BoatNotLinked extends Error {}
/** A request the Inbox itself held back: the person unlinked its key (inbox-launch-boat-linked.ts). */
export const boatUnlinked = (error: unknown): boolean => error instanceof BoatLineError && error.cause instanceof BoatNotLinked;

/** A script ran on the machine and failed there: no dropped line, so the same again fails again. */
export class BoatScriptError extends Error {}
/** A file's signed address said no. Each try asks for a new one, so all but a busy or broken server is a no that lasts. */
const refused = (what: "upload" | "download", status: number) => new (status >= 500 || status === 408 || status === 429 ? BoatLineError : BoatScriptError)(`boat: ${what} failed (HTTP ${status}).`);

export async function boatCall(f: BoatFetch, key: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<any> {
  const res = await onLine(f(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "User-Agent": "plannotator-inbox", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
  const text = await onLine(res.text());
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // A yes that can't be read was cut on its way; a no has its status.
    if (res.ok) throw new BoatLineError("boat: its answer came only in part.");
  }
  if (!res.ok) {
    const after = Number(res.headers.get("retry-after"));
    throw new BoatError(`boat: ${json?.message ?? json?.error?.message ?? `HTTP ${res.status}`}`, res.status, json?.code ?? json?.error?.code ?? null, after > 0 ? after * 1000 : null);
  }
  return json;
}
const call = boatCall;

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
      const res = await onLine(f(url, { method: "PUT", body: body as BodyInit }));
      if (!res.ok) throw refused("upload", res.status);
    },
    async get(path) {
      const { url } = await call(f, key, "POST", `/sandboxes/${id}/files/download-url`, { path });
      const res = await onLine(f(url, { method: "GET" }));
      if (!res.ok) throw refused("download", res.status);
      try {
        return new Uint8Array(await res.arrayBuffer());
      } catch (error) {
        throw new BoatLineError(String(error), { cause: error });
      }
    },
    async run(script, timeoutSeconds = 300) {
      const done = await call(f, key, "POST", `/sandboxes/${id}/commands`, { command: "bash -s", stdin: script, timeoutSeconds });
      if (!done) throw new BoatLineError("boat: its answer came only in part.");
      if (done.exitCode !== 0 || done.timedOut) {
        const last = String(done.stderr ?? "").trim().split("\n").pop() || (done.timedOut ? "it took too long" : `exit ${done.exitCode}`);
        throw new BoatScriptError(`boat: ${last}`);
      }
      return String(done.stdout ?? "");
    },
  };
}
