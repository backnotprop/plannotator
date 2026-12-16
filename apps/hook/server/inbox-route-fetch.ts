import { INBOX_AGENT_READER, INBOX_AGENT_READER_HEADER } from "@plannotator/shared/inbox/agent-pairing";

/**
 * One request of a command that is a thin client over the window's routes (`inbox rows`, `projects`, `icon`,
 * `export-decisions`): `path` (with its query) and, for a change, a JSON body. On this computer it goes to the running
 * Inbox's listener; for a paired cloud agent, through the agent door (inbox-call-command.ts `inboxPairedRouteFetch`).
 */
export type InboxRouteFetch = (path: string, init?: { method?: string; body?: string }) => Promise<Response>;

/**
 * The running Inbox on this computer, at `port`; each request waits at most `timeoutMs`. Each says it is an agent's,
 * as the agent door's do (agent-pairing.ts `INBOX_AGENT_READER_HEADER`).
 */
export function localRouteFetch(port: number, timeoutMs: number): InboxRouteFetch {
  return (path, init = {}) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      method: init.method ?? "GET",
      headers: { [INBOX_AGENT_READER_HEADER]: INBOX_AGENT_READER, ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}) },
      ...(init.body !== undefined ? { body: init.body } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
}
