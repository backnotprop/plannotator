/**
 * `GET /api/inbox/decided`: what agents settled without asking (packages/shared/inbox/decided.ts), newest first, and
 * the rules agents saved. `machines=1` (the window's) adds each linked computer's lines, read through its door (mark
 * `decided`): a computer that is away or slow is named in `away` and the rest is answered. Read only; nothing is kept.
 *
 * Rules are this computer's alone, as linked computers share one list of them already (inbox-rules-shared.ts).
 */
import { type InboxScope } from "@plannotator/shared/inbox/inbox-set";
import { inboxDecided, type InboxDecided } from "@plannotator/shared/inbox/decided";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { isInboxId, type InboxMessage, type InboxRuleSavedBy, isPersonAuthor } from "@plannotator/core/inbox-types";
import { farInbox } from "./inbox-several-linked";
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
  inbox: InboxScope;
}

export function decidedQueryOf(url: URL, project: string | null, inbox: InboxScope): DecidedQuery {
  const limit = Number(url.searchParams.get("limit"));
  const before = Date.parse(url.searchParams.get("before") ?? "");
  return {
    limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, PAGE_MAX) : PAGE,
    before: Number.isFinite(before) ? new Date(before).toISOString() : null,
    project,
    inbox,
  };
}

/** This Inbox's own lines. A swarm's ghost thread is no thread a person opens, so it has none. */
export function ownDecided(store: InboxStore, query: DecidedQuery, rules: readonly InboxRuleSavedBy[] = []): InboxDecided[] {
  const place = (message: InboxMessage) => {
    if (store.ghostParentOf(message.thread_id)) return null;
    if (query.project && !store.sameProject(message.project_id, query.project)) return null;
    const project = store.project(message.project_id);
    return project && { thread: { id: message.thread_id, subject: store.threadSubject(message.thread_id) }, project: { id: project.id, name: project.name } };
  };
  // Messages come thread by thread (`streamMessages`); where the answer depends on their order, it is log order.
  const order = (message: InboxMessage) => store.messageCursor(message.id) ?? 0;
  const rows = inboxDecided(store.streamMessages(query.inbox), place, query, order);
  const older = (at: string) => !query.before || at < query.before;
  // A rule saved outside a question has no message id. Link its agent's thread only when unambiguous.
  const sessions = new Map<string, InboxMessage | null>();
  const sought = new Set(rules.filter(rule => older(rule.at)).map(rule => rule.session));
  const exact = new Map<string, InboxMessage>();
  const answers: { row: InboxDecided; order: number }[] = [];
  for (const message of store.streamMessages(query.inbox)) {
    if (message.taken_back_at) continue;
    const { author, coordinator_note: note, reply_to: ask } = message;
    if (author.kind === "agent" && author.session && sought.has(author.session)) {
      // The session's first message, or null once it wrote in a second thread.
      const last = sessions.get(author.session);
      if (!sessions.has(author.session)) sessions.set(author.session, message);
      else if (last && last.thread_id !== message.thread_id) sessions.set(author.session, null);
      else if (last && order(message) < order(last)) sessions.set(author.session, message);
      for (const q of store.questionsOf(message.id)) {
        const rule = q.dont_ask?.rule;
        // The last message whose question saved the rule.
        const saved = rule?.by === "agent" ? exact.get(rule.text) : undefined;
        if (rule?.by === "agent" && (!saved || order(saved) <= order(message))) exact.set(rule.text, message);
      }
    }
    if (!isPersonAuthor(author) || note?.kind !== "answer" || !ask || !older(message.created_at)) continue;
    const where = place(message);
    if (!where) continue;
    for (const q of store.questionsOf(ask)) {
      if (q.sent_reply_id !== message.id || !q.answer || q.sent_revision !== q.revision || q.answer.skipped) continue;
      const answer = [...q.answer.selected, q.answer.other, q.answer.text].filter(Boolean).join(", ");
      if (answer) answers.push({ order: order(message), row: {
        id: message.id + "/" + q.key, at: message.created_at, text: q.prompt + " " + answer,
        coordinator: note.coordinator, agent: { host: note.host, name: note.name, session: null },
        message_id: message.id, ...where,
      } });
    }
  }
  for (const { row } of answers.sort((a, b) => a.order - b.order)) rows.push(row);
  for (const rule of rules) {
    if (!older(rule.at)) continue;
    const message = exact.get(rule.text) ?? sessions.get(rule.session);
    if (message?.author.kind !== "agent" || message.author.session !== rule.session || message.created_at > rule.at) continue;
    const where = place(message);
    if (where) rows.push({
      id: "rule/" + rule.text, rule: true, text: rule.text, at: rule.at,
      agent: { host: rule.host, name: message.author.name, session: rule.session }, message_id: message.id, ...where,
    });
  }
  return rows;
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
    if (d.coordinator !== undefined && typeof d.coordinator !== "string") return [];
    if (d.rule !== undefined && d.rule !== true) return [];
    return [{ ...(d as InboxDecided), machine }];
  });
}

/** This Inbox's lines with every linked computer's, newest first; `away`: the computers that gave none this time. */
export async function mergedDecided(
  store: InboxStore,
  query: DecidedQuery,
  peers: Iterable<DecisionsPeer>,
  rules: readonly InboxRuleSavedBy[] = [],
  waitMs = WAIT_MS,
): Promise<{ decided: InboxDecided[]; more: boolean; away: string[] }> {
  const away: string[] = [];
  const search = `?${new URLSearchParams({ limit: String(query.limit), ...(query.before ? { before: query.before } : {}) })}`;
  const read = async (peer: DecisionsPeer): Promise<InboxDecided[]> => {
    const inbox = farInbox(peer.list, query.inbox);
    if (!peer.list?.marks.includes(DECIDED_MARK) || !inbox) return [];
    try {
      if (peer.state !== "online") throw new Error("away");
      const response = await peer.request("decided", inbox === "all" ? search : `${search}&inbox=${inbox}`, { method: "GET", headers: {}, timeoutMs: waitMs, signal: AbortSignal.timeout(waitMs) });
      const text = response.ok ? await readCapped(response, FAR_READ_MAX_BYTES) : null;
      if (text === null) throw new Error("no answer");
      return farDecidedOf(peer.id, JSON.parse(text));
    } catch {
      away.push(peer.id);
      return [];
    }
  };
  const far = (await Promise.all([...peers].map(read))).flat().filter((d) => !store.message(d.message_id) && (query.project === null || d.project.id === query.project));
  const all = [...ownDecided(store, query, rules), ...far].sort((a, b) => (a.at === b.at ? 0 : a.at < b.at ? 1 : -1));
  // A message's lines stay on one page, as the next page starts before its time.
  let end = Math.min(query.limit, all.length);
  while (end > 0 && end < all.length && all[end]!.at === all[end - 1]!.at) end += 1;
  return { decided: all.slice(0, end), more: end < all.length || end >= query.limit, away };
}
