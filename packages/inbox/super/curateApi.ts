/**
 * "An agent curates": every server shape the window reads or sends for it, in one place (the contract the back end
 * builds to: an event goes to an agent the person picked, which brings it to them as a thread or keeps it quiet with
 * one line of why). Everything is additive and read defensively: an older server leaves the fields out, and the window
 * then keeps the mode switched off. Tests fake the server here (`setCurateServerForTests`), never a real one.
 */
import type { InboxScheduledFolder } from '@plannotator/core/inbox-scheduled-types';
import { isInboxStartIn, type InboxLaunchNotReady, type InboxStartIn, type InboxSuperCountEntry, type InboxSuperEventMeta, type InboxSuperSource } from '@plannotator/core/inbox-types';
import { get, inboxApi, post, type ComposeSessionsModel } from '../api';
import { superDialogMachine } from './dialogState';
import { superIdUrl } from './superWhere';

/** Who reads the events: a running session, or a new agent for each event (its settings in `agent`, `model`, `effort`, `folder`). */
export type CurateReader = { kind: 'session'; host: string; session: string } | { kind: 'new' };
export type CurateReaderState = { state: 'ok' | 'ended' | 'cant_start'; code?: InboxLaunchNotReady };

/** One entry of a super thread's quiet list: the event, and the agent's line. */
export interface QuietEntry {
  id: string;
  source: InboxSuperSource | null;
  title: string;
  body: string;
  who: string | null;
  where: string | null;
  at: string;
  url?: string;
  why: string;
  by: { agent: string; name: string; session?: string } | null;
}
export interface QuietPage {
  items: QuietEntry[];
  next: string | null;
}

/** The agent's line on a brought event (`super_event.brought`). */
export interface Brought {
  by: { agent: string; name: string; session?: string };
  why: string;
  at: string;
}

/** What the dialogs send for the agent mode (merged into the record's create or update). */
export interface CurateInput {
  reach: 'needs_me';
  prompt: string;
  reader: CurateReader;
  agent?: string;
  model?: string;
  effort?: string;
  start_in?: InboxStartIn;
  folder?: InboxScheduledFolder;
}

/** The dialogs' choice of reader before it is sent; a running session keeps its words for the row. */
export type ReaderPick =
  | { kind: 'session'; host: string; session: string }
  | { kind: 'new'; agent: string; model?: string; effort?: string; start_in?: InboxStartIn; folder: InboxScheduledFolder | null };

const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null);
const rec = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** `GET /api/inbox/super`'s `modes`: whether this server reads events with an agent. */
export const curateSupportedOf = (wire: unknown): boolean => {
  const modes = rec(wire)?.modes;
  return Array.isArray(modes) && modes.includes('needs_me');
};

/** A record's reader as the dialogs pick it, or null (none yet, or not the agent mode). */
export function readerPickOf(record: unknown): ReaderPick | null {
  const r = rec(record);
  const reader = rec(r?.reader);
  if (!r || !reader) return null;
  if (reader.kind === 'session') {
    const host = str(reader.host), session = str(reader.session);
    return host && session ? { kind: 'session', host, session } : null;
  }
  if (reader.kind !== 'new') return null;
  const agent = str(r.agent);
  if (!agent) return null;
  const folder = rec(r.folder) as InboxScheduledFolder | null;
  return { kind: 'new', agent, ...(str(r.model) ? { model: str(r.model)! } : {}), ...(str(r.effort) ? { effort: str(r.effort)! } : {}), ...(isInboxStartIn(r.start_in) ? { start_in: r.start_in } : {}), folder };
}

export function readerStateOf(record: unknown): CurateReaderState {
  const state = rec(rec(record)?.reader_state);
  if (state?.state === 'ended' || state?.state === 'cant_start') return { state: state.state, ...(typeof state.code === 'string' ? { code: state.code as InboxLaunchNotReady } : {}) };
  return { state: 'ok' };
}

/** Whether an agent is picked (a new agent with no folder starts in a scratch folder, as the server does). */
export const readerReady = (pick: ReaderPick | null): pick is ReaderPick => !!pick;

/**
 * What Start watching and Save send for the agent mode: exactly the contract's fields. `clear` (a Save): a model or
 * effort left at the default is sent as "", which the server reads as clearing the one saved.
 */
