/**
 * Which Inbox the store's threads and agents are in: the places (inboxes.ts), the agents' own Inboxes
 * (agent-inboxes.ts), and where a new thread starts (`placeNewThread`). With one Inbox it writes nothing and every
 * thread is in it.
 */
import { INBOX_PERMISSION_SESSION_PREFIX } from "@plannotator/core/inbox-permission";
import { isInboxNote, type InboxMessage } from "@plannotator/core/inbox-types";
import { AgentInboxes } from "./agent-inboxes";
import { INBOX_FIRST_ID, inboxRecord, isInboxBoxId, type InboxBoxId, type InboxScope } from "./inbox-set";
import { InboxPlaces, type InboxLeft, type InboxMoveItem, type InboxSettling } from "./inboxes";
import { InboxError } from "./schema";

/** What placing reads of the store. */
export interface PlacementStore extends InboxSettling {
  /** The threads a session wrote in or the person wrote to it in, in the order they began. */
  threadsOfSession(session: string): Iterable<string>;
  /** Whether a thread is open, and when it was last written in; null for one that is gone. */
  activityOf(threadId: string): { open: boolean; at: string } | null;
  /** The open threads of a project and those combined with it. */
  openThreadsOf(projectId: string): Iterable<string>;
  continues(session: string): readonly string[];
  /** The thread a Swarm's ghost thread belongs to. */
  ghostParentOf(threadId: string): string | null;
  /** The agent a person's message goes to when it names none. */
  answers(message: InboxMessage): NamedAgent | null;
  messagesOf(threadId: string): Iterable<InboxMessage>;
  /** The sessions of a thread's swarm on this computer. */
  swarmOf(threadId: string): Iterable<string>;
  /** The sessions of a thread that are on linked computers, its swarm's included, each with its computer. */
  farOf(threadId: string): ReadonlyMap<string, string>;
  /** Whether it is a thread, a card or a routine here. */
  movable(id: string): boolean;
  /** What moves with it: a thread's own card and routine; a routine's thread, or a super thread's threads. */
  goesWith(id: string): readonly string[];
}

interface NamedAgent {
  session: string | null;
  machine?: string;
}

/**
 * What one linked computer tells another of a move or a message it holds, for the threads and agents that are the
 * other's own: `along` are a coordinator's threads there, which move when they are still in `from`; `joins` are its
 * agents and the Inboxes they join; `undo` takes the move of that id back there.
 */
export interface InboxFollow {
  move?: string;
  undo?: string;
  inbox?: InboxBoxId;
  from?: InboxBoxId;
  along?: string[];
  joins?: Record<string, InboxBoxId[]>;
  /** The moved threads its agents are to be told of, by thread. */
  tell?: Record<string, string[]>;
  /** The thread the person wrote to them in. */
  by_person?: string;
}

/** What the server knows of a thread that the store does not. */
export interface PlacementLinks {
  /** A coordinator's chat. */
  chatOf(coordinator: string): string | null;
  /** The threads the live coordinator of this chat runs or finished; null when it is no coordinator's chat. */
  heldBy(chat: string): readonly string[] | null;
  /** The threads it runs or finished on linked computers. */
  heldFar(chat: string): readonly { machine: string; thread: string }[];
  /** The Inboxes a linked computer's agent is in, as that computer keeps them; null for an agent no linked computer lists. */
  inboxesOf(session: string): readonly InboxBoxId[] | null;
  /** Held while that computer is away. The same key is sent once. */
  follow(machine: string, key: string, ask: InboxFollow): void;
  /** The same to every linked computer. */
  followAll(key: string, ask: InboxFollow): void;
  /** The agent of a thread now. */
  ownerOf(threadId: string): string | null;
  /** The threads a Combine makes one of, by the key its new thread is sent with. */
  combined(key: string): readonly string[];
}

export interface InboxMoveAnswer {
  /** Each item that is where it was sent, what moved along included, and where it was. */
  moved: { id: string; from: InboxBoxId }[];
  /** Asked for and left where they are. */
  skipped: InboxLeft[];
}

