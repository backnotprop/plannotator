/**
 * The person's Archive, Unarchive, Mark read and Mark unread on a linked computer's threads, drawn on that computer's
 * list here while the write waits to reach it (it is away or slow), and until a list read after it landed says so
 * itself. One place (inbox-peer-link.ts `draw`), so the list, the counts, the sidebar's agents and every window agree.
 */
import { inboxRowArchived, inboxSectionWaitsOnPerson, type InboxAgent, type InboxAgentsGroup, type InboxListRow, type InboxMessage } from "@plannotator/core/inbox-types";
import { inboxSectionOf } from "@plannotator/core/inbox-list";
import { inboxRowSnoozed } from "@plannotator/core/inbox-snooze";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { FarArchived } from "./inbox-archived-merged";

type FarRow = InboxListRow & { machine: string };
export interface HeldMarkWrite {
  route: string;
  body: Record<string, unknown>;
  queued_at: string;
  /** The newest time the press could have seen on those threads (`markSeenAt`). */
  row_at?: string;
}
interface FarList {
  rows: FarRow[];
  projects: Record<string, unknown>[];
  agents: InboxAgentsGroup | null;
}

const MARK_ROUTE = /^(?:messages\/([^/]+)\/(resolve)|threads\/([^/]+)\/(read|unread|mark-unread)|projects\/([^/]+)\/(read|unread|resolve))$/;

export const isMarkRoute = (route: string): boolean => MARK_ROUTE.test(route);

const inProject = (rows: readonly FarRow[], project: string) => rows.filter((row) => row.project.id === project);

/** The newest message time this Inbox knew at the press, on the write's thread (or its project's): a message after it was not there to archive or read. */
export function markSeenAt(route: string, rows: readonly FarRow[]): string | undefined {
  const m = MARK_ROUTE.exec(route);
  if (!m) return undefined;
  const named = m[5] ? inProject(rows, m[5]) : rows.filter((row) => row.thread_id === (m[1] ?? m[3]));
  return named.reduce<string | undefined>((newest, row) => (newest === undefined || row.last_at > newest ? row.last_at : newest), undefined);
}

type Look = { kind: "read"; at: string; questions: boolean } | { kind: "unread" };
/** What the held writes come to on one thread. A field left out: as that computer said. */
interface Mark {
  archived?: string | false;
  look?: Look;
}

const ids = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []);

function marksOf(rows: readonly FarRow[], held: readonly HeldMarkWrite[]): Map<string, Mark> {
  const byId = new Map(rows.map((row) => [row.thread_id, row]));
  const marks = new Map<string, Mark>();
  const at = (id: string): Mark => {
    let mark = marks.get(id);
    if (!mark) marks.set(id, (mark = {}));
    return mark;
  };
  const movedOn = (row: FarRow | undefined, write: HeldMarkWrite) => !row || (write.row_at !== undefined && row.last_at > write.row_at && row.last_author === "agent");
  const archive = (id: string, write: HeldMarkWrite) => {
    if (!movedOn(byId.get(id), write)) at(id).archived = write.queued_at;
  };
  // An Undo of a write that never landed leaves the row as that computer said it.
  const unarchive = (id: string) => {
    if (byId.get(id)?.resolved_at == null) delete at(id).archived;
    else at(id).archived = false;
  };
  const read = (id: string, write: HeldMarkWrite) => {
    if (!movedOn(byId.get(id), write)) at(id).look = { kind: "read", at: write.queued_at, questions: write.body.by === undefined };
  };
  const unread = (id: string) => {
    if (at(id).look?.kind === "read") delete at(id).look;
    else at(id).look = { kind: "unread" };
  };
  for (const write of held) {
    const m = MARK_ROUTE.exec(write.route);
    if (!m) continue;
    const { body } = write;
    if (m[1]) (body.resolved === false ? unarchive(m[1]) : archive(m[1], write));
    else if (m[3]) {
      const id = m[3];
      if (m[4] === "read") read(id, write);
      else if (m[4] === "unread") unread(id);
      else if (body.undo !== true) at(id).look = { kind: "unread" };
      else if (at(id).look?.kind === "unread") delete at(id).look;
      else read(id, write);
    } else if (m[6] === "unread") for (const id of [...ids(body.threads), ...ids(body.looked)]) unread(id);
    else if (m[6] === "resolve" && body.resolved === false) {
      const named = (body.threads ?? {}) as { resolved?: unknown; read?: unknown };
      ids(named.resolved).forEach(unarchive);
      ids(named.read).forEach(unread);
    } else {
      for (const row of inProject(rows, m[5]!)) {
        if (inboxRowArchived(row) || inboxRowSnoozed(row)) continue;
        // Archive all sends a thread that came back to the archive again by a Mark read (shared/inbox/project-batch.ts).
        if (m[6] === "resolve" && row.resolved_at === null) archive(row.thread_id, write);
        else read(row.thread_id, write);
      }
    }
  }
  return marks;
}

