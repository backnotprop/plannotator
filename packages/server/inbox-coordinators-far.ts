/**
 * The `coordinator` switch across linked computers (mark `coordinators`; docs/agent-guides/inbox-coordinator.md,
 * "Linked computers"). A coordinator lives on the computer whose chat it is, as its threads do: this window's read
 * (`GET /api/inbox/coordinators?machines=1`, only while this computer's switch is on) is this Inbox's coordinators,
 * then each linked computer's live ones read through its door (`GET coordinators`, a machine's token only), each with
 * `machine`. A computer read before answers from what it last gave at once and is read again behind it; a read that
 * brings something new calls `changed` (the windows hear `event: coordinators`). Asleep or failing, what it last gave
 * stands; a door 404 (its switch off) is kept as none. One without the mark (an older Plannotator) is never asked, so
 * its coordinator's rows stay ordinary rows here. A far coordinator holds a thread of this computer's only when it started
 * it here (inbox-coordinator-linked.ts).
 */
import type { InboxCoordinator, InboxCoordinatorAskDetails } from "@plannotator/shared/inbox/coordinator-types";
import { isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { askDetailsText, isAskKey } from "@plannotator/shared/inbox/coordinator-asks";
import { goalSourcesOf } from "@plannotator/shared/inbox/coordinator-goal-links";
import { coordinatorThreadIds } from "@plannotator/shared/inbox/coordinator-goal-links";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { FAR_READ_MAX_BYTES, readCapped } from "./inbox-far-read-cap";

export const COORDINATORS_MARK = "coordinators";

/** How long the first read of one computer waits; past it, none until it answers. */
export const FAR_COORDINATORS_WAIT_MS = 2_000;

/** How long a read of one's asks' details may take: nothing waits on it but a tooltip. */
const FAR_ASK_DETAILS_WAIT_MS = 10_000;

/** The part of a linked computer's line the read goes through. */
export interface CoordinatorsPeer {
  id: string;
  state: string;
  list: { marks: readonly string[] } | null;
  request(route: string, search: string, init: { method: "GET"; headers: Record<string, string>; timeoutMs?: number; signal?: AbortSignal }): Promise<Response>;
}

const COORDINATOR_ID = /^coo_[0-9A-HJKMNP-TV-Z]{26}$/;
const THREAD_ID = /^[A-Za-z0-9_]{1,80}$/;
const MACHINE_ID = /^ibx_[0-9A-HJKMNP-TV-Z]{26}$/;

/** A far door's live coordinators, picked by shape, each named as that computer's. */
export function farCoordinatorsOf(machine: string, body: unknown): InboxCoordinator[] {
  const list = body && typeof body === "object" ? (body as { coordinators?: unknown }).coordinators : undefined;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) => {
    const c = entry as Partial<InboxCoordinator> | null;
    const ok =
      !!c &&
      typeof c === "object" &&
      !c.ended_at &&
      typeof c.id === "string" &&
      COORDINATOR_ID.test(c.id) &&
      typeof c.thread_id === "string" &&
      THREAD_ID.test(c.thread_id) &&
      Array.isArray(c.managed) &&
      c.managed.every((m) => !!m && typeof m === "object" && typeof m.thread_id === "string" && THREAD_ID.test(m.thread_id) && (m.machine === undefined || (typeof m.machine === "string" && MACHINE_ID.test(m.machine))));
    return ok ? [{ ...(c as InboxCoordinator), machine }] : [];
  });
}

/** A far door's details of asks, picked by shape: only the keys asked for. */
export function farAskDetailsOf(keys: readonly string[], body: unknown): Record<string, InboxCoordinatorAskDetails> {
  const details = body && typeof body === "object" ? (body as { details?: unknown }).details : undefined;
  if (!details || typeof details !== "object") return {};
  return Object.fromEntries(
    keys.filter(isAskKey).flatMap((key) => {
      const entry = Object.hasOwn(details, key) ? (details as Record<string, Partial<InboxCoordinatorAskDetails> | null>)[key] : null;
      const text = askDetailsText(entry?.text);
      const from = goalSourcesOf(entry?.from);
      return text && typeof entry?.at === "string" ? [[key, { text, at: entry.at, ...(from.length ? { from } : {}) }]] : [];
    }),
  );
}

/**
 * This Inbox's coordinators, then each linked computer's in link order; one whose chat this store holds, or an id
 * already listed, is passed over. Of a far one's entries for threads this store holds, only those it started here stay
 * (`startedHere`, what the thread's own root says), so this window never folds away another thread of this computer's.
 */
export function mergeCoordinators(own: readonly InboxCoordinator[], far: readonly (readonly InboxCoordinator[])[], holds: (threadId: string) => boolean, startedHere: (threadId: string, machine: string, coordinator: string) => boolean = () => false): InboxCoordinator[] {
  const out = [...own];
  const seen = new Set(own.map((c) => c.id));
  for (const list of far) {
    for (const c of list) {
      if (seen.has(c.id) || holds(c.thread_id)) continue;
      seen.add(c.id);
      const managed = c.managed.filter((m) => !holds(m.thread_id) || (!!c.machine && startedHere(m.thread_id, c.machine, c.id)));
      out.push(managed.length === c.managed.length ? c : { ...c, managed });
    }
  }
  return out;
}