/** The conversation a session id is of: a permission prompt's is its asker's; a start's placeholder (`launch:<id>`) has none yet. */
function conversation(session: string | null | undefined): string | null {
  if (!session || session.startsWith("launch:")) return null;
  return session.startsWith(INBOX_PERMISSION_SESSION_PREFIX) ? session.slice(INBOX_PERMISSION_SESSION_PREFIX.length) : session;
}

/** The agents a message brings into its thread: who wrote it, who it is to, who it tags. */
function named(message: InboxMessage, store: PlacementStore): { session: string; machine?: string }[] {
  const all: (NamedAgent | null | undefined)[] = message.author.kind === "agent" ? [message.author] : [message.to ?? store.answers(message), ...(message.tags ?? [])];
  return all.flatMap((one) => {
    const session = conversation(one?.session);
    return session ? [{ session, ...(one!.machine ? { machine: one!.machine } : {}) }] : [];
  });
}

const agentsIn = (message: InboxMessage, store: PlacementStore): string[] => named(message, store).flatMap((one) => (one.machine ? [] : [one.session]));

export class InboxPlacement {
  readonly places: InboxPlaces;
  readonly agents: AgentInboxes;
  /** This computer's `ibx_…` id, on the changes it makes to the Inboxes. */
  self = "";
  /** Set by the server at its start. */
  links: PlacementLinks | null = null;
  /** The switch `inboxMultipleInboxes`: off, no answer names an Inbox. Where things are is kept all the same. */
  on: () => boolean = () => true;

  constructor(
    dir: string,
    private readonly store: PlacementStore,
  ) {
    this.places = new InboxPlaces(dir, () => this.self, store);
    this.agents = new AgentInboxes(dir, {
      means: (inbox) => this.means(inbox),
      real: (inbox) => this.places.real(inbox),
      ofThreads: (session) => [...store.threadsOfSession(session)].map((thread) => this.realInboxOf(thread)),
      continues: (session) => store.continues(session),
    });
  }

  /** Whether what a window reads says which Inbox things are in. */
  said(): boolean {
    return this.places.active() && this.on();
  }

  /** Whether agents are told there are several: with one they know nothing of it, also when others were deleted. */
  several(): boolean {
    return this.said() && this.places.list().length > 1;
  }

  /** What a window's row of a card or a routine says: where it is, and its last move. Nothing while `said` is false. */
  placeOf(id: string, inbox = this.inboxOf(id)): { inbox?: InboxBoxId; moved?: string } {
    if (!this.said()) return {};
    const moved = this.places.lastMove(id);
    return { inbox, ...(moved ? { moved } : {}) };
  }

  means(inbox: InboxBoxId): InboxBoxId {
    return this.places.stands(inbox) ?? INBOX_FIRST_ID;
  }

  /** Once the store is open: a change of the Inboxes cut short is finished. */
  start(): void {
    try {
      this.places.settleRedirected();
    } catch {
      // Tried again at the next start.
    }
  }

  inboxOf(threadId: string): InboxBoxId {
    return this.places.inboxOf(this.store.ghostParentOf(threadId) ?? threadId);
  }

  /** The Inbox it is kept in, never the first for a deleted one: what is written down for its agents and what is made beside it. */
  realInboxOf(threadId: string): InboxBoxId {
    return this.places.realInboxOf(this.store.ghostParentOf(threadId) ?? threadId);
  }

  /**
   * Whether a read of `scope` takes the thread. The store's reads require one; a caller nothing type-checks (a test, a
   * dev script) that names none reads every Inbox.
   */
  holds(scope: InboxScope | undefined, threadId: string): boolean {
    return scope === undefined || scope === "all" || this.inboxOf(threadId) === scope;
  }

  /**
   * For one read of the agents: the Inboxes each is seen in, null while there is one. One that wrote nothing yet is where
   * its thread is (a start's), else where its first would go.
   */
  seenIn(): ((session: string, projectId: string | null, threadId: string | null) => readonly InboxBoxId[]) | null {
    if (!this.said()) return null;
    const most = new Map<string, InboxBoxId>();
    return (session, projectId, threadId) => {
      const all = this.agents.of(session);
      if (all.length > 0) return all;
      if (threadId) return [this.inboxOf(threadId)];
      if (!projectId) return [INBOX_FIRST_ID];
      const inbox = most.get(projectId) ?? this.means(this.mostOf(projectId));
      most.set(projectId, inbox);
      return [inbox];
    };
  }

