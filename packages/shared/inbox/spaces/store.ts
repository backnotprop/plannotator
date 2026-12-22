/**
 * Local spaces (docs/agent-guides/inbox-spaces.md): hosted Spaces' model on this computer, behind the experimental
 * switch `spaces`. A space is an append-only log of `Recorded` events (@plannotator/contract), and its state is
 * always that log folded by the contract's `apply`. The folded state kept beside it is a cache, rebuilt when the
 * contract's `stateVersion` or the log changes.
 *
 * <dataDir>/inbox/spaces/
 *   <pln_id>/events.jsonl  the truth: one `Recorded` per line, seq 1, 2, 3…
 *   <pln_id>/keys.jsonl    idempotency keys: { key, request, seq, line, result } (`line`: sha256 of the event line)
 *   <pln_id>/state.json    the cache: { stateVersion, size, mtimeMs, last, state, damaged }
 *   <pln_id>/links.jsonl   Inbox thread ↔ this space: { space_id, thread_id, at }, local only, never in the log
 *   created.jsonl          create_space's keys: { key, request, id }
 *   actors.jsonl           who an Actor is here: { key, id } ("person", or "agent:<host>:<session>")
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Recorded } from "@plannotator/contract/events";
import type { Event } from "@plannotator/contract/events";
import type { Actor } from "@plannotator/contract/people";
import type { SpaceKind } from "@plannotator/contract/kinds";
import { apply, type PlanState } from "@plannotator/contract/state";
import { stateVersion } from "@plannotator/contract/state-parts";
import { InboxError, inboxDir } from "../schema";
import { appendLine, readJsonLines, readLines, tailOf, withFolderLock, writeWhole } from "./files";
import { newSpaceId, SPACE_ID_PATTERN } from "./ids";

export type { Actor, Event, PlanState, Recorded };

/** A write's idempotency: the caller's key and a hash of its request (the same key with another request is refused). */
export interface SpaceIdempotency {
  key: string;
  request: string;
}

interface KeyLine {
  key: string;
  request: string;
  seq: number;
  line: string;
  result: Record<string, unknown>;
}

interface CreatedLine {
  key: string;
  request: string;
  id: string;
}

interface StateCache {
  stateVersion: number;
  size: number;
  mtimeMs: number;
  /** sha256 of the log's last whole line. */
  last: string;
  state: PlanState;
  damaged: SpaceDamage | null;
}

/** Where a log is damaged: the seq of the first line the fold refused, and why (`apply`'s reason, or `invalid_event`). */
export interface SpaceDamage {
  seq: number;
  reason: string;
}

export interface SpaceLink {
  space_id: string;
  thread_id: string;
  at: string;
}

export type ActorWho = { kind: "person"; name: string } | { kind: "agent"; host: string | null; session: string | null; name: string };

/** An actor's key in `actors.jsonl`; null for an agent with no session (never one key for all of them). */
const actorKey = (who: ActorWho): string | null => (who.kind === "person" ? "person" : who.session ? `agent:${who.host ?? ""}:${who.session}` : null);

export const SPACE_IDEMPOTENCY_CONFLICT ="That idempotency key was used for a different request.";

export function spacesDir(dataDir: string): string {
  return join(inboxDir(dataDir), "spaces");
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** A read of a space's events (read_space, the window's GET) returns at most this many: the default and the most. */
export const READ_SPACE_EVENTS = 200;

/**
 * One bounded page of a space's events (oldest first). Without `since`: the most recent `limit`, and `earlier_events`,
 * how many before them it left out. With `since` (0 is the start): the first `limit` after it, and `later_events`, how
 * many after them are left: read on with `since` the last one's seq until there are none.
 */
export function eventsPage(events: Recorded[], since: number | null, limit: number = READ_SPACE_EVENTS): { events: Recorded[]; earlier_events?: number; later_events?: number } {
  const most = Math.min(Math.max(1, Math.floor(Number.isFinite(limit) ? limit : READ_SPACE_EVENTS)), READ_SPACE_EVENTS);
  if (since === null) {
    const recent = events.slice(-most);
    const earlier = events.length - recent.length;
    return { events: recent, ...(earlier > 0 ? { earlier_events: earlier } : {}) };
  }
  const after = events.filter((r) => r.seq > since);
  const page = after.slice(0, most);
  const later = after.length - page.length;
  return { events: page, ...(later > 0 ? { later_events: later } : {}) };
}

/** The hash a request is compared by: its JSON with keys in order. */
export function spaceRequestHash(value: unknown): string {
  const sorted = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v;
  return sha256(JSON.stringify(sorted(value)));
}

