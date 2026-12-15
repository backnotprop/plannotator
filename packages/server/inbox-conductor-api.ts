/**
 * Conductor's public API (https://api.conductor.build/v0, contract https://api.conductor.build/v0/openapi.json), the
 * calls the Inbox makes for an agent in Conductor's cloud (inbox-launch-conductor.ts). The key is the one Settings →
 * Cloud agents linked (inbox-cloud-accounts.ts), read from the vault for each call and never kept here.
 *
 * The key goes only in the Authorization header to Conductor. It is never in a URL, a body, a log line, a thrown
 * error or anything the window reads: every error's words are Conductor's `userMessage` or the status, with the key
 * cut out of them all the same (`scrub`).
 *
 * Retries: a GET, a cancel, an archive and a message sent with its own `messageId` (Conductor deduplicates it) are
 * tried again on no answer, a 429 (as long as its Retry-After asks) and a 5xx. `POST /v0/workspaces` is never
 * retried here: Conductor says a retry of it makes a second workspace, so its caller finds a lost one by name.
 */

export const CONDUCTOR_API = "https://api.conductor.build";

/** What a workspace says of itself (`GET /v0/workspaces`, `GET /v0/workspaces/{id}`). */
export interface ConductorWorkspace {
  id: string;
  projectId?: string;
  name: string;
  state: "initializing" | "ready" | "sleeping" | "archived" | "deleted" | "updating";
  repoUrl: string;
  createdAt: string;
  deepLink: string;
  creatorId?: string;
  lastActivityAt?: string;
}

/** One transcript message (`GET /v0/sessions/{id}/messages`). `content` has no published shape. */
export interface ConductorMessage {
  id: string;
  sessionId: string;
  sessionIndex: number;
  type: string;
  content: unknown;
  receivedAt: string;
}

export interface ConductorSessionStatus {
  workspaceId: string;
  sessionId: string;
  status: "idle" | "working" | "error";
  updatedAt: string;
  errorMessage?: string;
  lastError?: string;
  lastErrorAt?: string;
}

/** Conductor answered, and not with a yes: its own words (`userMessage`), else the status. */
export class ConductorRefused extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
  }
}

/** No answer came (the network, a timeout, every retry): the request may or may not have taken. */
export class ConductorNoAnswer extends Error {}

/** Conductor isn't linked here (or its key left the vault). */
export class ConductorNotLinked extends Error {
  constructor() {
    super("Conductor isn't linked on this computer. Link it in Settings → Cloud agents.");
  }
}

export interface ConductorCalls {
  /** The linked key, read for each call; null when Conductor isn't linked. */
  key: () => Promise<string | null>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Tests: the fake's origin. */
  origin?: string;
  /** Tests: a wait that does not wait. */
  wait?: (ms: number) => Promise<void>;
  /** How long one request may take (ms). */
  timeoutMs?: number;
}

/** What the calls cost: requests made and bytes of answers read, since the start. */
export interface ConductorCost {
  requests: number;
  bytes: number;
}

export interface ConductorApi {
  me(): Promise<{ userId: string; requiresToolApprovals?: boolean }>;
  projects(): Promise<{ id: string; name: string; gitRemote: string }[]>;
  favoriteModels(): Promise<{ agent: string; model: string; effort?: string }[]>;
  /** Never retried (not idempotent): `ConductorNoAnswer` when no answer came, and then it may have made one. */
  createWorkspace(body: Record<string, unknown>): Promise<{ workspaceId: string; sessionId: string; deepLink: string }>;
  /** Every page of `GET /v0/workspaces` with these filters. */
  workspaces(query: { since?: string; name?: string; includeArchived?: boolean }): Promise<ConductorWorkspace[]>;
  workspace(id: string): Promise<ConductorWorkspace>;
  /** A workspace's sessions, oldest first (`GET /v0/workspaces/{id}/sessions`, every page). */
  sessionsOf(workspaceId: string): Promise<{ id: string; model?: string }[]>;
  status(sessionId: string): Promise<ConductorSessionStatus>;
  /** Every transcript message after `after` (all from the start when null), in order. */
  messages(sessionId: string, after: string | null): Promise<ConductorMessage[]>;
  /** Sent once: the same `messageId` again after a lost answer is the same message (Conductor's own dedup). */
  send(sessionId: string, message: { messageId: string; message: string; attachments?: { id: string }[] }): Promise<{ messageId: string; state: "queued" | "sent" }>;
  /**
   * A file for a later message's `attachments`, up to 100 MB; the agent finds it in its workspace at `path`. The same
   * `attachmentId` again is the same file.
   */
  attach(sessionId: string, file: { attachmentId: string; filename: string; contentType: string; bytes: Uint8Array }): Promise<{ id: string; path: string }>;
  cancel(sessionId: string): Promise<void>;
  archive(workspaceId: string): Promise<void>;
  unarchive(workspaceId: string): Promise<void>;
  cost(): ConductorCost;
}

