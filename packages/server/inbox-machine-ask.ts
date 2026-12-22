/**
 * The side chat of a linked machine's thread (mark `side-chat`; "Side chat on a linked computer's thread" in
 * docs/agent-guides/inbox-machines.md). A thread's chat lives with the thread: the question is a turn of the session
 * that owns the thread, on that machine, and the answer is saved there (inbox-ask.ts), so every window of every linked
 * machine shows the same chat. A window here asks that machine through the forward, as it asks this Inbox:
 *
 *   /api/inbox/m/<machine>/threads/:id/ask[/seen|/stop]   the thread's chat, a question, what was seen, Stop
 *   /api/inbox/m/<machine>/ask                            its chats, for the chat list
 *   /api/inbox/m/<machine>/ask/ai/<session|query|abort>   Ask AI's session routes there; the answer streams
 *
 * Only this Inbox's own window asks (`Sec-Fetch-Site: same-origin`, the gate Ask has here), and that machine is told so
 * (`X-Plannotator-Window`): its door answers these routes for a linked machine's window alone (`machineOnly`, `live`).
 * Nothing is held: a question to a machine that is away is not asked (`machine_offline`), and nothing is recorded in its
 * door's command log. That machine's stream says `ask` when one of its chats changes (`ask=1`), and the windows here
 * read it again. A machine that goes away mid-answer (asleep) ends the request here at once: the answer goes on there
 * and is saved with the thread, and the window reads it when that machine is back.
 */

import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { MACHINE_WINDOW_HEADER } from "./inbox-outbox";

/** The forwarded routes of a linked machine's side chat. */
export const MACHINE_ASK_ROUTE = /^(?:ask|threads\/[^/]+\/ask(?:\/(?:seen|stop))?|ask\/ai\/(?:session|query|abort))$/;

/**
 * The answer's headers leave that machine with its first word, however long the agent takes to start: its query is not
 * cut by the link's usual wait for headers. The window's Stop (or its leaving) ends it.
 */
const ANSWER_FIRST_WORD_MS = 0x7fffffff;

/** The link to that machine, as the side chat uses it (`PeerLink`). */
export interface AskPeer {
  readonly state: string;
  poke(): void;
  whenAway(listener: () => void): () => void;
  request(route: string, search: string, init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string; signal?: AbortSignal; timeoutMs?: number }): Promise<Response>;
}

/** A side chat request of this Inbox's window, sent to that machine now, its answer passed on as it comes. */
export async function forwardAsk(o: {
  req: Request;
  url: URL;
  route: string;
  peer: AskPeer;
  serverSession: string;
  json: (body: unknown, status?: number) => Response;
  offline: () => Response;
  pass: (far: Response) => Response;
}): Promise<Response> {
  const { req, peer, json } = o;
  if (req.headers.get("sec-fetch-site")?.trim().toLowerCase() !== "same-origin") return json({ error: "Ask AI answers only the Inbox window.", code: "window_only" }, 403);
  if (req.method !== "GET" && req.method !== "POST") return json({ error: "Use GET or POST." }, 405);
  if (peer.state !== "online") {
    peer.poke();
    return o.offline();
  }
  let body: string | undefined;
  if (req.method === "POST") {
    const fields = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) return json({ error: "body: expected a JSON object.", code: "validation_error" }, 422);
    if (checkServerSession(fields, o.serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    // This Inbox's page session and the window's write key mean nothing there: nothing of this is held or replayed.
    const { serverSession: _session, idempotency_key: _key, ...rest } = fields;
    body = JSON.stringify(rest);
  }
  // That machine leaving `online` ends the request, its answer's stream too: never a wait until TCP gives up.
  const away = new AbortController();
  const forget = peer.whenAway(() => away.abort());
  const headers: Record<string, string> = { [MACHINE_WINDOW_HEADER]: "1", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) };
  let far: Response;
  try {
    far = await peer.request(o.route, o.url.search, { method: req.method, headers, ...(body !== undefined ? { body } : {}), signal: AbortSignal.any([req.signal, away.signal]), ...(o.route === "ask/ai/query" ? { timeoutMs: ANSWER_FIRST_WORD_MS } : {}) });
  } catch {
    forget();
    return o.offline();
  }
  if (!far.body) {
    forget();
    return o.pass(far);
  }
  const reader = far.body.getReader();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (!done) return controller.enqueue(value);
        forget();
        controller.close();
      } catch (error) {
        forget();
        controller.error(error);
      }
    },
    cancel(reason) {
      forget();
      return reader.cancel(reason);
    },
  });
  return o.pass(new Response(stream, { status: far.status, statusText: far.statusText, headers: far.headers }));
}
