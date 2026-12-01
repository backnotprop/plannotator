/**
 * Multiple Inboxes: the router in front of a computer's Inbox stores.
 *
 * Every Inbox is its own `InboxStore` with its own folder: the first Inbox is today's `<dataDir>/inbox/`,
 * untouched; another Inbox lives in `<dataDir>/inboxes/<box_id>/`, made on the first write there. All of them
 * take their seqs from one clock (`clock.ts`), so the window's stream, the phone relay and the device door still
 * read one ordered number, and an id (`msg_`, `crd_`, `sch_`) is found in whichever store holds it.
 *
 * With no other Inbox on disk (every person today, and the switch `inboxMultipleInboxes` off) the router holds
 * the first store alone, on that store's own counter, and every read is that store's own answer, the same object:
 * no file, seq or answer changes (`stores-bytes.test.ts`). The router never makes `inboxes/` by itself; it opens
 * every store found there whatever the switch says, so a thread in another Inbox stays readable and writable.
 */
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { INBOX_FIRST_ID, isInboxBoxId } from "@plannotator/core/inbox-inboxes";
import type { InboxLine } from "@plannotator/core/inbox-types";
import { ownSeqClock, type SeqClock } from "./clock";
import { inboxDir } from "./schema";
import { InboxStore, type InboxListener } from "./store";
import { deleteInboxThread, moveInboxThread, moveInboxThreads, recoverInboxMoves, sweepMoveTemps, type InboxMoveOptions, type InboxMoveResult, type InboxMovesResult } from "./move";
import { flooringFirstInbox } from "./store-log/first-floor";
import { jsonlInboxLog } from "./store-log/jsonl-log";
import type { InboxLogFactory } from "./store-log/log";

/** The folder that holds every Inbox but the first. */
export const INBOXES_DIR = "inboxes";

/**
 * What the event stream, the phone relay and the wakes read: every line, in seq order, across every Inbox. A
 * single `InboxStore` is one too, so a module handed the router or a store reads the same way.
 */
export interface InboxLineFeed {
  /** The highest seq written in any Inbox: the event-log cursor "now". */
  cursor(): number;
  /** The current snapshot of every record changed after `cursor`, in seq order, across every Inbox. */
  changesSince(cursor: number): InboxLine[];
  /** Every line as it is written, in any Inbox (and any Inbox opened later). */
  subscribe(listener: InboxListener): () => void;
}

/**
 * Why a reader reads every Inbox instead of the one in view: an agent's read (agents never lose sight of a
 * thread), the badges and notifications, a search of all Inboxes, the switcher's counts, the device door, the
 * routine clock, the wakes, a sweep, Settings' counts (Decision data, Storage). Named so each "all" says why.
 */
export type InboxStoresWhy = "agent" | "badge" | "search-all" | "switcher" | "door" | "clock" | "wake" | "gc" | "feed" | "settings";

/**
 * The router as a server module sees it: the first store, a store by thread or by message, and every store. The
 * computer's `InboxStores` is one; `oneInbox(store)` makes one of a single store (a module's own tests, a caller
 * with no router), so a module reads the same way either way.
 */
export interface InboxRouter extends InboxLineFeed {
  readonly first: InboxStore;
  /** Every open store, the first first; `why`: the reason a reader reads them all. */
  everywhere(why: InboxStoresWhy): readonly InboxStore[];
  /** The store holding the thread whose root is `threadId`, or null. */
  ofThread(threadId: string): InboxStore | null;
  /** The store holding message `messageId`, or null. */
  ofMessage(messageId: string): InboxStore | null;
  /** The store of thread `threadId`; the first when no store holds it (a new thread, a far id, a deleted one). */
  forThread(threadId: string): InboxStore;
  /** The store of message `messageId`; the first when no store holds it. */
  forMessage(messageId: string): InboxStore;
  /**
   * Run `setUp` on every open store now, the first first, and on each store opened later (a listener, a timer's
   * hook): what is set up once at start on every store misses an Inbox made after. Returns the undo.
   */
  eachStore(setUp: InboxStoreSetUp): () => void;
  /** Whether `store` is where thread `threadId` is counted (mid-move a thread is in two stores and counted in one). */
  holds(store: InboxStore, threadId: string): boolean;
  /** The person's Delete of thread `threadId`: in its Inbox, and (mid-move) every copy of it. */
  deleteThread(threadId: string): void;
}

/**
 * Of `items` read from `store`, those whose thread `store` holds: a merged reader's one de-dup rule (a thread caught
 * in two stores mid-move is said once, by its holder). One Inbox: `items` itself, no lookup.
 */