  /** For a linked computer: an agent's Inboxes as they are kept, null when `seenIn` says the same. */
  keptIn(session: string): readonly InboxBoxId[] | null {
    const kept = this.agents.really(session);
    return kept.every((inbox) => this.means(inbox) === inbox) ? null : kept;
  }

  /** The Inboxes one agent of this computer is seen in. */
  seenOf(session: string, projectId: string | null): readonly InboxBoxId[] {
    return this.seenIn()?.(session, projectId, null) ?? [INBOX_FIRST_ID];
  }

  /** An agent joins by itself, or the person puts it in or takes it out. `seen`: where one that wrote nothing yet is shown, which it is in from now on. */
  put(session: string, inbox: InboxBoxId, isIn: boolean, seen: readonly InboxBoxId[]): void {
    if (this.agents.of(session).length === 0) for (const one of seen) this.agents.join(session, one);
    if (isIn && !this.agents.of(session).includes(inbox)) this.agents.join(session, this.places.real(inbox));
    else if (!isIn) this.agents.leave(session, this.places.real(inbox));
  }

  /**
   * Where a new thread of an agent's starts: where the person last wrote to it, else its first (`AgentInboxes.startsIn`).
   * Decided as if no Inbox was deleted, so what starts in a deleted one shows in the first until that is back.
   * With none of its open threads left there, the one the person wrote in included, where the one last moved or written in is, of the Inboxes it is in.
   */
  private startsIn(session: string): InboxBoxId | null {
    const usual = this.agents.startsIn(session);
    const all = this.agents.really(session);
    const wrote = this.agents.lastWritten(session);
    if (!usual || all.length < 2 || wrote?.far) return usual;
    let latest: { inbox: InboxBoxId; open: boolean; at: string } | null = null;
    for (const thread of new Set([...(wrote ? [wrote.thread] : []), ...[session, ...this.store.continues(session)].flatMap((one) => [...this.store.threadsOfSession(one)])])) {
      const activity = this.store.activityOf(thread);
      const inbox = this.realInboxOf(thread);
      if (!activity || !all.includes(inbox)) continue;
      if (activity.open && inbox === usual) return usual;
      const moved = this.places.movedAt(thread) ?? "";
      const at = moved > activity.at ? moved : activity.at;
      if (!latest || (activity.open === latest.open ? at >= latest.at : activity.open)) latest = { inbox, open: activity.open, at };
    }
    return latest?.inbox ?? usual;
  }

  /** Where what a session makes is kept, when nothing names its Inbox. */
  startsFor(session: string | null): InboxBoxId {
    const far = session && this.places.active() ? this.links?.inboxesOf(session) : null;
    return far?.[0] ?? ((session && this.startsIn(session)) || INBOX_FIRST_ID);
  }

  /** Where a name an agent says is looked for: its Inboxes, the one its new threads go to first. */
  lookIn(session: string | null): readonly InboxBoxId[] {
    const far = session && this.places.active() ? this.links?.inboxesOf(session) : null;
    if (far?.length) return [...new Set(far.map((inbox) => this.means(inbox)))];
    const first = this.means(this.startsFor(session));
    return [first, ...(session ? this.agents.of(session) : []).filter((one) => one !== first)];
  }

  /**
   * A message about to be written (`was`: as it is stored): a new thread gets its place, and the agents it brings in join
   * the thread's Inbox. A place that cannot be written never holds the message back: its thread is then `lost`, and said so.
   */
  arriving(message: InboxMessage, was: () => InboxMessage | null): void {
    if (!this.places.active()) return;
    try {
      const before = was();
      if (!before && message.id === message.thread_id && !message.ghost_of && !this.places.has(message.id)) this.places.place(message.id, this.placeNewThread(message));
      const there = new Set(before ? agentsIn(before, this.store) : []);
      const inbox = this.realInboxOf(message.thread_id);
      const byPerson = message.author.kind === "person" && !message.coordinator_note && !isInboxNote(message);
      for (const session of new Set(agentsIn(message, this.store))) if (!there.has(session)) this.agents.join(session, inbox, byPerson ? { thread: message.thread_id } : null);
      if (!before) this.tellFar(message, inbox, byPerson);
    } catch {
      // See above.
    }
  }

