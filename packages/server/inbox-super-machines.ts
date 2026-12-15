/**
 * Super threads across linked computers (docs/agent-guides/inbox-super-threads.md, "Linked computers and the phone").
 * A super thread lives, polls and starts its agents on the computer that made it, as a routine does
 * (inbox-scheduled-machines.ts); the window's merged read (`GET /api/inbox/super?machines=1`) lists every linked
 * computer's super threads beside this one's, each row with `machine`, read through that computer's door (`GET super`).
 * An away computer's rows are the last ones it gave (kept in memory); a computer without the `super` mark (an older
 * Plannotator) is never asked and lists nothing. Its Composio key never leaves it: no route of its door returns it.
 *
 * A change the person made that waits in this Inbox's outbox for that computer (an edit, a turn, a delete) is laid on
 * its rows until that computer takes or refuses it, read from the outbox each time.
 */
import type { HeldRoutineWrite, RoutinesPeer } from "./inbox-scheduled-machines";

/** The mark a linked computer's list carries when its door answers its super threads (`INBOX_LINKED_MARKS`). */
export const SUPER_MARK = "super";
/** How long the merged read waits for one computer before it shows what that computer last gave. */
export const FAR_SUPERS_WAIT_MS = 2_500;

type Row = Record<string, unknown> & { id: string; name: string };

/** One linked computer's super threads, as the merged read answers them. */
export interface FarSupers {
  machine: string;
  /** Its Super threads switch is on. */
  on: boolean;
  /** Its rows are the last it gave, not read now (away, slow, or failing). */
  away: boolean;
  /** When it last gave them (ISO). */
  read_at: string;
  rows: (Row & { machine: string })[];
  /** Its counts by super thread id. */
  counts: Record<string, unknown>;
  /** Its own GitHub connection and the modes it takes: what its settings show (never a key). */
  github: unknown;
  modes: unknown;
}

const SUPER_ID = /^sch_[A-Za-z0-9_-]{1,80}$/;
const HELD_ROUTE = /^super\/(sch_[A-Za-z0-9_-]{1,80})(?:\/(on|off|delete|restore))?$/;
/** The fields an edit (`POST super/:id`) changes that a row shows. */
const EDIT_FIELDS = ["name", "icon", "triggers", "grouping", "reach", "reader", "prompt", "apps", "agent", "model", "effort", "start_in", "folder"] as const;

/** Rows with the person's held writes laid on, in the order they were made: an edit's fields, a turn, a delete and its Undo. */
export function withHeldSupers<R extends Row>(rows: readonly R[], held: readonly HeldRoutineWrite[]): R[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const gone = new Set<string>();
  for (const write of held) {
    const m = HELD_ROUTE.exec(write.route);
    const row = m ? byId.get(m[1]!) : undefined;
    if (!m || !row) continue;
    if (m[2] === "delete") gone.add(row.id);
    else if (m[2] === "restore") gone.delete(row.id);
    else if (m[2] === "on" || m[2] === "off") byId.set(row.id, { ...row, enabled: m[2] === "on" });
    else {
      const change = Object.fromEntries(EDIT_FIELDS.filter((field) => write.body[field] !== undefined).map((field) => [field, write.body[field]]));
      byId.set(row.id, { ...row, ...change });
    }
  }
  return [...byId.values()].filter((row) => !gone.has(row.id));
}

/** A far answer's rows, each a super thread with a plain id, named as that computer's. */
export function farSuperRows(machine: string, input: unknown): (Row & { machine: string })[] {
  const rows = (input as { super?: unknown } | null)?.super;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => (row && typeof row === "object" && typeof (row as Row).id === "string" && SUPER_ID.test((row as Row).id) && typeof (row as Row).name === "string" ? [{ ...(row as Row), machine }] : []));
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** The linked computers' super threads, each read now while it answers, else the last it gave. */
export function createFarSupers(peers: () => Iterable<RoutinesPeer>, heldOn: (machine: string) => readonly HeldRoutineWrite[] = () => [], now: () => Date = () => new Date()) {
  const kept = new Map<string, Omit<FarSupers, "away">>();
  const shown = (one: Omit<FarSupers, "away">, away: boolean): FarSupers => {
    const held = heldOn(one.machine);
    return { ...one, away, rows: held.length > 0 ? withHeldSupers(one.rows, held) : one.rows };
  };
  const readOne = async (peer: RoutinesPeer): Promise<FarSupers | null> => {
    const had = kept.get(peer.id) ?? null;
    const away = () => (had ? shown(had, true) : null);
    if (peer.state !== "online") return away();
    try {
      const response = await peer.request("super", "", { method: "GET", headers: {}, timeoutMs: FAR_SUPERS_WAIT_MS });
      const body = record(await response.json().catch(() => null));
      const read_at = now().toISOString();
      let next: Omit<FarSupers, "away">;
      // Switched off there, its door has no such route (hidden stays hidden): listed as off, no rows.
      if (response.status === 404) next = { machine: peer.id, on: false, read_at, rows: [], counts: {}, github: null, modes: null };
      else if (response.ok) next = { machine: peer.id, on: true, read_at, rows: farSuperRows(peer.id, body), counts: record(body.counts), github: record(body.sources).github ?? null, modes: body.modes ?? null };
      else return away();
      kept.set(peer.id, next);
      return shown(next, false);
    } catch {
      return away();
    }
  };
  return {
    /** Every linked computer that takes super threads, in link order; one that never answered is left out. */
    async read(): Promise<FarSupers[]> {
      const asked = [...peers()].filter((peer) => peer.list?.marks.includes(SUPER_MARK));
      const known = new Set(asked.map((peer) => peer.id));
      for (const id of kept.keys()) if (!known.has(id)) kept.delete(id);
      return (await Promise.all(asked.map(readOne))).filter((one): one is FarSupers => one !== null);
    },
  };
}