export function heldOnly<T>(router: InboxRouter, store: InboxStore, items: T[], threadOf: (item: T) => string): T[] {
  if (router.everywhere("gc").length === 1) return items;
  return items.filter((item) => router.holds(store, threadOf(item)));
}

/** One store as a router: every lookup is that store. */
export function oneInbox(store: InboxStore): InboxRouter {
  return {
    first: store,
    everywhere: () => [store],
    ofThread: (threadId) => (store.isThreadRoot(threadId) ? store : null),
    ofMessage: (messageId) => (store.message(messageId) ? store : null),
    forThread: () => store,
    forMessage: () => store,
    holds: () => true,
    deleteThread: (threadId) => store.deleteThread(threadId),
    eachStore: (setUp) => {
      const off = setUp(store, INBOX_FIRST_ID);
      return () => void off?.();
    },
    cursor: () => store.cursor(),
    changesSince: (cursor) => store.changesSince(cursor),
    subscribe: (listener) => store.subscribe(listener),
  };
}

/** The stores `ids` (message ids) are in, each with its ids in the order given; one store: that store and every id. */
export function byMessageStore(router: InboxRouter, ids: readonly string[]): Map<InboxStore, string[]> {
  const out = new Map<InboxStore, string[]>();
  for (const id of ids) {
    const store = router.forMessage(id);
    (out.get(store) ?? out.set(store, []).get(store)!).push(id);
  }
  return out;
}

/** A per-store set-up (`InboxStores.eachStore`): what it returns, if anything, undoes it. */
export type InboxStoreSetUp = (store: InboxStore, box: string) => (() => unknown) | void;

export interface InboxStoresOptions {
  now?: () => Date;
  log?: InboxLogFactory;
}

export class InboxStores implements InboxRouter {
  /** The first Inbox's store, `<dataDir>/inbox`: today's store. */
  readonly first: InboxStore;
  private readonly clock: SeqClock;
  /** Every open store by Inbox id, the first first. */
  private readonly byBox = new Map<string, InboxStore>();
  /** The feed's listeners, given to every store opened later too. */
  private readonly listeners = new Map<InboxListener, (() => void)[]>();
  /** The server's per-store set-ups (`eachStore`), run for every store opened later too, with what each returned to undo. */
  private readonly setUps = new Map<InboxStoreSetUp, (() => unknown)[]>();
  /** Mid-move: a thread's holder while another store still has a copy (move.ts `pinThread`). */
  private readonly pinned = new Map<string, InboxStore>();

  private constructor(
    readonly dataDir: string,
    private readonly options: InboxStoresOptions,
  ) {
    this.clock = ownSeqClock();
    const others = join(dataDir, INBOXES_DIR);
    // A moved thread's files kept for a day are read only once another Inbox exists on disk (one Inbox: never).
    const boxesOnDisk = existsSync(others);
    this.first = InboxStore.open(dataDir, { ...this.storeOptions(), clock: this.clock, ...(boxesOnDisk ? { movedFiles: true } : {}) });
    this.byBox.set(INBOX_FIRST_ID, this.first);
    // Every other Inbox on disk, before anything is written, so the clock starts above every seq anywhere.
    // A box that cannot be read (a file where its folder should be, an unreadable folder) is skipped with one line,
    // never a failed start: its lines already raised the first Inbox's floor, so the clock still starts above them.
    if (!boxesOnDisk) return;
    let found: string[];
    try {
      found = readdirSync(others).sort();
    } catch (error) {
      skipped(others, error);
      return;
    }
    for (const box of found) {
      if (box === INBOX_FIRST_ID || !isInboxBoxId(box)) continue;
      try {
        this.openBox(box);
      } catch (error) {
        skipped(join(others, box), error);
      }
    }
    // A move a crash cut short is finished or undone before anything is served (move.ts). Only with another Inbox on
    // disk: a move is made only into or out of one.
    // Nothing here may stop the Inbox starting (a full disk, a read-only folder): a failure is one line, and the next
    // start tries again.
    startUp("settle the moves a crash cut short", () => recoverInboxMoves(this));
    for (const store of this.byBox.values()) {
      // A copy a crash cut short leaves temp files; each Inbox's sent files a moved thread left a day ago or more go.
      startUp(`sweep ${store.dir}`, () => {
        sweepMoveTemps(store.dir);
        store.sweepMovedFiles();
      });
    }
  }