  /** The linked computers' agents a message brings in: their own computers write down where they are. */
  private tellFar(message: InboxMessage, inbox: InboxBoxId, byPerson: boolean): void {
    const joins = new Map<string, Record<string, InboxBoxId[]>>();
    for (const { session, machine } of named(message, this.store)) {
      const known = machine ? this.links?.inboxesOf(session) : null;
      if (!machine || (known?.includes(inbox) && !(byPerson && known.length > 1))) continue;
      joins.set(machine, { ...joins.get(machine), [session]: [inbox] });
    }
    for (const [machine, one] of joins) this.links?.follow(machine, `message:${message.id}`, { joins: one, ...(byPerson ? { by_person: message.thread_id } : {}) });
  }

  /**
   * The Inbox a request names for what it makes (`inbox`); null when it names none. One deleted since is kept by its id:
   * what is made reads as in the first, and goes with the Inbox's Undo.
   */
  asked(value: unknown): InboxBoxId | null {
    if (value === undefined || value === null) return null;
    if (!isInboxBoxId(value) || !inboxRecord(this.places.shared(), value)) throw new InboxError("inbox_not_found", "No such Inbox.", { field: "inbox" });
    return value;
  }

  /** The Inbox a page shows (`?inbox=`): one deleted since is the first, and none named is every one. */
  shown(value: string | null): InboxScope {
    const inbox = this.asked(value);
    return inbox === null ? "all" : this.means(inbox);
  }

  /** Where a new card or routine, or a thread whose Send names its Inbox, starts: before it is written. As with a thread's own place, a failure never holds it back. */
  startIn(item: string, inbox: InboxBoxId): void {
    try {
      this.places.place(item, inbox);
    } catch {
      // It is in the first.
    }
  }

  /** Threads deleted for good. An entry that stays is never read. */
  gone(threads: Iterable<string>): void {
    try {
      this.places.forget(threads);
    } catch {
      // See above.
    }
  }

  /**
   * THE rule for where a new thread starts, when its Send names no Inbox: a routine's or super thread's in its own; else with the agent that writes it, that starts another agent in it, or that the
   * person writes it to; for an agent nobody here has met, the Inbox that has most of the project's open threads.
   */
  placeNewThread(root: InboxMessage): InboxBoxId {
    const routine = root.scheduled_run?.scheduled_id ?? root.super_event?.super_id;
    if (routine) return this.realInboxOf(routine);
    const beside = this.besides(root);
    if (beside) return beside;
    const starter = root.coordinator_note?.agent ? root.coordinator_note.coordinator : null;
    const session = conversation(root.author.kind === "agent" ? root.author.session : (starter ?? root.to?.session));
    return (session ? (this.links?.inboxesOf(session)?.[0] ?? this.startsIn(session)) : null) ?? this.mostOf(root.project_id);
  }

  /** A coordinator's new thread is with its chat; a Combine's with the threads it is made of, when they are in one Inbox. */
  private besides(root: InboxMessage): InboxBoxId | null {
    const note = root.coordinator_note;
    const chat = note && !note.agent ? this.links?.chatOf(note.coordinator) : null;
    if (chat) return this.realInboxOf(chat);
    const picked = root.idempotency_key ? (this.links?.combined(root.idempotency_key) ?? []) : [];
    const inboxes = new Set(picked.map((id) => this.realInboxOf(id)));
    return inboxes.size === 1 ? [...inboxes][0]! : null;
  }

  /** The agents that joined a thread's swarm are in its Inbox. Never holds the swarm back. */
  swarmJoined(threadId: string): void {
    if (!this.places.active()) return;
    try {
      const inbox = this.realInboxOf(threadId);
      for (const session of this.store.swarmOf(threadId)) this.agents.join(session, inbox);
      const far = new Map([...this.store.farOf(threadId)].filter(([session]) => !this.links?.inboxesOf(session)?.includes(inbox)));
      for (const machine of new Set(far.values())) {
        const joins = Object.fromEntries([...far].flatMap(([session, on]) => (on === machine ? [[session, [inbox]]] : [])));
        this.links?.follow(machine, `swarm:${threadId}:${inbox}:${Object.keys(joins).join()}`, { joins });
      }
    } catch {
      // As for a message (`arriving`).
    }
  }

