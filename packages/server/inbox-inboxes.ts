/**
 * Multiple Inboxes (draft; core rules in packages/core/inbox-inboxes.ts, side files in shared/inbox/inboxes.ts).
 * One store holds every Inbox's threads; a thread's Inbox is its root's `inbox` field (`inboxOf` decides). The
 * window's routes (same origin and the page's `serverSession`, as every window write):
 *
 *   GET  /api/inbox/inboxes[?thread=<id>]     `{ inboxes, thread_inbox? }`: every Inbox in order (and a thread's Inbox)
 *   POST /api/inbox/inboxes                   `{ name, colour }`: New Inbox; `{ inbox }` · `{ order: [ids] }`: reorder
 *   POST /api/inbox/inboxes/:id               `{ name?, colour? }`: rename, recolour · `{ deleted: true }`: delete
 *   POST /api/inbox/threads/:id/inbox         `{ inbox }`: Move to Inbox… · `{ thread_id, inbox }`
 *
 * Deleting an Inbox deletes no thread: its threads read as the first Inbox's. The first Inbox cannot be deleted.
 * A change to the Inboxes tells every window (`event: inboxes`); a move is a root line, so the record event does.
 *
 * Where a new thread starts (`place`): an agent session's saved Inbox (session-inboxes.json), else the Inbox of the
 * window the person used last (its presence report carries it), which the session keeps from then on; a thread the
 * person starts goes to that window's Inbox. With no window known: the first Inbox. Agents send nothing new.
 */
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import {
  cleanInboxName,
  inboxesInOrder,
  inboxOf,
  inboxWaitsOf,
  isInboxBoxId,
  isInboxColour,
  INBOX_COLOURS,
  INBOX_FIRST_ID,
  defaultFirstInbox,
  type InboxDef,
  type InboxesWire,
} from "@plannotator/core/inbox-inboxes";
import { inboxId, type InboxListRow, type InboxListSection, type InboxMessage } from "@plannotator/core/inbox-types";
import { readInboxDefs, readSessionInboxes, writeInboxDefs, writeSessionInboxes } from "@plannotator/shared/inbox/inboxes";
import { InboxError } from "@plannotator/shared/inbox/schema";

export const INBOX_INBOXES_PATH = "/api/inbox/inboxes";
const INBOX_ONE_PATH = /^\/api\/inbox\/inboxes\/(box_[0-9A-HJKMNP-TV-Z]{26})$/;
export const INBOX_THREAD_INBOX_PATH = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/inbox$/;

/** What the module needs of the store (a real InboxStore in the server; a stand-in in tests). */
export interface InboxesStore {
  threadInboxField(threadId: string): string | null | undefined;
  setThreadInbox(threadId: string, inbox: string | null): void;
  placeNewThreads(rule: ((root: InboxMessage) => string | null) | null): void;
}

