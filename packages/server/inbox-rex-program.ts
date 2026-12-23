import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { withoutRexPane } from "./inbox-launch-env";
import { RexCallError, RexUnavailable, type RexConnection } from "./inbox-rex-socket";

const BRIDGE = [
  "local v, e = rex.call('server.version')",
  "if v == nil then error(tostring(e), 0) end",
  "io.write('{\"hello\":true}\\n') io.flush()",
  "for line in io.lines() do",
  "local r = rex.json.decode(line)",
  "local out, err = rex.call(r.method, r.payload)",
  "io.write(rex.json.encode({ id = r.id, payload = out, error = err ~= nil and tostring(err) or nil }), '\\n') io.flush()",
  "end",
].join(" ");

const LISTS = new Set(["sessions", "clients", "results", "records", "windows", "initial_windows", "block_ids", "layers", "blocks"]);
const listsBack = (key: string, value: unknown) => (LISTS.has(key) && value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0 ? [] : value);

function callError(said: string): Error {
  const of = /\(status=(\d+) code=([\w.-]+)\)\s*$/.exec(said);
  return of ? new RexCallError(of[2]!, said, Number(of[1])) : new RexUnavailable(said);
}

export function connectRexProgram(program: string | readonly string[], options: { timeoutMs: number; env?: Readonly<Record<string, string | undefined>> }): Promise<RexConnection> {
  return new Promise((resolve, reject) => {
    const env = { ...withoutRexPane(options.env ?? process.env) };
    delete env.REX_CLIENT;
    let child: Bun.Subprocess<"pipe", "pipe", "ignore">;
    try {
      child = Bun.spawn([...(typeof program === "string" ? [program] : program), "--autostart=false", "do", "-e", BRIDGE], { env, stdin: "pipe", stdout: "pipe", stderr: "ignore", windowsHide: true });
    } catch {
      reject(new RexUnavailable("rex did not start"));
      return;
    }
    let ready = false;
    let ended = false;
    let nextId = 0;
    const waiting = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (cause: Error) => void }>();
    const end = (cause: Error) => {
      if (ended) return;
      ended = true;
      clearTimeout(deadline);
      try {
        void Promise.resolve(child.stdin.end()).catch(() => undefined);
      } catch {}
      child.kill();
      if (!ready) reject(cause);
      for (const one of waiting.values()) one.reject(cause);
      waiting.clear();
    };
    const deadline = setTimeout(() => end(new RexUnavailable("no hello in time")), options.timeoutMs);
    const connection: RexConnection = {
      call(method, payload = {}) {
        if (ended) return Promise.reject(new RexUnavailable("closed"));
        const id = ++nextId;
        return new Promise((done, fail) => {
          waiting.set(id, { resolve: done, reject: fail });
          try {
            child.stdin.write(`${JSON.stringify({ id, method, payload })}\n`);
            void Promise.resolve(child.stdin.flush()).catch(() => end(new RexUnavailable("closed")));
          } catch {
            end(new RexUnavailable("closed"));
          }
        });
      },
      close: () => end(new RexUnavailable("closed")),
    };
    const onLine = (line: string) => {
      let said: { hello?: unknown; id?: unknown; payload?: unknown; error?: unknown };
      try {
        said = JSON.parse(line, listsBack) as typeof said;
      } catch {
        return;
      }
      if (!ready) {
        if (said.hello !== true) return;
        ready = true;
        clearTimeout(deadline);
        resolve(connection);
        return;
      }
      const one = typeof said.id === "number" ? waiting.get(said.id) : undefined;
      if (!one) return;
      waiting.delete(said.id as number);
      if (typeof said.error === "string") one.reject(callError(said.error));
      else one.resolve(said.payload && typeof said.payload === "object" && !Array.isArray(said.payload) ? (said.payload as Record<string, unknown>) : {});
    };
    void (async () => {
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        for await (const chunk of child.stdout) {
          buffer += decoder.decode(chunk, { stream: true });
          for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
            onLine(buffer.slice(0, at));
            buffer = buffer.slice(at + 1);
          }
        }
      } catch {}
      end(new RexUnavailable("rex ended"));
    })();
  });
}

const pipesNow = (): string[] => {
  try {
    return readdirSync("\\\\.\\pipe\\");
  } catch {
    return [];
  }
};

export function inboxRexProgram(which: (command: string) => string | null, env: Readonly<Record<string, string | undefined>> = process.env, pipes: () => string[] = pipesNow, exists: (path: string) => boolean = existsSync): string | null {
  if (!pipes().some((name) => name.startsWith("rex-"))) return null;
  const installed = join(env.ProgramFiles || "C:\\Program Files", "Rex Server", "rex.exe");
  return which("rex") ?? (exists(installed) ? installed : null);
}
