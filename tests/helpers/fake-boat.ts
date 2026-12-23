/**
 * boat for tests, on this computer: its REST calls through `fetch` (never the network) and its command streams over a
 * real HTTP/2 server. A machine is a folder that is its home; its commands really run there with bash, or in `answer`
 * when a test needs a thousand. Made-up key, made-up machines.
 *
 * `codex`: a thousand agents at once. A detached `codex app-server` is a Codex app-server in memory (the subset of
 * tests/helpers/fake-codex-launch.ts a launch uses, with no process), and the commands inbox-boat-process.ts sends it
 * (a write to its input, its end, calling it off, clearing the machine) are done in memory too, with what they promise:
 * a write's name is taken once. A turn runs until `codex.finish()`, or `turnMs` when given.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http2 from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoatFetch } from "../../packages/server/inbox-boat-machine";

export const FAKE_BOAT_KEY = "boat_stand_in";

interface Proc {
  out: { type: "stdout" | "stderr"; at: number; data: Buffer }[];
  bytes: { stdout: number; stderr: number };
  exit: { exitCode: number | null; signal: string | null; status: "exited" | "lost" } | null;
  heard: Set<() => void>;
  kill: () => void;
  /** An in-memory Codex's input, and its end. */
  input?: (text: string) => void;
  close?: () => void;
  pid?: number;
}

export interface FakeMachine {
  home: string;
  state: string;
  ttlSeconds: number | null;
  labels: Record<string, string>;
  procs: Map<number, Proc>;
  /** Its home is filled (boat's `hydrated`), and when it last was. */
  hydrated: boolean;
  hydratedAt: string;
  /** The in-memory Codex's processes by their folder's name, and the write names taken (`codex`). */
  named?: Map<string, number>;
  taken?: Set<string>;
}

const FILE_URL = "https://files.boat.invalid";

/** One turn an in-memory Codex took: its machine, its words (a steer's included), when it began. */
export interface FakeCodexTurn {
  machine: string;
  text: string;
  at: number;
  steered: boolean;
}

/** The input file of what runs in a machine's home is gone, as boat has lost files. */
export function loseInput(home: string): void {
  const proc = join(home, ".plannotator/proc");
  for (const name of readdirSync(proc)) rmSync(join(proc, name, "in"), { force: true });
}