const agentWrote = (row: FarRow) => row.author.kind === "agent" || row.last_author === "agent" || (row.participants?.length ?? 0) > 0;

function drawn(row: FarRow, { archived, look }: Mark): FarRow {
  let out = row;
  if (look?.kind === "read") {
    const questions = look.questions ? { ...out.questions, open: 0, holds_up: [], stopped: false, prompt: null, actions: undefined, approvals: undefined } : out.questions;
    out = { ...out, read_at: look.at, unread: false, unseen: 0, waiting_on_person: false, questions };
  } else if (look?.kind === "unread" && !inboxRowArchived(row) && agentWrote(row)) {
    out = { ...out, read_at: null, unread: true, unseen: Math.max(1, out.unseen) };
  }
  if (archived) out = { ...out, resolved_at: out.resolved_at ?? archived, unread: false, back_from_archive: undefined, snoozed: undefined };
  else if (archived === false) out = { ...out, resolved_at: null, back_from_archive: undefined };
  return out === row ? row : { ...out, section: inboxSectionOf(out) };
}

/** The session a row belongs to: sent to, else written by, else its first participant (as the window's agentsView/model.ts reads it). */
const sessionOf = (row: FarRow): string | null => row.addressee?.session ?? (row.author.kind === "agent" ? row.author.session : null) ?? row.participants?.[0]?.session ?? null;
const waits = (row: FarRow) => inboxSectionWaitsOnPerson(row.section) && !inboxRowArchived(row) && !inboxRowSnoozed(row);
const news = (row: FarRow) => row.unread && !inboxRowSnoozed(row);

function agentWith(agent: InboxAgent, change: number): InboxAgent {
  const waiting = Math.max(0, agent.waiting + change);
  if (waiting > 0) return { ...agent, waiting, state: "waiting" };
  if (agent.state !== "waiting" || agent.waiting === 0) return agent;
  const { status_mark, ...rest } = agent;
  return { ...rest, waiting, state: agent.live ? "idle" : "ended", ...(status_mark && status_mark.where !== "inbox" ? { status_mark } : {}) };
}

