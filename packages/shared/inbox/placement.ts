/**
 * Which Inbox the store's threads and agents are in: the places (inboxes.ts), the agents' own Inboxes
 * (agent-inboxes.ts), and where a new thread starts (`placeNewThread`). With one Inbox it writes nothing and every
 * thread is in it.
 */
import { INBOX_PERMISSION_SESSION_PREFIX } from "@plannotator/core/inbox-permission";
import { isInboxNote, type InboxMessage } from "@plannotator/core/inbox-types";
import { AgentInboxes } from "./agent-inboxes";
import { INBOX_FIRST_ID, inboxRecord, isInboxBoxId, type InboxBoxId, type InboxScope } from "./inbox-set";
import { InboxPlaces, type InboxMoveItem, type InboxSettling } from "./inboxes";
import { InboxError } from "./schema";

/** What placing reads of the store. */
export interface PlacementStore extends InboxSettling {
  /** The threads a session wrote in or the person wrote to it in, in the order they began. */
  threadsOfSession(session: string): Iterable<string>;
  /** The open threads of a project and those combined with it. */
  openThreadsOf(projectId: string): Iterable<string>;
  continues(session: string): readonly string[];
  /** The thread a Swarm's ghost thread belongs to. */
  ghostParentOf(threadId: string): string | null;
  /** The session a person's message goes to when it names none. */
  answers(message: InboxMessage): string | null;
  messagesOf(threadId: string): Iterable<InboxMessage>;
  /** The sessions of a thread's swarm on this computer. */
  swarmOf(threadId: string): Iterable<string>;
  /** Whether it is a thread, a card or a routine here. */
  movable(id: string): boolean;
  /** What moves with it: a thread's own card and routine; a routine's thread, or a super thread's threads. */
  goesWith(id: string): readonly string[];
}

/** What the server knows of a thread that the store does not. */
export interface PlacementLinks {
  /** A coordinator's chat. */
  chatOf(coordinator: string): string | null;
  /** The threads the live coordinator of this chat runs or finished; null when it is no coordinator's chat. */
  heldBy(chat: string): readonly string[] | null;
  /** The agent of a thread now. */
  ownerOf(threadId: string): string | null;
  /** The threads a Combine makes one of, by the key its new thread is sent with. */
  combined(key: string): readonly string[];
}

export interface InboxMoveAnswer {
  /** Each item that is where it was sent, what moved along included, and where it was. */
  moved: { id: string; from: InboxBoxId }[];
  /** Asked for and left where they are: moved again since the window looked, or deleted. */
  skipped: string[];
}

/** The conversation a session id is of: a permission prompt's is its asker's; a start's placeholder (`launch:<id>`) has none yet. */
function conversation(session: string | null | undefined): string | null {
  if (!session || session.startsWith("launch:")) return null;
  return session.startsWith(INBOX_PERMISSION_SESSION_PREFIX) ? session.slice(INBOX_PERMISSION_SESSION_PREFIX.length) : session;
}

