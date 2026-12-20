/**
 * Conductor's cloud API for tests (https://api.conductor.build/v0/openapi.json, read 2026-12-15), on this computer:
 * its REST calls through `fetch` (never the network). Made-up key, made-up workspaces, an agent that is a script.
 *
 * What the contract says, it does: bearer auth (401 otherwise); `POST /v0/workspaces` makes a workspace and its first
 * session and is not idempotent; `POST /v0/sessions/{id}/messages` takes a `messageId` and answers the same message
 * again for the same id and text (a different text under that id is refused); a session reports `idle` until a queued
 * message starts its turn, then `working`, then `idle` or `error` (`lastError`, `lastErrorAt`); `cancel` ends the
 * turn and drops queued messages; `GET …/messages?after=` returns only newer messages; lists page with
 * `limit`/`offset` and say `hasMore`; `GET /v0/workspaces` filters by `since` (lastActivityAt), `name`, `state` and
 * `includeArchived`; `archive`, `unarchive` and `sleep` move the workspace's state. Errors carry `userMessage`.
 *
 * What the contract leaves open, this picks, and each is a switch where a test needs both ways:
 *  - a transcript message's `content` (no schema): `userMessage` is `{ text }`; the agent's are the Claude Agent SDK's
 *    `{ message: { role, content: [blocks] } }` under type `assistant` (text, tool_use) and `user` (tool_result);
 *  - a message sent with a `messageId` is that id in the transcript (`ownIds`; off: a new id);
 *  - `lastActivityAt` moves with each transcript message and each state change, not when a turn ends;
 *  - a message to a sleeping workspace wakes it (`wakeOnMessage`; off: it stays queued until the workspace wakes).
 */

export const FAKE_CONDUCTOR_KEY = "cdk_fake_0123456789abcdef";

export interface FakeTurn {
  /** Tool calls before the reply, each `[name, input]`. */
  tools?: [string, unknown][];
  /** Words the agent says before its tools (not its reply). */
  first?: string;
  reply?: string;
  /** How long the turn takes (ms). */
  ms?: number;
  /** The turn ends in this error instead. */
  fail?: string;
  /** Runs until cancelled. */
  slow?: boolean;
}

interface Msg {
  id: string;
  sessionId: string;
  sessionIndex: number;
  type: string;
  content: unknown;
  receivedAt: string;
}

interface Session {
  id: string;
  workspaceId: string;
  name: string;
  status: "idle" | "working" | "error";
  updatedAt: string;
  lastError?: string;
  lastErrorAt?: string;
  messages: Msg[];
  queue: { id: string; text: string }[];
  /** messageId → its text and answer. */
  sent: Map<string, { text: string; state: "queued" | "sent" }>;
  timer: ReturnType<typeof setTimeout> | null;
  turnId: number;
}

interface Workspace {
  id: string;
  projectId?: string;
  name: string;
  state: "initializing" | "ready" | "sleeping" | "archived" | "deleted" | "updating";
  repoUrl: string;
  createdAt: string;
  deepLink: string;
  creatorId: string;
  lastActivityAt: string;
  sessions: string[];
  agent?: string;
  model?: string;
}

