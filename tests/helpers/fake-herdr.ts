/**
 * A stand-in Herdr Core for tests: a small JSON-RPC 2.0 server on a temp Unix socket, one message per line, as the
 * real core speaks it (herdr-core schema/README.md). It implements `hello`, `terminal.run`, `terminal.get` and
 * `terminal.kill`, records every call, and can be made too old, refusing, hung, half-open or garbled. No real Herdr
 * is ever reached: the socket lives in a fresh temp folder.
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
}

export interface FakeHerdrOptions {
  /** `hello`'s version. Default "0.1.22". */
  version?: string;
  /** `hello`'s methods. Default: every method this stand-in implements. */
  methods?: string[];
  /** How the server behaves: answer; accept and never answer (`hang`); close at once (`drop`); answer garbage (`garble`). */
  mode?: "answer" | "hang" | "drop" | "garble";
  /** Methods answered with a JSON-RPC error of this kind (e.g. `{ "terminal.run": "invalid_params" }`). */
  refuse?: Record<string, string>;
  /** Methods recorded and never answered (a core that took the call and went quiet). */
  hangOn?: string[];
}

export interface FakeHerdr {
  socketPath: string;
  calls: FakeHerdrCall[];
  terminals: FakeHerdrTerminal[];
  options: FakeHerdrOptions;
  /** The program in a terminal ends by itself (the person closed its tab, or the agent exited). */
  finish(address: string): void;
  stop(): Promise<void>;
}

export function startFakeHerdr(options: FakeHerdrOptions = {}): Promise<FakeHerdr> {
  const socketPath = join(mkdtempSync(join(tmpdir(), "fake-herdr-")), "core.sock");
  const calls: FakeHerdrCall[] = [];
  const terminals: FakeHerdrTerminal[] = [];
  const sockets = new Set<Socket>();
  const error = (id: unknown, kind: string, message: string) => ({ jsonrpc: "2.0", id, error: { code: -32000, message, data: { kind, hint: "stand-in" } } });
  const handle = (message: { id?: unknown; method?: string; params?: Record<string, unknown> }) => {
    const method = message.method ?? "";
    const params = message.params ?? {};
    calls.push({ method, params });
    const refused = options.refuse?.[method];
    if (refused) return error(message.id, refused, `${method} refused`);
    if (method === "hello") return { jsonrpc: "2.0", id: message.id, result: { generation: 1, version: options.version ?? "0.1.22", core: { name: "stand-in" }, framed: false, methods: options.methods ?? ["hello", "terminal.run", "terminal.get", "terminal.kill"], features: [] } };
    if (method === "terminal.run") {
      const terminal: FakeHerdrTerminal = { address: `t${terminals.length + 1}`, state: "live", line: String(params.line ?? ""), cwd: String(params.cwd ?? ""), labels: (params.labels as Record<string, string>) ?? {} };
      terminals.push(terminal);
      return { jsonrpc: "2.0", id: message.id, result: { address: terminal.address, state: "live", labels: terminal.labels, cwd: terminal.cwd } };
    }
    const terminal = terminals.find((each) => each.address === params.terminal);
    if (method === "terminal.get") return terminal ? { jsonrpc: "2.0", id: message.id, result: { address: terminal.address, state: terminal.state, reason: terminal.reason ?? null } } : error(message.id, "not_found", `no terminal ${String(params.terminal)}`);
    if (method === "terminal.kill") {
      if (!terminal) return error(message.id, "not_found", `no terminal ${String(params.terminal)}`);
      terminal.state = "finished";
      terminal.reason = "killed";
      return { jsonrpc: "2.0", id: message.id, result: { address: terminal.address, state: "finished" } };
    }
    return error(message.id, "method_not_found", `no method ${method}`);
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
          continue;
        }
        if (options.mode === "garble") {
          calls.push({ method: message.method ?? "", params: message.params ?? {} });
          socket.write("this is not json\n");
          continue;
        }
        // A notification first, as an event stream would send: the client must skip it.
        socket.write(`${JSON.stringify({ jsonrpc: "2.0", method: "event", params: { kind: "noise" } })}\n`);
        socket.write(`${JSON.stringify(handle(message))}\n`);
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
        finish(address) {
          const terminal = terminals.find((each) => each.address === address);
          if (terminal) {
            terminal.state = "finished";
            terminal.reason = "exited";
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
