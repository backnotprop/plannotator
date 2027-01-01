/**
 * Several Inboxes across the person's linked computers (docs/agent-guides/inbox-several.md, "Linked computers").
 *
 * - The set of Inboxes is one, merged with no clocks (inbox-set.ts). It goes in the list each computer reads of the other
 *   (`inbox_set`), and with every write that names an Inbox, so that computer always knows it.
 * - Which Inbox a thread or an agent is in is written by its own computer alone. A move pressed here goes there through
 *   the window's forward (`POST threads/inbox`), held while it is away; what a move here means for a coordinator's threads
 *   and for agents there goes as this Inbox's own write (`POST inbox-follow`, a machine's token only).
 * - Only with `inboxMultipleInboxes` on at both ends (the mark `inboxes`). Things of a computer without it are in the first.
 */
import { INBOX_LINKED_MARKS, type InboxAgentsGroup, type InboxInitiative, type InboxLinkedMark, type InboxListRow } from "@plannotator/core/inbox-types";
import { INBOX_FIRST_ID, isInboxBoxId, readInboxSet, type InboxBoxId, type InboxScope, type InboxSet } from "@plannotator/shared/inbox/inbox-set";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { OutboxEntry } from "./inbox-outbox";
import { rowsPlaced } from "./inbox-several";

type InboxFollow = Parameters<InboxStore["inboxes"]["followed"]>[0];

export const INBOXES_MARK: InboxLinkedMark = "inboxes";
/** The door route of this Inbox's own writes to a linked computer about a move or a message. */
export const INBOX_FOLLOW_ROUTE = "inbox-follow";
const MOVE_ROUTE = "threads/inbox";
const AGENT_ROUTE = "agents/inboxes";

export const isInboxPlaceRoute = (route: string): boolean => route === MOVE_ROUTE || route === AGENT_ROUTE || route === INBOX_FOLLOW_ROUTE;

/** The marks this Inbox says: `inboxes` only while the switch is on. */
export const linkedMarks = (store: InboxStore): readonly InboxLinkedMark[] => (store.inboxes.on() ? INBOX_LINKED_MARKS : INBOX_LINKED_MARKS.filter((mark) => mark !== INBOXES_MARK));

interface FarMarks {
  marks: readonly string[];
}

/** The Inbox a linked computer is asked for: "all" for no filter, null when none of it can be there. */
export function farInbox(list: FarMarks | null | undefined, inbox: InboxScope): InboxScope | null {
  if (inbox === "all" || list?.marks.includes(INBOXES_MARK)) return inbox;
  return inbox === INBOX_FIRST_ID ? "all" : null;
}

/** What a linked computer's list says, as this Inbox reads it. */
interface FarList extends FarMarks {
  rows: (InboxListRow & { machine: string })[];
  tags: InboxInitiative[];
  agents: InboxAgentsGroup | null;
}

interface Move {
  move: string;
  undo?: string;
  ids?: readonly string[];
  inbox?: InboxBoxId;
  from?: InboxBoxId;
}

function moveOf({ route, body }: Pick<OutboxEntry, "route" | "body">): Move | null {
  if (!isInboxPlaceRoute(route) || typeof body.move !== "string") return null;
  if (typeof body.undo === "string") return { move: body.move, undo: body.undo };
  const ids = route === MOVE_ROUTE ? (body.items as { id: string }[] | undefined)?.map((item) => item.id) : (body.along as string[] | undefined);
  return ids && isInboxBoxId(body.inbox) ? { move: body.move, ids, inbox: body.inbox, ...(isInboxBoxId(body.from) ? { from: body.from } : {}) } : null;
}

/** Where a move that landed took each thread from, as that computer answered. */
const answeredFrom = (settled: readonly OutboxEntry[], undone: string): Map<string, InboxBoxId> =>
  new Map(
    settled.flatMap(({ body, answer }) => {
      const moved = body.move === undone ? (answer as { moved?: { id: string; from: InboxBoxId }[] } | null)?.moved : null;
      return Array.isArray(moved) ? moved.map(({ id, from }) => [id, from] as const) : [];
    }),
  );