/** The agents of this computer a message brings into its thread: who wrote it, who it is to, who it tags. */
function agentsIn(message: InboxMessage, store: PlacementStore): string[] {
  const here = (one: { session: string | null; machine?: string } | null | undefined) => {
    const session = one?.machine ? null : conversation(one?.session);
    return session ? [session] : [];
  };
  if (message.author.kind === "agent") return here(message.author);
  const answers = message.to ? null : store.answers(message);
  return [...here(message.to), ...(answers ? [answers] : []), ...(message.tags ?? []).flatMap(here)];
}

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
      stands: (inbox) => this.places.stands(inbox),
      ofThreads: (session) => [...store.threadsOfSession(session)].map((thread) => this.inboxOf(thread)),
      continues: (session) => store.continues(session),
    });
  }

  /** Whether what a window reads says which Inbox things are in. */
  said(): boolean {
    return this.places.active() && this.on();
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
      const inbox = most.get(projectId) ?? this.mostOf(projectId);
      most.set(projectId, inbox);
      return [inbox];
    };
  }

  /** Where a name an agent says is looked for: its Inboxes, the one its new threads go to first. */
  lookIn(session: string | null): readonly InboxBoxId[] {
    const first = (session && this.agents.startsIn(session)) || INBOX_FIRST_ID;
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
      const inbox = this.inboxOf(message.thread_id);
      const byPerson = message.author.kind === "person" && !message.coordinator_note && !isInboxNote(message);
      for (const session of new Set(agentsIn(message, this.store))) if (!there.has(session)) this.agents.join(session, inbox, byPerson);
    } catch {
      // See above.
    }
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
    if (routine) return this.inboxOf(routine);
    const beside = this.besides(root);
    if (beside) return beside;
    const starter = root.coordinator_note?.agent ? root.coordinator_note.coordinator : null;
    const session = conversation(root.author.kind === "agent" ? root.author.session : (starter ?? root.to?.session));
    return (session ? this.agents.startsIn(session) : null) ?? this.mostOf(root.project_id);
  }

  /** A coordinator's new thread is with its chat; a Combine's with the threads it is made of, when they are in one Inbox. */
  private besides(root: InboxMessage): InboxBoxId | null {
    const note = root.coordinator_note;
    const chat = note && !note.agent ? this.links?.chatOf(note.coordinator) : null;
    if (chat) return this.inboxOf(chat);
    const picked = root.idempotency_key ? (this.links?.combined(root.idempotency_key) ?? []) : [];
    const inboxes = new Set(picked.map((id) => this.inboxOf(id)));
    return inboxes.size === 1 ? [...inboxes][0]! : null;
  }

  /** The agents that joined a thread's swarm are in its Inbox. Never holds the swarm back. */
  swarmJoined(threadId: string): void {
    if (!this.places.active()) return;
    try {
      const inbox = this.inboxOf(threadId);
      for (const session of this.store.swarmOf(threadId)) this.agents.join(session, inbox);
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
    for (const { id, inbox } of items) for (const session of this.sessionsOf(id)) (joins.get(session) ?? joins.set(session, new Set()).get(session)!).add(this.means(inbox));
    return joins;
  }

  /**
   * The person moves threads, cards or routines. What goes with one (its card, its routine, a super thread's threads, a
   * coordinator's) moves too where it is in the same Inbox now. Their agents join the new Inbox first; a coordinator's own
   * leaves the old one when nothing of its is left there. The same move sent again finishes what a stop cut short.
   */
  move(asked: readonly { id: string; after: string | null }[], inbox: InboxBoxId, move: string): InboxMoveAnswer {
    if (!this.places.active()) throw new InboxError("inbox_not_found", "No such Inbox.", { field: "inbox" });
    const to = this.means(inbox);
    const items = new Map<string, InboxMoveItem>();
    const skipped: string[] = [];
    const done = this.places.movedBy(move);
    const add = (id: string, after: string | null) => {
      if (!items.has(id)) items.set(id, { id, inbox, after });
    };
    const along = (id: string, from: InboxBoxId) => {
      for (const one of [...(this.links?.heldBy(id) ?? []), ...this.store.goesWith(id)]) {
        if (items.has(one) || !this.store.movable(one) || this.inboxOf(one) !== from) continue;
        add(one, this.places.lastMove(one));
        along(one, from);
      }
    };
    if (done.length === 0) {
      for (const { id: named, after } of asked) {
        const id = this.store.ghostParentOf(named) ?? named;
        const from = this.inboxOf(id);
        if (!this.store.movable(id) || this.places.lastMove(id) !== after) skipped.push(named);
        else if (from !== to) {
          add(id, after);
          along(id, from);
        }
      }
      if (items.size === 0) return { moved: [], skipped };
      this.agents.follow(move, this.joinsOf(items.values()));
      this.places.move([...items.values()], move);
    }
    const moved = this.places.movedBy(move);
    const now = new Set(moved.map((one) => one.id));
    for (const { id, from } of moved) {
      const session = this.links?.heldBy(id) ? conversation(this.links.ownerOf(id)) : null;
      if (session) this.agents.leaveBehind(move, session, (one) => one !== this.means(from) || one === to || this.threadsIn(session, one));
    }
    return { moved, skipped: done.length === 0 ? skipped : asked.flatMap((one) => (now.has(this.store.ghostParentOf(one.id) ?? one.id) ? [] : [one.id])) };
  }

  /** A coordinator's chat moved from `was` while this new thread of its was being started. */
  keepWith(chat: string, threadId: string, was: InboxBoxId): void {
    const to = this.inboxOf(chat);
    const move = this.places.lastMove(chat);
    if (to !== was && move && this.inboxOf(threadId) === was) this.move([{ id: threadId, after: this.places.lastMove(threadId) }], to, `${move}-start-${threadId}`);
  }

  private threadsIn(session: string, inbox: InboxBoxId): boolean {
    return [session, ...this.store.continues(session)].some((one) => [...this.store.threadsOfSession(one)].some((thread) => this.inboxOf(thread) === inbox));
  }

  /** Each item still where `undone` put it goes back to where it was, and so do the agents it changed. */
  undoMove(undone: string, move: string): InboxMoveAnswer {
    const items = this.places.movedBy(undone).map(({ id, from }) => ({ id, inbox: from, after: undone }));
    this.agents.follow(move, this.joinsOf(items), undone);
    if (items.length > 0) this.places.move(items, move);
    this.agents.putBack(undone);
    return { moved: this.places.movedBy(move), skipped: [] };
  }

  private mostOf(projectId: string): InboxBoxId {
    const count = new Map<InboxBoxId, number>();
    for (const thread of this.store.openThreadsOf(projectId)) {
      const inbox = this.inboxOf(thread);
      count.set(inbox, (count.get(inbox) ?? 0) + 1);
    }
    let most: InboxBoxId = INBOX_FIRST_ID;
    for (const [inbox, threads] of count) if (threads > (count.get(most) ?? 0) || (threads === count.get(most) && inbox < most)) most = inbox;
    return most;
  }
}
