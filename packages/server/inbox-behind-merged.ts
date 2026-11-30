/**
 * Fallen behind across linked computers (mark `behind`; docs/agent-guides/inbox-machines.md, "Fallen behind on a
 * linked computer's thread"). The rule is evaluated where the thread lives: that computer has the PR reader, the
 * checklists and its sessions' liveness. `GET /api/inbox/behind?machines=1` is this Inbox's rows, then each online
 * linked computer's, read through its door (`GET behind`, a machine's token only), each far row with `machine` and
 * `machine_name`; the count is the rule's count over all of them. Nudge, Nudge all and Resume on a far row go there
 * through the forward (rule 8, `now`: a press in this window, sent while that computer is online, never held), and
 * that computer checks each thread again as it does for its own window.
 *
 * Mirrors decision mode's merged read (inbox-decisions-merged.ts), with one difference: a computer that is not online
 * now lists nothing, so no row is shown that a press could not reach. Online but slow or failing, the rows it last
 * gave stand. One without the mark (an older Plannotator) is never asked: its threads are not listed, and nothing says
 * so.
 *
 * Pure but `read`, which asks each computer's door.
 */

import { isInboxId } from "@plannotator/core/inbox-types";
import { behindCount, behindOrder, type BehindVerdict } from "@plannotator/shared/inbox/behind";

/** The mark a linked computer's list carries when its door answers `GET behind` and `POST behind/nudge`. */
export const BEHIND_MARK = "behind";

/** How long the merged read waits for one computer; past it, what that computer last gave. */
export const FAR_BEHIND_WAIT_MS = 2_000;

/** A row as the merged read gives it: a far one names its computer. */
export type MergedBehindRow = BehindVerdict & { machine?: string; machine_name?: string };

/** The part of a linked computer's line the merged read goes through. */
export interface BehindPeer {
  id: string;
  state: string;
  list: { marks: readonly string[] } | null;
  request(route: string, search: string, init: { method: "GET"; headers: Record<string, string>; timeoutMs?: number; signal?: AbortSignal }): Promise<Response>;
}

const ACTIONS = new Set(["nudge", "nudged", "stuck", "resume", "none"]);
const KINDS = new Set(["pr", "steps", "done"]);

/** A far door's `behind` rows, picked by shape: each that reads as a verdict, with its computer. */
export function farBehindOf(machine: string, name: string, body: unknown): MergedBehindRow[] {
  const list = body && typeof body === "object" ? (body as { rows?: unknown }).rows : undefined;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) => {
    const r = entry as Partial<BehindVerdict> | null;
    const ok =
      !!r &&
      typeof r === "object" &&
      isInboxId("msg", r.id) &&
      typeof r.name === "string" &&
      typeof r.quietMs === "number" &&
      Number.isFinite(r.quietMs) &&
      typeof r.age === "string" &&
      typeof r.reason === "string" &&
      typeof r.ended === "boolean" &&
      typeof r.nudged === "number" &&
      typeof r.action === "string" &&
      ACTIONS.has(r.action) &&
      !!r.signal &&
      typeof r.signal === "object" &&
      KINDS.has((r.signal as { kind?: string }).kind ?? "") &&
      (r.agent === null || (!!r.agent && typeof r.agent === "object" && typeof r.agent.name === "string"));
    return ok ? [{ ...(r as BehindVerdict), machine, machine_name: name }] : [];
  });
}

/**
 * This Inbox's rows, then each linked computer's, in the rule's order (the live ones by how long they have been
 * quiet, the ended ones last). A far row of a thread this store holds is passed over, and an id is listed once.
 * `auto`: "Nudge on its own" is on (one switch for every linked computer), counted as `behindCount` does.
 */
export function mergeBehind(own: readonly BehindVerdict[], far: readonly (readonly MergedBehindRow[])[], holds: (threadId: string) => boolean, auto = false): { count: number; rows: MergedBehindRow[] } {
  const rows: MergedBehindRow[] = [...own];
  const seen = new Set(own.map((r) => r.id));
  for (const list of far) {
    for (const r of list) {
      if (seen.has(r.id) || holds(r.id)) continue;
      seen.add(r.id);
      rows.push(r);
    }
  }
  rows.sort(behindOrder);
  return { count: behindCount(rows, auto), rows };
}

/** Each online linked computer's rows that take the mark, read now while it answers, else the last it gave. */
export function createFarBehind(peers: () => Iterable<BehindPeer>, nameOf: (id: string) => string, waitMs = FAR_BEHIND_WAIT_MS) {
  const kept = new Map<string, MergedBehindRow[]>();
  /** One read in flight per computer, shared by every window's read meanwhile. */
  const inFlight = new Map<string, Promise<void>>();
  /** Bumped by `forget`: a read begun before it may carry rows from before a press, so it keeps nothing. */
  const epoch = new Map<string, number>();
  const refresh = (peer: BehindPeer): Promise<void> => {
    const running = inFlight.get(peer.id);
    if (running) return running;
    const began = epoch.get(peer.id) ?? 0;
    const current = () => (epoch.get(peer.id) ?? 0) === began;
    const run = async (): Promise<void> => {
      // Past this, `read` is set and in flight: a request that throws at once still ends here, not before.
      await Promise.resolve();
      try {
        // `timeoutMs` stops at the answer's headers: this signal covers its body too.
        const response = await peer.request("behind", "", { method: "GET", headers: {}, timeoutMs: waitMs, signal: AbortSignal.timeout(waitMs) });
        // The route is gone there (an Inbox that lost it): none of its threads is listed.
        if (response.status === 404) {
          if (current()) kept.delete(peer.id);
          return;
        }
        if (!response.ok) return;
        const rows = farBehindOf(peer.id, nameOf(peer.id), await response.json());
        if (current()) kept.set(peer.id, rows);
      } catch {
        // Slow or broken: what it last gave stands while it is online.
      } finally {
        if (inFlight.get(peer.id) === read) inFlight.delete(peer.id);
      }
    };
    const read = run();
    inFlight.set(peer.id, read);
    return read;
  };
  return {
    /**
     * Every online linked computer that takes the mark, in link order; an older one is never asked and one away lists
     * nothing. A computer read before is answered from what it last gave at once and read again behind it; only its
     * first read waits, at most `waitMs`.
     */
    async read(): Promise<MergedBehindRow[][]> {
      const asked = [...peers()].filter((peer) => peer.state === "online" && peer.list?.marks.includes(BEHIND_MARK));
      await Promise.all(
        asked.map(async (peer) => {
          const read = refresh(peer);
          if (!kept.has(peer.id)) await Promise.race([read, new Promise((done) => setTimeout(done, waitMs))]);
        }),
      );
      return asked.map((peer) => kept.get(peer.id) ?? []);
    },
    /**
     * A press was taken there (a forwarded `behind/nudge` answered OK): what it last gave, and any read begun before,
     * are from before the press, so the next read waits on a new one (at most `waitMs`).
     */
    forget(machine: string): void {
      epoch.set(machine, (epoch.get(machine) ?? 0) + 1);
      kept.delete(machine);
      inFlight.delete(machine);
    },
  };
}