export class SpaceStore {
  constructor(
    readonly root: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private readonly written = new Set<(id: string, seq: number) => void>();

  /** Each event this store appends, as it lands (the windows' `event: spaces`). Returns the unsubscribe. */
  listen(listener: (id: string, seq: number) => void): () => void {
    this.written.add(listener);
    return () => void this.written.delete(listener);
  }

  static open(dataDir: string, options: { now?: () => Date } = {}): SpaceStore {
    return new SpaceStore(spacesDir(dataDir), options.now);
  }

  private dir(id: string): string {
    if (!SPACE_ID_PATTERN.test(id)) throw new InboxError("not_found", "No such space.");
    return join(this.root, id);
  }

  /** Every space here, newest change first. */
  list(): { id: string; state: PlanState }[] {
    let names: string[];
    try {
      names = readdirSync(this.root);
    } catch {
      return [];
    }
    const out: { id: string; state: PlanState }[] = [];
    for (const id of names) {
      if (!SPACE_ID_PATTERN.test(id)) continue;
      const folded = this.fold(id);
      if (folded) out.push({ id, state: folded.state });
    }
    return out.sort((a, b) => b.state.updatedAt.localeCompare(a.state.updatedAt));
  }

  /** The space's state: the cache while it matches the log and this `stateVersion`, else the log folded again. */
  state(id: string): PlanState {
    return this.read(id).state;
  }

  /** The state, and where the log is damaged (`null`: it is not): the state is then the fold up to the last good line. */
  read(id: string): { state: PlanState; damaged: SpaceDamage | null } {
    const folded = this.fold(id);
    if (!folded) throw new InboxError("not_found", "No such space.");
    return folded;
  }

  /**
   * The recorded events after `since` (0: all), in order, up to a damaged line. A whole log the fold took (its state is
   * the cache's, checked against the log) is read as it was written, line by line, without being validated and folded
   * again; a damaged one is folded to find where it stops.
   */
  events(id: string, since = 0): Recorded[] {
    const { damaged } = this.read(id);
    const lines = readLines(join(this.dir(id), "events.jsonl")).lines;
    if (damaged) return this.recorded(lines).events.filter((r) => r.seq > since);
    const out: Recorded[] = [];
    for (const line of lines) {
      try {
        const recorded = JSON.parse(line) as Recorded;
        if (recorded.seq > since) out.push(recorded);
      } catch {
        // A crash's cut line, as the fold skips it.
      }
    }
    return out;
  }

  /**
   * The log folded line by line. A line that is not JSON is a crash's cut line that a later write ended (never folded,
   * as the cut last line is never read). A whole line that is not a `Recorded`, or that `apply` refuses, damages the
   * log there: the fold stops at the line before, and the space takes no more writes (`space_damaged`).
   */
  private recorded(lines: string[]): { events: Recorded[]; state: PlanState | undefined; damaged: SpaceDamage | null } {
    const events: Recorded[] = [];
    let state: PlanState | undefined;
    for (const line of lines) {
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch {
        continue;
      }
      const rawSeq = (raw as { seq?: unknown } | null)?.seq;
      const seq = typeof rawSeq === "number" ? rawSeq : (state?.seq ?? 0) + 1;
      const parsed = Recorded.safeParse(raw);
      if (!parsed.success) return { events, state, damaged: { seq, reason: "invalid_event" } };
      const applied = apply(state, parsed.data);
      if (!applied.ok) return { events, state, damaged: { seq, reason: applied.reason } };
      state = applied.state;
      events.push(parsed.data);
    }
    return { events, state, damaged: null };
  }

  /** What the cache is checked against: the log's size, mtime and a hash of its last whole line (read from its end). */
  private mark(file: string): Omit<StateCache, "stateVersion" | "state" | "damaged"> | null {
    const tail = tailOf(file);
    return tail && { size: tail.size, mtimeMs: tail.mtimeMs, last: sha256(tail.last ?? "") };
  }

  private fold(id: string): { state: PlanState; damaged: SpaceDamage | null } | null {
    const dir = this.dir(id);
    const events = join(dir, "events.jsonl");
    const mark = this.mark(events);
    if (!mark) return null;
    try {
      const cache = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as StateCache;
      if (cache.stateVersion === stateVersion && cache.size === mark.size && cache.mtimeMs === mark.mtimeMs && cache.last === mark.last) return { state: cache.state, damaged: cache.damaged ?? null };
    } catch {
      // No cache, or a damaged one: folded below.
    }
    // Read after the mark: a line appended in between leaves a cache under the older mark, which no later read matches.
    const { state, damaged } = this.recorded(readLines(events).lines);
    if (!state) return null;
    this.cache(dir, { ...mark, stateVersion, state, damaged });
    return { state, damaged };
  }

  private cache(dir: string, cache: StateCache): void {
    try {
      writeWhole(join(dir, "state.json"), `${JSON.stringify(cache)}\n`);
    } catch {
      // The cache is never needed: the next read folds the log.
    }
  }

  /** A key's first result, when its write is in the log (a key whose event a crash cut off is no key). */
  private keyed(id: string, key: string): KeyLine | null {
    const lines = readJsonLines<KeyLine>(join(this.dir(id), "keys.jsonl")).filter((line) => line.key === key);
    if (lines.length === 0) return null;
    const bySeq = new Map<number, string>();
    for (const line of readLines(join(this.dir(id), "events.jsonl")).lines) {
      try {
        bySeq.set((JSON.parse(line) as { seq: number }).seq, line);
      } catch {
        // Damaged.
      }
    }
    for (const entry of lines.reverse()) {
      const line = bySeq.get(entry.seq);
      if (line !== undefined && sha256(line) === entry.line) return entry;
    }
    return null;
  }

  /**
   * Record one event `by` an actor. Refused with the contract's reason (`invalid_transition`), `invalid_request`
   * when it is not a valid event, `not_found`, or `idempotency_conflict`. The same key and request again: the first
   * result, `replayed`.
   */
  append(id: string, write: { by: Actor; event: Event; idempotency?: SpaceIdempotency; extra?: Record<string, unknown>; link?: string }): Promise<{ result: Record<string, unknown>; state: PlanState; replayed: boolean; recorded: Recorded | null }> {
    const dir = this.dir(id);
    if (write.event.type !== "plan.created" && !existsSync(join(dir, "events.jsonl"))) throw new InboxError("not_found", "No such space.");
    return withFolderLock(dir, (held) => {
      if (write.idempotency) {
        const first = this.keyed(id, write.idempotency.key);
        if (first) {
          if (first.request !== write.idempotency.request) throw new InboxError("idempotency_conflict", SPACE_IDEMPOTENCY_CONFLICT);
          if (write.link) this.linkHeld(id, write.link, held);
          return { result: first.result, state: this.state(id), replayed: true, recorded: null };
        }
      }
      const folded = this.fold(id);
      if (!folded && write.event.type !== "plan.created") throw new InboxError("not_found", "No such space.");
      // Never past a damaged line: the next seq would fork the log there (every seq after it is on disk, unfolded).
      if (folded?.damaged) throw new InboxError("space_damaged", `This space's log is damaged at seq ${folded.damaged.seq} (${folded.damaged.reason}): it takes no more writes.`);
      const before = folded?.state;
      const parsed = Recorded.safeParse({ seq: (before?.seq ?? 0) + 1, at: this.now().toISOString(), by: write.by, event: write.event });
      if (!parsed.success) throw new InboxError("invalid_request", parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
      const applied = apply(before, parsed.data);
      if (!applied.ok) throw new InboxError("invalid_transition", applied.reason);
      const line = JSON.stringify(parsed.data);
      const result = { seq: parsed.data.seq, stage: applied.state.stage, ...write.extra };
      // The key first: a crash before the event leaves a key whose line is not in the log, which counts as no key.
      held();
      if (write.idempotency) {
        appendLine(join(dir, "keys.jsonl"), JSON.stringify({ ...write.idempotency, seq: parsed.data.seq, line: sha256(line), result } satisfies KeyLine));
        held();
      }
      // A sessionless agent's `agt_` goes on record with the write that lands (`actor`), before its event: a crash in
      // between leaves an actor with no write, never a write by an actor the person cannot start.
      const owed = this.owed.get(write.by);
      if (owed) {
        appendLine(join(this.root, "actors.jsonl"), owed);
        this.owed.delete(write.by);
      }
      appendLine(join(dir, "events.jsonl"), line);
      // The thread link is part of this write: a crash before it is mended by the keyed retry (above).
      if (write.link) this.linkHeld(id, write.link, held);
      const mark = this.mark(join(dir, "events.jsonl"));
      if (mark) this.cache(dir, { ...mark, stateVersion, state: applied.state, damaged: null });
      // The line is on disk: a listener's failure must not turn the write into a refusal.
      for (const listener of this.written) {
        try {
          listener(id, parsed.data.seq);
        } catch {}
      }
      return { result, state: applied.state, replayed: false, recorded: parsed.data };
    });
  }

  /** A new space: one `plan.created` at seq 1. A create_space key is kept per Inbox (hosted: per team). */
  create(input: { by: Actor; title: string; summary: string; repo?: string; kind?: SpaceKind; idempotency?: SpaceIdempotency; threadId?: string }): Promise<{ id: string; state: PlanState; replayed: boolean }> {
    return withFolderLock(this.root, async (held) => {
      const created = join(this.root, "created.jsonl");
      const first = input.idempotency ? readJsonLines<CreatedLine>(created).reverse().find((line) => line.key === input.idempotency!.key) : undefined;
      if (first && first.request !== input.idempotency!.request) throw new InboxError("idempotency_conflict", SPACE_IDEMPOTENCY_CONFLICT);
      const made = first ? this.fold(first.id) : null;
      if (first && made) {
        // The replay links as the first call meant to (a crash may have cut it off after the event).
        if (input.threadId) await this.link(first.id, input.threadId);
        return { id: first.id, state: made.state, replayed: true };
      }
      // A key whose space a crash never wrote keeps its id.
      const id = first?.id ?? newSpaceId("pln");
      if (input.idempotency && !first) {
        held();
        appendLine(created, JSON.stringify({ ...input.idempotency, id } satisfies CreatedLine));
      }
      const event: Event = { type: "plan.created", title: input.title, summary: input.summary, ...(input.repo === undefined ? {} : { repo: input.repo }), ...(input.kind === undefined ? {} : { kind: input.kind }) };
      const { state } = await this.append(id, { by: input.by, event, ...(input.threadId ? { link: input.threadId } : {}) });
      return { id, state, replayed: false };
    });
  }

  /** A sessionless agent's actor line, owed until its write lands (`append`). */
  private readonly owed = new WeakMap<Actor, string>();

  /**
   * Who an actor is here, minted once and kept: the person (`usr_`), or one agent session (`agt_`). An agent call with
   * no session is its own agent, as another tool's message without a session is no session's: a new `agt_` each call,
   * never one shared by every sessionless agent of a host. Its id goes on record (so the person can start it) only
   * when `append` lands a write by this very Actor; a refusal, a replay or an unknown space records nothing.
   */
  async actor(who: ActorWho): Promise<Actor> {
    const name = who.name.trim().slice(0, 120) || (who.kind === "person" ? "You" : "Agent");
    const key = actorKey(who);
    if (!key) {
      const minted = newSpaceId("agt");
      const actor: Actor = { kind: who.kind, id: minted, name };
      this.owed.set(actor, JSON.stringify({ key: `agent:${who.kind === "agent" ? (who.host ?? "") : ""}:once:${minted}`, id: minted }));
      return actor;
    }
    const id =
      this.findActor(who) ??
      (await withFolderLock(this.root, (held) => {
        const again = this.findActor(who);
        if (again) return again;
        const minted = newSpaceId(who.kind === "person" ? "usr" : "agt");
        held();
        appendLine(join(this.root, "actors.jsonl"), JSON.stringify({ key, id: minted }));
        return minted;
      }));
    return { kind: who.kind, id, name };
  }

  /** The id an actor already has here, or null: reads only (nothing is minted). */
  findActor(who: ActorWho): string | null {
    const key = actorKey(who);
    return key ? (readJsonLines<{ key: string; id: string }>(join(this.root, "actors.jsonl")).find((line) => line.key === key)?.id ?? null) : null;
  }

  /** Whether an Actor id was minted here (`actors.jsonl`). */
  onRecord(id: string): boolean {
    return readJsonLines<{ key: string; id: string }>(join(this.root, "actors.jsonl")).some((line) => line.id === id);
  }

  /** Link an Inbox thread to a space (local only: never an event). The first link is the space's origin. */
  async link(spaceId: string, threadId: string): Promise<void> {
    this.state(spaceId);
    await withFolderLock(this.dir(spaceId), (held) => this.linkHeld(spaceId, threadId, held));
  }

  /** The link, once, in the space's own `links.jsonl` (its lock held: `held` throws once it is not). */
  private linkHeld(spaceId: string, threadId: string, held: () => void): void {
    if (this.links(spaceId).some((l) => l.thread_id === threadId)) return;
    held();
    appendLine(join(this.dir(spaceId), "links.jsonl"), JSON.stringify({ space_id: spaceId, thread_id: threadId, at: this.now().toISOString() } satisfies SpaceLink));
  }

  private links(spaceId: string): SpaceLink[] {
    return readJsonLines<SpaceLink>(join(this.dir(spaceId), "links.jsonl"));
  }

  /** The Inbox thread that created or first opened the space, or null. */
  originOf(spaceId: string): string | null {
    return this.links(spaceId)[0]?.thread_id ?? null;
  }

  /** The spaces an Inbox thread links to, oldest link first. */
  spacesOfThread(threadId: string): string[] {
    let names: string[];
    try {
      names = readdirSync(this.root);
    } catch {
      return [];
    }
    const linked = names.flatMap((id) => (SPACE_ID_PATTERN.test(id) ? this.links(id).filter((l) => l.thread_id === threadId) : []));
    return linked.sort((a, b) => a.at.localeCompare(b.at)).map((l) => l.space_id);
  }
}
