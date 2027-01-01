/**
 * Send later (packages/core/inbox-later.ts): the records, the clock and the routes. Bun only, like the rest of the Inbox.
 *
 * A record keeps the request the window would have sent at Send. Nothing is written to the thread before its time, so
 * no agent reads, searches, counts or is woken by it. At its time the Inbox sends that request to itself (`send`, the
 * same route a Send takes) with the key `later:<id>`: the store answers a second write with that key with the message
 * the first one wrote, so a restart, a second check or a retry after a lost answer never sends it twice. The record
 * moves to `sending` before the request goes, in the same tick that found it due, so an edit or a cancel that lands
 * after that is refused ("It is being sent now"), and one that landed before is what goes.
 *
 * The clock: one timer to the nearest time, and a check every 30 seconds that also catches a computer that slept.
 * A record still `sending` at start (the Inbox stopped mid-send) is sent again under the same key.
 */
import { type InboxBoxId, type InboxScope } from "@plannotator/shared/inbox/inbox-set";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { INBOX_LATER_LATE_MS, inboxLaterRefusal, inboxLaterRow, type InboxLater, type InboxLaterRow } from "@plannotator/core/inbox-later";
import { INBOX_SNOOZE_TIMER_MAX_MS } from "@plannotator/core/inbox-snooze";
import type { InboxDraft } from "@plannotator/core/inbox-types";

export const INBOX_LATER_FILE = "later.jsonl";
const CHECK_MS = 30_000;
/** A sent one stays readable this long (its thread's "Sent late" line), then leaves the list. */
const SENT_SHOWN_MS = 7 * 24 * 3_600_000;
/** Fields a Send carries that belong to that moment's window, never to a send days later. */
const MOMENT_FIELDS = ["serverSession", "idempotency_key", "clear_draft", "draft_id", "with_thread", "seen_through_seq"];

export type InboxLaterThreadState = "open" | "archived" | "gone";

export interface InboxLaterDeps {
  dir: string;
  now?: () => number;
  /** The Send itself: `path` and `body` as the window posts them, answered in-process. */
  send: (path: string, body: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> }>;
  threadState: (threadId: string) => InboxLaterThreadState;
  threadOf: (messageId: string) => string | null;
  /** The Inbox a kept message is of: its thread's, or the one its New message names. */
  inboxOf?: (record: InboxLater) => InboxBoxId;
  /** The Inbox a page names (`?inbox=`). */
  shown?: (inbox: string | null) => InboxScope;
  /** Cancel and Edit with `put_back`: its words and files go back to the box as a draft (inbox-later-putback.ts). */
  putBack?: (record: InboxLater) => InboxDraft | void;
  /** One New message read alone (its page): its files' facts and To's words. */
  facts?: (record: InboxLater) => Pick<InboxLaterRow, "uploads" | "to">;
  /** Something changed: every window's stream says `event: later`. */
  changed?: () => void;
  log?: (line: string) => void;
}

