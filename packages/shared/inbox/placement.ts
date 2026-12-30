/**
 * Which Inbox the store's threads and agents are in: the places (inboxes.ts), the agents' own Inboxes
 * (agent-inboxes.ts), and where a new thread starts (`placeNewThread`). With one Inbox it writes nothing and every
 * thread is in it.
 */
import { INBOX_PERMISSION_SESSION_PREFIX } from "@plannotator/core/inbox-permission";
import { isInboxNote, type InboxMessage } from "@plannotator/core/inbox-types";
import { AgentInboxes } from "./agent-inboxes";
import { INBOX_FIRST_ID, inboxRecord, isInboxBoxId, type InboxBoxId, type InboxScope } from "./inbox-set";
import { InboxPlaces, type InboxSettling } from "./inboxes";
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
    if (!this.places.active()) return null;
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
    const starter = root.coordinator_note?.agent ? root.coordinator_note.coordinator : null;
    const session = conversation(root.author.kind === "agent" ? root.author.session : (starter ?? root.to?.session));
    return (session ? this.agents.startsIn(session) : null) ?? this.mostOf(root.project_id);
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
