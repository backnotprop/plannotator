/**
 * `GET /api/inbox/decided`: what agents settled without asking (packages/shared/inbox/decided.ts), newest first, and
 * the rules agents saved. `machines=1` (the window's) adds each linked computer's lines, read through its door (mark
 * `decided`): a computer that is away or slow is named in `away` and the rest is answered. Read only; nothing is kept.
 *
 * Rules are this computer's alone, as linked computers share one list of them already (inbox-rules-shared.ts).
 */
import { inboxDecided, type InboxDecided } from "@plannotator/shared/inbox/decided";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { isInboxId } from "@plannotator/core/inbox-types";
import { FAR_READ_MAX_BYTES, readCapped } from "./inbox-far-read-cap";
import type { DecisionsPeer } from "./inbox-decisions-merged";

/** The mark a linked computer's list carries when its door answers `GET decided`. */
export const DECIDED_MARK = "decided";
const WAIT_MS = 2_000;
const PAGE = 50;
const PAGE_MAX = 200;

export interface DecidedQuery {
  limit: number;
  before: string | null;
  project: string | null;
}

export function decidedQueryOf(url: URL, project: string | null): DecidedQuery {
  const limit = Number(url.searchParams.get("limit"));
  const before = Date.parse(url.searchParams.get("before") ?? "");
  return {
    limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, PAGE_MAX) : PAGE,
    before: Number.isFinite(before) ? new Date(before).toISOString() : null,
    project,
  };
}

/** This Inbox's own lines. A swarm's ghost thread is no thread a person opens, so it has none. */
export function ownDecided(store: InboxStore, query: DecidedQuery): InboxDecided[] {
  return inboxDecided(
    store.everyMessage(),
    (message) => {
      if (store.ghostParentOf(message.thread_id)) return null;
      if (query.project && !store.sameProject(message.project_id, query.project)) return null;
      const project = store.project(message.project_id);
      return project && { thread: { id: message.thread_id, subject: store.threadSubject(message.thread_id) }, project: { id: project.id, name: project.name } };
    },
    query,
  );
}

const textOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";

/** A far door's lines, picked by shape, each with its computer. */
export function farDecidedOf(machine: string, body: unknown): InboxDecided[] {
  const list = body && typeof body === "object" ? (body as { decided?: unknown }).decided : undefined;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) => {
    const d = entry as Partial<InboxDecided> | null;
    if (!d || typeof d !== "object" || typeof d.id !== "string" || typeof d.text !== "string" || typeof d.at !== "string" || !Number.isFinite(Date.parse(d.at))) return [];
    if (!isInboxId("msg", d.message_id) || !d.thread || !isInboxId("msg", d.thread.id) || !textOrNull(d.thread.subject)) return [];
    if (!d.project || typeof d.project.id !== "string" || typeof d.project.name !== "string") return [];
    if (!d.agent || !textOrNull(d.agent.host) || !textOrNull(d.agent.name) || !textOrNull(d.agent.session)) return [];
    return [{ ...(d as InboxDecided), machine }];
  });
}

/** This Inbox's lines with every linked computer's, newest first; `away`: the computers that gave none this time. */
export async function mergedDecided(
  store: InboxStore,
  query: DecidedQuery,
  peers: Iterable<DecisionsPeer>,
  waitMs = WAIT_MS,
): Promise<{ decided: InboxDecided[]; more: boolean; away: string[] }> {
  const away: string[] = [];
  const search = `?${new URLSearchParams({ limit: String(query.limit), ...(query.before ? { before: query.before } : {}) })}`;
  const read = async (peer: DecisionsPeer): Promise<InboxDecided[]> => {
    if (!peer.list?.marks.includes(DECIDED_MARK)) return [];
    try {
      if (peer.state !== "online") throw new Error("away");
      const response = await peer.request("decided", search, { method: "GET", headers: {}, timeoutMs: waitMs, signal: AbortSignal.timeout(waitMs) });
      const text = response.ok ? await readCapped(response, FAR_READ_MAX_BYTES) : null;
      if (text === null) throw new Error("no answer");
      return farDecidedOf(peer.id, JSON.parse(text));
    } catch {
      away.push(peer.id);
      return [];
    }
  };
  const far = (await Promise.all([...peers].map(read))).flat().filter((d) => !store.message(d.message_id) && (query.project === null || d.project.id === query.project));
  const all = [...ownDecided(store, query), ...far].sort((a, b) => (a.at === b.at ? 0 : a.at < b.at ? 1 : -1));
  // A message's lines stay on one page, as the next page starts before its time.
  let end = Math.min(query.limit, all.length);
  while (end > 0 && end < all.length && all[end]!.at === all[end - 1]!.at) end += 1;
  return { decided: all.slice(0, end), more: end < all.length || end >= query.limit, away };
}