export function createInboxInboxes(options: {
  store: InboxesStore;
  inboxDir: string;
  serverSession: string;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
  /** The Inbox of the open window the person used last, or null. */
  lastUsedInbox: () => string | null;
  /** The Inboxes changed: tell the windows. */
  onChange: () => void;
  /** Another site's page: its answer (a write is refused), or null. */
  refuseCrossSite?: (req: Request) => Response | null;
  now?: () => Date;
}) {
  const { store, inboxDir, serverSession, json } = options;
  const now = options.now ?? (() => new Date());
  let saved = readInboxDefs(inboxDir);
  const sessions = readSessionInboxes(inboxDir);

  const all = (): InboxDef[] => inboxesInOrder(saved);
  const known = (): Set<string> => new Set(all().map((def) => def.id));
  /** The one rule for a thread's Inbox (far rows of a linked computer: the first). */
  const inboxOfThread = (threadId: string, ids: ReadonlySet<string> = known()): string => inboxOf(store.threadInboxField(threadId), ids);

  const save = (next: InboxDef[]) => {
    writeInboxDefs(inboxDir, next);
    saved = next;
    options.onChange();
  };

  const place = (root: InboxMessage): string | null => {
    const ids = known();
    const session = root.author.kind === "agent" ? (root.author as { session?: string | null }).session?.trim() || null : null;
    const remembered = session ? sessions.get(session) : undefined;
    if (remembered !== undefined) return remembered !== INBOX_FIRST_ID && ids.has(remembered) ? remembered : null;
    const open = inboxOf(options.lastUsedInbox(), ids);
    if (session) {
      sessions.set(session, open);
      try {
        writeSessionInboxes(inboxDir, sessions);
      } catch {
        // Not kept: its next new thread asks the window again.
      }
    }
    return open === INBOX_FIRST_ID ? null : open;
  };
  store.placeNewThreads(place);

  /** The rows of one Inbox. */
  const scope = <R extends Pick<InboxListRow, "thread_id">>(rows: readonly R[], current: string): R[] => {
    const ids = known();
    return rows.filter((row) => inboxOfThread(row.thread_id, ids) === current);
  };

  /** The list model's `inboxes`: what waits in each, from each Inbox's sections as this list builds them. */
  const wire = <R extends Pick<InboxListRow, "thread_id">>(rows: readonly R[], current: string, sectionsOf: (rows: R[]) => InboxListSection[]): InboxesWire => {
    const ids = known();
    const by = new Map<string, R[]>();
    for (const row of rows) {
      const id = inboxOfThread(row.thread_id, ids);
      const list = by.get(id);
      if (list) list.push(row);
      else by.set(id, [row]);
    }
    return { current, list: all().map((def) => ({ ...def, ...inboxWaitsOf(sectionsOf(by.get(def.id) ?? [])) })) };
  };

  const definitions = () => all().map((def) => ({ ...def }));

  const route = async (req: Request, url: URL): Promise<Response | null> => {
    const one = INBOX_ONE_PATH.exec(url.pathname);
    const move = INBOX_THREAD_INBOX_PATH.exec(url.pathname);
    if (!one && !move && url.pathname !== INBOX_INBOXES_PATH) return null;
    if (req.method === "GET" && url.pathname === INBOX_INBOXES_PATH) {
      const thread = url.searchParams.get("thread");
      const field = thread ? store.threadInboxField(thread) : undefined;
      return json({ inboxes: definitions(), ...(thread && field !== undefined ? { thread_inbox: inboxOfThread(thread) } : {}) });
    }
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    const refused = options.refuseCrossSite?.(req);
    if (refused) return refused;
    const body = await options.readBody(req);
    if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    if (move) {
      const to = body.inbox;
      if (!isInboxBoxId(to) || !known().has(to)) throw new InboxError("validation_error", "inbox: the id of an Inbox.", { field: "inbox" });
      store.setThreadInbox(move[1]!, to === INBOX_FIRST_ID ? null : to);
      return json({ thread_id: move[1]!, inbox: inboxOfThread(move[1]!) });
    }
    if (one) {
      const id = one[1]!;
      const current = all().find((def) => def.id === id);
      if (!current) throw new InboxError("inbox_not_found", "No such Inbox.", { field: "id" });
      if (body.deleted === true) {
        if (id === INBOX_FIRST_ID) throw new InboxError("validation_error", "The first Inbox stays.", { field: "deleted" });
        save(saved.filter((def) => def.id !== id));
        return json({ inboxes: definitions() });
      }
      const name = body.name === undefined ? current.name : cleanInboxName(body.name);
      if (!name) throw new InboxError("validation_error", "name: one line of words.", { field: "name" });
      if (body.colour !== undefined && !isInboxColour(body.colour)) throw new InboxError("validation_error", `colour: one of ${INBOX_COLOURS.join(", ")}.`, { field: "colour" });
      const next = { ...current, name, colour: isInboxColour(body.colour) ? body.colour : current.colour };
      save(saved.some((def) => def.id === id) ? saved.map((def) => (def.id === id ? next : def)) : [...saved, next]);
      return json({ inbox: next, inboxes: definitions() });
    }
    if (body.order !== undefined) {
      const order = body.order;
      if (!Array.isArray(order) || !order.every(isInboxBoxId)) throw new InboxError("validation_error", "order: Inbox ids, in order.", { field: "order" });
      const rank = new Map((order as string[]).map((id, at) => [id, at]));
      const listed = all();
      const ordered = [...listed].sort((a, b) => (rank.get(a.id) ?? listed.length + a.order) - (rank.get(b.id) ?? listed.length + b.order));
      const first = saved.find((def) => def.id === INBOX_FIRST_ID) ?? defaultFirstInbox();
      save(ordered.map((def, at) => ({ ...(def.id === INBOX_FIRST_ID ? first : def), order: at })));
      return json({ inboxes: definitions() });
    }
    const name = cleanInboxName(body.name);
    if (!name) throw new InboxError("validation_error", "name: one line of words.", { field: "name" });
    if (!isInboxColour(body.colour)) throw new InboxError("validation_error", `colour: one of ${INBOX_COLOURS.join(", ")}.`, { field: "colour" });
    const listed = all();
    const created: InboxDef = { id: inboxId("box"), name, colour: body.colour, order: Math.max(...listed.map((def) => def.order)) + 1, created_at: now().toISOString() };
    save([...saved, created]);
    return json({ inbox: created, inboxes: definitions() }, 201);
  };

  return { route, scope, wire, inboxOfThread, known, place };
}