class LaterError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export function createInboxLater(deps: InboxLaterDeps) {
  const now = deps.now ?? Date.now;
  const iso = () => new Date(now()).toISOString();
  const file = join(deps.dir, INBOX_LATER_FILE);
  const records = new Map<string, InboxLater>();
  /** Cancelled ones, as they last were: a window that still shows one reads that it is gone, not a 404. */
  const cancelled = new Map<string, InboxLaterRow>();
  const inflight = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let interval: ReturnType<typeof setInterval> | null = null;

  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const record = JSON.parse(line) as InboxLater & { deleted?: true };
        if (record.deleted) {
          const last = records.get(record.id);
          if (last) cancelled.set(record.id, inboxLaterRow(last));
          records.delete(record.id);
        } else records.set(record.id, record);
      } catch {
        // A torn last line (the computer lost power mid-write): the line before it stands.
      }
    }
  }

  /** One line, synced to disk before the answer: the log is the truth after a restart. */
  const append = (line: object) => {
    mkdirSync(deps.dir, { recursive: true });
    const fd = openSync(file, "a");
    try {
      writeSync(fd, `${JSON.stringify(line)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  };
  const put = (record: InboxLater): InboxLater => {
    const next = { ...record, updated_at: iso() };
    append(next);
    records.set(next.id, next);
    deps.changed?.();
    return next;
  };
  const found = (id: string): InboxLater => {
    const record = records.get(id);
    if (!record) throw new LaterError("later_not_found", "That scheduled message is gone: it was sent or cancelled.", 404);
    return record;
  };
  const stillWaiting = (record: InboxLater) => {
    if (record.state === "sending") throw new LaterError("later_sending", "It is being sent now.", 409);
    if (record.state === "sent") throw new LaterError("later_sent", "It was already sent. Take it back in its thread.", 409);
  };
  const requestOf = (value: unknown): Record<string, unknown> => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new LaterError("validation_error", "request: the Send's body, an object.", 400);
    const request = { ...(value as Record<string, unknown>) };
    for (const field of MOMENT_FIELDS) delete request[field];
    return request;
  };
  const sendAtOf = (value: unknown): string => {
    const refused = inboxLaterRefusal(value, new Date(now()));
    if (refused) throw new LaterError("validation_error", refused, 422);
    return new Date(value as string).toISOString();
  };

  const fail = (record: InboxLater, code: string, reason: string) => put({ ...record, state: "failed", failed: { code, reason, at: iso() } });

  /** Send one that is due. Synchronous up to the request: the state is `sending` before any edit can land. */
  const fire = async (id: string): Promise<void> => {
    const start = records.get(id);
    if (!start || start.needs_ok || inflight.has(id)) return;
    if (start.state !== "sending" && !(start.state === "waiting" && Date.parse(start.send_at) <= now())) return;
    inflight.add(id);
    try {
      const record = start.state === "sending" ? start : put({ ...start, state: "sending" });
      if (record.kind === "reply") {
        const state = deps.threadState(record.thread_id ?? "");
        if (state === "gone") return void fail(record, "thread_gone", "The thread was deleted.");
        if (state === "archived" && !record.anyway) return void fail(record, "thread_archived", "The thread was archived meanwhile. Try again unarchives it and sends.");
      }
      const path = record.kind === "reply" ? `/api/inbox/messages/${record.message_id}/reply` : "/api/inbox/messages";
      let answer: { status: number; body: Record<string, unknown> };
      try {
        const send = () => deps.send(path, { ...record.request, idempotency_key: `later:${record.id}` });
        answer = await send();
        // Try again on a message the archive closed: the thread comes back, then it goes. One an agent wrote after the
        // archive takes the reply as it is, and that thread stays archived.
        if (record.kind === "reply" && record.anyway && answer.body.code === "thread_resolved") {
          const back = await deps.send(`/api/inbox/messages/${record.message_id}/resolve`, { resolved: false });
          answer = back.status < 300 ? await send() : back;
        }
      } catch (error) {
        // Nothing answered (the Inbox is stopping): it stays `sending` and goes again, under the same key, at the next start.
        deps.log?.(`Inbox later ${id}: ${error instanceof Error ? error.name : "error"}`);
        return;
      }
      const written = (answer.body.reply ?? answer.body.message) as { id?: string; thread_id?: string } | null | undefined;
      const current = records.get(id) ?? record;
      if (answer.status < 300 && written?.id) {
        const late = now() - Date.parse(record.send_at) > INBOX_LATER_LATE_MS;
        put({ ...current, state: "sent", sent: { message_id: written.id, thread_id: written.thread_id ?? written.id, at: iso(), ...(late ? { late: true as const } : {}) } });
        return;
      }
      if (answer.status < 300 && answer.body.nothing_to_send) return void fail(current, "nothing_to_send", "Nothing was left to send: its questions were answered meanwhile.");
      const reason = typeof answer.body.error === "string" ? answer.body.error.replace(/\s*Nothing was sent\.$/, "") : `The Inbox refused it (${answer.status}).`;
      fail(current, typeof answer.body.code === "string" ? answer.body.code : `http_${answer.status}`, reason);
    } finally {
      inflight.delete(id);
      arm();
    }
  };

  const check = async () => {
    for (const record of [...records.values()]) await fire(record.id);
  };

  /** The timer to the nearest waiting one (capped: a far one is caught by the 30-second check as it nears). */
  function arm(): void {
    if (!interval) return;
    if (timer) clearTimeout(timer);
    timer = null;
    let next = Number.POSITIVE_INFINITY;
    for (const record of records.values()) if (record.state === "waiting" && !record.needs_ok) next = Math.min(next, Date.parse(record.send_at));
    if (!Number.isFinite(next)) return;
    timer = setTimeout(() => void check(), Math.min(Math.max(0, next - now()), INBOX_SNOOZE_TIMER_MAX_MS));
    (timer as { unref?: () => void }).unref?.();
  }

  const visible = (record: InboxLater) => record.state !== "sent" || now() - Date.parse(record.sent?.at ?? record.updated_at) < SENT_SHOWN_MS;

  const api = {
    list(threadId?: string, inbox: InboxScope = "all"): InboxLaterRow[] {
      return [...records.values()]
        .filter((record) => visible(record) && (!threadId || record.thread_id === threadId) && (inbox === "all" || deps.inboxOf?.(record) === inbox))
        .sort((a, b) => a.send_at.localeCompare(b.send_at))
        .map(inboxLaterRow);
    },
    get: (id: string) => {
      const record = found(id);
      return { ...inboxLaterRow(record), ...(record.kind === "new" ? deps.facts?.(record) : {}) };
    },
    /** Every record not cancelled, as kept (the list's New message rows, inbox-later-rows.ts). */
    records: (): InboxLater[] => [...records.values()],
    /** Uploads a waiting one keeps: the pending-upload sweep leaves them. */
    uploads(): string[] {
      const ids: string[] = [];
      for (const record of records.values()) {
        if (record.state === "sent") continue;
        if (Array.isArray(record.request.uploads)) for (const id of record.request.uploads) if (typeof id === "string") ids.push(id);
      }
      return ids;
    },
    /** `person`: the person's own window (or phone, or a window on a linked computer). A command's words wait for their OK. */
    create(input: Record<string, unknown>, by: InboxLater["by"]): InboxLaterRow {
      const kind = input.kind === "new" ? "new" : input.kind === "reply" ? "reply" : null;
      if (!kind) throw new LaterError("validation_error", "kind: reply or new.", 400);
      const send_at = sendAtOf(input.send_at);
      const request = requestOf(input.request);
      let message_id: string | undefined;
      let thread_id: string | undefined;
      if (kind === "reply") {
        message_id = typeof input.message_id === "string" ? input.message_id : undefined;
        thread_id = message_id ? (deps.threadOf(message_id) ?? undefined) : undefined;
        if (!message_id || !thread_id) throw new LaterError("message_not_found", `No message ${String(input.message_id)}.`, 404);
      }
      const at = iso();
      const record: InboxLater = {
        id: `ltr_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        kind,
        ...(message_id ? { message_id, thread_id } : {}),
        request,
        send_at,
        created_at: at,
        updated_at: at,
        state: "waiting",
        by,
        ...(by.kind === "command" ? { needs_ok: true as const } : {}),
      };
      const made = put(record);
      arm();
      return inboxLaterRow(made);
    },
    /**
     * `edit` (`request` and/or `send_at`), `send_now`, `retry` (a failed one, now; an archived thread comes back for it), `ok`
     * (the person's OK on a command's words), `cancel` (answers the words and files, to go back in the box as a draft).
     */
    async act(id: string, input: Record<string, unknown>, by: InboxLater["by"]): Promise<{ later: InboxLaterRow | null; cancelled?: InboxLaterRow; draft?: InboxDraft }> {
      const record = found(id);
      const op = input.op;
      if (op === "cancel") {
        stillWaiting(record);
        const draft = input.put_back === true ? (deps.putBack?.(record) ?? undefined) : undefined;
        append({ id, deleted: true, at: iso() });
        records.delete(id);
        cancelled.set(id, inboxLaterRow(record));
        deps.changed?.();
        arm();
        return { later: null, cancelled: inboxLaterRow(record), ...(draft ? { draft } : {}) };
      }
      if (op === "ok") {
        if (by.kind !== "person") throw new LaterError("person_only", "Only the person can OK a message in their name, in the Inbox.", 403);
        stillWaiting(record);
        const { needs_ok: _gone, ...rest } = record;
        const next = put(rest);
        await fire(id);
        return { later: inboxLaterRow(records.get(id) ?? next) };
      }
      if (op === "edit") {
        stillWaiting(record);
        const send_at = input.send_at === undefined ? record.send_at : sendAtOf(input.send_at);
        // `words`: only the words change (a command's edit); `request`: the whole Send again (the window's).
        const field = record.kind === "new" ? "body" : "words";
        const words = typeof input.words === "string" ? { ...record.request, [field]: input.words } : input.request === undefined ? null : requestOf(input.request);
        const fromCommand = by.kind === "command" && words !== null;
        const next = put({
          ...record,
          send_at,
          ...(words ? { request: words } : {}),
          // A failed one given a new time waits again.
          state: "waiting",
          failed: undefined,
          ...(fromCommand || record.needs_ok ? { needs_ok: true as const } : {}),
        });
        arm();
        return { later: inboxLaterRow(next) };
      }
      if (op === "send_now" || op === "retry") {
        stillWaiting(record);
        put({ ...record, state: "waiting", failed: undefined, send_at: iso(), ...(op === "retry" ? { anyway: true as const } : {}) });
        await fire(id);
        return { later: records.has(id) ? inboxLaterRow(records.get(id)!) : null };
      }
      throw new LaterError("validation_error", "op: edit, send_now, retry, ok or cancel.", 400);
    },
    /**
     * `GET /api/inbox/later[?thread=]`, `POST /api/inbox/later` (`kind`, `message_id`, `request`, `send_at`),
     * `POST /api/inbox/later/:id` (`op`). `person`: whether this request is the person's own press.
     */
    async route(req: Request, url: URL, readBody: (req: Request) => Promise<Record<string, unknown>>, person: (body: Record<string, unknown>) => boolean): Promise<Response | null> {
      const path = url.pathname;
      if (path !== "/api/inbox/later" && !path.startsWith("/api/inbox/later/")) return null;
      const reply = (body: unknown, status = 200) => Response.json(body, { status });
      try {
        if (path === "/api/inbox/later") {
          if (req.method === "GET") return reply({ later: api.list(url.searchParams.get("thread") ?? undefined, deps.shown?.(url.searchParams.get("inbox"))) });
          if (req.method !== "POST") return reply({ error: "Use GET or POST." }, 405);
          const body = await readBody(req);
          return reply({ later: api.create(body, byOf(body, person(body))) });
        }
        const id = path.slice("/api/inbox/later/".length);
        if (!/^ltr_[a-z0-9]+$/.test(id)) return reply({ error: "No such scheduled message.", code: "later_not_found" }, 404);
        if (req.method === "GET") return reply(cancelled.has(id) && !records.has(id) ? { later: null, cancelled: cancelled.get(id) } : { later: api.get(id) });
        if (req.method !== "POST") return reply({ error: "Use GET or POST." }, 405);
        const body = await readBody(req);
        return reply(await api.act(id, body, byOf(body, person(body))));
      } catch (error) {
        if (error instanceof LaterError) return reply({ error: error.message, code: error.code }, error.status);
        throw error;
      }
    },
    check,
    start(): void {
      if (interval) return;
      interval = setInterval(() => void check(), CHECK_MS);
      (interval as { unref?: () => void }).unref?.();
      void check();
      arm();
    },
    stop(): void {
      if (interval) clearInterval(interval);
      if (timer) clearTimeout(timer);
      interval = null;
      timer = null;
    },
  };
  return api;
}

/** A command says who it is (`by`, the agent's name); a request without the person's window mark is a command's. */
function byOf(body: Record<string, unknown>, person: boolean): InboxLater["by"] {
  if (person) return { kind: "person" };
  const name = typeof body.by === "string" && body.by.trim() ? body.by.trim().slice(0, 80) : "A command";
  return { kind: "command", name };
}

export type InboxLaterApi = ReturnType<typeof createInboxLater>;
