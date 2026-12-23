/**
 * Plannotator Inbox: a short client of a Herdr server (herdr.dev, the `herdr` terminal app), over its unix socket
 * (docs/agent-guides/inbox-launch.md, "Closing a finished agent"). The Inbox never starts an agent in Herdr; a session
 * that runs there says its pane in its poll (INBOX_PLACE_POLL_FIELD `herdr`), and a coordinator's `close` asks Herdr
 * about that pane here before it ends the agent in it.
 *
 * Herdr's socket takes one JSON request per line (`{ id, method, params }`) and answers one line (`herdr api schema`,
 * protocol 22: `pane.get`, `pane.process_info`, `pane.close`). No `herdr` binary is run, so no server is ever started.
 * Only these three calls: a pane's contents are never read, and nothing is ever typed into one. Any failure (no
 * socket, one that is not this user's, no answer in time) is null: Herdr said nothing, so nothing is closed.
 */
import { createConnection } from "node:net";
import { join } from "node:path";
import type { InboxHerdrPlace } from "@plannotator/shared/inbox/connection";
import { inboxRexSocketOk } from "./inbox-rex";

export const INBOX_HERDR_TIMEOUT_MS = 3_000;
const MAX_ANSWER_BYTES = 1024 * 1024;

/** A pane as its app sees it now (Herdr's, or Rex's: inbox-rex.ts `paneNow`). */
export interface InboxPaneNow {
  /** It has the focus in its app: what the person types there goes to it. */
  inFront: boolean;
  /** What the app says the agent in it does, when it says. */
  status: "idle" | "working" | "blocked" | null;
  /** The processes it runs: its own program first (usually a shell), then those in front of it. */
  pids: number[];
  /** Its own program's process (the shell, or the agent when the pane was opened for it), when known. */
  root: number | null;
}

/** Herdr's default socket (`herdr status`), for a pane whose session named none. */
export const inboxHerdrSocket = (homeDir: string): string => join(homeDir, ".config", "herdr", "herdr.sock");

/** One request, one answer: its `result`; `{ error }` with Herdr's code when it said no; null when it said nothing. */
function ask(socketPath: string, method: string, params: Record<string, unknown>, timeoutMs: number): Promise<{ result?: Record<string, unknown>; error?: string } | null> {
  return new Promise((resolve) => {
    let buffer = "";
    let done = false;
    const end = (value: { result?: Record<string, unknown>; error?: string } | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => end(null), timeoutMs);
    const socket = createConnection({ path: socketPath });
    socket.on("connect", () => socket.write(`${JSON.stringify({ id: "plannotator-inbox", method, params })}\n`));
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (buffer.length > MAX_ANSWER_BYTES) return end(null);
      const at = buffer.indexOf("\n");
      if (at < 0) return;
      try {
        const answer = JSON.parse(buffer.slice(0, at)) as { result?: unknown; error?: { code?: unknown } };
        if (answer.error) return end({ error: typeof answer.error.code === "string" ? answer.error.code : "refused" });
        end(answer.result && typeof answer.result === "object" ? { result: answer.result as Record<string, unknown> } : null);
      } catch {
        end(null);
      }
    });
    socket.on("error", () => end(null));
    socket.on("close", () => end(null));
  });
}

const pidOf = (value: unknown): number | null => (typeof value === "number" && Number.isInteger(value) && value > 1 ? value : null);

export interface InboxHerdr {
  /** The pane now; "gone" when Herdr has no such pane; null when Herdr does not answer. */
  paneNow(place: InboxHerdrPlace): Promise<InboxPaneNow | "gone" | null>;
  /** Close the pane, which ends what runs in it. */
  closePane(place: InboxHerdrPlace): Promise<"closed" | "gone" | "refused" | "no_answer">;
}

export function createInboxHerdr(options: { defaultSocket: string | null; uid?: number | null; timeoutMs?: number }): InboxHerdr {
  const timeoutMs = options.timeoutMs ?? INBOX_HERDR_TIMEOUT_MS;
  const uid = options.uid === undefined ? (process.getuid?.() ?? null) : options.uid;
  const call = async (place: InboxHerdrPlace, method: string) => {
    const path = place.socket ?? options.defaultSocket;
    // The path came from a session's poll: only a socket of this user's own is ever written to.
    return path && inboxRexSocketOk(path, uid) ? ask(path, method, { pane_id: place.pane }, timeoutMs) : null;
  };
  const gone = (error: string | undefined) => !!error && /not_found/.test(error);
  return {
    async paneNow(place) {
      const got = await call(place, "pane.get");
      if (gone(got?.error)) return "gone";
      const pane = got?.result?.pane as { focused?: unknown; agent_status?: unknown } | undefined;
      const ran = await call(place, "pane.process_info");
      const info = ran?.result?.process_info as { shell_pid?: unknown; foreground_processes?: unknown } | undefined;
      if (!pane || !info) return null;
      const said = pane.agent_status;
      const root = pidOf(info.shell_pid);
      const front = (Array.isArray(info.foreground_processes) ? info.foreground_processes : []).flatMap((p) => pidOf((p as { pid?: unknown } | null)?.pid) ?? []);
      return {
        inFront: pane.focused === true,
        // "done" is idle not looked at yet (Herdr's own words); "unknown" says nothing.
        status: said === "idle" || said === "done" ? "idle" : said === "working" || said === "blocked" ? said : null,
        pids: [...new Set([...(root === null ? [] : [root]), ...front])],
        root,
      };
    },
    async closePane(place) {
      const got = await call(place, "pane.close");
      return got === null ? "no_answer" : got.result ? "closed" : gone(got.error) ? "gone" : "refused";
    },
  };
}
