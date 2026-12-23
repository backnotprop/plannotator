import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { endsWithTest } from "./ends-with-test";

export interface FakeOpenCodeLaunchState {
  version?: string;
  /** A shared server whose plugin never says which sessions it watches (an older or stuck one): the Inbox waits LET_GO_MS. */
  noSeen?: boolean;
  /** How often a shared server's plugin rereads the watch list (default 100 ms). */
  listEveryMs?: number;
  plugin?: { version: string; status?: "active" | "failed"; error?: string } | null;
  models?: { providerID: string; id: string; variants: string[] }[];
  /** The model OpenCode starts on (`GET /api/model/default`); absent, the first model. */
  defaultModel?: { providerID: string; id: string };
  /** `exit`: the server ends with an error when the model list is asked, as a broken config does. */
  listFails?: "exit";
  /** How long after it starts a server lists its plugins, models, agents and default (before: none), as a real one. */
  loadMs?: number;
  /** OpenCode's own agents (`GET /api/agent`); absent, that read fails, as an OpenCode that can't list them. */
  agents?: { id: string; mode: "primary" | "subagent" | "all"; hidden: boolean }[];
  failTurn?: string | null;
  /** With `failTurn`: the turn fails before the plugin says `delivered` (that comes 400 ms after the turn ended). */
  deliveredLate?: boolean;
  turnMs?: number;
  /** An `OPENCALL` turn's tool call ends once this is set. */
  speak?: boolean;
  /** A `BGSHELL` turn's background shell exits once its session is listed here. */
  shellsDone?: string[];
  /** Every event stream ends, the server and its sessions go on (asked while a `BGSHELL` shell runs). */
  dropStreams?: boolean;
  /** How long making a session takes (`POST /api/session`). */
  sessionMs?: number;
  /**
   * `POST /api/session` refused with this status and body (raw text when a string, else JSON); `{HOME}` and
   * `{PASSWORD}` in it become the server's HOME and its own password, as an error that quotes them would.
   */
  sessionRefusal?: { status: number; body: unknown };
  /** `GET /api/info` never answers (a hung server): every server's, or the one with this pid. */
  infoHangs?: boolean | number;
  /** How long listing a session's pending permissions takes. */
  pendingListMs?: number;
}

export type FakeOpenCodeLaunchCall =
  | { event: "start"; pid: number; argv: string[]; cwd: string; env: Record<string, string> }
  | { event: "http"; pid: number; method: string; path: string; body: any; query?: Record<string, string> }
  | { event: "turn"; pid: number; session: string; text: string }
  | { event: "stop"; pid: number; why: string }
  | { event: "cli"; pid: number; argv: string[]; password?: string | null }
  | { event: "listed" | "unlisted"; pid: number; session: string };

export interface FakeOpenCodeLaunch {
  bin: string;
  set(state: FakeOpenCodeLaunchState): void;
  calls(): FakeOpenCodeLaunchCall[];
  starts(): Extract<FakeOpenCodeLaunchCall, { event: "start" }>[];
  http(method?: string, path?: RegExp): Extract<FakeOpenCodeLaunchCall, { event: "http" }>[];
  turns(): Extract<FakeOpenCodeLaunchCall, { event: "turn" }>[];
  alive(pid: number): boolean;
}