export function fakeConductor(options: { ownIds?: boolean; wakeOnMessage?: boolean; turn?: (text: string) => FakeTurn; readyMs?: number } = {}) {
  const ownIds = options.ownIds ?? true;
  const wakeOnMessage = options.wakeOnMessage ?? true;
  const workspaces = new Map<string, Workspace>();
  const sessions = new Map<string, Session>();
  const projects = [{ id: "prj_1", name: "project", gitRemote: "git@github.com:person/project.git" }];
  const favorites = [
    { agent: "claude", model: "opus-5-5-1m", effort: "high" },
    { agent: "codex", model: "gpt-6.2-sol" },
  ];
  const calls: { method: string; path: string; body: any; bytes: number }[] = [];
  /** The next answers matching each pattern are lost on the way back, after the work was done. */
  const lose: { method: string; path: RegExp; count: number }[] = [];
  /** The next requests matching each pattern answer this status and do nothing. */
  const fail: { method: string; path: RegExp; status: number; count: number }[] = [];
  /** Each attachment, by id. */
  const files = new Map<string, { sessionId: string; name: string; size: number; bytes: Uint8Array | null; sent: boolean }>();
  let n = 0;
  const id = (p: string) => `${p}_${(++n).toString(36).padStart(6, "0")}`;
  const iso = () => new Date().toISOString();
  /** What the person wrote, without what the Inbox adds to a first message. */
  const own = (text: string) => text.split("\n\n---\n\n")[0]!;
  let turnOf = options.turn ?? ((text: string): FakeTurn => ({ reply: `Done: ${text}`, ms: 30 }));

  const touch = (w: Workspace) => {
    // Strictly later than the last value, so a check that just ran sees a move.
    const now = Date.now();
    const last = Date.parse(w.lastActivityAt);
    w.lastActivityAt = new Date(Math.max(now, last + 1)).toISOString();
  };
  const add = (s: Session, type: string, content: unknown, msgId?: string) => {
    const m: Msg = { id: msgId ?? id("msg"), sessionId: s.id, sessionIndex: s.messages.length, type, content, receivedAt: iso() };
    s.messages.push(m);
    touch(workspaces.get(s.workspaceId)!);
    return m;
  };
  const say = (s: Session, blocks: unknown[]) => add(s, "assistant", { message: { role: "assistant", content: blocks } });

  /** The next queued message starts its turn, when the workspace is up and no turn runs. */
  const next = (s: Session) => {
    const w = workspaces.get(s.workspaceId)!;
    if (s.status === "working" || s.timer || w.state !== "ready" || s.queue.length === 0) return;
    const msg = s.queue.shift()!;
    const sent = s.sent.get(msg.id);
    if (sent) sent.state = "sent";
    // Started a moment later: until then the session says idle, as Conductor's docs warn.
    const turnId = ++s.turnId;
    s.timer = setTimeout(() => {
      s.timer = null;
      if (s.turnId !== turnId) return;
      add(s, "userMessage", { text: msg.text }, ownIds && msg.id.length === 36 ? msg.id : undefined);
      s.status = "working";
      s.updatedAt = iso();
      const turn = turnOf(own(msg.text));
      if (turn.first) say(s, [{ type: "text", text: turn.first }]);
      for (const [name, input] of turn.tools ?? []) {
        const tool = id("toolu");
        say(s, [{ type: "tool_use", id: tool, name, input }]);
        add(s, "user", { message: { role: "user", content: [{ type: "tool_result", tool_use_id: tool, content: "ok" }] } });
      }
      if (turn.slow) return;
      s.timer = setTimeout(() => {
        s.timer = null;
        if (s.turnId !== turnId) return;
        if (turn.fail) {
          s.status = "error";
          s.lastError = turn.fail;
          s.lastErrorAt = iso();
        } else {
          if (turn.reply) say(s, [{ type: "text", text: turn.reply }]);
          s.status = "idle";
        }
        s.updatedAt = iso();
        next(s);
      }, turn.ms ?? 30);
    }, 15);
  };

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const refuse = (status: number, userMessage: string, code = "error") => json({ code, userMessage }, status);
  const page = <T>(all: T[], url: URL) => {
    const limit = Math.min(Number(url.searchParams.get("limit") ?? 50), 200);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    return json({ data: all.slice(offset, offset + limit), offset, hasMore: offset + limit < all.length });
  };
  const wsView = (w: Workspace) => ({ id: w.id, projectId: w.projectId, name: w.name, state: w.state, repoUrl: w.repoUrl, createdAt: w.createdAt, deepLink: w.deepLink, creatorId: w.creatorId, creatorName: "Person", lastActivityAt: w.lastActivityAt });

  const makeWorkspace = (body: any): Workspace => {
    const w: Workspace = {
      id: id("ws"),
      projectId: body.projectId,
      name: body.name ?? "lisbon",
      state: "initializing",
      repoUrl: body.repositoryUrl ?? "https://github.com/person/project",
      createdAt: iso(),
      deepLink: "",
      creatorId: "usr_person",
      lastActivityAt: iso(),
      sessions: [],
      agent: body.agent,
      model: body.model,
    };
    w.deepLink = `conductor://workspace/${w.id}`;
    const s: Session = { id: crypto.randomUUID(), workspaceId: w.id, name: body.sessionName ?? "Chat", status: "idle", updatedAt: iso(), messages: [], queue: [], sent: new Map(), timer: null, turnId: 0 };
    w.sessions.push(s.id);
    workspaces.set(w.id, w);
    sessions.set(s.id, s);
    setTimeout(() => {
      if (w.state !== "initializing") return;
      w.state = "ready";
      touch(w);
      next(s);
    }, options.readyMs ?? 10);
    return w;
  };

  const handle = async (method: string, url: URL, body: any, auth: string | null): Promise<Response> => {
    if (auth !== `Bearer ${FAKE_CONDUCTOR_KEY}`) return refuse(401, "Missing or invalid bearer token.", "unauthorized");
    const path = url.pathname;
    let m: RegExpExecArray | null;
    if (method === "GET" && path === "/me") return json({ userId: "usr_person", name: "Person", authMethod: "api-key", requiresToolApprovals: false });
    if (method === "GET" && path === "/v0/projects") return page(projects, url);
    if (method === "GET" && path === "/v0/favorite-models") return json({ favoriteModels: favorites });
    if (method === "POST" && path === "/v0/workspaces") {
      if (!body.projectId && !body.repositoryUrl) return refuse(400, "Pass either projectId or repositoryUrl.");
      if (body.message !== undefined) return refuse(400, "The fake keeps first messages to the messages endpoint.");
      const w = makeWorkspace(body);
      return json({ workspaceId: w.id, sessionId: w.sessions[0], deepLink: w.deepLink }, 201);
    }
    if (method === "GET" && path === "/v0/workspaces") {
      const since = url.searchParams.get("since");
      const name = url.searchParams.get("name");
      const states = url.searchParams.getAll("state").flatMap((s) => s.split(","));
      const archived = url.searchParams.get("includeArchived") === "true" || states.includes("archived");
      const all = [...workspaces.values()].filter((w) => (!since || Date.parse(w.lastActivityAt) >= Date.parse(since)) && (!name || w.name.includes(name)) && (states.length === 0 || states.includes(w.state)) && (archived || w.state !== "archived"));
      return page(all.map(wsView), url);
    }
    if ((m = /^\/v0\/workspaces\/([^/]+)(\/.*)?$/.exec(path))) {
      const w = workspaces.get(decodeURIComponent(m[1]!));
      if (!w) return refuse(404, "Workspace not found.", "not_found");
      const rest = m[2] ?? "";
      if (method === "GET" && rest === "") return json(wsView(w));
      if (method === "GET" && rest === "/status") return json({ workspaceId: w.id, status: w.state, updatedAt: w.lastActivityAt });
      if (method === "GET" && rest === "/sessions") return page(w.sessions.map((sid) => ({ id: sid, deepLink: `${w.deepLink}/${sid}`, name: sessions.get(sid)!.name, model: w.model })), url);
      if (method === "POST" && rest === "/archive") {
        w.state = "archived";
        for (const sid of w.sessions) stopTurn(sessions.get(sid)!);
        touch(w);
        return json({ workspaceId: w.id, status: "archived" });
      }
      if (method === "POST" && rest === "/unarchive") {
        w.state = "ready";
        touch(w);
        return json({ workspaceId: w.id, status: "ready" });
      }
      if (method === "POST" && rest === "/sleep") {
        sleep(w.id);
        return json({ workspaceId: w.id, status: w.state });
      }
    }
    if ((m = /^\/v0\/sessions\/([^/]+)(\/.*)?$/.exec(path))) {
      const s = sessions.get(decodeURIComponent(m[1]!));
      if (!s) return refuse(404, "Session not found.", "not_found");
      const w = workspaces.get(s.workspaceId)!;
      const rest = m[2] ?? "";
      if (method === "GET" && rest === "/status") return json({ workspaceId: s.workspaceId, sessionId: s.id, status: s.status, updatedAt: s.updatedAt, ...(s.lastError ? { lastError: s.lastError, lastErrorAt: s.lastErrorAt } : {}) });
      if (method === "GET" && rest === "/messages") {
        const after = url.searchParams.get("after");
        if (after && url.searchParams.has("offset")) return refuse(400, "after and offset cannot be combined.");
        if (after) {
          const at = s.messages.findIndex((x) => x.id === after);
          if (at < 0) return refuse(400, "Unknown message id in after.");
          const newer = s.messages.slice(at + 1);
          const limit = Math.min(Number(url.searchParams.get("limit") ?? 50), 200);
          return json({ data: newer.slice(0, limit), offset: 0, hasMore: newer.length > limit });
        }
        return page(s.messages, url);
      }
      if (method === "POST" && rest === "/messages") {
        if (typeof body.message !== "string" || !body.message) return refuse(400, "message: required.");
        const msgId = typeof body.messageId === "string" ? body.messageId : crypto.randomUUID();
        const had = s.sent.get(msgId);
        if (had) return had.text === body.message ? json({ messageId: msgId, state: had.state, deepLink: w.deepLink }, 201) : refuse(409, "A retry must send the same text.");
        if (w.state === "archived" || w.state === "deleted") return refuse(409, "The workspace is archived.");
        for (const a of body.attachments ?? []) if (!files.get(a.id)?.bytes) return refuse(400, "An attachment was not uploaded.");
        if ((body.attachments ?? []).length > 10) return refuse(400, "At most 10 attachments.");
        for (const a of body.attachments ?? []) files.get(a.id)!.sent = true;
        const state: "queued" | "sent" = s.status === "working" || w.state !== "ready" ? "queued" : "sent";
        s.sent.set(msgId, { text: body.message, state });
        s.queue.push({ id: msgId, text: body.message });
        if (w.state === "sleeping" && wakeOnMessage) wake(w.id);
        else next(s);
        return json({ messageId: msgId, state, deepLink: w.deepLink }, 201);
      }
      if (method === "POST" && rest === "/attachments") {
        const fileId = typeof body.attachmentId === "string" ? body.attachmentId : crypto.randomUUID();
        if (!files.has(fileId)) files.set(fileId, { sessionId: s.id, name: body.filename, size: body.byteSize, bytes: null, sent: false });
        return json({ attachment: { id: fileId, path: `.context/attachments/${fileId.slice(0, 8)}/${body.filename}` }, upload: { url: `https://uploads.conductor.test/${fileId}`, headers: { "content-type": body.contentType }, expiresAt: iso() } }, 201);
      }
      if (method === "POST" && rest === "/cancel") {
        const dropped = s.queue.length;
        stopTurn(s);
        return json({ workspaceId: s.workspaceId, sessionId: s.id, status: s.status, canceledQueuedMessages: dropped });
      }
    }
    return refuse(404, `No route ${method} ${path}.`, "not_found");
  };

  const stopTurn = (s: Session) => {
    s.turnId++;
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    s.queue.length = 0;
    if (s.status === "working") {
      s.status = "idle";
      s.updatedAt = iso();
    }
  };
  const sleep = (workspaceId: string) => {
    const w = workspaces.get(workspaceId)!;
    if (w.state === "archived") return;
    w.state = "sleeping";
    for (const sid of w.sessions) stopTurn(sessions.get(sid)!);
    touch(w);
  };
  const wake = (workspaceId: string) => {
    const w = workspaces.get(workspaceId)!;
    w.state = "ready";
    touch(w);
    for (const sid of w.sessions) next(sessions.get(sid)!);
  };

  const fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const u = new URL(url);
    const method = (init.method ?? "GET").toUpperCase();
    if (u.host === "uploads.conductor.test") {
      // A signed URL: whoever sends the key there gives it away.
      if (new Headers(init.headers).has("authorization")) throw new Error("the key went to an upload URL");
      const file = files.get(u.pathname.slice(1))!;
      file.bytes = new Uint8Array(await new Response(init.body).arrayBuffer());
      return file.bytes.byteLength === file.size ? new Response(null) : new Response(null, { status: 400 });
    }
    const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
    const headers = new Headers(init.headers);
    const failing = fail.find((f) => f.method === method && f.path.test(u.pathname) && f.count > 0);
    if (failing) {
      failing.count--;
      calls.push({ method, path: u.pathname + u.search, body, bytes: 0 });
      return refuse(failing.status, "Something went wrong.");
    }
    const res = await handle(method, u, body, headers.get("authorization"));
    const text = await res.text();
    calls.push({ method, path: u.pathname + u.search, body, bytes: text.length });
    const lost = lose.find((l) => l.method === method && l.path.test(u.pathname) && l.count > 0);
    if (lost) {
      lost.count--;
      throw new TypeError("fetch failed: the answer was lost");
    }
    return new Response(text, { status: res.status, headers: res.headers });
  };

  return {
    origin: "https://api.conductor.test",
    fetch,
    workspaces,
    sessions,
    files,
    calls,
    projects,
    /** The person types in Conductor's own app: a message of theirs in the session, as the app sends it. */
    type(sessionId: string, text: string) {
      const s = sessions.get(sessionId)!;
      const msgId = crypto.randomUUID();
      s.sent.set(msgId, { text, state: "queued" });
      s.queue.push({ id: msgId, text });
      // The app's own message ids are its own: never one the Inbox sent.
      next(s);
    },
    setTurn(script: (text: string) => FakeTurn) {
      turnOf = script;
    },
    lose(method: string, path: RegExp, count = 1) {
      lose.push({ method, path, count });
    },
    fail(method: string, path: RegExp, status: number, count = 1) {
      fail.push({ method, path, status, count });
    },
    sleep,
    wake,
    /** The person's messages in a session, in order (what the agent was sent). */
    userTexts(sessionId: string) {
      return sessions.get(sessionId)!.messages.filter((x) => x.type === "userMessage").map((x) => own((x.content as { text: string }).text));
    },
    /** The first message of a session as the agent got it. */
    firstMessage: (sessionId: string) => (sessions.get(sessionId)!.messages.find((x) => x.type === "userMessage")!.content as { text: string }).text,
  };
}