/** A linked computer's list with the held marks on it. The same list when they change nothing. */
export function withHeldMarks<L extends FarList>(list: L, held: readonly HeldMarkWrite[]): L {
  if (held.length === 0) return list;
  const marks = marksOf(list.rows, held);
  const byAgent = new Map<string, number>();
  const byProject = new Map<string, { unread: number; archived: number }>();
  let changed = false;
  const rows = list.rows.map((row) => {
    const mark = marks.get(row.thread_id);
    const now = mark ? drawn(row, mark) : row;
    if (now === row) return row;
    changed = true;
    const session = sessionOf(row);
    const wait = Number(waits(now)) - Number(waits(row));
    if (session && wait !== 0) byAgent.set(session, (byAgent.get(session) ?? 0) + wait);
    const project = byProject.get(row.project.id) ?? { unread: 0, archived: 0 };
    project.unread += Number(news(now)) - Number(news(row));
    project.archived += Number(inboxRowArchived(now)) - Number(inboxRowArchived(row));
    byProject.set(row.project.id, project);
    return now;
  });
  if (!changed) return list;
  const agentOf = (agent: InboxAgent) => {
    const change = [agent.session, ...(agent.continues ?? [])].reduce((sum, session) => sum + (byAgent.get(session) ?? 0), 0);
    return change === 0 ? agent : agentWith(agent, change);
  };
  const agents = list.agents && byAgent.size > 0 ? { ...list.agents, agents: list.agents.agents.map(agentOf), ...(list.agents.past_cap ? { past_cap: list.agents.past_cap.map(agentOf) } : {}) } : list.agents;
  const projects = list.projects.map((project) => {
    const change = byProject.get(String(project.id));
    if (!change || (change.unread === 0 && change.archived === 0)) return project;
    const plus = (field: string, by: number) => (typeof project[field] === "number" ? { [field]: Math.max(0, (project[field] as number) + by) } : {});
    return { ...project, ...plus("unread", change.unread), ...plus("archived", change.archived), ...plus("listed", -change.archived) };
  });
  return { ...list, rows, agents, projects };
}

/** That computer's Archived page with the threads a held write archives here added, and the ones it unarchives gone. */
export function withHeldArchived(far: FarArchived, said: readonly FarRow[], shown: readonly FarRow[], project: string | null): FarArchived {
  if (said === shown) return far;
  const before = new Map(said.map((row) => [row.thread_id, inboxRowArchived(row)]));
  const moved = shown.filter((row) => inboxRowArchived(row) !== before.get(row.thread_id) && (!project || row.project.id === project));
  if (moved.length === 0) return far;
  const page = far.page ?? { total: 0, threads: [], projects: [] };
  const listed = new Set(page.threads.map((row) => row.thread_id));
  const added = moved.filter((row) => inboxRowArchived(row) && !listed.has(row.thread_id));
  const gone = new Set(moved.filter((row) => !inboxRowArchived(row)).map((row) => row.thread_id));
  const projects = page.projects.map((one) => ({ ...one }));
  for (const row of moved) {
    const by = gone.has(row.thread_id) ? -1 : added.includes(row) ? 1 : 0;
    const one = projects.find((p) => p.id === row.project.id);
    if (one) one.archived = Math.max(0, one.archived + by);
    else if (by > 0) projects.push({ id: row.project.id, name: row.project.name, archived: 1, machine: far.machine });
  }
  return { ...far, page: { total: Math.max(0, page.total + added.length - gone.size), threads: [...added, ...page.threads.filter((row) => !gone.has(row.thread_id))], projects } };
}

/** The threads whose questions a held Archive or Mark read closes: none of them waits for a decision here. */
export function heldClosed(said: readonly FarRow[], shown: readonly FarRow[]): ReadonlySet<string> {
  if (said === shown) return new Set();
  const before = new Map(said.map((row) => [row.thread_id, row]));
  return new Set(shown.filter((row) => row !== before.get(row.thread_id) && (inboxRowArchived(row) || (row.read_at != null && row.questions.open === 0))).map((row) => row.thread_id));
}

/**
 * On the computer that owns the thread: an Archive or Mark read held for it while it was away (`newest_at`, set by the
 * sender) lands after an agent wrote there. The person never saw that message, so the thread stays as it is.
 */
export function markMovedOn(store: InboxStore, messageId: string, newestAt: unknown): boolean {
  if (typeof newestAt !== "string") return false;
  const root = store.message(messageId)?.thread_id;
  if (!root || (store.threadSummary(root)?.last_at ?? "") <= newestAt) return false;
  return (store.thread(root)?.messages ?? []).some((message: InboxMessage) => message.author.kind === "agent" && message.created_at > newestAt);
}