  /** The conversations of a thread, its swarm's included. */
  private sessionsOf(threadId: string): Set<string> {
    const found = new Set(this.store.swarmOf(threadId));
    for (const message of this.store.messagesOf(threadId)) for (const session of agentsIn(message, this.store)) found.add(session);
    return found;
  }

  private joinsOf(items: Iterable<{ id: string; inbox: InboxBoxId }>): Map<string, Set<InboxBoxId>> {
    const joins = new Map<string, Set<InboxBoxId>>();
    for (const { id, inbox } of items) for (const session of this.sessionsOf(id)) (joins.get(session) ?? joins.set(session, new Set()).get(session)!).add(this.places.real(inbox));
    return joins;
  }

  /**
   * The person moves threads, cards or routines. What goes with one (its card, its routine, a super thread's threads, a
   * coordinator's) moves too where it is in the same Inbox now. Their agents join the new Inbox first; a coordinator's own
   * leaves the old one when nothing of its is left there. The same move sent again finishes what a stop cut short.
   */
  move(asked: readonly { id: string; after: string | null }[], inbox: InboxBoxId, move: string): InboxMoveAnswer {
    if (!this.places.active()) throw new InboxError("inbox_not_found", "No such Inbox.", { field: "inbox" });
    if (this.places.wasUndone(move)) return { moved: [], skipped: asked.map((one) => this.left(one.id)) };
    const to = this.means(inbox);
    const items = new Map<string, InboxMoveItem>();
    const skipped: InboxLeft[] = [];
    const done = new Set(this.places.movedBy(move).map((one) => one.id));
    const add = (id: string, after: string | null) => {
      if (!items.has(id)) items.set(id, { id, inbox, after });
    };
    const along = (id: string, from: InboxBoxId) => {
      for (const one of [...(this.links?.heldBy(id) ?? []), ...this.store.goesWith(id)]) {
        if (items.has(one) || done.has(one) || !this.store.movable(one) || this.inboxOf(one) !== from) continue;
        add(one, this.places.lastMove(one));
        along(one, from);
      }
    };
    for (const { id: named, after } of asked) {
      const id = this.store.ghostParentOf(named) ?? named;
      if (done.has(id)) continue;
      const from = this.inboxOf(id);
      if (!this.store.movable(id) || this.places.lastMove(id) !== after) skipped.push(this.left(named));
      else if (from !== to) {
        add(id, after);
        along(id, from);
      }
    }
    if (items.size > 0) {
      this.agents.follow(move, this.joinsOf(items.values()));
      this.places.owe(move, to, new Map([...items.keys()].flatMap((id) => ((sessions) => (sessions.length > 0 ? [[id, sessions] as const] : []))([...this.sessionsOf(id)]))));
      this.places.move([...items.values()], move);
    }
    const moved = this.places.movedBy(move);
    for (const { id, from } of moved) {
      const session = this.links?.heldBy(id) ? conversation(this.links.ownerOf(id)) : null;
      if (session) this.agents.leaveBehind(move, session, (one) => one !== this.means(from) || one === to || this.threadsIn(session, one));
    }
    this.moveFar(moved, this.places.real(inbox), move);
    return { moved, skipped };
  }

  private left(id: string): InboxLeft {
    return { id, why: this.store.movable(this.store.ghostParentOf(id) ?? id) ? "moved_again" : "not_here" };
  }

  /** The moved threads' agents on linked computers join there, and a coordinator's threads there move there. */
  private moveFar(moved: InboxMoveAnswer["moved"], inbox: InboxBoxId, move: string): void {
    const agents = new Map<string, { joins: Record<string, InboxBoxId[]>; tell: Record<string, string[]> }>();
    for (const { id, from } of moved) {
      for (const [session, machine] of this.store.farOf(id)) {
        const one = agents.get(machine) ?? { joins: {}, tell: {} };
        one.joins[session] = [inbox];
        (one.tell[id] ??= []).push(session);
        agents.set(machine, one);
      }
      const there = this.links?.heldFar(id) ?? [];
      for (const machine of new Set(there.map((one) => one.machine))) {
        const along = there.flatMap((one) => (one.machine === machine ? [one.thread] : []));
        this.links?.follow(machine, `move:${move}:${id}`, { move, inbox, from: this.means(from), along });
      }
    }
    for (const [machine, one] of agents) this.links?.follow(machine, `move:${move}:${Object.entries(one.tell).join()}`, { move, inbox, ...one });
  }

