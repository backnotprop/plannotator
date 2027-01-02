/**
 * The Inboxes and the one this window shows (docs/agent-guides/inbox-several.md). The list read brings them
 * (`inboxes`, only while the switch is on); with none, or with one, nothing here changes a request or a row.
 * Which one shows is this window's own: sessionStorage, so a reload keeps it. A new window opens where the last was.
 */
import { INBOX_FIRST_ID, INBOX_FIRST_NAME, type InboxBoxId, type InboxDef } from '../../shared/inbox/inbox-set';
import { storage } from '@plannotator/ui/utils/storage';
import { inboxUrl, linkedMachineFacts, localRoute } from '../inboxUrl';

const SHOWN_KEY = 'plannotator-inbox-shown';

export interface Inboxes {
  readonly list: readonly InboxDef[];
  readonly current: InboxDef;
}

const kept = (): string | null => {
  try {
    return window.sessionStorage.getItem(SHOWN_KEY) ?? storage.getItem(SHOWN_KEY);
  } catch {
    return null;
  }
};

let picked: string | null = kept();
let now: Inboxes | null = null;
const listeners = new Set<() => void>();

function set(list: readonly InboxDef[] | null): void {
  const current = list && (list.find((inbox) => inbox.id === picked) ?? list[0]);
  now = list && current ? { list, current } : null;
  for (const listener of [...listeners]) listener();
}

export const inboxesNow = (): Inboxes | null => now;
export function subscribeInboxes(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The Inboxes as a list read or a change's answer gave them; undefined: the Inbox offers none. */
export function takeInboxes(list: readonly InboxDef[] | undefined): void {
  const next = list && list.length > 0 ? list : null;
  if (JSON.stringify(next) !== JSON.stringify(now?.list ?? null)) set(next);
}

export function showInbox(id: InboxBoxId): void {
  if (picked === id && now?.current.id === id) return;
  picked = id;
  try {
    window.sessionStorage.setItem(SHOWN_KEY, id);
  } catch {
    // Private windows: it is kept until a reload.
  }
  storage.setItem(SHOWN_KEY, id);
  set(now?.list ?? null);
}

/** A tab about to be opened from here shows this one: it reads what the last window showed. */
export const openNextIn = (id: InboxBoxId): void => storage.setItem(SHOWN_KEY, id);

/** The Inbox shown, once there is more than one to choose from; else null. */
export const shownInbox = (inboxes: Inboxes | null = now): InboxDef | null => (inboxes && inboxes.list.length > 1 ? inboxes.current : null);

/** The name the person gave an Inbox; null while it has only the one it came with, which one Inbox never shows. */
export const givenName = (inbox: InboxDef | undefined): string | null => (!inbox || (inbox.id === INBOX_FIRST_ID && inbox.name === INBOX_FIRST_NAME) ? null : inbox.name);

type Placeable = { thread_id?: string; inbox?: string; moved?: string };
/** A move just made here, until a list says it: `over`, the last moves of the row it stands over. */
type Placed = { readonly inbox: string; readonly over: readonly (string | null)[] };
let placed: ReadonlyMap<string, Placed> = new Map();
export const placedNow = () => placed;
export function place(moves: Iterable<readonly [string, Placed | null]>): void {
  const next = new Map(placed);
  for (const [id, to] of moves) to ? next.set(id, to) : next.delete(id);
  placed = next;
  for (const listener of [...listeners]) listener();
}

/** A row says its Inbox only once there were several: none is the first. */
export function inboxOfRow(row: Placeable): string {
  const here = placed.size > 0 && row.thread_id ? placed.get(row.thread_id) : undefined;
  return here?.over.includes(row.moved ?? null) ? here.inbox : (row.inbox ?? INBOX_FIRST_ID);
}

const READS = /^(threads\/archived|decisions|decided|artifacts|search|activity|reviews|tidy|cards|reviews\/local(\/refs)?)$/;
/** `queue`: Decide's queue is every Inbox's, for the notices (useDecisionQueue.ts). */
const NAMES_ITS_OWN = /(^|&)(inbox|thread|threads|coordinator|queue)=/;
const WRITES = /^(cards|cards\/seen|messages|scheduled|super|initiatives|tidy|board\/columns|drafts\/[^/]+|projects\/[^/]+\/(read|unread|resolve|tags))$/;
const MAKES = /^(cards|messages|scheduled|super|later)$/;
/** The route after `/api/inbox/`, a linked computer's (`/m/<machine>/…`) too: it keeps the same Inboxes. */
const routeIn = (path: string): string => localRoute(path).slice(inboxUrl('/').length);
/** A linked computer with one Inbox: what is made there goes in the first. A bulk change names the one shown, and is refused there. */
const keepsOne = (path: string): boolean => {
  const far = linkedMachineFacts(path.match(/\/m\/(ibx_[0-9A-Z]{26})\//)?.[1] ?? '');
  return !!far?.listed && !far.marks.includes('inboxes');
};

/** A page's read, asked for the Inbox shown. */
export function readHere(path: string): string {
  const inbox = shownInbox();
  const [route, query = ''] = inbox ? routeIn(path).split('?') : [''];
  if (!inbox || !READS.test(route!) || NAMES_ITS_OWN.test(query)) return path;
  return `${path}${query ? '&' : '?'}inbox=${inbox.id}`;
}

/** What a page makes or changes, in the Inbox shown. */
export function writeHere(path: string, body: Record<string, unknown>): Record<string, unknown> {
  const inbox = shownInbox();
  const route = inbox && routeIn(path);
  if (!inbox || !route || body.inbox !== undefined) return body;
  const id = MAKES.test(route) && keepsOne(path) ? INBOX_FIRST_ID : inbox.id;
  if (route === 'later') return body.kind !== 'new' ? body : { ...body, request: { inbox: id, ...(body.request as object) } };
  return WRITES.test(route) ? { ...body, inbox: id } : body;
}

/** `ending`: " in fern-api". With several Inboxes an agent may run in another one, so the words name this one. */
export function noAgentRunning(ending = ''): string {
  const inbox = shownInbox();
  return inbox ? `No agent in ${inbox.name} is running${ending}` : `No agent is running${ending}`;
}
