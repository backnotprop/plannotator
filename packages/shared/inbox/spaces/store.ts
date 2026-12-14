/**
 * Local spaces (docs/agent-guides/inbox-spaces.md): hosted Spaces' model on this computer, behind the experimental
 * switch `spaces`. A space is an append-only log of `Recorded` events (@plannotator/contract), and its state is
 * always that log folded by the contract's `apply`. The folded state kept beside it is a cache, rebuilt when the
 * contract's `stateVersion` or the log changes.
 *
 * <dataDir>/inbox/spaces/
 *   <pln_id>/events.jsonl  the truth: one `Recorded` per line, seq 1, 2, 3…
 *   <pln_id>/keys.jsonl    idempotency keys: { key, request, seq, line, result } (`line`: sha256 of the event line)
 *   <pln_id>/state.json    the cache: { stateVersion, size, state }
 *   created.jsonl          create_space's keys: { key, request, id }
 *   actors.jsonl           who an Actor is here: { key, id } ("person", or "agent:<host>:<session>")
 *   links.jsonl            Inbox thread ↔ space: { space_id, thread_id, at }, local only, never in a log
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Recorded } from "@plannotator/contract/events";
import type { Event } from "@plannotator/contract/events";
import type { Actor } from "@plannotator/contract/people";
import type { SpaceKind } from "@plannotator/contract/kinds";
import { apply, type PlanState } from "@plannotator/contract/state";
import { stateVersion } from "@plannotator/contract/state-parts";
import { InboxError, inboxDir } from "../schema";
import { appendLine, readJsonLines, readLines, withFolderLock, writeWhole } from "./files";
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
  state: PlanState;
}

export interface SpaceLink {
  space_id: string;
  thread_id: string;
  at: string;
}

export const SPACE_IDEMPOTENCY_CONFLICT = "That idempotency key was used for a different request.";

export function spacesDir(dataDir: string): string {
  return join(inboxDir(dataDir), "spaces");
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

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
      const state = this.fold(id);
      if (state) out.push({ id, state });
    }
    return out.sort((a, b) => b.state.updatedAt.localeCompare(a.state.updatedAt));
  }

  /** The space's state: the cache while it matches the log and this `stateVersion`, else the log folded again. */
  state(id: string): PlanState {
    const state = this.fold(id);
    if (!state) throw new InboxError("not_found", "No such space.");
    return state;
  }

  /** The recorded events after `since` (0: all), in order. */
  events(id: string, since = 0): Recorded[] {
    if (!existsSync(join(this.dir(id), "events.jsonl"))) throw new InboxError("not_found", "No such space.");
    return this.recorded(id).events.filter((r) => r.seq > since);
  }

  /** The log's events the fold accepts, in order: a damaged line, or one the reducer refuses (a seq taken twice), is left out. */
  private recorded(id: string, lines = readLines(join(this.dir(id), "events.jsonl")).lines): { events: Recorded[]; state: PlanState | undefined } {
    const events: Recorded[] = [];
    let state: PlanState | undefined;
    for (const line of lines) {
      try {
        const parsed = Recorded.safeParse(JSON.parse(line));
        if (!parsed.success) continue;
        const applied = apply(state, parsed.data);
        if (!applied.ok) continue;
        state = applied.state;
        events.push(parsed.data);
      } catch {
        // A damaged line: never folded.
      }
    }
    return { events, state };
  }

  private fold(id: string): PlanState | null {
    const dir = this.dir(id);
    const events = join(dir, "events.jsonl");
    let size: number;
    try {
      size = statSync(events).size;
    } catch {
      return null;
    }
    try {
      const cache = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as StateCache;
      if (cache.stateVersion === stateVersion && cache.size === size) return cache.state;
    } catch {
      // No cache, or a damaged one: folded below.
    }
    const read = readLines(events);
    const { state } = this.recorded(id, read.lines);
    if (!state) return null;
    this.cache(dir, read.size, state);
    return state;
  }

  private cache(dir: string, size: number, state: PlanState): void {
    try {
      writeWhole(join(dir, "state.json"), `${JSON.stringify({ stateVersion, size, state } satisfies StateCache)}\n`);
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
  append(id: string, write: { by: Actor; event: Event; idempotency?: SpaceIdempotency; extra?: Record<string, unknown> }): Promise<{ result: Record<string, unknown>; state: PlanState; replayed: boolean; recorded: Recorded | null }> {
    const dir = this.dir(id);
    if (write.event.type !== "plan.created" && !existsSync(join(dir, "events.jsonl"))) throw new InboxError("not_found", "No such space.");
    return withFolderLock(dir, () => {
      if (write.idempotency) {
        const first = this.keyed(id, write.idempotency.key);
        if (first) {
          if (first.request !== write.idempotency.request) throw new InboxError("idempotency_conflict", SPACE_IDEMPOTENCY_CONFLICT);
          return { result: first.result, state: this.state(id), replayed: true, recorded: null };
        }
      }
      const before = this.fold(id);
      if (!before && write.event.type !== "plan.created") throw new InboxError("not_found", "No such space.");
      const parsed = Recorded.safeParse({ seq: (before?.seq ?? 0) + 1, at: this.now().toISOString(), by: write.by, event: write.event });
      if (!parsed.success) throw new InboxError("invalid_request", parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
      const applied = apply(before ?? undefined, parsed.data);
      if (!applied.ok) throw new InboxError("invalid_transition", applied.reason);
      const line = JSON.stringify(parsed.data);
      const result = { seq: parsed.data.seq, stage: applied.state.stage, ...write.extra };
      // The key first: a crash before the event leaves a key whose line is not in the log, which counts as no key.
      if (write.idempotency) appendLine(join(dir, "keys.jsonl"), JSON.stringify({ ...write.idempotency, seq: parsed.data.seq, line: sha256(line), result } satisfies KeyLine));
      appendLine(join(dir, "events.jsonl"), line);
      this.cache(dir, statSync(join(dir, "events.jsonl")).size, applied.state);
      return { result, state: applied.state, replayed: false, recorded: parsed.data };
    });
  }

  /** A new space: one `plan.created` at seq 1. A create_space key is kept per Inbox (hosted: per team). */
  create(input: { by: Actor; title: string; summary: string; repo?: string; kind?: SpaceKind; idempotency?: SpaceIdempotency; threadId?: string }): Promise<{ id: string; state: PlanState; replayed: boolean }> {
    return withFolderLock(this.root, async () => {
      const created = join(this.root, "created.jsonl");
      const first = input.idempotency ? readJsonLines<CreatedLine>(created).reverse().find((line) => line.key === input.idempotency!.key) : undefined;
      if (first && first.request !== input.idempotency!.request) throw new InboxError("idempotency_conflict", SPACE_IDEMPOTENCY_CONFLICT);
      const made = first ? this.fold(first.id) : null;
      if (first && made) return { id: first.id, state: made, replayed: true };
      // A key whose space a crash never wrote keeps its id.
      const id = first?.id ?? newSpaceId("pln");
      if (input.idempotency && !first) appendLine(created, JSON.stringify({ ...input.idempotency, id } satisfies CreatedLine));
      const event: Event = { type: "plan.created", title: input.title, summary: input.summary, ...(input.repo === undefined ? {} : { repo: input.repo }), ...(input.kind === undefined ? {} : { kind: input.kind }) };
      const { state } = await this.append(id, { by: input.by, event });
      if (input.threadId) this.linkUnlocked(id, input.threadId);
      return { id, state, replayed: false };
    });
  }

  /** Who an actor is here, minted once and kept: the person (`usr_`), or one agent session (`agt_`). */
  async actor(who: { kind: "person"; name: string } | { kind: "agent"; host: string | null; session: string | null; name: string }): Promise<Actor> {
    const key = who.kind === "person" ? "person" : `agent:${who.host ?? ""}:${who.session ?? ""}`;
    const file = join(this.root, "actors.jsonl");
    const find = () => readJsonLines<{ key: string; id: string }>(file).find((line) => line.key === key)?.id;
    const id =
      find() ??
      (await withFolderLock(this.root, () => {
        const again = find();
        if (again) return again;
        const minted = newSpaceId(who.kind === "person" ? "usr" : "agt");
        appendLine(file, JSON.stringify({ key, id: minted }));
        return minted;
      }));
    return { kind: who.kind, id, name: who.name.trim().slice(0, 120) || (who.kind === "person" ? "You" : "Agent") };
  }

  /** Link an Inbox thread to a space (local only: never an event). The first link is the space's origin. */
  async link(spaceId: string, threadId: string): Promise<void> {
    this.state(spaceId);
    await withFolderLock(this.root, () => this.linkUnlocked(spaceId, threadId));
  }

  private linkUnlocked(spaceId: string, threadId: string): void {
    if (this.links().some((l) => l.space_id === spaceId && l.thread_id === threadId)) return;
    appendLine(join(this.root, "links.jsonl"), JSON.stringify({ space_id: spaceId, thread_id: threadId, at: this.now().toISOString() } satisfies SpaceLink));
  }

  private links(): SpaceLink[] {
    return readJsonLines<SpaceLink>(join(this.root, "links.jsonl"));
  }

  /** The Inbox thread that created or first opened the space, or null. */
  originOf(spaceId: string): string | null {
    return this.links().find((l) => l.space_id === spaceId)?.thread_id ?? null;
  }

  /** The spaces an Inbox thread links to, oldest link first. */
  spacesOfThread(threadId: string): string[] {
    return [...new Set(this.links().filter((l) => l.thread_id === threadId).map((l) => l.space_id))];
  }
}
