/**
 * Local spaces' routes for the window (docs/agent-guides/inbox-spaces.md), behind the experimental switch `spaces`.
 * Off: every one answers `404 spaces_off`. They speak the stored names (`plan.*`, `step.updated`): the contract's types.
 *
 * - `GET /api/inbox/spaces` (`?thread_id=` the spaces an Inbox thread links to): `{ spaces: [{ id, title, kind, stage, seq, updated_at, origin_thread_id }] }`.
 * - `GET /api/inbox/spaces/:id` (`?since=<seq>&limit=<n>`): `{ id, seq, state, events, earlier_events?, later_events?, origin_thread_id, damaged? }`,
 *   one page of at most `limit` events (default and most `READ_SPACE_EVENTS`; a `since` or `limit` that is not a whole number, or a `limit` under 1, is `400 invalid_request`): with `since` the first after it and how many
 *   are left after them; without it the most recent and how many earlier ones it left out (`eventsPage`); `damaged:
 *   { seq, reason }` when the log is damaged there (it then takes no writes: `space_damaged`).
 * - `POST /api/inbox/spaces` `{ title, summary, kind?, repo?, thread_id?, idempotency_key }`: a space made by the person (always keyed).
 * - `POST /api/inbox/spaces/:id/events` `{ event, idempotency_key? }`: one event by the person, of the types in
 *   inbox-spaces-person.ts (else `event_not_allowed`); answers `{ seq, stage, replayed }`.
 */
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { Event, SpaceKind } from "@plannotator/shared/inbox/spaces/contract";
import { eventsPage, spaceRequestHash, type SpaceStore } from "@plannotator/shared/inbox/spaces/store";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { INBOX_WINDOW_ONLY_BODY, isWindowRequest } from "./inbox-cross-site";
import { personEvent } from "./inbox-spaces-person";

type Json = (body: unknown, status?: number) => Response;

export const SPACES_OFF_BODY = { error: "Spaces are off on this computer.", code: "spaces_off" } as const;

/**
 * The paths answered with the window's page: `/`, and the Spaces page's own address (`/spaces`, `/spaces/<id>`,
 * packages/inbox/spaces/spacesPath.ts) only while the switch is on; off, a Spaces path is any unknown path.
 */
export const isWindowPagePath = (path: string, spacesOn: () => boolean): boolean => path === "/" || (/^\/spaces(\/[A-Za-z0-9_-]+)?\/?$/.test(path) && spacesOn());

// `space_busy` is 429, not 503: a linked computer's outbox retries it and counts it (503 reads as that computer away).
const STATUS: Record<string, number> = { not_found: 404, thread_not_found: 404, invalid_request: 400, invalid_transition: 409, idempotency_conflict: 409, space_damaged: 409, space_busy: 429, event_not_allowed: 400 };

