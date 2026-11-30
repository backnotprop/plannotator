/**
 * A stand-in Herdr Core for tests: a small JSON-RPC 2.0 server on a temp Unix socket, one message per line, as the
 * real core speaks it (herdr-core schema/README.md). It implements `hello`, `terminal.run`, `terminal.get`,
 * `terminal.kill` and `terminal.list`, records every call, and can be made too old, refusing, hung, half-open or
 * garbled. Its terminal records carry what the real core's do and the Inbox reads (herdr-core terminals.rs: labels,
 * pid, created_ms, argv), and it can do what makes an address name another terminal later: forget its terminals and
 * count from t1 again under a new core id (`reset`: its state wiped, or the disk on another machine), take a terminal
 * of the person's own (`personRun`), lose a kept terminal's program and keep it live until it is brought back
 * (`loseProgram`), and bring it back as a new shell at the same address (`keepAsShell`, as after a reboot). It can also
 * make a never-answered run's terminal late (`startHung`). No real Herdr is ever reached: the socket lives in a fresh
 * temp folder.
 */
import { mkdtempSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface FakeHerdrCall {
  method: string;
  params: Record<string, unknown>;
}

export interface FakeHerdrTerminal {
  address: string;
  state: "live" | "finished";
  reason?: string;
  line: string;
  cwd: string;
  labels: Record<string, string>;
  pid: number | null;
  created_ms: number;
  argv: string[];
}

export interface FakeHerdrOptions {
  /** `hello`'s version. Default "0.1.22". */
  version?: string;
  /** `hello`'s methods. Default: every method this stand-in implements. */
  methods?: string[];
  /** How the server behaves: answer; accept and never answer (`hang`); close at once (`drop`); answer garbage (`garble`). */
  mode?: "answer" | "hang" | "drop" | "garble";
  /** Methods answered with a JSON-RPC error of this kind (e.g. `{ "terminal.run": "invalid_params" }`), or kind and message. */
  refuse?: Record<string, string | { kind: string; message: string }>;
  /** Methods recorded and never answered (a core that took the call and went quiet). */
  hangOn?: string[];
  /**
   * `terminal.run` makes its terminal (live, its program not started yet: no pid, `spawn_pending`), then never answers
   * (`hang`) or answers this error (a spawn that timed out: Herdr keeps a kept terminal's record and may still start it).
   */
  runThen?: "hang" | { kind: string; message: string };
}

export interface FakeHerdr {
  socketPath: string;
  calls: FakeHerdrCall[];
  terminals: FakeHerdrTerminal[];
  options: FakeHerdrOptions;
  /** The core's id, as `hello` gives it (new after `reset`). */
  coreId(): string;
  /** The program in a terminal ends by itself (the person closed its tab, or the agent exited). */
  finish(address: string): void;
  /** Herdr's state wiped (or its disk on another machine): every terminal forgotten, addresses from t1 again, a new core id. */
  reset(): void;
  /** A terminal of the person's own (their `hc run`): the next address, the labels given (none by default). */
  personRun(labels?: Record<string, string>): FakeHerdrTerminal;
  /**
   * A kept terminal's program is lost (its holder died, or the Mac restarted) and not brought back yet: still live, no
   * pid, the reason why, the same argv (herdr-core terminals.rs `finish` and `program_lost`).
   */
  loseProgram(address: string, reason?: string): void;
  /**
   * A kept terminal whose program was lost comes back as a new shell at the same address (a new pid and argv; same
   * labels). One that was killed stays ended (Herdr: kills are final).
   */
  keepAsShell(address: string): void;
  /** Each `terminal.run` that was never answered (`hangOn`) makes its terminal now: Herdr started it late. */
  startHung(): void;
  stop(): Promise<void>;
}

export function startFakeHerdr(options: FakeHerdrOptions = {}): Promise<FakeHerdr> {
  const socketPath = join(mkdtempSync(join(tmpdir(), "fake-herdr-")), "core.sock");
  const calls: FakeHerdrCall[] = [];
  const terminals: FakeHerdrTerminal[] = [];
  const sockets = new Set<Socket>();
  const hungRuns: Record<string, unknown>[] = [];
  let core = 1;
  let nextId = 1;
  let nextPid = 4100;
  let lastCreated = 0;
  const coreId = () => `core${String(core).padStart(4, "0")}`;
  const make = (fields: Pick<FakeHerdrTerminal, "line" | "cwd" | "labels" | "argv"> & { pid: number | null; reason?: string }): FakeHerdrTerminal => {
    // Herdr's own clock, made to differ between terminals.
    lastCreated = Math.max(Date.now(), lastCreated + 1);
    const terminal: FakeHerdrTerminal = { address: `t${nextId++}`, state: "live", created_ms: lastCreated, ...fields };
    terminals.push(terminal);
    return terminal;
  };
  // The record as the real core gives it (herdr-core terminals.rs `Terminal`), the fields the Inbox may read.
  const recordOf = (terminal: FakeHerdrTerminal) => ({
    address: terminal.address,
    name: null,
    labels: terminal.labels,
    argv: terminal.argv,
    cwd: terminal.cwd,
    keep: true,
    state: terminal.state,
    pid: terminal.pid,
    exit_code: null,
    signal: null,
    reason: terminal.reason ?? null,
    created_ms: terminal.created_ms,
    finished_ms: null,
  });
  const error = (id: unknown, kind: string, message: string, code = -32000) => ({ jsonrpc: "2.0", id, error: { code, message, data: { kind, hint: "stand-in" } } });
  const handle = (message: { id?: unknown; method?: string; params?: Record<string, unknown> }) => {
    const method = message.method ?? "";
    const params = message.params ?? {};
    calls.push({ method, params });
    const refused = options.refuse?.[method];
    if (refused) return typeof refused === "string" ? error(message.id, refused, `${method} refused`) : error(message.id, refused.kind, refused.message);
    if (method === "hello")
      return { jsonrpc: "2.0", id: message.id, result: { generation: 1, version: options.version ?? "0.1.22", core: { id: coreId(), name: "stand-in" }, framed: false, methods: options.methods ?? ["hello", "terminal.run", "terminal.get", "terminal.kill", "terminal.list"], features: [] } };
    if (method === "terminal.run") {
      const line = String(params.line ?? "");
      const fields = { line, cwd: String(params.cwd ?? ""), labels: (params.labels as Record<string, string>) ?? {}, argv: ["sh", "-c", line] };
      if (options.runThen) {
        make({ ...fields, pid: null, reason: "spawn_pending" });
        return options.runThen === "hang" ? null : error(message.id, options.runThen.kind, options.runThen.message);
      }
      const terminal = make({ ...fields, pid: nextPid++ });
      return { jsonrpc: "2.0", id: message.id, result: recordOf(terminal) };
    }
    if (method === "terminal.list") {
      const want = (params.labels as Record<string, string> | undefined) ?? {};
      const matching = terminals.filter((each) => Object.entries(want).every(([key, value]) => each.labels[key] === value));
      const shown = params.all === true ? matching : matching.filter((each) => each.state === "live");
      return { jsonrpc: "2.0", id: message.id, result: { terminals: shown.map(recordOf), hidden_finished: matching.length - shown.length, machines: [] } };
    }
    const terminal = terminals.find((each) => each.address === params.terminal);
    if (method === "terminal.get") return terminal ? { jsonrpc: "2.0", id: message.id, result: recordOf(terminal) } : error(message.id, "not_found", `no terminal ${String(params.terminal)}`);
    if (method === "terminal.kill") {
      if (!terminal) return error(message.id, "not_found", `no terminal ${String(params.terminal)}`);
      terminal.state = "finished";
      terminal.reason = "killed";
      terminal.pid = null;
      return { jsonrpc: "2.0", id: message.id, result: recordOf(terminal) };
    }
    return error(message.id, "unknown_method", `no method ${method}`, -32601);
  };
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    if (options.mode === "drop") return void socket.destroy();
    let buffered = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffered += chunk;
      let newline: number;
      while ((newline = buffered.indexOf("\n")) >= 0) {
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        const message = JSON.parse(line) as { id?: unknown; method?: string; params?: Record<string, unknown> };
        if (options.mode === "hang" || options.hangOn?.includes(message.method ?? "")) {
          calls.push({ method: message.method ?? "", params: message.params ?? {} });
          if (message.method === "terminal.run") hungRuns.push(message.params ?? {});
          continue;
        }
        if (options.mode === "garble") {
          calls.push({ method: message.method ?? "", params: message.params ?? {} });
          socket.write("this is not json\n");
          continue;
        }
        const answer = handle(message);
        // A run that went quiet after making its terminal (`runThen: "hang"`).
        if (answer === null) continue;
        // A notification first, as an event stream would send: the client must skip it.
        socket.write(`${JSON.stringify({ jsonrpc: "2.0", method: "event", params: { kind: "noise" } })}\n`);
        socket.write(`${JSON.stringify(answer)}\n`);
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(socketPath, () =>
      resolve({
        socketPath,
        calls,
        terminals,
        options,
        coreId,
        finish(address) {
          const terminal = terminals.find((each) => each.address === address);
          if (terminal) {
            terminal.state = "finished";
            terminal.reason = "exited";
            terminal.pid = null;
          }
        },
        reset() {
          terminals.splice(0);
          nextId = 1;
          core += 1;
        },
        personRun(labels = {}) {
          return make({ line: "", cwd: "/work/elsewhere", labels, argv: ["/bin/zsh", "-l"], pid: nextPid++ });
        },
        loseProgram(address, reason = "holder_lost") {
          const terminal = terminals.find((each) => each.address === address && each.state === "live");
          if (!terminal) return;
          terminal.pid = null;
          terminal.reason = reason;
        },
        keepAsShell(address) {
          const terminal = terminals.find((each) => each.address === address);
          if (!terminal || terminal.state !== "live") return;
          terminal.reason = undefined;
          terminal.pid = nextPid++;
          terminal.argv = ["/bin/zsh", "-l"];
        },
        startHung() {
          for (const params of hungRuns.splice(0)) {
            const line = String(params.line ?? "");
            make({ line, cwd: String(params.cwd ?? ""), labels: (params.labels as Record<string, string>) ?? {}, argv: ["sh", "-c", line], pid: nextPid++ });
          }
        },
        stop: () =>
          new Promise<void>((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          }),
      }),
    );
  });
}
