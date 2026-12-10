/**
 * The Inbox assistant's routes (`/api/inbox/assistant…`, inbox-assistant-router.ts), behind the experimental switch
 * `assistant`. Off: every one answers `404 assistant_off`, so nothing of it exists.
 *
 * - `GET /api/inbox/assistant`: Settings' section (on, who it runs as, whether it is looking around now).
 * - `POST /api/inbox/assistant` `{ on?, agent?, model?, effort? }`: the window saves it.
 * - `POST /api/inbox/assistant/send` `{ body, uploads?, idempotency_key, draft_id?, project_id? }`: New message's Send to "Inbox
 *   assistant"; answers `{ ticket }` at once (the same key again: the same ticket).
 * - `POST /api/inbox/assistant/decide`: the assistant's agent (`plannotator inbox assistant <ticket> …`), local only.
 */
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";
import type { InboxAssistant } from "./inbox-assistant-router";
import { INBOX_WINDOW_ONLY_BODY, isWindowRequest } from "./inbox-cross-site";

type Json = (body: unknown, status?: number) => Response;

export const ASSISTANT_OFF_BODY = { error: "The Inbox assistant is off on this computer.", code: "assistant_off" } as const;

export async function assistantRoute(
  req: Request,
  path: string,
  deps: {
    assistant: InboxAssistant;
    on: () => boolean;
    serverSession: string;
    json: Json;
    readBody: (req: Request) => Promise<Record<string, unknown>>;
    fromDeviceDoor: boolean;
    farWindow?: (req: Request) => boolean;
  },
): Promise<Response | null> {
  const { json, assistant } = deps;
  if (path !== "/api/inbox/assistant" && !path.startsWith("/api/inbox/assistant/")) return null;
  if (!deps.on()) return json(ASSISTANT_OFF_BODY, 404);
  const rest = path.slice("/api/inbox/assistant".length);
  if (rest === "" && req.method === "GET") return json({ assistant: assistant.state() });
  if (req.method !== "POST") return json({ error: "Use GET or POST.", code: "method_not_allowed" }, 405);
  if (rest === "/decide") {
    // The agent's own call: from this computer only, never another site's page or the phone's door.
    if (deps.fromDeviceDoor) return json({ error: "Not found.", code: "not_found" }, 404);
    if (!isSameOriginOrNoOrigin(req.headers.get("origin"), req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
      return json({ error: "Another site's page cannot place a message.", code: "cross_site_refused" }, 403);
    }
    return json(await assistant.decide(await deps.readBody(req)));
  }
  const body = await deps.readBody(req);
  if (checkServerSession(body, deps.serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
  if (!isWindowRequest(req, body, deps.serverSession) && deps.farWindow?.(req) !== true) {
    return json({ ...INBOX_WINDOW_ONLY_BODY, error: "The Inbox assistant is used from the Inbox window." }, 403);
  }
  if (rest === "") return json({ assistant: assistant.save(body) });
  if (rest === "/send") return json(assistant.route({ text: body.body, uploads: body.uploads, send_key: body.idempotency_key, draft_id: body.draft_id, project_id: body.project_id }));
  return json({ error: "Not found.", code: "not_found" }, 404);
}
