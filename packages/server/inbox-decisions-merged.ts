/**
 * Decision mode across linked computers (mark `decisions`; docs/agent-guides/inbox-machines.md, "Decision mode on a
 * linked computer's thread"). A thread's decisions live on the computer whose agent asked them, as the thread does:
 * `GET /api/inbox/decisions?machines=1` is this Inbox's decisions, then each linked computer's, read through its door
 * (`GET decisions`, a machine's token only), each far one with `machine`. So a linked computer's thread shows "Decide
 * these N" and its dialog, and every answer goes there through the forward and the outbox as the thread's own does.
 *
 * Online, a computer is read now (at most FAR_DECISIONS_WAIT_MS); asleep, slow or failing, the decisions it last gave
 * stand (in memory), so a dialog open on its thread keeps its cards while the picks wait for it. One without the mark
 * (an older Plannotator) is never asked: its threads offer no "Decide these N", and nothing says so.
 *
 * Pure but `read`, which asks each computer's door.
 */

import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import type { InboxCoordinator, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { isInboxId, type InboxDecision } from "@plannotator/core/inbox-types";
import { FAR_READ_MAX_BYTES, readCapped } from "./inbox-far-read-cap";
import { MACHINE_WINDOW_HEADER } from "./inbox-outbox";

/** The mark a linked computer's list carries when its door answers `GET decisions` and its reasons' comment drafts. */
export const DECISIONS_MARK = "decisions";

/** How long the merged read waits for one computer; past it, what that computer last gave. */
export const FAR_DECISIONS_WAIT_MS = 2_000;

/** A decision as the merged read gives it: a far one names its computer (`machine`). */
type MergedDecision = InboxDecision;

/** The part of a linked computer's line the merged read goes through. */
export interface DecisionsPeer {
  id: string;
  state: string;
  list: { marks: readonly string[] } | null;
  /** The threads a held Archive or Mark read closes there: their decisions wait no more (inbox-held-marks.ts). */
  heldClosed?(): ReadonlySet<string>;
  request(route: string, search: string, init: { method: "GET"; headers: Record<string, string>; timeoutMs?: number; signal?: AbortSignal }): Promise<Response>;
}

const DECISION_ID = /^msg_[0-9A-HJKMNP-TV-Z]{26}\/[^/\s]{1,200}$/;

/** A far door's `decisions`, picked by shape: each that reads as a decision, with its computer. */
export function farDecisionsOf(machine: string, body: unknown): MergedDecision[] {
  const list = body && typeof body === "object" ? (body as { decisions?: unknown }).decisions : undefined;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) => {
    const d = entry as Partial<InboxDecision> | null;
    const ok =
      !!d &&
      typeof d === "object" &&
      typeof d.id === "string" &&
      DECISION_ID.test(d.id) &&
      !!d.question &&
      typeof d.question === "object" &&
      !!d.message &&
      isInboxId("msg", d.message.id) &&
      !!d.thread &&
      isInboxId("msg", d.thread.id) &&
      !!d.thread.project &&
      typeof d.thread.project.id === "string" &&
      !!d.session &&
      typeof d.session.key === "string" &&
      !!d.pictures &&
      Array.isArray(d.pictures.inline) &&
      Array.isArray(d.pictures.attachments);
    return ok ? [{ ...(d as InboxDecision), machine }] : [];
  });
}

/**
 * This Inbox's decisions, then each linked computer's in link order. A far decision of a thread this store holds is
 * passed over, an id already listed is listed once, and with a project filter only that project's are kept.
 */
export function mergeDecisions(own: readonly InboxDecision[], far: readonly (readonly MergedDecision[])[], holds: (threadId: string) => boolean, project: string | null): MergedDecision[] {
  const out: MergedDecision[] = [...own];
  const seen = new Set(own.map((d) => d.id));
  for (const decisions of far) {
    for (const d of decisions) {
      if (seen.has(d.id) || holds(d.thread.id) || (project !== null && d.thread.project.id !== project)) continue;
      seen.add(d.id);
      out.push(d);
    }
  }
  return out;
}

/**
 * The all-thread sitting uses the worker's own card, never a second copy in the coordinator chat. A worker's
 * other questions belong to its coordinator, even when they share a message with one it passed up. Permission
 * prompts always need the person. One the coordinator asks in its own words (`as`) is that question's card. The store already omitted answered, replaced and closed cards.
 */
export function personDecisions(decisions: readonly InboxDecision[], coordinators: readonly InboxCoordinator[]): InboxDecision[] {
  const held = new Map<string, InboxCoordinatorThread>();
  for (const c of coordinators) {
    if (c.ended_at) continue;
    for (const entry of c.managed) {
      // A worker stays in the coordinator's panel until released. A newer adoption wins over an old Done.
      if (!entry.released_at && (!entry.done_at || !held.has(entry.thread_id))) held.set(entry.thread_id, entry);
    }
  }
  const passed = new Set<string>();
  for (const entry of held.values()) {
    if (Array.isArray(entry.passed_up)) for (const item of entry.passed_up) if (item?.kind === "question" && !item.as) passed.add(item.id);
  }
  return decisions.filter((d) => !held.has(d.thread.id) || passed.has(d.id) || isInboxPermissionSession(d.session.session));
}

