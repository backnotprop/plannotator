/**
 * The live output of agents running on boat: one open answer per working agent, for as long as it works. Over HTTP/2
 * and never `fetch`: Bun keeps at most 256 fetches open in a process and holds every later one, so 256 of these would
 * stop the whole Inbox. Here 100 share one connection, and the Inbox's own requests never wait for them.
 *
 * boat writes a line at least every 15 s. One timer, only while something is open, ends a stream that went silent; its
 * reader opens it again where it stopped (inbox-boat-process.ts).
 */
import http2 from "node:http2";

const PER_CONNECTION = 100;
const SILENT_MS = 45_000;

export interface BoatStreamEnd {
  /** The answer's status when boat refused it; null when the connection ended. */
  status: number | null;
  message: string;
}

export interface BoatStreams {
  /** Opens `path` and reads its JSON lines. `end` comes once, and never after the returned close. */
  open(path: string, on: { line: (value: Record<string, unknown>) => void; end: (end: BoatStreamEnd) => void }): () => void;
  close(): void;
}

interface Connection {
  session: http2.ClientHttp2Session;
  open: number;
  usable: boolean;
}

export function boatStreams(key: string, options: { origin?: string; silentMs?: number; /** Off: nothing stays open and nothing opens; its reader hears what a sleeping machine says. */ on?: () => boolean } = {}): BoatStreams {
  const silentMs = options.silentMs ?? SILENT_MS;
  const off = () => options.on?.() === false;
  const connections = new Set<Connection>();
  const live = new Map<http2.ClientHttp2Stream, number>();
  let sweep: ReturnType<typeof setInterval> | null = null;

  const connection = (): Connection => {
    for (const c of connections) {
      if (c.usable && c.open < Math.min(PER_CONNECTION, c.session.remoteSettings?.maxConcurrentStreams ?? PER_CONNECTION)) return c;
    }
    const c: Connection = { session: http2.connect(options.origin ?? "https://boat.dev"), open: 0, usable: true };
    const gone = () => {
      c.usable = false;
      connections.delete(c);
    };
    // Its streams end by themselves; each reader hears it from its own stream.
    c.session.on("error", gone).on("goaway", gone).on("close", gone);
    connections.add(c);
    return c;
  };

  return {
    open(path, on) {
      if (off()) {
        queueMicrotask(() => on.end({ status: 409, message: "Agents in the cloud are off." }));
        return () => void (on = { line: () => {}, end: () => {} });
      }
      const c = connection();
      c.open++;
      const stream = c.session.request({ ":method": "GET", ":path": path, authorization: `Bearer ${key}`, accept: "application/x-ndjson", "user-agent": "plannotator-inbox" });
      let status: number | null = null;
      let rest = "";
      let ended = false;
      const end = (message: string) => {
        if (ended) return;
        ended = true;
        live.delete(stream);
        if (live.size === 0 && sweep) sweep = (clearInterval(sweep), null);
        if (--c.open === 0) {
          c.usable = false;
          connections.delete(c);
          c.session.close();
        }
        on.end({ status: status !== null && status !== 200 ? status : null, message });
      };
      stream.setEncoding("utf8");
      stream.on("response", (headers) => (status = Number(headers[":status"])));
      stream.on("data", (chunk: string) => {
        if (ended) return;
        live.set(stream, Date.now());
        rest += chunk;
        if (status !== 200) return;
        const lines = rest.split("\n");
        rest = lines.pop()!;
        for (const line of lines) {
          if (ended) return;
          if (!line.trim()) continue;
          let value: Record<string, unknown>;
          try {
            value = JSON.parse(line);
          } catch {
            continue;
          }
          on.line(value);
        }
      });
      stream.on("error", (error) => end(error.message));
      stream.on("close", () => end(status !== null && status !== 200 ? rest.slice(0, 500) : "The connection ended."));
      stream.end();
      live.set(stream, Date.now());
      sweep ??= setInterval(() => {
        const since = Date.now() - silentMs;
        for (const [s, heard] of live) if (heard < since || off()) s.destroy();
      }, Math.ceil(silentMs / 3));
      return () => {
        on = { line: () => {}, end: () => {} };
        stream.close(http2.constants.NGHTTP2_CANCEL);
        end("");
      };
    },
    close() {
      for (const c of connections) c.session.destroy();
    },
  };
}
