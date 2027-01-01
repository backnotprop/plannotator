/**
 * The list of Inboxes in the window (docs/agent-guides/inbox-several.md): read, make, rename, colour, reorder, delete
 * and bring back, from the window or a paired phone. Only while config.json `inboxMultipleInboxes` is not false; off, every route is as if it were not there
 * and the list read says nothing of Inboxes. Each change tells every window to read its list again.
 */
import { ulid } from "@plannotator/core/inbox-types";
import { isInboxBoxId, isInboxColour, type InboxBoxId, type InboxDef } from "@plannotator/shared/inbox/inbox-set";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { commandByOf } from "./inbox-command-by";
import { INBOX_CROSS_SITE_BODY, isCrossSiteRequest } from "./inbox-cross-site";

const WINDOW_ONLY = { error: "Inboxes are changed from the Inbox window only.", code: "window_only" };

/**
 * A paired phone's and a linked computer's way to these routes and to a move (inbox-move.ts); not there while the switch
 * is off. `order` is before `:id`, which would also match it.
 */
export const INBOXES_DOOR_ROUTES: { method: "POST"; route: RegExp; window: (m: RegExpExecArray) => string; needs: "inboxes" }[] = [
  { method: "POST", route: /^threads\/inbox$/, window: () => "/api/inbox/threads/inbox", needs: "inboxes" },
  { method: "POST", route: /^inboxes$/, window: () => "/api/inbox/inboxes", needs: "inboxes" },
  { method: "POST", route: /^inboxes\/order$/, window: () => "/api/inbox/inboxes/order", needs: "inboxes" },
  { method: "POST", route: /^inboxes\/([^/]+)$/, window: (m) => `/api/inbox/inboxes/${m[1]}`, needs: "inboxes" },
];

const wrong = (field: string, message: string) => new InboxError("validation_error", message, { field });

function changeOf(body: Record<string, unknown>): { name?: string; colour?: InboxDef["colour"]; deleted?: boolean } {
  const { name, colour, deleted } = body;
  if (name === undefined && colour === undefined && deleted === undefined) throw wrong("name", "name, colour or deleted is required.");
  if (name !== undefined && typeof name !== "string") throw wrong("name", "name: an Inbox's name.");
  if (colour !== undefined && !isInboxColour(colour)) throw wrong("colour", "colour: one of the Inbox colours.");
  if (deleted !== undefined && typeof deleted !== "boolean") throw wrong("deleted", "deleted: a boolean.");
  return { ...(name === undefined ? {} : { name }), ...(colour === undefined ? {} : { colour }), ...(deleted === undefined ? {} : { deleted }) };
}

export function createInboxInboxes(deps: {
  store: InboxStore;
  on: () => boolean;
  /** A press in a window, or on a paired phone. */
  fromWindow: (req: Request, body: Record<string, unknown>) => boolean;
  json: (body: unknown, status?: number) => Response;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  changed: () => void;
}) {
  const { store, on, json } = deps;
  const { places } = store.inboxes;
  const answer = (made: { id?: InboxBoxId } = {}) => json({ ...made, inboxes: places.list() });

  return {
    /** What the list read adds. */
    wire: (): { inboxes?: InboxDef[] } => (on() ? { inboxes: places.list() } : {}),

    /** Null: not one of these paths, or the switch is off. */
    async route(req: Request, path: string): Promise<Response | null> {
      const all = path === "/api/inbox/inboxes", order = path === "/api/inbox/inboxes/order";
      const one = path.match(/^\/api\/inbox\/inboxes\/([A-Za-z0-9_]+)$/)?.[1] ?? "";
      if (!(all || order || one) || !on()) return null;
      if (isCrossSiteRequest(req)) return json(INBOX_CROSS_SITE_BODY, 403);
      if (req.method === "GET" && all) return answer();
      if (req.method !== "POST") return json({ error: "Use GET or POST." }, 405);
      const body = await deps.readBody(req);
      if (commandByOf(body) || !deps.fromWindow(req, body)) return json(WINDOW_ONLY, 403);
      if (all) {
        const { name, colour } = changeOf(body);
        if (name === undefined || colour === undefined) throw wrong(name === undefined ? "name" : "colour", "name and colour are required.");
        const id: InboxBoxId = `box_${ulid()}`;
        places.create({ id, name, colour, created_at: new Date().toISOString() }, () => store.threadIds("all"));
        deps.changed();
        return answer({ id });
      }
      if (order) {
        if (!Array.isArray(body.order) || !body.order.every(isInboxBoxId)) throw wrong("order", "order: the Inboxes' ids.");
        places.reorder(body.order);
      } else {
        if (!isInboxBoxId(one)) throw new InboxError("inbox_not_found", "No such Inbox.", { field: "id" });
        places.change(one, changeOf(body));
      }
      deps.changed();
      return answer();
    },
  };
}