const SCRIPT = String.raw`
const fs = require("fs");
const path = require("path");
const http = require("http");
const dir = __dirname;
const log = (line) => fs.appendFileSync(path.join(dir, "calls.jsonl"), JSON.stringify({ pid: process.pid, ...line }) + "\n");
const state = () => JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
const args = process.argv.slice(2);
const s0 = state();
if (args[0] === "--version") { process.stdout.write("opencode v" + (s0.version || "2.2.7") + "\n"); process.exit(0); }
const models = () => (state().models || [
  { providerID: "opencode", id: "flint-40b-free", variants: ["low", "medium", "high", "xhigh", "max"] },
  { providerID: "opencode", id: "big-pickle", variants: [] },
]).map((m) => ({ id: m.id, modelID: m.id, providerID: m.providerID, name: m.id, enabled: true, variants: m.variants.map((v) => ({ id: v, settings: { reasoningEffort: v } })) }));
// A one-shot read (--standalone api GET), as the real OpenCode 2 answers it: its private server answers before its
// providers have loaded, so no model, no agent and no default, every time.
if (args.includes("--standalone") && args.includes("api")) {
  log({ event: "cli", argv: args });
  process.stdout.write(JSON.stringify({ location: { directory: process.cwd() }, data: args.includes("/api/model/default") ? null : [] }));
  process.exit(0);
}
// OpenCode's own screen on a running server (--server): open until it is closed, as a person's Terminal.
if (args.includes("--server")) {
  log({ event: "cli", argv: args, password: process.env.OPENCODE_PASSWORD || null });
  const tick = new Int32Array(new SharedArrayBuffer(4));
  for (;;) { Atomics.wait(tick, 0, 0, 200); if (!fs.existsSync(dir)) process.exit(0); try { process.kill(OWNER, 0); } catch { process.exit(0); } }
}
else if (args[0] !== "serve") { log({ event: "cli", argv: args }); process.exit(0); }

const port = Number(args[args.indexOf("--port") + 1]);
const env = {};
for (const name of ["HOME", "PLANNOTATOR_DATA_DIR", "PLANNOTATOR_INBOX_TOOL", "PLANNOTATOR_INBOX_LAUNCHED", "PLANNOTATOR_INBOX_LAUNCHED_SESSION", "PLANNOTATOR_INBOX_LAUNCHED_WATCH", "LOGIN_ONLY", "OPENCODE", "ANTHROPIC_API_KEY"]) if (process.env[name] !== undefined) env[name] = process.env[name];
// A server the Inbox starts only to read OpenCode's lists (no PLANNOTATOR_* name): "list", never a session's "start".
log({ event: process.env.PLANNOTATOR_INBOX_LAUNCHED === undefined ? "list" : "start", argv: args, cwd: process.cwd(), env });
// As a real OpenCode serve: no model, no agent and no plugin listed until its plugins have loaded (loadMs after start).
const bootedAt = Date.now();
const loaded = () => Date.now() - bootedAt >= (s0.loadMs ?? 400);
const auth = "Basic " + Buffer.from("opencode:" + process.env.OPENCODE_SERVER_PASSWORD).toString("base64");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const streams = new Set();
const emit = (type, data) => { const line = "data: " + JSON.stringify({ type, data }) + "\n\n"; for (const res of streams) res.write(line); };
const sessions = new Map();
// A session's rules and metadata, kept on disk as OpenCode keeps them in its database: every later server has them.
const infoFile = (id) => path.join(dir, "session-" + id + ".json");
const savedInfo = (id) => { try { return JSON.parse(fs.readFileSync(infoFile(id), "utf8")); } catch { return {}; } };
const saveInfo = (id, info) => fs.writeFileSync(infoFile(id), JSON.stringify(info));
const permissions = new Map();
let stopped = false;
const stop = (why) => { if (stopped) return; stopped = true; log({ event: "stop", why }); process.exit(0); };
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));

const on = (v) => ["1", "true", "on"].includes(String(v || "").toLowerCase());
const launched = on(process.env.PLANNOTATOR_INBOX_LAUNCHED);
const registryOf = () => { try { return JSON.parse(fs.readFileSync(path.join(process.env.PLANNOTATOR_DATA_DIR, "inbox", "inbox.json"), "utf8")); } catch { return null; } };
const watched = new Set();
const generations = new Map();
const aborts = new Map();
async function watch(session) {
  if (!on(process.env.PLANNOTATOR_INBOX_TOOL) || !process.env.PLANNOTATOR_DATA_DIR || watched.has(session)) return;
  watched.add(session);
  // This watch's own generation: one taken off the list and listed again starts afresh, as the plugin's new wake.
  const generation = (generations.get(session) || 0) + 1;
  generations.set(session, generation);
  // Let go (taken off the list): its poll is cut off, as a disposed wake's.
  const letGo = new AbortController();
  aborts.set(session, letGo);
  let registry = registryOf();
  const post = (p, body) => fetch("http://127.0.0.1:" + registry.port + p, { method: "POST", headers: { authorization: "Bearer " + registry.token, "content-type": "application/json" }, body: JSON.stringify({ session, host: "opencode", ...body }), signal: letGo.signal });
  const taken = new Set();
  let queue = Promise.resolve();
  const startedAt = Date.now();
  while (!stopped && watched.has(session) && generations.get(session) === generation) {
    registry = registryOf() || registry;
    if (!registry) { await sleep(200); continue; }
    const busy = !!sessions.get(session)?.busy;
    // Where the session works (its own folder on a shared server), as the plugin says it.
    const response = await post("/api/inbox/bridge/poll", { waitMs: 1000, project_path: sessions.get(session)?.dir || process.cwd(), started_at: startedAt, busy, idle_since: busy ? null : new Date().toISOString() }).catch(() => null);
    if (!response) { await sleep(200); continue; }
    let commands = [];
    try { const parsed = await response.json(); commands = Array.isArray(parsed.commands) ? parsed.commands : []; } catch {}
    for (const command of commands) {
      if (generations.get(session) !== generation) break;
      if (!command || typeof command.id !== "string" || taken.has(command.id)) continue;
      taken.add(command.id);
      // deliveredLate with failTurn: the turn fails before the plugin says delivered (400 ms after it ended).
      const late = !!(state().failTurn && state().deliveredLate);
      const delivered = () => post("/api/inbox/bridge/event", { type: "delivered", id: command.id }).catch(() => {});
      if (!late) await delivered();
      queue = queue.then(() => turn(session, command.body, { id: command.id, registry })).then(() => (late ? sleep(400).then(delivered) : undefined));
    }
  }
}

async function turn(session, text, command) {
  const s = sessions.get(session) || { busy: false };
  sessions.set(session, s);
  log({ event: "turn", session, text });
  s.busy = true;
  emit("session.execution.started", { sessionID: session });
  // "APPROVE": a shell command's ask; "APPROVE:<tool>": the ask before a call of that tool (its action is the tool's id).
  const tool = /APPROVE:([\w-]+)/.exec(text);
  if (text.includes("APPROVE")) {
    const id = "per_" + Math.random().toString(36).slice(2, 12);
    const asked = tool ? { id, sessionID: session, action: tool[1], resources: ["*"], save: ["*"] } : { id, sessionID: session, action: "shell", resources: ["touch approved.txt"], save: ["touch *"] };
    const decided = new Promise((resolve) => permissions.set(id, Object.assign(resolve, { asked })));
    emit("permission.asked", asked);
    const decision = await decided;
    if (decision === "reject") { s.busy = false; emit("session.execution.interrupted", { sessionID: session }); return; }
  }
  // "ASK": OpenCode's own question tool shows a form, in the shape OpenCode 2.3 sends (nested under "form").
  // "WEBSEARCH": web search's own form, to pick a provider (any form that is not a question).
  if (text.includes("WEBSEARCH")) emit("form.created", { form: { id: "frm_" + Math.random().toString(36).slice(2, 10), sessionID: session, title: "Choose a web search provider", metadata: { kind: "websearch.provider" }, fields: [{ key: "provider", title: "Provider", type: "string", options: [{ value: "exa", label: "Exa" }] }] } });
  if (text.includes("ASK")) emit("form.created", { form: { id: "frm_" + Math.random().toString(36).slice(2, 10), sessionID: session, title: "Questions", metadata: { kind: "question" }, fields: [{ key: "q0", title: "Colour", description: "Which colour?", type: "string", options: [{ value: "Red", label: "Red" }] }] } });
  // "CLOSESTREAM": a word, then every event stream ends while the server and its turn keep running.
  if (text.includes("CLOSESTREAM")) {
    emit("session.text.delta", { sessionID: session, delta: "Reading" });
    await sleep(100);
    for (const res of streams) res.end();
  }
  // "BGSHELL": a background shell that outlives the turn (its exit names only the shell, as OpenCode 2.3's).
  if (text.includes("BGSHELL")) {
    const id = "sh_" + session;
    emit("shell.created", { info: { id, status: "running", command: "bun run build", metadata: { sessionID: session }, time: { started: Date.now() } } });
    void (async () => {
      for (;;) {
        const now = state();
        if (now.dropStreams) { for (const res of streams) res.end(); return; }
        if ((now.shellsDone || []).includes(session)) { emit("shell.exited", { id, exit: 0, status: "exited" }); return; }
        await sleep(50);
      }
    })();
  }
  // "OPENCALL": a tool call that waits (a Plannotator review on the person) until the test sets "speak".
  if (text.includes("OPENCALL")) {
    emit("session.tool.called", { id: "call_review", sessionID: session, input: { command: "plannotator review" } });
    while (!state().speak) await sleep(50);
    emit("session.tool.success", { id: "call_review", sessionID: session, content: [] });
  }
  await sleep(state().turnMs ?? 200);
  const failTurn = state().failTurn;
  if (failTurn) { s.busy = false; emit("session.execution.failed", { sessionID: session, error: { message: failTurn } }); return; }
  if (command && command.registry) {
    await fetch("http://127.0.0.1:" + command.registry.port + "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", arguments: { body: "Done: " + text.split("\n")[0].slice(0, 60), reply_to: command.id, project_path: process.cwd(), agent_session: session, agent_host: "opencode", agent_name: "OpenCode" } } }),
    }).catch(() => {});
  }
  s.busy = false;
  emit("session.execution.succeeded", { sessionID: session });
}

const readBody = (req) => new Promise((resolve) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { try { resolve(b ? JSON.parse(b) : null); } catch { resolve(null); } }); });
const server = http.createServer(async (req, res) => {
  const send = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(body === undefined ? "" : JSON.stringify(body)); };
  if (req.headers.authorization !== auth) return send(401, { _tag: "UnauthorizedError" });
  const url = new URL(req.url, "http://x");
  const body = req.method === "GET" ? null : await readBody(req);
  if (url.pathname !== "/api/event" && url.pathname !== "/api/info") log({ event: "http", method: req.method, path: url.pathname, body, ...(url.search ? { query: Object.fromEntries(url.searchParams) } : {}) });
  const now = state();
  if (url.pathname === "/api/info" && (now.infoHangs === true || now.infoHangs === process.pid)) return;
  if (url.pathname === "/api/info") return send(200, { version: now.version || "2.2.7", pid: process.pid });
  if (url.pathname === "/api/event") { res.writeHead(200, { "content-type": "text/event-stream" }); res.write("data: " + JSON.stringify({ type: "server.connected", data: {} }) + "\n\n"); streams.add(res); req.on("close", () => streams.delete(res)); return; }
  if (url.pathname === "/api/plugin") {
    const plugin = now.plugin === undefined ? { version: "0.0.0-dev" } : now.plugin;
    if (!loaded()) return send(200, { data: [] });
    return send(200, { data: [{ id: "opencode.agent", state: { status: "active" } }, ...(plugin ? [{ id: "plannotator", source: { type: "package", version: plugin.version }, state: { status: plugin.status || "active", error: plugin.error } }] : [])] });
  }
  if (url.pathname === "/api/model" && req.method === "GET") {
    if (now.listFails === "exit") { process.stderr.write("Error: the config could not be read\n"); process.exit(1); }
    return send(200, { location: { directory: process.cwd() }, data: loaded() ? models() : [] });
  }
  if (url.pathname === "/api/agent" && req.method === "GET") {
    if (!now.agents) return send(500, { _tag: "AgentListError" });
    return send(200, { location: { directory: process.cwd() }, data: loaded() ? now.agents : [] });
  }
  if (url.pathname === "/api/model/default") {
    if (!loaded()) return send(200, { data: null });
    if (now.defaultModel) return send(200, { data: now.defaultModel });
    // A list read's server with no default set says it has none; a session's starts on the first model.
    if (process.env.PLANNOTATOR_INBOX_LAUNCHED === undefined) return send(500, { _tag: "NoDefaultModel" });
    const m = models()[0]; return send(200, { data: m });
  }
  if (url.pathname === "/api/session" && req.method === "POST") {
    if (now.sessionMs) await new Promise((r) => setTimeout(r, now.sessionMs));
    if (now.sessionRefusal) {
      const raw = typeof now.sessionRefusal.body === "string" ? now.sessionRefusal.body : JSON.stringify(now.sessionRefusal.body);
      res.writeHead(now.sessionRefusal.status, { "content-type": typeof now.sessionRefusal.body === "string" ? "text/plain" : "application/json" });
      return res.end(raw.split("{HOME}").join(process.env.HOME || "").split("{PASSWORD}").join(process.env.OPENCODE_SERVER_PASSWORD || ""));
    }
    const id = "ses_" + Math.random().toString(36).slice(2, 14);
    sessions.set(id, { busy: false, model: body && body.model, dir: body && body.location && body.location.directory });
    saveInfo(id, { permissions: body && body.permissions, metadata: body && body.metadata });
    emit("session.created", { sessionID: id, location: body && body.location });
    if (launched) void watch(id);
    return send(200, { data: { id, model: body && body.model, title: body && body.title, location: body && body.location } });
  }
  let m;
  if ((m = /^\/api\/session\/([^/]+)$/.exec(url.pathname)) && req.method === "GET") return send(200, { data: { id: m[1], ...savedInfo(m[1]) } });
  if (m && req.method === "PATCH") { saveInfo(m[1], { ...savedInfo(m[1]), ...body }); return send(204); }
  if ((m = /^\/api\/session\/([^/]+)\/prompt$/.exec(url.pathname))) { void turn(m[1], String((body && body.text) || "")); return send(200, { data: {} }); }
  if ((m = /^\/api\/session\/([^/]+)\/interrupt$/.exec(url.pathname))) { const s = sessions.get(m[1]); if (s) { s.busy = false; emit("session.execution.interrupted", { sessionID: m[1] }); } return send(204); }
  if ((m = /^\/api\/session\/([^/]+)\/permission\/([^/]+)\/reply$/.exec(url.pathname))) {
    const resolve = permissions.get(m[2]);
    if (!resolve) return send(404, {});
    permissions.delete(m[2]);
    emit("permission.replied", { sessionID: m[1], requestID: m[2], reply: body.decision });
    resolve(body.decision);
    return send(204);
  }
  if ((m = /^\/api\/session\/([^/]+)\/form\/([^/]+)$/.exec(url.pathname)) && req.method === "DELETE") return send(204);
  // What waits on the person, as OpenCode lists it: the same objects as the events.
  if ((m = /^\/api\/session\/([^/]+)\/permission$/.exec(url.pathname)) && req.method === "GET") return setTimeout(() => send(200, { data: [...permissions.values()].map((p) => p.asked).filter((a) => a.sessionID === m[1]) }), now.pendingListMs || 0);
  if ((m = /^\/api\/session\/([^/]+)\/form$/.exec(url.pathname)) && req.method === "GET") return send(200, { data: [] });
  return send(404, {});
});
server.listen(port, "127.0.0.1");
// The shared server outlives the Inbox that started it, so it ends with the test instead: once the test's folder is gone, or its process (endsWithTest).
setInterval(() => { if (!fs.existsSync(dir)) process.exit(0); }, 200).unref();
const resumed = process.env.PLANNOTATOR_INBOX_LAUNCHED_SESSION;
if (resumed) { sessions.set(resumed, { busy: false }); void watch(resumed); }
// The Inbox's shared server: watch every session its list names, let go of one taken off it (as the plugin does).
const watchFile = process.env.PLANNOTATOR_INBOX_LAUNCHED_WATCH;
if (watchFile) {
  const listed = new Set();
  const follow = () => {
    let ids = [];
    try { ids = JSON.parse(fs.readFileSync(watchFile, "utf8")).sessions || []; } catch {}
    for (const id of ids) if (!listed.has(id)) { listed.add(id); if (!sessions.has(id)) sessions.set(id, { busy: false }); log({ event: "listed", session: id }); void watch(id); }
    for (const id of [...listed]) if (!ids.includes(id)) { listed.delete(id); watched.delete(id); aborts.get(id)?.abort(); log({ event: "unlisted", session: id }); }
    if (!state().noSeen) fs.writeFileSync(watchFile + ".seen", JSON.stringify({ sessions: [...listed] }));
  };
  const tick = () => { follow(); setTimeout(tick, state().listEveryMs || 100); };
  tick();
}
`;