/** The parts of a write that name an Inbox: itself, and the message a Send later holds. */
const naming = (body: Record<string, unknown>): Record<string, unknown>[] =>
  [body, body.request].filter((one): one is Record<string, unknown> => one !== null && typeof one === "object" && isInboxBoxId((one as Record<string, unknown>).inbox));

export function createInboxesLinked(deps: {
  store: InboxStore;
  tell: () => void;
  /** The introduction to several Inboxes (reveals.ts `inboxes`): shown on one computer, it is shown on all. */
  intro: { shownAt: () => string | undefined; shownThere: (at: string) => void };
}) {
  const { inboxes } = deps.store;
  const here = (inbox: unknown): InboxBoxId => (isInboxBoxId(inbox) ? inboxes.means(inbox) : INBOX_FIRST_ID);
  /** What was last merged from each computer, over which set of this one's. */
  const taken = new Map<string, { said: InboxSet; own: InboxSet }>();
  const known = () => ({ inbox_set: inboxes.places.shared() });

  return {
    on: (): boolean => inboxes.on(),

    /** What this Inbox's list tells a linked computer. */
    wire: (): { inbox_set?: InboxSet; inboxes_intro?: string } => {
      if (!inboxes.on()) return {};
      const set = inboxes.places.shared(), shownAt = deps.intro.shownAt();
      return { ...(Object.keys(set.inboxes).length > 0 || set.order ? { inbox_set: set } : {}), ...(shownAt ? { inboxes_intro: shownAt } : {}) };
    },

    introduced(shownAt: string | null): void {
      if (shownAt && inboxes.on() && !deps.intro.shownAt()) deps.intro.shownThere(shownAt);
    },

    /** A linked computer's set joins this one's. */
    take(machine: string, said: unknown): void {
      if (!inboxes.on() || !said) return;
      const own = inboxes.places.shared();
      const last = taken.get(machine);
      if (last && last.said === said && last.own === own) return;
      if (inboxes.places.take(readInboxSet(said), () => deps.store.threadIds("all"))) deps.tell();
      taken.set(machine, { said: said as InboxSet, own: inboxes.places.shared() });
    },

    /** Changes whenever a linked computer's list would read otherwise here with nothing new said there. */
    reading: (): unknown => (inboxes.said() ? inboxes.places.shared() : null),

    /** Its list with each row, tag and agent in the Inbox it is in here, and the held moves drawn. */
    list<L extends FarList>(list: L, writes: readonly OutboxEntry[], settled: () => readonly OutboxEntry[]): L {
      const marked = list.marks.includes(INBOXES_MARK);
      if (!inboxes.said()) return marked ? { ...list, rows: rowsPlaced(list.rows, null) } : list;
      const at = new Map<string, { inbox: InboxBoxId; moved: string | null }>();
      const was = new Map<string, InboxBoxId>();
      const rows = new Map(list.rows.map((row) => [row.thread_id, row]));
      const stands = (row: InboxListRow) => at.get(row.thread_id) ?? { inbox: here(row.inbox), moved: row.moved ?? null };
      for (const write of writes) {
        const move = moveOf(write);
        if (!move) continue;
        if (move.undo) {
          const from = answeredFrom(settled(), move.undo);
          for (const row of list.rows) {
            const back = was.get(`${move.undo} ${row.thread_id}`) ?? from.get(row.thread_id);
            if (back && stands(row).moved === move.undo) at.set(row.thread_id, { inbox: here(back), moved: move.move });
          }
        } else {
          for (const id of move.ids!) {
            const row = rows.get(id);
            const now = row && stands(row);
            if (!now || now.moved === move.move || (move.from && now.inbox !== here(move.from))) continue;
            was.set(`${move.move} ${id}`, now.inbox);
            at.set(id, { inbox: here(move.inbox), moved: move.move });
          }
        }
      }
      const ticks = writes.filter(({ route }) => route === AGENT_ROUTE);
      const agentOf = ({ inboxes_kept, ...agent }: InboxAgentsGroup["agents"][number]) => {
        const said = inboxes_kept ?? agent.inboxes;
        let all = said?.length ? said.filter(isInboxBoxId) : [INBOX_FIRST_ID];
        for (const { body } of ticks) {
          if (body.session !== agent.session || !isInboxBoxId(body.inbox)) continue;
          const rest = all.filter((one) => here(one) !== here(body.inbox));
          if (body.in === true) all = [...rest, body.inbox];
          else if (rest.length > 0) all = rest;
        }
        const shown = [...new Set(all.map(here))];
        return { ...agent, inboxes: shown, ...(all.every((one) => here(one) === one) ? {} : { inboxes_kept: all }) };
      };
      return {
        ...list,
        rows: rowsPlaced(list.rows, stands),
        tags: list.tags.map(({ inbox, ...tag }) => (here(inbox) === INBOX_FIRST_ID ? tag : { ...tag, inbox: here(inbox) })),
        agents: list.agents && { ...list.agents, agents: list.agents.agents.map(agentOf), ...(list.agents.past_cap ? { past_cap: list.agents.past_cap.map(agentOf) } : {}) },
      };
    },

    /** Rows a linked computer answers apart from its list (archived threads, routines, super threads). */
    placed: <R extends object>(rows: readonly (R & { inbox?: unknown })[]): (R & { inbox?: string })[] => {
      const said = inboxes.said();
      return rows.map(({ inbox, ...row }) => ({ ...row, ...(said ? { inbox: here(inbox) } : {}) }) as R & { inbox?: string });
    },

    /** Whether a write held for a linked computer is one that computer must keep several Inboxes for. */
    names: ({ route, body }: Pick<OutboxEntry, "route" | "body">): boolean => isInboxPlaceRoute(route) || naming(body).length > 0,

    /**
     * The person's write as a linked computer takes it: one that names an Inbox carries the set. A computer that keeps no
     * Inboxes has only the first; a write for another is refused, never dropped there without a word. Asked before one is
     * held, and again as it leaves, since that computer's list may not have been read yet, or its switch was changed.
     */
    outgoing(list: FarMarks | null | undefined, name: string, route: string, body: Record<string, unknown>): void {
      const all = naming(body);
      if (list && !list.marks.includes(INBOXES_MARK)) {
        if (isInboxPlaceRoute(route) || all.some((one) => here(one.inbox) !== INBOX_FIRST_ID)) throw new InboxError("machine_needs_update", `${name} has only one Inbox: it runs an older Plannotator, or has several Inboxes off. Nothing changed.`);
        for (const one of all) delete one.inbox;
        delete body.inbox_set;
      } else if (all.length > 0) Object.assign(body, known());
    },

    /** This Inbox's own word about a move or a message, with the set. */
    follow: (ask: InboxFollow): Record<string, unknown> => ({ ...ask, ...known() }),

    /** That word from a linked computer. */
    followed(body: Record<string, unknown>): { ok: true } {
      if (!inboxes.on()) throw new InboxError("inboxes_off", "Several Inboxes are off on this computer.");
      const ids = (value: unknown) => (Array.isArray(value) && value.every((id) => typeof id === "string") ? (value as string[]) : undefined);
      const text = (value: unknown) => (typeof value === "string" && value.length <= 200 ? value : undefined);
      const joins = body.joins && typeof body.joins === "object" ? Object.entries(body.joins).filter((one): one is [string, InboxBoxId[]] => Array.isArray(one[1]) && one[1].every(isInboxBoxId)) : [];
      const tell = body.tell && typeof body.tell === "object" ? Object.entries(body.tell).filter((one): one is [string, string[]] => ids(one[1]) !== undefined) : [];
      inboxes.followed({
        move: text(body.move),
        undo: text(body.undo),
        ...(isInboxBoxId(body.inbox) ? { inbox: body.inbox } : {}),
        ...(isInboxBoxId(body.from) ? { from: body.from } : {}),
        along: ids(body.along),
        joins: Object.fromEntries(joins),
        ...(tell.length > 0 ? { tell: Object.fromEntries(tell) } : {}),
        by_person: text(body.by_person),
      });
      deps.tell();
      return { ok: true };
    },
  };
}

export type InboxesLinked = ReturnType<typeof createInboxesLinked>;