export function createFarCoordinators(peers: () => Iterable<CoordinatorsPeer>, changed: () => void = () => {}, waitMs = FAR_COORDINATORS_WAIT_MS) {
  const kept = new Map<string, InboxCoordinator[]>();
  const inFlight = new Map<string, Promise<void>>();
  /** A reread asked while a read runs: that read may predate the change, so one more follows it. */
  const again = new Map<string, Promise<void>>();
  const asked = (peer: CoordinatorsPeer) => peer.list?.marks.includes(COORDINATORS_MARK) === true;
  const keep = (id: string, next: InboxCoordinator[] | null) => {
    const before = JSON.stringify(kept.get(id) ?? []);
    if (next) kept.set(id, next);
    else kept.delete(id);
    if (JSON.stringify(next ?? []) !== before) changed();
  };
  const refresh = (peer: CoordinatorsPeer): Promise<void> => {
    const running = inFlight.get(peer.id);
    if (running) return running;
    const read = (async () => {
      try {
        const response = await peer.request("coordinators", "", { method: "GET", headers: {}, timeoutMs: waitMs, signal: AbortSignal.timeout(waitMs) });
        // Its switch off there (the route is gone): known to have none, so a read answers at once and asks again behind.
        if (response.status === 404) return keep(peer.id, []);
        if (!response.ok) return;
        const text = await readCapped(response, FAR_READ_MAX_BYTES);
        if (text === null) return;
        keep(peer.id, farCoordinatorsOf(peer.id, JSON.parse(text)));
      } catch {
        // Away, slow or broken: what it last gave stands.
      } finally {
        inFlight.delete(peer.id);
      }
    })();
    inFlight.set(peer.id, read);
    return read;
  };
  return {
    /** Each computer that takes the mark, in link order: what it last gave, read again behind; only a first read waits, at most `waitMs`. */
    async read(fresh = false): Promise<InboxCoordinator[][]> {
      const list = [...peers()].filter(asked);
      const known = new Set(list.map((peer) => peer.id));
      for (const id of kept.keys()) if (!known.has(id)) kept.delete(id);
      await Promise.all(
        list.map(async (peer) => {
          if (peer.state !== "online") return;
          const read = refresh(peer);
          if (fresh || !kept.has(peer.id)) await Promise.race([read, new Promise((done) => setTimeout(done, waitMs))]);
        }),
      );
      return list.map((peer) => kept.get(peer.id) ?? []);
    },
    /**
     * The threads each linked computer's live coordinators hold, by thread id, with the computer each is on: what they last gave,
     * never a read. The window's list brings their archived ones as it does this computer's (`coordinator_rows`).
     */
    held(): Map<string, string> {
      const out = new Map<string, string>();
      for (const [machine, list] of kept) for (const c of list) {
        const on = new Map(c.managed.map((m) => [m.thread_id, m.machine]));
        for (const id of coordinatorThreadIds(c)) out.set(id, on.get(id) ?? machine);
      }
      return out;
    },
    /**
     * That computer's live coordinator `id`, when it holds `threadId` live: asked now, or as it last said while it is away.
     * Undefined: away, and it never said.
     */
    async holding(machine: string, id: string, threadId: string): Promise<InboxCoordinator | null | undefined> {
      const peer = [...peers()].find((one) => one.id === machine);
      if (!peer) return null;
      await this.reread(peer);
      const said = kept.get(machine);
      if (!said) return undefined;
      return said.find((c) => c.id === id && c.managed.some((m) => m.thread_id === threadId && isLiveEntry(m))) ?? null;
    },
    /**
     * Details of a linked computer's coordinator's asks, read there now: its list says only which asks have them
     * (`details_at`), so an older computer, which says none, is never asked. Away or failing: `machine_offline`.
     */
    async askDetails(id: string, keys: readonly string[]): Promise<Record<string, InboxCoordinatorAskDetails>> {
      const machine = [...kept].find(([, list]) => list.some((c) => c.id === id))?.[0];
      const peer = [...peers()].find((one) => one.id === machine);
      if (!peer || !asked(peer)) return {};
      const away = () => new InboxError("machine_offline", "That computer cannot be reached now.");
      if (peer.state !== "online") throw away();
      const response = await peer.request(`coordinators/${id}/asks`, `?keys=${keys.join(",")}`, { method: "GET", headers: {}, timeoutMs: FAR_ASK_DETAILS_WAIT_MS, signal: AbortSignal.timeout(FAR_ASK_DETAILS_WAIT_MS) }).catch(() => null);
      const text = response?.ok ? await readCapped(response, FAR_READ_MAX_BYTES).catch(() => null) : null;
      if (text === null) throw away();
      return farAskDetailsOf(keys, JSON.parse(text));
    },
    /** That computer said its coordinators changed, or it came online: read it now (`changed` when it brings something new). */
    reread(peer: CoordinatorsPeer): Promise<void> {
      if (peer.state !== "online" || !asked(peer)) return Promise.resolve();
      const running = inFlight.get(peer.id);
      if (!running) return refresh(peer);
      let next = again.get(peer.id);
      if (!next) {
        next = running.then(() => {
          again.delete(peer.id);
          return refresh(peer);
        });
        again.set(peer.id, next);
      }
      return next;
    },
  };
}