export async function spacesRoute(
  req: Request,
  url: URL,
  path: string,
  deps: {
    on: () => boolean;
    spaces: SpaceStore;
    store: InboxStore;
    personName: () => string;
    serverSession: string;
    json: Json;
    readBody: (req: Request) => Promise<Record<string, unknown>>;
    /** Through the device door, the person's own: a paired phone's, or a press in a linked computer's window. */
    personAtDoor?: (req: Request) => boolean;
  },
): Promise<Response | null> {
  const { json, spaces } = deps;
  if (path !== "/api/inbox/spaces" && !path.startsWith("/api/inbox/spaces/")) return null;
  if (!deps.on()) return json(SPACES_OFF_BODY, 404);
  const one = path.match(/^\/api\/inbox\/spaces\/([A-Za-z0-9_]+)$/);
  const events = path.match(/^\/api\/inbox\/spaces\/([A-Za-z0-9_]+)\/events$/);
  try {
    if (req.method === "GET") {
      if (path === "/api/inbox/spaces") {
        // A message id names its thread, as other Inbox routes take it.
        const named = url.searchParams.get("thread_id");
        const threadId = named ? (deps.store.message(named)?.thread_id ?? named) : null;
        const linked = threadId ? new Set(spaces.spacesOfThread(threadId)) : null;
        const rows = spaces
          .list()
          .filter(({ id }) => !linked || linked.has(id))
          .map(({ id, state }) => ({ id, title: state.title, kind: state.kind ?? "plan", stage: state.stage, seq: state.seq, updated_at: state.updatedAt, origin_thread_id: spaces.originOf(id) }));
        return json({ spaces: rows });
      }
      if (one) {
        const id = one[1]!;
        // A malformed `since` or `limit` is refused, never read as the newest page.
        const count = (name: string, least: number): number | null => {
          const raw = url.searchParams.get(name);
          if (raw === null) return null;
          if (!/^\d+$/.test(raw) || Number(raw) < least) throw new InboxError("invalid_request", `${name}: a whole number, at least ${least}.`);
          return Number(raw);
        };
        const asked = count("since", 0);
        const limit = count("limit", 1) ?? undefined;
        const { state, damaged } = spaces.read(id);
        // One bounded page (`eventsPage`): never every event at once, here or through another computer's door and the relay.
        const page = eventsPage(spaces.events(id), asked, limit);
        return json({ id, seq: state.seq, state, ...page, origin_thread_id: spaces.originOf(id), ...(damaged ? { damaged } : {}) });
      }
      return json({ error: "Not found.", code: "not_found" }, 404);
    }
    if (req.method !== "POST") return json({ error: "Use GET or POST.", code: "method_not_allowed" }, 405);
    const body = await deps.readBody(req);
    if (checkServerSession(body, deps.serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    if (!isWindowRequest(req, body, deps.serverSession) && deps.personAtDoor?.(req) !== true) {
      return json({ ...INBOX_WINDOW_ONLY_BODY, error: "A person's space writes come from the Inbox window." }, 403);
    }
    const key = typeof body.idempotency_key === "string" && body.idempotency_key ? body.idempotency_key : null;
    if (key && key.length > 100) throw new InboxError("invalid_request", "idempotency_key: at most 100 characters.");
    // A create is always keyed: a crash between its first event and its thread link is mended by the keyed retry.
    if (!key && path === "/api/inbox/spaces") throw new InboxError("invalid_request", "idempotency_key: required on a create.");
    const by = await spaces.actor({ kind: "person", name: deps.personName() });
    if (path === "/api/inbox/spaces") {
      const kind = body.kind === undefined ? undefined : SpaceKind.safeParse(body.kind);
      if (typeof body.title !== "string" || typeof body.summary !== "string" || (kind && !kind.success)) throw new InboxError("invalid_request", "title, summary: strings; kind: a space kind.");
      const threadId = typeof body.thread_id === "string" && body.thread_id ? body.thread_id : null;
      const thread = threadId ? deps.store.message(threadId) : null;
      if (threadId && !thread) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
      const input = { title: body.title, summary: body.summary, ...(typeof body.repo === "string" ? { repo: body.repo } : {}), ...(kind?.success ? { kind: kind.data } : {}) };
      const link = thread ? { threadId: thread.thread_id } : {};
      const made = await spaces.create({ by, ...input, ...link, idempotency: { key: key!, request: spaceRequestHash({ ...input, ...link }) } });
      return json({ id: made.id, seq: made.state.seq, replayed: made.replayed });
    }
    if (events) {
      const event = Event.safeParse(body.event);
      if (!event.success) throw new InboxError("invalid_request", event.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
      const id = events[1]!;
      const recorded = personEvent(event.data, spaces.state(id), (actor) => spaces.onRecord(actor));
      const written = await spaces.append(id, { by, event: recorded, ...(key ? { idempotency: { key, request: spaceRequestHash(event.data) } } : {}) });
      return json({ ...written.result, replayed: written.replayed });
    }
    return json({ error: "Not found.", code: "not_found" }, 404);
  } catch (error) {
    if (!(error instanceof InboxError)) throw error;
    const refused = json({ error: error.message, code: error.code }, STATUS[error.code] ?? 400);
    if (error.code === "space_busy") refused.headers.set("Retry-After", "1");
    return refused;
  }
}