/** What a computer last gave: its decisions, and of the workers it was asked for, those snoozed there. */
interface FarKept {
  /** The workers it was asked for, as one key: a read for others waits for its own answer as a first read does. */
  key: string;
  decisions: MergedDecision[];
  snoozed: ReadonlySet<string>;
}

/** The workers a far door's read says it lists though snoozed there (`snoozed_workers`). */
function farSnoozedOf(body: unknown): Set<string> {
  const list = body && typeof body === "object" ? (body as { snoozed_workers?: unknown }).snoozed_workers : undefined;
  return new Set(Array.isArray(list) ? list.filter((id): id is string => typeof id === "string" && isInboxId("msg", id)) : []);
}

/**
 * Each linked computer's decisions, read now while it answers, else the last it gave.
 *
 * `workersOf` (the `coordinator` switch, docs/agent-guides/inbox-coordinator.md): the threads that computer's own
 * coordinators hold. Each is asked for there (`worker=`, a machine's window read), so a worker snoozed there still lists
 * its decisions, as a coordinator's own window has them; they reach a read only for the workers it asks for itself.
 */
export function createFarDecisions(peers: () => Iterable<DecisionsPeer>, waitMs = FAR_DECISIONS_WAIT_MS, workersOf: (machine: string) => readonly string[] = () => []) {
  const kept = new Map<string, FarKept>();
  /** One read in flight per computer and workers asked, shared by every window's read meanwhile. */
  const inFlight = new Map<string, Promise<void>>();
  /** The workers last asked of each computer: an answer for an older set never replaces a newer one's. */
  const latest = new Map<string, string>();
  const refresh = (peer: DecisionsPeer, workers: readonly string[], key: string): Promise<void> => {
    const flight = `${peer.id}\n${key}`;
    const running = inFlight.get(flight);
    if (running) return running;
    const read = (async () => {
      try {
        const search = workers.length ? `?${workers.map((id) => `worker=${encodeURIComponent(id)}`).join("&")}` : "";
        const headers: Record<string, string> = workers.length ? { [MACHINE_WINDOW_HEADER]: "1" } : {};
        const response = await peer.request("decisions", search, { method: "GET", headers, timeoutMs: waitMs, signal: AbortSignal.timeout(waitMs) });
        if (response.status === 404) {
          kept.delete(peer.id);
          return;
        }
        if (!response.ok) return;
        const text = await readCapped(response, FAR_READ_MAX_BYTES);
        if (text === null) return;
        const body = JSON.parse(text);
        if (latest.get(peer.id) !== key) return;
        kept.set(peer.id, { key, decisions: farDecisionsOf(peer.id, body), snoozed: farSnoozedOf(body) });
      } catch {
      } finally {
        inFlight.delete(flight);
      }
    })();
    inFlight.set(flight, read);
    return read;
  };
  const readAll = async (asked: ReadonlySet<string>, fresh = false): Promise<{ lists: MergedDecision[][]; snoozed: string[] }> => {
    const list = [...peers()].filter((peer) => peer.list?.marks.includes(DECISIONS_MARK));
    const known = new Set(list.map((peer) => peer.id));
    for (const id of kept.keys()) if (!known.has(id)) kept.delete(id);
    await Promise.all(
      list.map(async (peer) => {
        if (peer.state !== "online") return;
        // A request for the queue should never put the IDs of a thousand workers in the URL.
        const workers = asked.size ? [...new Set(workersOf(peer.id))].filter((id) => asked.has(id)).sort() : [];
        const key = workers.join(",");
        latest.set(peer.id, key);
        // A queue read after a Send, and a Take back's, need the answer now: a read already out may be from before it,
        // so theirs goes after that one. Other reads wait only for a new set of workers.
        const out = fresh ? inFlight.get(`${peer.id}\n${key}`) : undefined;
        const read = out ? out.then(() => refresh(peer, workers, key)) : refresh(peer, workers, key);
        if (fresh || kept.get(peer.id)?.key !== key) await Promise.race([read, new Promise((done) => setTimeout(done, waitMs))]);
      }),
    );
    const snoozed: string[] = [];
    const lists = list.map((peer) => {
      const last = kept.get(peer.id);
      if (!last) return [];
      for (const id of last.snoozed) if (asked.has(id)) snoozed.push(id);
      const closed = peer.heldClosed?.();
      const open = closed?.size ? last.decisions.filter((d) => !closed.has(d.thread.id)) : last.decisions;
      return last.snoozed.size ? open.filter((d) => !last.snoozed.has(d.thread.id) || asked.has(d.thread.id)) : open;
    });
    return { lists, snoozed };
  };
  return {
    /**
     * Every linked computer that takes the mark, in link order; an older one is never asked. A computer read before is
     * answered from what it last gave at once, and read again behind it, so this Inbox's own decisions never wait on
     * one; only the first read of one waits for it, at most `waitMs`.
     */
    async read(): Promise<MergedDecision[][]> {
      return (await readAll(new Set())).lists;
    },
    /**
     * The same, with the decisions of the far workers this read asks for (`worker=`, the window's expanded workers)
     * though snoozed there, and which of them those are (`snoozed_workers`): the person's snooze there stays.
     */
    readWorkers(asked: ReadonlySet<string>, fresh = false): Promise<{ lists: MergedDecision[][]; snoozed: string[] }> {
      return readAll(asked, fresh);
    },
  };
}
