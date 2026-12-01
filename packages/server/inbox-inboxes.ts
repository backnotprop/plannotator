/**
 * Multiple Inboxes (core rules in packages/core/inbox-inboxes.ts; the side files and the one rule for a thread's Inbox
 * in packages/shared/inbox/inboxes.ts, held by the store as `store.inboxes`). Off unless config.json
 * `inboxMultipleInboxes` is `true` (`on`, read on every request): off, nothing below exists. The window's routes (same
 * origin and the page's `serverSession`, as every window write):
 *
 *   GET  /api/inbox/inboxes[?thread=<id>]     `{ inboxes, thread_inbox? }`: every Inbox in order (and a thread's Inbox)
 *   POST /api/inbox/inboxes                   `{ name, colour }`: New Inbox · `{ order: [ids] }`: reorder
 *   POST /api/inbox/inboxes/:id               `{ name?, colour? }`: rename, recolour · `{ deleted: true }`: delete
 *   POST /api/inbox/threads/:id/inbox         `{ inbox }`: Move to Inbox…
 *
 * Deleting an Inbox deletes no thread: its threads go to the first Inbox. The first Inbox cannot be deleted. Move to
 * Inbox… checks the id's form only (the first Inbox's, or `box_<ulid>`): a well-formed id not known here yet is kept and
 * reads as the first Inbox until it arrives, because a write a linked computer forwards and gets a 4xx for is dropped for
 * good (inbox-outbox.ts rule 3). Every change tells the windows (`event: inboxes`, a move with `{ thread_id, from, to }`).
 *
 * Where a new thread starts (`place`), in order: a reply stays in its thread (a thread has one Inbox); a thread the
 * person starts from the window carries the Inbox it shows (`startIn`, New message and a launch), and a launch's
 * session keeps it when its real id arrives (store.settleLaunch); a session that continues another
 * (inbox-continuations.ts) takes its ancestor's; otherwise a session's Inbox is fixed at its first new thread, from the
 * Inbox the person last had in front of them (session-inboxes.json `last_shown`: any window's focus or switch, kept
 * across restarts), else the first Inbox. Thread names stay per project: an agent's `thread: "auth"` reaches the same
 * thread wherever it was moved. Agents send nothing new.
 */
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { cleanInboxName, inboxOf, inboxWaitsOf, isInboxBoxId, isInboxColour, INBOX_COLOURS, INBOX_FIRST_ID, type InboxesWire } from "@plannotator/core/inbox-inboxes";
import { inboxId, type InboxListRow, type InboxListSection, type InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxInboxes } from "@plannotator/shared/inbox/inboxes";
import { InboxError } from "@plannotator/shared/inbox/schema";

export const INBOX_INBOXES_PATH = "/api/inbox/inboxes";
const INBOX_ONE_PATH = /^\/api\/inbox\/inboxes\/(box_[0-9A-HJKMNP-TV-Z]{26})$/;
export const INBOX_THREAD_INBOX_PATH = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/inbox$/;

/** What the module needs of the store (a real InboxStore in the server and the tests). */
export interface InboxesStore {
  readonly inboxes: InboxInboxes;
  message(id: string): InboxMessage | null | undefined;
  placeNewThreads(rule: ((root: InboxMessage) => string | null) | null): void;
}

