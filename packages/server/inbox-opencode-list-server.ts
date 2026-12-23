import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import type { InboxLaunchChoicesUnread } from "@plannotator/core/inbox-launch-choice";
import type { AgentEnvironment, AgentRunResult } from "./inbox-agents";

/**
 * What one read of OpenCode's lists brings: the model list's answer (its JSON text) or why it could not be read, and
 * the agents' and the default's answers (null when they could not be read).
 */
export interface OpenCodeListAnswers {
  models: { text: string } | { failed: InboxLaunchChoicesUnread };
  agents: string | null;
  defaultModel: string | null;
}

/**
 * Plugins listed, but Plannotator's own not among them this long: the lists are taken as they are. OpenCode lists its
 * own plugins first and the person's once they are installed (a first install from npm, 0.4 s here); a plugin that is
 * never listed must not hold the read to its 30 s limit.
 */
export const OPENCODE_LIST_PLUGIN_GRACE_MS = 5_000;
/** Between two reads of the model list that must agree before it is taken: OpenCode reloads it as plugins load. */
const AGAIN_MS = 150;
const POLL_MS = 50;
const REQUEST_MS = 5_000;
/** The default is a lookup once the lists are there (instant in 2.0.19 and 2.4.2): a slow one never holds the lists. */
const DEFAULT_MS = 1_000;
/**
 * The server is asked to end (SIGTERM to its group) and given this long before what is left is killed (SIGKILL): its
 * plugins, which now really load, can finish a write. The lists are read by then, so nobody waits on it but the next read.
 */
export const OPENCODE_LIST_TERM_MS = 300;

const freePort = () =>
  new Promise<number>((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (address && typeof address === "object" ? done(address.port) : fail(new Error("no port"))));
    });
  });

/**
 * OpenCode's model list, its agents and its default, read from ONE short-lived `opencode2 serve` on 127.0.0.1 (its own
 * password), in `cwd`, ended once read. Not `opencode2 --standalone api GET`: that private server answers before
 * OpenCode has loaded its providers, so its model list is always empty (2.0.19 and 2.4.2: `[]` in about 0.2 s).
 *
 * A fresh server's first answers are empty too, and its list changes while plugins load (2.0.19 lists its built-in
 * models, then reloads; 2.4.2 can list a provider's models, go empty, then list them again). The list is final once
 * Plannotator's own plugin (which the Inbox needs to launch OpenCode at all) has loaded or failed in `/api/plugin`:
 * then two model reads that agree are taken (a no-model OpenCode: "empty", in about a second). Plugins listed without
 * ours for `OPENCODE_LIST_PLUGIN_GRACE_MS`: the same, as they are.
 *
 * The server runs through `e.run`, in its own process group, ended (the whole group: SIGTERM, then SIGKILL after
 * `OPENCODE_LIST_TERM_MS`) when the read ends, at `limitMs` and when `signal` aborts (the Inbox closing); killed at once
 * when this process exits. Never left running. A `signal` aborted before the server starts starts none.
 */
export async function readOpenCodeListsOnServer(
  e: AgentEnvironment,
  options: { bin: string; cwd: string; env: Readonly<Record<string, string>>; limitMs: number; signal?: AbortSignal; outputCap: number },
): Promise<OpenCodeListAnswers> {
  const unread = (failed: InboxLaunchChoicesUnread): OpenCodeListAnswers => ({ models: { failed }, agents: null, defaultModel: null });
  if (options.signal?.aborted) return unread("timeout");
  let port: number;
  try {
    port = await freePort();
  } catch {
    return unread("not_started");
  }
  // Aborted while the port was found: no server.
  if (options.signal?.aborted) return unread("timeout");
  const password = randomBytes(24).toString("base64url");
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  let ran: AgentRunResult | null = null;
  const running = e
    .run([options.bin, "serve", "--hostname", "127.0.0.1", "--port", String(port)], {
      timeoutMs: options.limitMs,
      signal: stop.signal,
      cwd: options.cwd,
      env: { ...options.env, OPENCODE_PASSWORD: password, OPENCODE_SERVER_USERNAME: "opencode", OPENCODE_SERVER_PASSWORD: password },
      cleanEnv: true,
      termFirstMs: OPENCODE_LIST_TERM_MS,
    })
    .catch((): AgentRunResult => ({ exitCode: 127, timedOut: false, stdout: "", stderr: "" }))
    .then((result) => (ran = result));
  const until = Date.now() + options.limitMs;
  const auth = `Basic ${btoa(`opencode:${password}`)}`;
  const get = async (route: string, ms = REQUEST_MS): Promise<{ ok: boolean; text: string } | null> => {
    const left = until - Date.now();
    if (left <= 0 || stop.signal.aborted) return null;
    try {
      const response = await fetch(`http://127.0.0.1:${port}${route}`, { headers: { authorization: auth }, signal: AbortSignal.any([stop.signal, AbortSignal.timeout(Math.min(ms, left))]) });
      return { ok: response.ok, text: await response.text() };
    } catch {
      return null;
    }
  };
  /** Why the read ends without a list: the server ended by itself, the limit passed, or the Inbox is closing. */
  const ended = (): InboxLaunchChoicesUnread | null => {
    const result = ran as AgentRunResult | null;
    if (result) return result.timedOut ? "timeout" : result.exitCode === 127 ? "not_started" : "exit";
    return Date.now() >= until || stop.signal.aborted ? "timeout" : null;
  };
  const wait = (ms: number) => Promise.race([Bun.sleep(ms), running]);
  try {
    for (;;) {
      const why = ended();
      if (why) return unread(why);
      if ((await get("/api/info"))?.ok) break;
      await wait(POLL_MS);
    }
    let pluginsSeenAt: number | null = null;
    let previous: string | null = null;
    for (;;) {
      const why = ended();
      if (why) return unread(why);
      const plugins = await get("/api/plugin");
      let settled = false;
      try {
        const list = plugins?.ok ? ((JSON.parse(plugins.text) as { data?: unknown }).data as { id?: unknown; state?: { status?: unknown } }[] | undefined) : undefined;
        if (Array.isArray(list) && list.length > 0) {
          pluginsSeenAt ??= Date.now();
          const ours = list.find((plugin) => plugin?.id === "plannotator")?.state?.status;
          settled = ours === "active" || ours === "failed" || Date.now() - pluginsSeenAt >= OPENCODE_LIST_PLUGIN_GRACE_MS;
        }
      } catch {}
      if (!settled) {
        previous = null;
        await wait(POLL_MS);
        continue;
      }
      const listed = await get("/api/model");
      if (!listed) continue;
      if (!listed.ok || listed.text.length > options.outputCap) return unread("unreadable");
      if (previous !== null && listed.text === previous) break;
      previous = listed.text;
      await wait(AGAIN_MS);
    }
    const models = previous!;
    const agents = await get("/api/agent");
    const fallback = await get("/api/model/default", DEFAULT_MS);
    return { models: { text: models }, agents: agents?.ok ? agents.text : null, defaultModel: fallback?.ok ? fallback.text : null };
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    stop.abort();
    await running;
  }
}