export function curateInputOf(pick: ReaderPick, prompt: string, clear = false): CurateInput {
  if (pick.kind === 'session') return { reach: 'needs_me', prompt: prompt.trim(), reader: { kind: 'session', host: pick.host, session: pick.session } };
  return {
    reach: 'needs_me',
    prompt: prompt.trim(),
    reader: { kind: 'new' },
    agent: pick.agent,
    ...(pick.model || clear ? { model: pick.model ?? '' } : {}),
    ...(pick.effort || clear ? { effort: pick.effort ?? '' } : {}),
    ...(pick.start_in ? { start_in: pick.start_in } : {}),
    folder: pick.folder ?? { scratch: true },
  };
}

/**
 * Today's counts: brought (`brought_today`, else an older server's `today`) and handled quietly; `quietTotal`, every entry handled quietly and not
 * brought since (the server's `quiet`; null when it sends none); `capped`, the events held over the hourly cap alone
 * (never the ones about to go with the next batch: `waiting` counts those too, so the window does not read it).
 */
export function curateCountsOf(counts: InboxSuperCountEntry | null | undefined): { brought: number; quiet: number; quietTotal: number | null; capped: number } {
  const c = rec(counts);
  const n = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
  // `brought_today`: only what the agent brought; an older server sends `today` alone.
  return { brought: n(typeof c?.brought_today === 'number' ? c.brought_today : c?.today), quiet: n(c?.quiet_today), quietTotal: typeof c?.quiet === 'number' ? n(c.quiet) : null, capped: n(c?.capped) };
}

export function broughtOf(event: InboxSuperEventMeta | null | undefined): Brought | null {
  const b = rec(rec(event)?.brought);
  const by = rec(b?.by);
  const name = str(by?.name), agent = str(by?.agent), why = str(b?.why);
  return b && name && why ? { by: { agent: agent ?? '', name, session: str(by?.session) ?? undefined }, why, at: str(b.at) ?? '' } : null;
}

const entryOf = (raw: unknown): QuietEntry | null => {
  const e = rec(raw);
  const id = str(e?.id), title = str(e?.title), at = str(e?.at);
  if (!e || !id || !title || !at) return null;
  const by = rec(e.by);
  return {
    id,
    source: (str(e.source) as InboxSuperSource | null) ?? null,
    title,
    body: typeof e.body === 'string' ? e.body : '',
    who: str(e.who),
    where: str(e.where),
    at,
    ...(str(e.url) ? { url: str(e.url)! } : {}),
    why: typeof e.why === 'string' ? e.why : '',
    by: by && str(by.name) ? { agent: str(by.agent) ?? '', name: str(by.name)!, session: str(by.session) ?? undefined } : null,
  };
};

/** The server calls the agent mode makes besides the record's own read and writes (superStore.ts). */
export interface CurateServer {
  /** Running sessions and the agents this computer can start (New message's read, `GET /api/inbox/sessions`). */
  sessions(): Promise<ComposeSessionsModel>;
  quiet(id: string, before: string | null, limit: number): Promise<QuietPage>;
  bring(id: string, entry: string): Promise<{ thread_id: string }>;
  readNow(id: string): Promise<unknown>;
}

const enc = encodeURIComponent;
const realServer: CurateServer = {
  // The agents and sessions of the computer the dialog is about: a super thread's agent starts there.
  sessions: () => inboxApi.composeSessions(null, null, superDialogMachine()),
  quiet: async (id, before, limit) => {
    const query = new URLSearchParams({ limit: String(limit), verdicts: 'quiet' });
    if (before) query.set('before', before);
    const page = rec(await get<unknown>(superIdUrl(id, '/quiet', String(query))));
    const items = Array.isArray(page?.items) ? page.items.map(entryOf).filter((e): e is QuietEntry => e !== null) : [];
    return { items, next: str(page?.next) };
  },
  bring: async (id, entry) => {
    const answer = rec(await post<unknown>(superIdUrl(id, `/quiet/${enc(entry)}/bring`), {}));
    const thread = str(answer?.thread_id);
    if (!thread) throw new Error('Nothing came back.');
    return { thread_id: thread };
  },
  readNow: (id) => post<unknown>(superIdUrl(id, '/read-now'), {}),
};

let server: CurateServer = realServer;
export const curateServer = (): CurateServer => server;
/** Tests only: answer as `fake` (null: the real server again). */
export function setCurateServerForTests(fake: CurateServer | null): void {
  server = fake ?? realServer;
}
