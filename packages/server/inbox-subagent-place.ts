/**
 * Which thread a subagent is on (experimental switch `subagents`, docs/agent-guides/inbox-subagents.md, "Which thread").
 *
 * Only on evidence, and nowhere until there is some. Sure: it wrote in a thread itself, its parent is placed, its prompt
 * names exactly one open thread of its session, or the session has one open thread. Likely, decided once its session's
 * turn ends: the thread the turn last wrote in before the start (else the thread of the message that began the turn) and
 * the first it wrote in after; one of them, or both the same. Nothing when they differ, when the turn wrote in two
 * threads, or when it started others too. Never from its name or the words of its task. A sure place stays; sure evidence
 * that comes later moves a likely one.
 */

/** One turn's evidence, kept on the subagent until the turn ends (and in subagents.json, so a restart loses none). */
export interface SubagentPend {
  /** When the turn began (the session's `busySince`); -1: read again from the file, the next turn seen is this one. */
  turn: number;
  /** The thread the turn wrote in last before the start, else its message's. */
  before: string | null;
  /** The first thread the turn wrote in after the start. */
  next?: string;
  /** Every thread the turn wrote in. */
  wrote: string[];
  /** Others started in the same turn. */
  batch?: true;
}

export interface SubagentPlaced {
  id: string;
  parent?: string;
  thread: string | null;
  sure?: true;
  pend?: SubagentPend;
}

export interface SubagentPlaceDeps {
  /** The session's turn: when it began and the thread of the message that began it; null: idle; undefined: not heard of yet. */
  turn(session: string): { since: number; thread: string | null } | null | undefined;
  /** The session's open threads (inbox-shared-session.ts). */
  open(session: string): readonly string[];
  /** The thread a message or thread id names; null when there is none here. */
  threadOfId(id: string): string | null;
}

interface Turn {
  since: number;
  thread: string | null;
  wrote: string[];
  last: string | null;
  started: number;
}

export function createSubagentPlace(deps: SubagentPlaceDeps) {
  const turns = new Map<string, Turn>();
  /** The pending ones of each session that came from the file: they adopt the next turn seen. */
  const loaded = new Set<string>();

  const turnOf = (session: string, held: Iterable<SubagentPlaced>): Turn | null | undefined => {
    const now = deps.turn(session);
    if (now === undefined) return undefined;
    let turn = turns.get(session) ?? null;
    if (!now) {
      turns.delete(session);
      // Idle when first heard of after a restart: the turn they started in has ended.
      if (loaded.delete(session)) for (const one of held) if (one.pend?.turn === -1) one.pend.turn = 0;
      return null;
    }
    if (!turn || turn.since !== now.since) {
      turn = { since: now.since, thread: now.thread, wrote: [], last: null, started: 0 };
      turns.set(session, turn);
      if (loaded.delete(session)) {
        for (const one of held) {
          if (one.pend?.turn !== -1) continue;
          one.pend.turn = now.since;
          if (!one.parent) turn.started++;
          for (const thread of one.pend.wrote) if (!turn.wrote.includes(thread)) turn.wrote.push(thread);
        }
      }
    }
    return turn;
  };

  const placeAt = (one: SubagentPlaced, thread: string | null, sure: boolean): boolean => {
    delete one.pend;
    if (one.thread === thread && !!one.sure === sure) return false;
    one.thread = thread;
    if (sure) one.sure = true;
    else delete one.sure;
    return true;
  };

  return {
    /** Read from the file: an unplaced one's turn is the session's next one seen. */
    loaded(session: string, held: Iterable<SubagentPlaced>): void {
      for (const one of held) if (one.pend) {
        one.pend.turn = -1;
        loaded.add(session);
      }
    },

    /** First heard of. `named`: the message or thread ids its prompt named (a newer plugin). */
    started(session: string, one: SubagentPlaced, named: readonly string[], all: Iterable<SubagentPlaced>): void {
      const held = [...all];
      const open = deps.open(session);
      const there = [...new Set(named.map((id) => deps.threadOfId(id)).filter((thread): thread is string => !!thread && open.includes(thread)))];
      if (there.length === 1) return void placeAt(one, there[0]!, true);
      if (one.parent) return;
      if (open.length === 1) return void placeAt(one, open[0]!, true);
      const turn = turnOf(session, held);
      if (!turn) return;
      one.pend = { turn: turn.since, before: turn.last ?? turn.thread, wrote: [...turn.wrote] };
      if (++turn.started > 1) for (const other of held) if (other.pend?.turn === turn.since) other.pend.batch = true;
    },

    /** The session wrote in a thread; `by`: the subagent that wrote it, when one did. True when a place changed. */
    wrote(session: string, thread: string, by: SubagentPlaced | null, all: Iterable<SubagentPlaced>): boolean {
      if (by) return by.sure ? false : placeAt(by, thread, true);
      const held = [...all];
      const turn = turnOf(session, held);
      if (!turn) return false;
      if (!turn.wrote.includes(thread)) turn.wrote.push(thread);
      turn.last = thread;
      for (const one of held) {
        if (one.pend?.turn !== turn.since) continue;
        one.pend.next ??= thread;
        if (!one.pend.wrote.includes(thread)) one.pend.wrote.push(thread);
      }
      return false;
    },

    /** Decides the ones whose turn ended, and the ones whose parent is placed now. True when a place changed. */
    settle(session: string, held: ReadonlyMap<string, SubagentPlaced>): boolean {
      const turn = turnOf(session, held.values());
      let changed = false;
      for (const one of held.values()) {
        const pend = one.pend;
        if (!pend || turn === undefined || pend.turn === -1 || pend.turn === turn?.since) continue;
        const sole = !pend.batch && pend.wrote.length < 2 && !(pend.before && pend.next && pend.before !== pend.next);
        changed = placeAt(one, sole ? (pend.before ?? pend.next ?? null) : null, false) || changed;
      }
      // A parent's place is its children's, however deep, unless one has a sure place of its own.
      for (let more = true; more; ) {
        more = false;
        for (const one of held.values()) {
          const parent = one.parent ? held.get(one.parent) : undefined;
          if (!parent?.thread || one.sure || one.pend || (one.thread === parent.thread && !!one.sure === !!parent.sure)) continue;
          more = placeAt(one, parent.thread, !!parent.sure) || more;
          changed = true;
        }
      }
      return changed;
    },
  };
}
export type SubagentPlace = ReturnType<typeof createSubagentPlace>;