  /**
   * The upload sweep's hour (inbox.ts): each Inbox's sent files a moved thread left whose day is up go, so a server up
   * for days keeps them no longer than a day and an hour. One Inbox: nothing to do and nothing read.
   */
  sweepMovedFiles(): void {
    if (this.byBox.size === 1) return;
    for (const store of this.byBox.values()) {
      try {
        store.sweepMovedFiles();
      } catch {
        // Best effort, as the upload sweep: the next hour tries again.
      }
    }
  }

  /** Move thread `threadId` into Inbox `to` (move.ts): its lines keep their bytes; a crash at any point is settled at the next start. */
  moveThread(threadId: string, to: string, options: InboxMoveOptions = {}): InboxMoveResult {
    return moveInboxThread(this, threadId, to, { ...(this.options.now ? { now: this.options.now } : {}), ...options });
  }

  /** Several threads into Inbox `to` together (the start-up fold, move.ts `moveInboxThreads`): each store re-read once. */
  moveThreads(threadIds: readonly string[], to: string, options: InboxMoveOptions = {}): InboxMovesResult {
    return moveInboxThreads(this, threadIds, to, { ...(this.options.now ? { now: this.options.now } : {}), ...options });
  }

  /** The person's Delete: one Inbox, its store's own; more, every copy a move not settled left goes too (move.ts). */
  deleteThread(threadId: string): void {
    if (this.byBox.size === 1) return this.first.deleteThread(threadId);
    deleteInboxThread(this, threadId);
  }

  /** Mid-move (move.ts): the store that holds thread `threadId` whatever other store still has a copy; null drops it. */
  pinThread(threadId: string, store: InboxStore | null): void {
    if (store) this.pinned.set(threadId, store);
    else this.pinned.delete(threadId);
  }

  /**
   * Whether `store` is where thread `threadId` is counted: its holder (the pinned store mid-move, else the first store
   * in Inbox order with its root). Every merged reader keeps a thread's row, item or count from its holder only, so a
   * thread caught in two stores is said once. With one Inbox: true, no lookup.
   */
  holds(store: InboxStore, threadId: string): boolean {
    if (this.byBox.size === 1) return true;
    return (this.ofThread(threadId) ?? store) === store;
  }

  static open(dataDir: string, options: InboxStoresOptions = {}): InboxStores {
    return new InboxStores(dataDir, options);
  }

  /** The store of Inbox `box`: the first for the first Inbox's id; another Inbox's made (folder and all) on first use. */
  of(box: string): InboxStore {
    const open = this.byBox.get(box);
    if (open) return open;
    if (!isInboxBoxId(box)) throw new Error(`Not an Inbox id: ${box}`);
    return this.openBox(box);
  }

  /** The store of Inbox `box` when it is open (on disk), else null: never makes one. */
  opened(box: string): InboxStore | null {
    return this.byBox.get(box) ?? null;
  }

  /** The Inbox id of an open store. */
  boxOf(store: InboxStore): string {
    for (const [box, open] of this.byBox) if (open === store) return box;
    throw new Error("Not one of this computer's Inbox stores.");
  }

  /** Every open Inbox's id, the first first. */
  boxes(): string[] {
    return [...this.byBox.keys()];
  }

  /** Every open store, the first first; `why`: the reason a reader reads them all (see `InboxStoresWhy`). */
  everywhere(_why: InboxStoresWhy): readonly InboxStore[] {
    return [...this.byBox.values()];
  }

  /** The store holding the thread whose root is `threadId`, or null. */
  ofThread(threadId: string): InboxStore | null {
    if (this.byBox.size === 1) return this.first.isThreadRoot(threadId) ? this.first : null;
    const pinned = this.pinned.get(threadId);
    if (pinned) return pinned;
    for (const store of this.byBox.values()) if (store.isThreadRoot(threadId)) return store;
    return null;
  }

  /** The store holding message `messageId` (any message, root or reply), or null; mid-move, its thread's holder. */
  ofMessage(messageId: string): InboxStore | null {
    for (const store of this.byBox.values()) {
      const message = store.message(messageId);
      if (message) return (this.pinned.size > 0 && this.pinned.get(message.thread_id)) || store;
    }
    return null;
  }

  forThread(threadId: string): InboxStore {
    if (this.byBox.size === 1) return this.first;
    return this.ofThread(threadId) ?? this.first;
  }

  forMessage(messageId: string): InboxStore {
    if (this.byBox.size === 1) return this.first;
    return this.ofMessage(messageId) ?? this.first;
  }

  cursor(): number {
    return this.clock.now();
  }