export async function fakeBoat(options: { answer?: (command: string) => string; codex?: { turnMs?: number }; /** How long boat takes to answer each call (ms). */ delay?: (method: string, path: string) => number; startsAMinute?: number; clock?: () => number; path?: string; /** What a command waits before it begins, after boat said it started. */ beginsAfterS?: number; /** After a wake, how long until boat has filled its home again (`hydrated`). */ hydrateMs?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), "fake-boat-"));
  const machines = new Map<string, FakeMachine>();
  const calls: { method: string; path: string; body: any }[] = [];
  const once = new Map<string, string>();
  const streams = new Set<http2.ServerHttp2Stream>();
  const sessions = new Set<http2.ServerHttp2Session>();
  /** The next answers lost on the way back, after boat did the work. */
  let lose = 0;
  /** Until then every call is answered 429, asking to wait `busyAfterS`. */
  let busyUntil = 0;
  let busyAfterS = 60;
  /** No call reaches boat. */
  let down = false;
  let proc = 100;
  let made = 0;
  let starts: number[] = [];
  const clock = options.clock ?? Date.now;

  const refuse = (status: number, code: string, headers: Record<string, string> = {}) => Response.json({ ok: false, code, message: code }, { status, headers });
  const startTaken = () => {
    if (options.startsAMinute === undefined) return null;
    starts = starts.filter((at) => at > clock() - 60_000);
    if (starts.length >= options.startsAMinute) return refuse(429, "rate_limited", { "Retry-After": String(Math.ceil((starts[0]! + 60_000 - clock()) / 1000)) });
    starts.push(clock());
    return null;
  };
  /** To all that runs on a machine: each command's process and those it started. */
  const signal = (m: Pick<FakeMachine, "procs">, name: "SIGSTOP" | "SIGCONT") => {
    const of = [...m.procs.values()].flatMap((p) => (p.pid && !p.exit ? [p.pid] : []));
    if (of.length === 0) return;
    const all = Bun.spawnSync(["ps", "-axo", "pid=,ppid="]).stdout.toString().trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number) as [number, number]);
    for (const pid of of) of.push(...all.flatMap(([child, parent]) => (parent === pid ? [child] : [])));
    for (const pid of of) {
      try {
        process.kill(pid, name); // inbox-guard: own child (a command of the fake machine)
      } catch {}
    }
  };
  const coming = (m: FakeMachine) => {
    m.state = "provisioning";
    setTimeout(() => m.state === "provisioning" && (m.state = "ready"), 5);
  };
  const codexTurns: FakeCodexTurn[] = [];
  /** Turns under way, each with how it ends. */
  const codexHeld = new Set<() => void>();
  const machineOf = (m: FakeMachine) => [...machines].find(([, each]) => each === m)?.[0] ?? "";
  /** What inbox-boat-process.ts sends a machine, done in memory (`codex`); null: run it. */
  const inMemory = (m: FakeMachine, command: string, stdin: string): { exitCode: number; stdout: string } | null => {
    const mkdir = /^mkdir -p '([^']+)'$/.exec(stdin.trim());
    if (command === "bash -s" && mkdir) return mkdirSync(mkdir[1]!, { recursive: true }), { exitCode: 0, stdout: "" };
    const words = shellWords(command);
    if (words[0] !== "bash" || words[1] !== "-c") return null;
    // Clearing the machine (`endBoatProcesses`): everything of the Inbox's there ends.
    if (words[2]?.includes('for d in */; do')) {
      for (const p of m.procs.values()) if (!p.exit) p.kill();
      m.named?.clear();
      return { exitCode: 0, stdout: "" };
    }
    if (words[3] !== "_") return null;
    const [script = "", args] = [words[2], words.slice(4)];
    const procOf = (name: string | undefined) => m.procs.get(m.named?.get(name ?? "") ?? -1);
    if (script.includes('ln "t.$$"')) {
      const [name, write, ...old] = args;
      const p = procOf(name);
      if (!p?.input || p.exit) return { exitCode: 1, stdout: "" };
      const taken = (m.taken ??= new Set());
      for (const o of old) taken.add(o);
      if (!taken.has(write!)) (taken.add(write!), p.input(stdin));
      return { exitCode: 0, stdout: "" };
    }
    if (script.includes('mkdir "$1" 2>/dev/null && {')) return procOf(args[0])?.kill(), { exitCode: 0, stdout: "" };
    if (script.includes('/reader")"')) return procOf(args[0])?.close?.(), { exitCode: 0, stdout: "" };
    return null;
  };
  // Without this computer's own git settings: on a Mac they name the Keychain, which git on a machine would then read and write.
  const env = (m: FakeMachine, extra: Record<string, string> = {}) => ({ PATH: options.path ?? process.env.PATH!, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1", ...extra });

  const spawn = (m: FakeMachine, command: string, extra?: Record<string, string>): number => {
    const id = ++proc;
    const p: Proc = { out: [], bytes: { stdout: 0, stderr: 0 }, exit: null, heard: new Set(), kill: () => {} };
    m.procs.set(id, p);
    const add = (type: "stdout" | "stderr", data: Buffer) => {
      p.out.push({ type, at: p.bytes[type], data });
      p.bytes[type] += data.length;
      for (const h of p.heard) h();
    };
    if (options.codex) {
      const words = shellWords(command);
      const at = words.indexOf("exec");
      const [name, ...argv] = words.slice(at + 5);
      if (at >= 0 && name && argv.includes("app-server")) {
        (m.named ??= new Map()).set(name, id);
        const codex = memoryCodex(
          (message) => add("stdout", Buffer.from(`${JSON.stringify(message)}\n`)),
          { machine: machineOf(m), turns: codexTurns, held: codexHeld, turnMs: options.codex.turnMs },
        );
        p.input = codex.input;
        p.close = () => (codex.stop(), end(p, { exitCode: 0, signal: null, status: "exited" }));
        p.kill = () => (codex.stop(), end(p, { exitCode: 143, signal: null, status: "exited" }));
        return id;
      }
    }
    if (options.answer) {
      add("stdout", Buffer.from(options.answer(command)));
      p.kill = () => end(p, { exitCode: null, signal: "SIGTERM", status: "exited" });
      return id;
    }
    const child = Bun.spawn(["bash", "-c", `${options.beginsAfterS ? `sleep ${options.beginsAfterS}; ` : ""}${command}`], { cwd: m.home, env: env(m, extra), stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true });
    const read = async (type: "stdout" | "stderr") => {
      for await (const chunk of child[type]) add(type, Buffer.from(chunk));
    };
    p.pid = child.pid;
    p.kill = () => {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {}
      // One frozen with its machine hears it only when it goes on.
      signal({ procs: new Map([[id, p]]) }, "SIGCONT");
    };
    void Promise.all([read("stdout"), read("stderr"), child.exited]).then(() => end(p, { exitCode: child.exitCode, signal: child.signalCode, status: "exited" }));
    return id;
  };
  const end = (p: Proc, exit: NonNullable<Proc["exit"]>) => {
    p.exit ??= exit;
    for (const h of p.heard) h();
  };

  const answer = async (method: string, path: string, body: any, headers: Record<string, string>): Promise<Response> => {
    if (path === "/sandboxes" && method === "POST") {
      const key = headers["Idempotency-Key"];
      const known = key && once.get(key);
      if (known) return Response.json({ sandbox: { id: known, state: machines.get(known)!.state } }, { status: 202 });
      const full = startTaken();
      if (full) return full;
      const id = `bx_${String(++made).padStart(8, "a")}`;
      const home = join(root, id);
      mkdirSync(home);
      const m: FakeMachine = { home, state: "", ttlSeconds: body.ttlSeconds ?? 3600, labels: body.labels ?? {}, procs: new Map(), hydrated: true, hydratedAt: new Date(clock()).toISOString() };
      machines.set(id, m);
      if (key) once.set(key, id);
      coming(m);
      return Response.json({ sandbox: { id, state: m.state } }, { status: 202 });
    }
    if (path.startsWith("/sandboxes?")) {
      const query = new URLSearchParams(path.split("?")[1]);
      const [label, value] = (query.get("label") ?? "").split("=") as [string, string | undefined];
      const all = [...machines].flatMap(([id, m]) => (!label || m.labels[label] === value ? [{ id, state: m.state, ...(query.get("include")?.split(",").includes("cost") ? { cost: { since: "2026-12-01T00:00:00.000Z", seconds: 42_000, dollars: 0.42 } } : {}) }] : []));
      const at = Number(query.get("cursor") ?? 0);
      return Response.json({ sandboxes: all.slice(at, at + 200), pageInfo: { hasMore: at + 200 < all.length, nextCursor: String(at + 200) } });
    }
    const [, id, rest = ""] = /^\/sandboxes\/(\w+)(\/.*)?$/.exec(path) ?? [];
    const m = id ? machines.get(id) : undefined;
    if (!m) return refuse(404, "not_found");
    if (!rest && method === "GET") return Response.json({ sandbox: { id, state: m.state, hydrated: m.hydrated, hydratedAt: m.hydrated ? m.hydratedAt : null } });
    if (!rest && method === "PATCH") return (m.ttlSeconds = body.ttlSeconds), Response.json({ ok: true });
    if (!rest && method === "DELETE") {
      if (headers["X-Ascii-Confirm-Delete"] !== id) return refuse(409, "confirm");
      sleepLost(id!);
      machines.delete(id!);
      return Response.json({ ok: true }, { status: 202 });
    }
    if (rest === "/resume") {
      if (m.state === "archiving") return refuse(409, "stopping");
      const full = startTaken();
      if (full) return full;
      signal(m, "SIGCONT");
      coming(m);
      // Its home is filled again after it takes commands (`hydrateMs`).
      if (options.hydrateMs) {
        m.hydrated = false;
        setTimeout(() => ((m.hydrated = true), (m.hydratedAt = new Date(clock()).toISOString())), options.hydrateMs);
      } else m.hydratedAt = new Date(clock()).toISOString();
      return Response.json({ ok: true }, { status: 202 });
    }
    if (m.state !== "ready") return refuse(409, "not_running");
    if (rest.startsWith("/metrics")) {
      const current = { ts: Date.now(), cpuPct: 12.5, memPct: 31.2, diskPct: 18.4, ioPct: 0, memUsedMB: 2496, memTotalMB: 7940, diskUsedGB: 9.2, diskTotalGB: 50 };
      return Response.json({ ok: true, type: "sandbox.metrics", range: "1h", series: [current], current, processes: [{ pid: 4121, name: "python3", cpuPercent: 48.1, memoryMB: 1930 }], deletedAt: null });
    }
    if (rest === "/files/upload-url" || rest === "/files/download-url") return Response.json({ url: `${FILE_URL}${body.path}` });
    if (rest === "/commands" && body.detached) return Response.json({ success: true, processId: spawn(m, body.command, body.env) });
    if (rest === "/commands" && options.codex) {
      const done = inMemory(m, body.command, body.stdin ?? "");
      if (done) return Response.json({ success: done.exitCode === 0, exitCode: done.exitCode, stdout: done.stdout, stderr: "", timedOut: false });
    }
    if (rest === "/commands") {
      const run = Bun.spawn(["bash", "-c", body.command], { cwd: m.home, env: env(m, body.env), stdin: new Blob([body.stdin ?? ""]), stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
      return Response.json({ success: run.exitCode === 0, exitCode: run.exitCode, stdout, stderr, timedOut: false });
    }
    const p = m.procs.get(Number(/^\/commands\/(\d+)$/.exec(rest)?.[1]));
    if (!p) return refuse(404, "not_found");
    if (method === "GET") return Response.json({ status: p.exit?.status ?? "running", running: !p.exit, exitCode: p.exit?.exitCode ?? null });
    p.kill();
    return Response.json({ ok: true });
  };

  const fetch: BoatFetch = async (url, init) => {
    if (down) throw new Error("connection lost");
    // A signed URL of a machine's file: no key on it.
    if (url.startsWith(FILE_URL)) {
      const path = url.slice(FILE_URL.length);
      if (init.method === "PUT") return writeFileSync(path, init.body as Uint8Array), new Response(null);
      return new Response(readFileSync(path));
    }
    const path = url.replace("https://boat.dev/api/v1", "");
    const headers = init.headers as Record<string, string>;
    if (headers.Authorization !== `Bearer ${FAKE_BOAT_KEY}`) return refuse(401, "unauthorized");
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method: init.method ?? "GET", path, body });
    const slow = options.delay?.(init.method ?? "GET", path) ?? 0;
    if (slow > 0) await Bun.sleep(slow);
    if (Date.now() < busyUntil) return refuse(429, "rate_limited", { "Retry-After": String(busyAfterS) });
    const res = await answer(init.method ?? "GET", path, body, headers);
    if (lose > 0 && init.method === "POST") {
      lose--;
      throw new Error("connection lost");
    }
    return res;
  };

  const server = http2.createServer({ settings: { maxConcurrentStreams: 100 } });
  server.on("session", (s) => (sessions.add(s), s.on("close", () => sessions.delete(s)), s.on("error", () => {})));
  server.on("stream", (stream, headers) => {
    stream.on("error", () => {});
    const url = new URL(String(headers[":path"]), "http://boat");
    const [, id, pid] = /^\/api\/v1\/sandboxes\/(\w+)\/commands\/(\d+)\/stream$/.exec(url.pathname) ?? [];
    const p = machines.get(id ?? "")?.procs.get(Number(pid));
    if (!p) return void (stream.respond({ ":status": 404 }), stream.end("{}"));
    streams.add(stream);
    stream.on("close", () => (streams.delete(stream), p.heard.delete(push)));
    stream.respond({ ":status": 200 });
    const line = (value: unknown) => stream.write(`${JSON.stringify(value)}\n`);
    const at = { stdout: Number(url.searchParams.get("stdoutOffset")), stderr: Number(url.searchParams.get("stderrOffset")) };
    let next = 0;
    const push = () => {
      if (stream.destroyed || stream.writableEnded) return;
      for (; next < p.out.length; next++) {
        const { type, at: from, data } = p.out[next]!;
        if (from + data.length <= at[type]) continue;
        const rest = data.subarray(Math.max(0, at[type] - from));
        at[type] = from + data.length;
        line({ type, data: rest.toString("utf8"), nextOffset: at[type] });
      }
      if (p.exit) {
        line({ type: "exit", ...p.exit, stdoutOffset: at.stdout, stderrOffset: at.stderr });
        stream.end();
      }
    };
    line({ type: "attached", processId: Number(pid), stdoutOffset: at.stdout, stderrOffset: at.stderr });
    p.heard.add(push);
    push();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));

  /**
   * As boat's stop, seen there on 2026-12-15: commands are refused at once (`archiving`, then `archived`), what runs is
   * frozen with the machine and goes on at its wake, and an open stream says nothing of it (only heartbeats).
   */
  const sleep = (id: string, archivedAfterMs = 100) => {
    const m = machines.get(id)!;
    m.state = "archiving";
    signal(m, "SIGSTOP");
    setTimeout(() => m.state === "archiving" && (m.state = "archived"), archivedAfterMs);
  };
  /** A stop that takes what ran there with it, and says so; the disk stays. */
  const sleepLost = (id: string) => {
    const m = machines.get(id)!;
    m.state = "archived";
    for (const p of m.procs.values()) {
      p.kill();
      end(p, { exitCode: null, signal: null, status: "lost" });
    }
    m.procs.clear();
  };

  return {
    fetch,
    origin: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    machines,
    calls,
    sleep,
    sleepLost,
    openStreams: () => streams.size,
    connections: () => sessions.size,
    /** Every open connection drops, as a network change does. */
    drop: () => sessions.forEach((s) => s.destroy()),
    /** boat's ten-minute end of a stream. */
    reconnect: () => streams.forEach((s) => s.end(`${JSON.stringify({ type: "reconnect" })}\n`)),
    loseAnswers: (n: number) => (lose = n),
    /** Every call is answered 429 for `ms`, each asking to wait `afterS`. */
    busy: (ms: number, afterS = 60) => ((busyUntil = Date.now() + ms), (busyAfterS = afterS)),
    /** The in-memory Codex agents (`codex`). */
    codex: {
      turns: () => codexTurns,
      /** Turns under way now. */
      working: () => codexHeld.size,
      /** Ends `n` of the turns under way (all when absent), each `completed`. */
      finish(n = Number.POSITIVE_INFINITY) {
        for (const done of [...codexHeld].slice(0, n)) done();
      },
    },
    line: (up: boolean) => (down = !up),
    stop() {
      for (const id of [...machines.keys()]) sleepLost(id);
      sessions.forEach((s) => s.destroy());
      server.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** The words of a command as bash reads them: '…' and "…" (no expansion), and `'\\''` inside single quotes. */
function shellWords(command: string): string[] {
  const words: string[] = [];
  let word: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (c === "'" || c === '"') {
      const close = command.indexOf(c, i + 1);
      word = (word ?? "") + command.slice(i + 1, close < 0 ? command.length : close);
      i = close < 0 ? command.length : close;
    } else if (/\s/.test(c)) {
      if (word !== null) words.push(word);
      word = null;
    } else if (c === "\\" && command[i + 1]) word = (word ?? "") + command[++i];
    else word = (word ?? "") + c;
  }
  if (word !== null) words.push(word);
  return words;
}

/**
 * A Codex app-server in memory: what a launch asks of one (inbox-launch-codex.ts), as tests/helpers/fake-codex-launch.ts
 * answers it. A turn says it started, echoes the person's words, and runs until it is ended (`held`) or `turnMs` passed.
 */
function memoryCodex(send: (message: unknown) => void, shared: { machine: string; turns: FakeCodexTurn[]; held: Set<() => void>; turnMs?: number }) {
  let thread: string | null = null;
  let active: { id: string; done: () => void; timer?: ReturnType<typeof setTimeout> } | null = null;
  const waiting: { id: string; text: string }[] = [];
  let seq = 0;
  let buffer = "";
  let stopped = false;
  const textOf = (input: { text?: string }[] | undefined) => (input ?? []).map((i) => i.text ?? "").join("");
  const finish = (status: string) => {
    const turn = active;
    if (!turn) return;
    active = null;
    shared.held.delete(turn.done);
    clearTimeout(turn.timer);
    send({ method: "turn/completed", params: { threadId: thread, turn: { id: turn.id, status, error: null } } });
    const next = waiting.shift();
    if (next) run(next);
  };
  const run = (turn: { id: string; text: string }) => {
    shared.turns.push({ machine: shared.machine, text: turn.text, at: Date.now(), steered: false });
    const done = () => finish("completed");
    active = { id: turn.id, done };
    send({ method: "turn/started", params: { threadId: thread, turn: { id: turn.id, status: "inProgress" } } });
    send({ method: "item/started", params: { threadId: thread, turnId: turn.id, item: { type: "userMessage", id: `user-${turn.id}` } } });
    send({ method: "item/started", params: { threadId: thread, turnId: turn.id, item: { type: "agentMessage", id: `msg-${turn.id}` } } });
    if (shared.turnMs !== undefined) active.timer = setTimeout(done, shared.turnMs);
    else shared.held.add(done);
  };
  const handle = (msg: { id?: string | number; method?: string; params?: Record<string, any> }) => {
    if (msg.id === undefined || msg.method === undefined) return;
    const reply = (result: unknown) => send({ id: msg.id, result });
    const p = msg.params ?? {};
    switch (msg.method) {
      case "initialize":
        return reply({ userAgent: "codex/0.165.0", codexHome: "" });
      case "account/read":
        return reply({ account: { type: "chatgpt", email: "someone@example.com", planType: "plus" }, requiresOpenaiAuth: true });
      case "thread/start":
        thread = `0199${crypto.randomUUID().slice(4)}`;
        reply({ thread: { id: thread, cwd: p.cwd } });
        return send({ method: "thread/started", params: { thread: { id: thread } } });
      case "thread/resume":
        thread = p.threadId;
        return reply({ thread: { id: thread } });
      case "thread/name/set":
        return reply({});
      case "turn/start": {
        const turn = { id: `turn-${++seq}`, text: textOf(p.input) };
        reply({ turn: { id: turn.id, status: "inProgress", startedAt: Math.floor(Date.now() / 1000) } });
        return active ? void waiting.push(turn) : run(turn);
      }
      case "turn/steer":
        if (!active || active.id !== p.expectedTurnId) return send({ id: msg.id, error: { code: -32600, message: "no active turn to steer" } });
        shared.turns.push({ machine: shared.machine, text: textOf(p.input), at: Date.now(), steered: true });
        return reply({ turnId: active.id });
      case "turn/interrupt":
        if (!active || active.id !== p.turnId) return send({ id: msg.id, error: { code: -32600, message: "no active turn to interrupt" } });
        waiting.length = 0;
        finish("interrupted");
        return reply({});
      default:
        return send({ id: msg.id, error: { code: -32601, message: `unknown method ${msg.method}` } });
    }
  };
  return {
    input(text: string) {
      if (stopped) return;
      buffer += text;
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        if (line.trim()) handle(JSON.parse(line));
      }
    },
    stop() {
      stopped = true;
      if (active) (shared.held.delete(active.done), clearTimeout(active.timer));
      active = null;
    },
  };
}