export function createInboxInboxes(options: {
  store: InboxesStore;
  serverSession: string;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
  /** Every session id a session's conversation continues, nearest first (inbox-continuations.ts); none by default. */
  continuesOf?: (session: string) => string[];
  /** Another site's page: its answer (a write is refused), or null. */
  refuseCrossSite?: (req: Request) => Response | null;
  /**
   * The feature's switch (config.json `inboxMultipleInboxes`, read on every call; absent: off). Off, this module is
   * not there: its routes answer null (the server's unknown route), no thread is placed, nothing is written, and the
   * list, the batch actions and the window's report read as before the feature.
   */
  on?: () => boolean;
  /** Multiple Inboxes' stores (`InboxStores.moveThread`): Move to Inbox… moves the thread's records. None: the side file only. */
  moveThread?: (threadId: string, to: string, placed?: boolean) => unknown;
  /**
   * The start-up fold's moves (`InboxStores.moveThreads` with `placed`): threads into Inbox `to` together, each store
   * re-read once; answers the threads that stay where they are, with why. None: no fold.
   */
  placeThreads?: (threadIds: readonly string[], to: string) => readonly { thread_id: string; error: unknown }[];
  /** The store holding a thread (`InboxStores.forThread`); none: `store`. */
  holderOf?: (threadId: string) => Pick<InboxesStore, "message">;
  /** The Inbox whose store holds a thread, or null (`InboxStores`); with `moveThread`, the one source of a moved thread's Inbox. */
  heldIn?: (threadId: string) => string | null;
}) {
  const { store, serverSession, json } = options;
  const on = options.on ?? (() => false);
  const state = store.inboxes;
  state.switchedBy(on);
  if (options.moveThread && options.heldIn) {
    state.heldBy = options.heldIn;
    // Once at start: a thread the side file places in another Inbox while the first store holds it (a tester's data from
    // before the move, or a new thread placed since the last start) moves into that Inbox's store, so its store says
    // where it is. An Inbox not known here yet keeps its entry (it reads as the first until that Inbox arrives).
    // Each Inbox's threads move together (S15: each store re-read once, not once per thread).
    if (on() && options.placeThreads) {
      const live = state.live();
      // The Inbox the windows showed each in (its entry): after the fold its store says the same, so no change is told.
      const shown = new Map<string, string>();
      const into = new Map<string, string[]>();
      for (const [threadId, inbox] of state.placedThreads()) {
        if (inbox === INBOX_FIRST_ID || !live.has(inbox)) continue;
        shown.set(threadId, state.inboxOf(threadId, live));
        if ((options.heldIn(threadId) ?? INBOX_FIRST_ID) === INBOX_FIRST_ID) (into.get(inbox) ?? into.set(inbox, []).get(inbox)!).push(threadId);
      }
      const stays = new Map<string, unknown>();
      for (const [inbox, threadIds] of into) {
        try {
          for (const { thread_id, error } of options.placeThreads(threadIds, inbox)) stays.set(thread_id, error);
        } catch (error) {
          for (const threadId of threadIds) stays.set(threadId, error);
        }
      }
      for (const [threadId, inbox] of shown) {
        const error = stays.get(threadId);
        if (stays.has(threadId)) process.stderr.write(`plannotator inbox: thread ${threadId} stays where it is for now: ${error instanceof Error ? error.message : String(error)}\n`);
        else state.threadMoved(threadId, inbox);
      }
    }
  }
  const known = (): Set<string> => state.live();
  /** The one rule for a thread's Inbox (far rows of a linked computer: the first). */
  const inboxOfThread = (threadId: string, ids: ReadonlySet<string> = known()): string => state.inboxOf(threadId, ids);
  /** The Inbox the person last had in front of them, when it still exists; else the first. */
  const lastShown = (): string => inboxOf(state.lastShown(), known());

  /** While a window's request writes its new thread (`startIn`): the Inbox it named. */
  let asked: string | null = null;

  /**
   * New threads placed in another Inbox while the first store writes them: each moves into that Inbox's store right
   * after the request that wrote it (as the start-up fold moves them, marked placed), so its store, its Board card and
   * its list row agree at once. Batched: every thread placed in one tick moves together, each store re-read once.
   */
  const placedNow = new Map<string, string>();
  let settleQueued = false;
  const settlePlaced = () => {
    settleQueued = false;
    const { placeThreads, heldIn } = options;
    if (!placeThreads || !heldIn) return placedNow.clear();
    const into = new Map<string, string[]>();
    // Only a thread the first store holds and the side file still puts in that Inbox (a write that failed left none).
    for (const [threadId, inbox] of placedNow) if (heldIn(threadId) === INBOX_FIRST_ID && state.inboxOf(threadId) === inbox) (into.get(inbox) ?? into.set(inbox, []).get(inbox)!).push(threadId);
    placedNow.clear();
    for (const [inbox, threadIds] of into) {
      const stays = new Map<string, unknown>();
      try {
        for (const { thread_id, error } of placeThreads(threadIds, inbox)) stays.set(thread_id, error);
      } catch (error) {
        for (const threadId of threadIds) stays.set(threadId, error);
      }
      for (const threadId of threadIds) {
        const error = stays.get(threadId);
        // Not moved now: its side-file entry keeps it in that Inbox's list, and the next start's fold tries again.
        if (stays.has(threadId)) process.stderr.write(`plannotator inbox: thread ${threadId} stays where it is for now: ${error instanceof Error ? error.message : String(error)}\n`);
        else state.threadMoved(threadId, inbox);
      }
    }
  };
  const placedElsewhere = (root: InboxMessage, inbox: string): string => {
    if (inbox !== INBOX_FIRST_ID && options.placeThreads && options.heldIn) {
      placedNow.set(root.id, inbox);
      if (!settleQueued) {
        settleQueued = true;
        setImmediate(settlePlaced);
      }
    }
    return inbox;
  };

  const place = (root: InboxMessage): string | null => {
    if (!on()) return null;
    if (root.author.kind !== "agent") return placedElsewhere(root, asked ?? lastShown());
    const session = root.author.session?.trim() || null;
    if (!session) return placedElsewhere(root, lastShown());
    // A deleted Inbox is never written again (a session bound to it is placed by the ladder once more). An id not
    // known here yet (a linked computer's) is kept, as Move to Inbox… keeps it.
    const alive = (id: string | undefined): id is string => id !== undefined && !state.isDeleted(id);
    const fixed = state.sessionInbox(session);
    if (alive(fixed)) return placedElsewhere(root, fixed);
    // A conversation that goes on under a new id keeps its ancestor's Inbox.
    const inherited = (options.continuesOf?.(session) ?? []).map((old) => state.sessionInbox(old)).find(alive);
    const inbox = inherited ?? lastShown();
    state.bindSession(session, inbox);
    return placedElsewhere(root, inbox);
  };
  store.placeNewThreads(place);

  /**
   * Write a thread the person starts from the window in the Inbox its request names (`inbox`, by form only; none: the
   * Inbox the person last had in front of them). The live session it goes to, when it has no Inbox yet, takes it too.
   */
  const startIn = <T extends { message: InboxMessage }>(inbox: unknown, start: () => T): T => {
    if (!on()) return start();
    // A window still showing an Inbox deleted elsewhere: the ladder, not the tombstone.
    asked = isInboxBoxId(inbox) && !state.isDeleted(inbox) ? inbox : null;
    try {
      const result = start();
      const session = result.message.to?.session;
      if (session && !session.startsWith("launch:")) state.bindSession(session, state.inboxOf(result.message.thread_id));
      return result;
    } finally {
      asked = null;
    }
  };

  /**
   * A thread the person starts from no window (plan §4.1 rung 2): live review's goes with the agent it is sent to, in the
   * Inbox that session is in, so the review sits beside that agent's work; a session in none: the Inbox last in front.
   */
  const startWithSession = <T extends { message: InboxMessage }>(session: string, start: () => T): T => {
    if (!on()) return start();
    const bound = state.sessionInbox(session);
    return startIn(bound !== undefined && !state.isDeleted(bound) ? bound : undefined, start);
  };

  /**
   * A thread the Inbox starts on its own for a project (pull-risk's auto-start; plan §4.1 rungs 4-6): the project's only
   * Inbox; else the Inbox last in front when the project is in it, so its PR stays in the Reviews the person reads; else
   * the first Inbox (in order) the project is in. In none: the Inbox last in front. `holds`: the project is in that Inbox.
   */
  const startForProject = <T extends { message: InboxMessage }>(holds: (inbox: string) => boolean, start: () => T): T => {
    if (!on()) return start();
    const having = state.list().map((def) => def.id).filter(holds);
    const last = lastShown();
    return startIn(having.length === 1 ? having[0] : having.length === 0 || having.includes(last) ? last : having[0], start);
  };

  /**
   * Whether a thread is in the Inbox shown (`current`): the one rule the list's rows and the reads beside it (Archived,
   * Decide, Activity) are scoped by. None shown (no `?inbox=`, or off): null, every Inbox's.
   */
  const inShown = (current: string | null): ((threadId: string) => boolean) | null => {
    if (current === null) return null;
    const ids = known();
    return (threadId) => inboxOfThread(threadId, ids) === current;
  };

  /** The rows of one Inbox. */
  const scope = <R extends Pick<InboxListRow, "thread_id">>(rows: readonly R[], current: string): R[] => {
    const keep = inShown(current) ?? (() => true);
    return rows.filter((row) => keep(row.thread_id));
  };

  /** A linked machine's threads read as the first Inbox's: a read of the Inbox shown asks them only for the first (or none named). */
  const readsFar = (current: string | null): boolean => current === null || current === INBOX_FIRST_ID;

  /**
   * The list model's `projects` for the Inbox shown: every project stays (Settings, Board and Combine read them all), and
   * its counts are of that Inbox's rows, so the sidebar lists the projects with something in it. A linked machine's
   * projects only with the first Inbox shown (its rows read as the first's). No Inbox asked: every Inbox's, as before.
   */
  const projectsIn = <P, F>(own: readonly InboxListRow[], current: string | null, folders: (rows: readonly InboxListRow[]) => P[], far: () => F[]): { own: P[]; far: F[] } => ({
    own: folders(current === null ? own : scope(own, current)),
    far: readsFar(current) ? far() : [],
  });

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
    return { current, list: state.list().map((def) => ({ ...def, ...inboxWaitsOf(sectionsOf(by.get(def.id) ?? [])) })) };
  };

  /** The Inbox a window's list read names (`?inbox=`; unknown: the first), or null: every Inbox's rows (and off). */
  const shownOf = (url: URL): string | null => {
    const value = url.searchParams.get("inbox");
    return value === null || !on() ? null : inboxOf(value, known());
  };

  /** The Inbox a project's batch (Mark all as read, Archive all) is limited to: the one its body names, else every one. */
  const batchOf = (body: Record<string, unknown>): string | "all" => (on() && isInboxBoxId(body.inbox) ? inboxOf(body.inbox, known()) : "all");

  /** A focused window's report (`POST /api/inbox/window` `used`) names the Inbox it shows: kept as the one last in front. */
  const noteShown = (body: Record<string, unknown>): void => {
    if (on() && body.used === true && isInboxBoxId(body.inbox)) state.setLastShown(body.inbox);
  };

  const route = async (req: Request, url: URL): Promise<Response | null> => {
    if (!on()) return null;
    const one = INBOX_ONE_PATH.exec(url.pathname);
    const move = INBOX_THREAD_INBOX_PATH.exec(url.pathname);
    if (!one && !move && url.pathname !== INBOX_INBOXES_PATH) return null;
    if (req.method === "GET" && url.pathname === INBOX_INBOXES_PATH) {
      const thread = url.searchParams.get("thread");
      const root = thread ? (options.holderOf?.(thread) ?? store).message(thread) : null;
      return json({ inboxes: state.list(), ...(thread && root && root.id === root.thread_id ? { thread_inbox: inboxOfThread(thread) } : {}) });
    }
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    const refused = options.refuseCrossSite?.(req);
    if (refused) return refused;
    const body = await options.readBody(req);
    if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    if (move) {
      const threadId = move[1]!;
      const to = body.inbox;
      // By form only: an id not known here yet is kept (see the head of this file).
      if (!isInboxBoxId(to)) throw new InboxError("validation_error", "inbox: the id of an Inbox.", { field: "inbox" });
      if (options.moveThread && options.heldIn) {
        // Only into an Inbox this computer has: a store is never made from an id it does not know.
        if (to !== INBOX_FIRST_ID && !state.live().has(to)) throw new InboxError("inbox_not_found", "No such Inbox.", { field: "inbox" });
        // The thread's records move into that Inbox's store (shared/inbox/move.ts; `thread_not_found` when none holds
        // it): its store is then where its Inbox is read. The change tells the windows (`event: inboxes`).
        const from = inboxOfThread(threadId);
        options.moveThread(threadId, to);
        state.threadMoved(threadId, from);
        return json({ thread_id: threadId, inbox: inboxOfThread(threadId) });
      }
      if (options.moveThread) options.moveThread(threadId, to);
      else {
        const root = store.message(threadId);
        if (!root || root.id !== root.thread_id) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
      }
      // No stores: the side file says where the thread is, and its change tells the windows.
      state.setThread(threadId, to);
      return json({ thread_id: threadId, inbox: inboxOfThread(threadId) });
    }
    if (one) {
      const id = one[1]!;
      if (body.deleted === true) {
        if (id === INBOX_FIRST_ID) throw new InboxError("validation_error", "The first Inbox stays.", { field: "deleted" });
        // Deleting one already gone (another window's Delete) changes nothing.
        if (known().has(id)) state.delete(id);
        return json({ inboxes: state.list() });
      }
      const current = state.list().find((def) => def.id === id);
      if (!current) throw new InboxError("inbox_not_found", "No such Inbox.", { field: "id" });
      const name = body.name === undefined ? current.name : cleanInboxName(body.name);
      if (!name) throw new InboxError("validation_error", "name: one line of words.", { field: "name" });
      if (body.colour !== undefined && !isInboxColour(body.colour)) throw new InboxError("validation_error", `colour: one of ${INBOX_COLOURS.join(", ")}.`, { field: "colour" });
      const next = state.update(id, { name, ...(isInboxColour(body.colour) ? { colour: body.colour } : {}) });
      return json({ inbox: next, inboxes: state.list() });
    }
    if (body.order !== undefined) {
      const order = body.order;
      if (!Array.isArray(order) || !order.every(isInboxBoxId)) throw new InboxError("validation_error", "order: Inbox ids, in order.", { field: "order" });
      state.reorder(order as string[]);
      return json({ inboxes: state.list() });
    }
    const name = cleanInboxName(body.name);
    if (!name) throw new InboxError("validation_error", "name: one line of words.", { field: "name" });
    if (!isInboxColour(body.colour)) throw new InboxError("validation_error", `colour: one of ${INBOX_COLOURS.join(", ")}.`, { field: "colour" });
    const created = state.create(name, body.colour, inboxId("box"));
    return json({ inbox: created, inboxes: state.list() }, 201);
  };

  return { route, scope, inShown, readsFar, projectsIn, wire, inboxOfThread, known, place, startIn, startWithSession, startForProject, shownOf, batchOf, noteShown, on };
}