  changesSince(cursor: number): InboxLine[] {
    if (this.byBox.size === 1) return this.first.changesSince(cursor);
    // Every store's lines, sorted by seq (a stable sort). One clock means one seq is one line, except a thread caught
    // mid-move: the same line (same seq, kind and id) in two stores. It is said once. Two different lines under one
    // number (the one-clock rule broken, say by an older build) are both said: none goes missing.
    const out: InboxLine[] = [];
    for (const store of this.byBox.values()) out.push(...store.changesSince(cursor));
    out.sort((a, b) => a.seq - b.seq);
    return out.filter((line, i) => {
      const prev = i === 0 ? null : out[i - 1]!;
      return !prev || prev.seq !== line.seq || prev.kind !== line.kind || prev.id !== line.id;
    });
  }

  subscribe(listener: InboxListener): () => void {
    // Straight onto each store, so with one store a listener is called exactly where it always was.
    const offs = [...this.byBox.values()].map((store) => store.subscribe(listener));
    this.listeners.set(listener, offs);
    return () => {
      for (const off of this.listeners.get(listener) ?? []) off();
      this.listeners.delete(listener);
    };
  }

  /**
   * Set up every store the way the server sets up the first (delivery presence, the side-file listeners, the
   * deletion listeners): now for each open store, the first first, and later for each store opened after. With one
   * Inbox, `setUp(first)` runs once, here. The returned function undoes what each run returned.
   */
  eachStore(setUp: InboxStoreSetUp): () => void {
    const offs: (() => unknown)[] = [];
    this.setUps.set(setUp, offs);
    for (const [box, store] of this.byBox) {
      const off = setUp(store, box);
      if (off) offs.push(off);
    }
    return () => {
      for (const off of offs) off();
      this.setUps.delete(setUp);
    };
  }

  private storeOptions() {
    return { ...(this.options.now ? { now: this.options.now } : {}), ...(this.options.log ? { log: this.options.log } : {}) };
  }

  private openBox(box: string): InboxStore {
    const parent = join(this.dataDir, INBOXES_DIR);
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    const store = InboxStore.openAt(join(parent, box), {
      ...this.storeOptions(),
      clock: this.clock,
      log: flooringFirstInbox(this.options.log ?? jsonlInboxLog, inboxDir(this.dataDir)),
      // The person's uploads are received in the first Inbox's folder (the window's upload names no thread): a draft
      // or a comment here names them there until a send writes them into this Inbox's folder.
      uploadsDir: this.first.dir,
      // The agent connections write their claims under the first Inbox's folder (they know no other): a hand here,
      // a move or a send-again reads and clears them there.
      claimsDir: this.first.dir,
      movedFiles: true,
    });
    this.byBox.set(box, store);
    // From the first other Inbox on, a move can leave files in the first Inbox's folder too.
    this.first.movedFiles = true;
    // The first Inbox's folder keeps every thread's Ask AI conversation: its re-read keeps one another Inbox holds.
    this.first.heldElsewhere = (threadId) => [...this.byBox.values()].some((open) => open !== this.first && open.isThreadRoot(threadId));
    // Markups are in the first Inbox's folder for every Inbox: a re-read anywhere keeps one any other Inbox names.
    for (const one of this.byBox.values()) {
      // One folder is one project id on this computer: a folder new to one Inbox takes the id another keeps it under.
      one.projectElsewhere = (root) => {
        for (const open of this.byBox.values()) if (open !== one) {
          const found = open.projectByRoot(root);
          if (found) return found;
        }
        return null;
      };
      one.markupsNamedElsewhere = () => new Set([...this.byBox.values()].filter((open) => open !== one).flatMap((open) => [...open.namedMarkups()]));
    }
    for (const [listener, offs] of this.listeners) offs.push(store.subscribe(listener));
    for (const [setUp, offs] of this.setUps) {
      const off = setUp(store, box);
      if (off) offs.push(off);
    }
    return store;
  }
}

function startUp(what: string, run: () => void): void {
  try {
    run();
  } catch (error) {
    process.stderr.write(`plannotator inbox: could not ${what} at start: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

function skipped(dir: string, error: unknown): void {
  process.stderr.write(`plannotator inbox: skipped the Inbox at ${dir}: ${error instanceof Error ? error.message : String(error)}\n`);
}

/** Open every Inbox store under `dataDir`: the first always, the others that are on disk. */
export function openInboxStores(dataDir: string, options: InboxStoresOptions = {}): InboxStores {
  return InboxStores.open(dataDir, options);
}