const PAGE = 100;
const TRIES = 5;

export function createConductorApi(calls: ConductorCalls): ConductorApi {
  const origin = calls.origin ?? CONDUCTOR_API;
  const wait = calls.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const cost: ConductorCost = { requests: 0, bytes: 0 };

  /** The key cut out of any text, whatever put it there. */
  const scrub = (text: string, key: string) => (key ? text.split(key).join("…") : text);

  const call = async (method: string, path: string, options: { body?: unknown; retry?: boolean } = {}): Promise<unknown> => {
    const key = await calls.key();
    if (!key) throw new ConductorNotLinked();
    for (let attempt = 1; ; attempt++) {
      let res: Response;
      try {
        cost.requests++;
        res = await calls.fetch(`${origin}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${key}`,
            accept: "application/json",
            // Conductor's proxy refuses some default client signatures: every request names its client.
            "user-agent": "plannotator-inbox",
            ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
          },
          ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
          signal: AbortSignal.timeout(calls.timeoutMs ?? 30_000),
        });
      } catch {
        if (options.retry && attempt < TRIES) {
          await wait(Math.min(1000 * 2 ** attempt, 15_000));
          continue;
        }
        throw new ConductorNoAnswer(`Conductor did not answer ${method} ${path.split("?")[0]}.`);
      }
      const text = await res.text().catch(() => "");
      cost.bytes += text.length;
      let body: Record<string, unknown> = {};
      try {
        body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        body = {};
      }
      if (res.ok) return body;
      const again = res.status === 429 || res.status >= 500;
      if (options.retry && again && attempt < TRIES) {
        const after = Number(res.headers.get("retry-after"));
        // A 429 waits as long as Conductor asks: no limit of the Inbox's own.
        await wait(res.status === 429 && Number.isFinite(after) && after > 0 ? after * 1000 : Math.min(1000 * 2 ** attempt, 15_000));
        continue;
      }
      if (again && !options.retry && res.status >= 500) throw new ConductorNoAnswer(`Conductor answered ${res.status} to ${method} ${path.split("?")[0]}.`);
      const words = typeof body.userMessage === "string" && body.userMessage ? body.userMessage : res.status === 401 ? "It did not accept the linked key." : `It answered ${res.status}.`;
      throw new ConductorRefused(scrub(words, key), res.status, typeof body.code === "string" ? body.code : null);
    }
  };

  const pages = async <T>(path: string, query: URLSearchParams): Promise<T[]> => {
    const out: T[] = [];
    for (let offset = 0; ; ) {
      query.set("limit", String(PAGE));
      query.set("offset", String(offset));
      const page = (await call("GET", `${path}?${query}`, { retry: true })) as { data?: T[]; hasMore?: boolean };
      const data = Array.isArray(page.data) ? page.data : [];
      out.push(...data);
      if (!page.hasMore || data.length === 0) return out;
      offset += data.length;
    }
  };

  const id = (value: string) => encodeURIComponent(value);

  return {
    me: async () => (await call("GET", "/me", { retry: true })) as { userId: string },
    projects: () => pages("/v0/projects", new URLSearchParams()),
    favoriteModels: async () => ((await call("GET", "/v0/favorite-models", { retry: true })) as { favoriteModels?: { agent: string; model: string; effort?: string }[] }).favoriteModels ?? [],
    createWorkspace: async (body) => (await call("POST", "/v0/workspaces", { body })) as { workspaceId: string; sessionId: string; deepLink: string },
    workspaces(query) {
      const q = new URLSearchParams();
      if (query.since) q.set("since", query.since);
      if (query.name) q.set("name", query.name);
      if (query.includeArchived) q.set("includeArchived", "true");
      return pages("/v0/workspaces", q);
    },
    workspace: async (workspaceId) => (await call("GET", `/v0/workspaces/${id(workspaceId)}`, { retry: true })) as ConductorWorkspace,
    sessionsOf: (workspaceId) => pages(`/v0/workspaces/${id(workspaceId)}/sessions`, new URLSearchParams()),
    status: async (sessionId) => (await call("GET", `/v0/sessions/${id(sessionId)}/status`, { retry: true })) as ConductorSessionStatus,
    async messages(sessionId, after) {
      const out: ConductorMessage[] = [];
      // Polling by `after` (Conductor's advice): each page goes on from the last id read.
      for (let cursor = after; ; ) {
        const q = new URLSearchParams({ limit: String(PAGE) });
        if (cursor) q.set("after", cursor);
        const page = (await call("GET", `/v0/sessions/${id(sessionId)}/messages?${q}`, { retry: true })) as { data?: ConductorMessage[]; hasMore?: boolean };
        const data = Array.isArray(page.data) ? page.data : [];
        out.push(...data);
        if (!page.hasMore || data.length === 0) return out;
        cursor = data.at(-1)!.id;
      }
    },
    send: async (sessionId, message) => (await call("POST", `/v0/sessions/${id(sessionId)}/messages`, { body: message, retry: true })) as { messageId: string; state: "queued" | "sent" },
    async attach(sessionId, file) {
      const made = (await call("POST", `/v0/sessions/${id(sessionId)}/attachments`, {
        body: { attachmentId: file.attachmentId, filename: file.filename, contentType: file.contentType, byteSize: file.bytes.byteLength },
        retry: true,
      })) as { attachment: { id: string; path: string }; upload: { url: string; headers: Record<string, string> } };
      for (let attempt = 1; ; attempt++) {
        // A signed URL of its own: the key never goes there.
        const res = await calls.fetch(made.upload.url, { method: "PUT", headers: made.upload.headers, body: file.bytes as BodyInit, signal: AbortSignal.timeout(300_000) }).catch(() => null);
        if (res?.ok) return made.attachment;
        // Refused for what it is (too large, a kind it doesn't take): the same file again is refused again.
        if (res && [400, 411, 413, 415, 422].includes(res.status)) throw new ConductorRefused(`Conductor did not take ${file.filename}.`, res.status, null);
        if (attempt >= TRIES || (res && res.status < 500 && res.status !== 429)) throw new ConductorNoAnswer(`Conductor did not take ${file.filename}.`);
        await wait(Math.min(1000 * 2 ** attempt, 15_000));
      }
    },
    cancel: async (sessionId) => void (await call("POST", `/v0/sessions/${id(sessionId)}/cancel`, { retry: true })),
    archive: async (workspaceId) => void (await call("POST", `/v0/workspaces/${id(workspaceId)}/archive`, { retry: true })),
    unarchive: async (workspaceId) => void (await call("POST", `/v0/workspaces/${id(workspaceId)}/unarchive`, { retry: true })),
    cost: () => ({ ...cost }),
  };
}

/**
 * A UUID made from `seed` (the shape Conductor's `messageId` takes: version 5's bits, SHA-256 cut to 16 bytes), so a
 * message sent again after a lost answer, also by an Inbox started again, carries the same id and is taken once.
 */
export function conductorMessageId(seed: string): string {
  const hash = new Bun.CryptoHasher("sha256").update(`plannotator-conductor:${seed}`).digest();
  const b = Uint8Array.from(hash.subarray(0, 16));
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