  /** What a linked computer says of its move or message (`InboxFollow`), for this computer's own threads and agents. */
  followed(ask: InboxFollow): void {
    if (!this.places.active()) return;
    if (ask.undo && ask.move) return void this.undoMove(ask.undo, ask.move, false);
    const { move, inbox, from } = ask;
    if (move && this.places.wasUndone(move)) return;
    if (move && inbox && from) {
      const along = (ask.along ?? []).filter((id) => this.store.movable(id) && this.inboxOf(id) === this.means(from));
      this.move(along.map((id) => ({ id, after: this.places.lastMove(id) })), inbox, move);
    }
    if (move && inbox && ask.tell) this.places.owe(move, inbox, new Map(Object.entries(ask.tell)));
    const joins = Object.entries(ask.joins ?? {});
    if (move) this.agents.follow(move, new Map(joins.map(([session, inboxes]) => [session, new Set(inboxes.map((one) => this.places.real(one)))])), null, ask.tell);
    else for (const [session, inboxes] of joins) for (const one of inboxes) this.agents.join(session, one, ask.by_person ? { thread: ask.by_person, far: true } : null);
  }

  /** The name of the Inbox this agent is to be told its thread was moved to, asked as it is told: null the next time. */
  movedTo(threadId: string, session: string): string | null {
    if (!this.said()) return null;
    try {
      const inbox = this.places.takeTell(threadId, [session, ...this.store.continues(session)], this.store.movable(threadId));
      return inbox && (this.places.list().find((one) => one.id === this.means(inbox))?.name ?? null);
    } catch {
      // It cannot be written down that it was told: not said, so never said twice.
      return null;
    }
  }

  /** A coordinator's chat moved from `was` while this new thread of its was being started, here or on `machine`. It is of the chat's move, and goes back with it. */
  keepWith(chat: string, threadId: string, was: InboxBoxId, machine?: string): void {
    const inbox = this.realInboxOf(chat);
    const move = this.places.lastMove(chat);
    if (inbox === was || !move) return;
    if (machine) this.links?.follow(machine, `start:${move}:${threadId}`, { move, inbox, from: was, along: [threadId] });
    else if (this.realInboxOf(threadId) === was) this.move([{ id: threadId, after: this.places.lastMove(threadId) }], inbox, move);
  }

  private threadsIn(session: string, inbox: InboxBoxId): boolean {
    return [session, ...this.store.continues(session)].some((one) => [...this.store.threadsOfSession(one)].some((thread) => this.inboxOf(thread) === inbox));
  }

  /** Each item still where `undone` put it goes back to where it was, and so do the agents it changed. `everywhere`: on the linked computers too. */
  undoMove(undone: string, move: string, everywhere = true): InboxMoveAnswer {
    const items = this.places.movedBy(undone).map(({ id, from }) => ({ id, inbox: from, after: undone }));
    this.agents.follow(move, this.joinsOf(items), undone);
    this.places.undo(undone, items, move);
    this.agents.putBack(undone);
    if (everywhere) this.links?.followAll(`undo:${undone}`, { undo: undone, move });
    return { moved: this.places.movedBy(move), skipped: [] };
  }

  /** The Inbox most of a project's open threads are kept in; the first with none. */
  mostOf(projectId: string): InboxBoxId {
    const count = new Map<InboxBoxId, number>();
    for (const thread of this.store.openThreadsOf(projectId)) {
      const inbox = this.realInboxOf(thread);
      count.set(inbox, (count.get(inbox) ?? 0) + 1);
    }
    let most: InboxBoxId = INBOX_FIRST_ID;
    for (const [inbox, threads] of count) if (threads > (count.get(most) ?? 0) || (threads === count.get(most) && inbox < most)) most = inbox;
    return most;
  }
}
