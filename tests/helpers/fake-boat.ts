/**
 * boat for tests, on this computer: its REST calls through `fetch` (never the network) and its command streams over a
 * real HTTP/2 server. A machine is a folder that is its home; its commands really run there with bash, or in `answer`
 * when a test needs a thousand. Made-up key, made-up machines.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  pid?: number;
}

export interface FakeMachine {
  home: string;
  state: string;
  ttlSeconds: number | null;
  labels: Record<string, string>;
  procs: Map<number, Proc>;
}

const FILE_URL = "https://files.boat.invalid";

export async function fakeBoat(options: { answer?: (command: string) => string; startsAMinute?: number; clock?: () => number; path?: string; /** What a command waits before it begins, after boat said it started. */ beginsAfterS?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), "fake-boat-"));
  const machines = new Map<string, FakeMachine>();
  const calls: { method: string; path: string; body: any }[] = [];
  const once = new Map<string, string>();
  const streams = new Set<http2.ServerHttp2Stream>();
  const sessions = new Set<http2.ServerHttp2Session>();
  /** The next answers lost on the way back, after boat did the work. */
  let lose = 0;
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
    const all = Bun.spawnSync(["ps", "-axo", "pid=,ppid="]).stdout.toString().trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number) as [number, number]);
    const of = [...m.procs.values()].flatMap((p) => (p.pid && !p.exit ? [p.pid] : []));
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
  const env = (m: FakeMachine, extra: Record<string, string> = {}) => ({ PATH: options.path ?? process.env.PATH!, HOME: m.home, ...extra });

  const spawn = (m: FakeMachine, command: string, extra?: Record<string, string>): number => {
    const id = ++proc;
    const p: Proc = { out: [], bytes: { stdout: 0, stderr: 0 }, exit: null, heard: new Set(), kill: () => {} };
    m.procs.set(id, p);
    const add = (type: "stdout" | "stderr", data: Buffer) => {
      p.out.push({ type, at: p.bytes[type], data });
      p.bytes[type] += data.length;
      for (const h of p.heard) h();
    };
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
      const m: FakeMachine = { home, state: "", ttlSeconds: body.ttlSeconds ?? 3600, labels: body.labels ?? {}, procs: new Map() };
      machines.set(id, m);
      if (key) once.set(key, id);
      coming(m);
      return Response.json({ sandbox: { id, state: m.state } }, { status: 202 });
    }
    if (path.startsWith("/sandboxes?")) {
      const query = new URLSearchParams(path.split("?")[1]);
      const [label, value] = (query.get("label") ?? "").split("=") as [string, string | undefined];
      const all = [...machines].flatMap(([id, m]) => (!label || m.labels[label] === value ? [{ id, state: m.state }] : []));
      const at = Number(query.get("cursor") ?? 0);
      return Response.json({ sandboxes: all.slice(at, at + 200), pageInfo: { hasMore: at + 200 < all.length, nextCursor: String(at + 200) } });
    }
    const [, id, rest = ""] = /^\/sandboxes\/(\w+)(\/.*)?$/.exec(path) ?? [];
    const m = id ? machines.get(id) : undefined;
    if (!m) return refuse(404, "not_found");
    if (!rest && method === "GET") return Response.json({ sandbox: { id, state: m.state } });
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
      return Response.json({ ok: true }, { status: 202 });
    }
    if (m.state !== "ready") return refuse(409, "not_running");
    if (rest === "/files/upload-url" || rest === "/files/download-url") return Response.json({ url: `${FILE_URL}${body.path}` });
    if (rest === "/commands" && body.detached) return Response.json({ success: true, processId: spawn(m, body.command, body.env) });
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
    line: (up: boolean) => (down = !up),
    stop() {
      for (const id of [...machines.keys()]) sleepLost(id);
      sessions.forEach((s) => s.destroy());
      server.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