export function installFakeOpenCodeLaunch(root: string, state: FakeOpenCodeLaunchState = {}): FakeOpenCodeLaunch {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const file = (name: string) => join(bin, name);
  const set = (next: FakeOpenCodeLaunchState) => writeFileSync(file("state.json"), JSON.stringify(next));
  set(state);
  writeFileSync(file("fake-opencode-launch.cjs"), `const OWNER = ${process.pid};\n${endsWithTest()}${SCRIPT}`);
  writeFileSync(file("opencode2"), `#!/bin/sh\nexec "${process.execPath}" "${file("fake-opencode-launch.cjs")}" "$@"\n`);
  chmodSync(file("opencode2"), 0o755);
  const calls = (): FakeOpenCodeLaunchCall[] =>
    existsSync(file("calls.jsonl"))
      ? readFileSync(file("calls.jsonl"), "utf8")
          .split("\n")
          // A line is whole only once its newline is written: the last piece is "" or a line still being appended.
          .slice(0, -1)
          .filter(Boolean)
          .map((line) => JSON.parse(line) as FakeOpenCodeLaunchCall)
      : [];
  return {
    bin,
    set,
    calls,
    starts: () => calls().filter((call): call is Extract<FakeOpenCodeLaunchCall, { event: "start" }> => call.event === "start"),
    http: (method, path) => calls().filter((call): call is Extract<FakeOpenCodeLaunchCall, { event: "http" }> => call.event === "http" && (!method || call.method === method) && (!path || path.test(call.path))),
    turns: () => calls().filter((call): call is Extract<FakeOpenCodeLaunchCall, { event: "turn" }> => call.event === "turn"),
    alive: (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    },
  };
}
