/**
 * Every read the server makes of the Inbox store, gathered into one plain value, so two stores can be
 * compared whole: the list (rows, sections, the unsent band, open decisions), each thread as the window, an
 * agent and the list read it, each message and its questions, the event log, the Board, steps, PRs,
 * annotations, drafts, pins, thread tags, snoozes, what agents are owed, Decision data and Settings → Storage.
 *
 * Left out, on purpose: `threadVersion` and `reloadCount` (counters that only say "changed since", and a
 * store that deleted something has counted a re-read a fresh one has not), and the bytes of Settings →
 * Storage when `bytes: false` (another log stores the same records in another number of bytes).
 *
 * The tests compare `everyRead` whole; compaction (`compact.ts`) compares `everyReadDigest`, one part at a time.
 */
import { createHash } from "node:crypto";
import type { InboxTidyReach } from "@plannotator/core/inbox-types";
import { ownApprovals } from "../approvals";
import type { InboxStore } from "../store";
import type { InboxUsageDays } from "../usage-days";
import { inboxTidyPlan, inboxTidyRun, type InboxTidyOptions } from "../tidy";

export interface EveryReadOptions {
  /** The agent sessions to read as (pending replies, and a thread as that agent reads it unless `threadSessions`). */
  sessions: readonly string[];
  /** The sessions each thread is read as by an agent; default `sessions`. */
  threadSessions?: (threadId: string) => readonly string[];
  /** Compare Settings → Storage's byte counts too (same log on both sides). */
  bytes: boolean;
  /**
   * The first day the usage counts are compared from (`usageComparedFrom`): a store restored from a saved index counts
   * from the day its index was first built, one read from the files from two weeks before it opened.
   */
  usageFrom?: string;
}

/** The later of the stores' first counted days: each counts every day from its own on. */
export function usageComparedFrom(...stores: InboxStore[]): string {
  return stores.map((store) => store.kept().indexes.usageDays.countsFrom).reduce((a, b) => (a > b ? a : b), "");
}

/** The usage counts a report reads: per-day counts from `from` on, and each thread's earliest agent message before it as one. */
function usageAsReported(days: InboxUsageDays, firstAgent: (number | undefined)[], from: string): { days: unknown; firstAgent: unknown[] } {
  const { oldAgents: _old, ...snapshot } = days.snapshot() as Record<string, Record<string, unknown>>;
  for (const key of ["archived", "roots", "threads", "hosts", "sessions", "attachments", "nudges", "runs", "failed", "agentMessages", "replies"]) {
    snapshot[key] = Object.fromEntries(Object.entries(snapshot[key]!).filter(([day]) => day >= from));
  }
  // A root archived before `from` is open on no day compared.
  snapshot.rootDays = Object.fromEntries(Object.entries(snapshot.rootDays!).filter(([, root]) => !(root as { resolved: string }).resolved || (root as { resolved: string }).resolved >= from));
  const fromMs = from ? Date.parse(`${from}T00:00:00Z`) : Number.NEGATIVE_INFINITY;
  return { days: snapshot, firstAgent: firstAgent.map((at) => (at !== undefined && at < fromMs ? "before" : at)) };
}

/** A plain value: Maps and Sets as sorted arrays, functions dropped, so `toEqual` compares what a reader sees. */
function plain(value: unknown): unknown {
  if (value instanceof Map) return [...value.entries()].map(([k, v]) => [plain(k), plain(v)]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  if (value instanceof Set) return [...value].map(plain).sort();
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (typeof v !== "function") out[k] = plain(v);
    return out;
  }
  return value;
}

const byThread = <T extends { thread_id: string }>(rows: T[]) => [...rows].sort((a, b) => a.thread_id.localeCompare(b.thread_id));

/** Storage without its byte counts, and without the order they give (biggest first): projects by id, threads by id. */
function withoutBytes(usage: ReturnType<InboxStore["diskUsage"]>) {
  return {
    projects: usage.projects
      .map(({ bytes: _b, threads, ...rest }) => ({ ...rest, threads: threads.map(({ bytes: _t, ...thread }) => thread).sort((a, b) => a.thread_id.localeCompare(b.thread_id)) }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

/** Every agent session the store knows (each one's latest message, each one's first thread), sorted. */
export function storeSessions(store: InboxStore): string[] {
  return [...new Set([...store.latestAgentMessages().keys(), ...store.firstThreadsBySession().keys()])].sort();
}

/** The agent sessions in a thread: its agents' and the ones its person's messages go to. */
export function threadSessions(store: InboxStore, threadId: string): string[] {
  const out = new Set<string>();
  for (const id of store.threadMessageIds(threadId)) {
    const message = store.message(id);
    if (message?.author.kind === "agent" && message.author.session) out.add(message.author.session);
    if (message?.to?.session) out.add(message.to.session);
  }
  return [...out].sort();
}

/** A thread's Decision export input without `byId`, the whole message map every thread shares (each message is read on its own). */
function decisionExport(store: InboxStore, threadId: string) {
  const input = store.decisionExportInput(threadId);
  if (!input) return null;
  const { byId: _all, ...rest } = input;
  return rest;
}

/** A session's reach for Tidy, fixed per session so both stores are asked the same. */
const tidyReach = (session: string): InboxTidyReach | null => (session.endsWith("a") ? "wakes" : session.endsWith("b") ? "next_call" : null);

/** What reads every thread for a few (`openDecisions`, `setAsideDue`, approvals, Tidy), with its filters. */
export function everyThreadReads(store: InboxStore) {
  const threads = store.threadIds();
  const projects = store.allProjects();
  const only = new Set(threads.filter((_, i) => i % 3 === 0));
  const counts = new Map<string, number>();
  const window = store.openDecisions({ only, counts, bare: true });
  const picked = new Set(threads.filter((_, i) => i % 4 === 1));
  const tidy = (now: number, surface: InboxTidyOptions["surface"], projectId: string | null, threadIds: ReadonlySet<string> | null, stepsStale: InboxTidyOptions["stepsStale"]) =>
    inboxTidyPlan(store, { projectId, surface, now, reachOf: tidyReach, boardOn: true, stepsStale, threadIds });
  // Just after the last Tidy (its run still shown), and long after.
  const lastTidy = store.tidyNotes().at(-1);
  const times = [lastTidy ? Date.parse(lastTidy.created_at) + 60_000 : 0, Date.parse("2027-01-01T00:00:00.000Z")];
  return {
    decisions: { perProject: projects.map((p) => store.openDecisions({ projectId: p.id })), bare: store.openDecisions({ bare: true }), window, counts },
    setAsideDue: [0, 60_000, 3_600_000_000].map((afterMs) => store.setAsideDue(afterMs)),
    approvals: ownApprovals(store),
    tidy: times.flatMap((now) => [
      tidy(now, "list", null, null, () => true),
      tidy(now, "board", null, null, null),
      tidy(now, "list", projects[0]?.id ?? null, null, (record) => record.steps.length > 1),
      tidy(now, "list", null, picked, () => true),
      inboxTidyRun(store, { now, idleSince: () => null, reachOf: tidyReach }),
      inboxTidyRun(store, { now, idleSince: () => now, reachOf: () => null }),
    ]),
  };
}

/** Each read as `[name, value]`, one thread and one message at a time, so a reader can take one part at a time. */
function* everyReadParts(store: InboxStore, options: EveryReadOptions): Generator<[string, unknown]> {
  const threads = store.threadIds();
  const projects = store.allProjects();
  const cards = store.listCards();
  yield ["cursor", store.cursor()];
  yield ["changes", store.changesSince(0)];
  yield ["projects", { all: projects, listed: store.listProjects(), groups: projects.map((p) => [p.id, store.canonicalProjectId(p.id), store.projectGroup(p.id)]) }];
  yield [
    "list",
    {
      rows: store.listRows(),
      perProject: projects.map((p) => store.listRows({ projectId: p.id })),
      sections: store.listSections(),
      // In no order (the server sorts them, inbox-compose.ts): compared by thread.
      unsent: byThread(store.unsentRows()),
      decisions: store.openDecisions(),
    },
  ];
  yield ["threads", threads];
  yield ["everyThread", everyThreadReads(store)];
  for (const id of threads) {
    yield [
      `thread ${id}`,
      {
        window: store.windowThread(id),
        full: store.thread(id),
        agent: (options.threadSessions?.(id) ?? options.sessions).map((s) => store.agentThread(id, s)),
        summary: store.threadSummary(id),
        row: store.listRow(id),
        subject: store.threadSubject(id),
        shortName: store.threadShortName(id),
        namers: store.threadNamers(id),
        archiveSeq: store.archiveSeq(id),
        agentAfterArchive: store.agentAfterArchive(id),
        steps: store.threadSteps(id),
        pulls: store.threadPulls(id),
        pullEvents: store.threadPullEvents(id),
        attachments: store.threadAttachments(id),
        pendingAnnotations: store.pendingAnnotations(id),
        earlierAnnotations: store.earlierAnnotations(id),
        sentMessageAnnotations: store.sentMessageAnnotations(id),
        replyDraft: store.replyDraft(id),
        decisionExport: decisionExport(store, id),
        peek: store.peekThread(id),
        rootSeen: store.rootSeenSeq(id),
        agentLatestAt: store.agentLatestAt(id),
      },
    ];
  }
  for (const thread of threads) {
    for (const id of store.threadMessageIds(thread)) {
      yield [
        `message ${id}`,
        {
          wire: store.messageWire(id),
          cursor: store.messageCursor(id),
          has: store.hasMessage(id),
          questionsRead: store.questionsOfRead(store.message(id)!, store.message(thread)),
          questions: store.questionsOf(id).map((q) => ({ q, record: store.questionRecord(`${id}/${q.key}`), lineSeq: store.questionLineSeq(`${id}/${q.key}`) })),
        },
      ];
    }
  }
  yield ["questionRecords", [...store.allQuestionRecords()].sort((a, b) => a.id.localeCompare(b.id))];
  yield [
    "agents",
    {
      latest: store.latestAgentMessages(),
      launched: store.launchedRoots(),
      tidy: store.tidyNotes(),
      pending: options.sessions.map((s) => store.pendingReplies(s)),
      pendingTags: options.sessions.map((s) => store.pendingReplies(s, { tags: true })),
    },
  ];
  yield [
    "board",
    {
      cards: cards.map((c) => ({ wire: store.cardWire(c), history: store.cardHistory(c.id) })),
      initiatives: store.initiatives(),
      initiativeThreads: store.initiativeThreads(),
      steps: store.allSteps(),
      pulls: store.allThreadPulls(),
    },
  ];
  yield [
    "indexed",
    {
      grillMe: store.grillMeMessages().map((m) => m.id),
      sendsPerDay: [...store.personSendsPerDay()].sort((a, b) => a - b),
      projects: projects.map((p) => [p.id, [...store.agentProjectThreads(p.id)].sort(), [...store.projectRootIds(p.id)].sort()]),
    },
  ];
  yield ["pins", store.pins()];
  yield ["threadTags", { tags: store.allThreadTags(), marks: store.threadTagMarkList() }];
  yield ["snoozes", store.snoozes()];
  yield ["artifactPins", store.artifactPins()];
  yield [
    "threadMarks",
    threads.map((id) => [id, store.threadMayHoldArtifacts(id), store.threadMayHoldLooks(id, false), store.threadMayHoldLooks(id, true), store.threadMayHoldReview(id), store.threadHasImages(id), store.threadLastAt(id), store.threadFirstAgentAt(id)]),
  ];
  yield ["agentHosts", { lastAt: store.agentHostsLastAt(), roots: store.rootAgentHosts().sort() }];
  const usage = store.usageDayInput();
  yield [
    "usageDays",
    {
      ...usageAsReported(
        usage.days,
        threads.map((id) => usage.firstAgentAt(id, "9999-12-31")),
        options.usageFrom ?? usage.days.countsFrom,
      ),
      questions: [...usage.questions].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      launches: [...usage.launches()],
    },
  ];
  yield ["blobs", store.usedBlobs()];
  // Its messages as a list in log order (the walk's order is not promised), without `byId`, the store's own lookup.
  const { byId: _byId, messages, ...decisionData } = store.decisionDataInput();
  const cursor = (id: string) => store.messageCursor(id) ?? 0;
  yield ["decisionData", { ...decisionData, messages: [...messages].sort((a, b) => cursor(a.id) - cursor(b.id)) }];
  yield ["storage", options.bytes ? store.diskUsage() : withoutBytes(store.diskUsage())];
}

export function everyRead(store: InboxStore, options: EveryReadOptions): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of everyReadParts(store, options)) out[name] = plain(value);
  return out;
}

/**
 * One hash of every read, taken a part at a time (an array part an item at a time), so it never holds every read at
 * once. Objects are hashed with their keys sorted and undefined values left out: equal digests where `everyRead`'s
 * values are `toEqual`.
 */
export function everyReadDigest(store: InboxStore, options: EveryReadOptions): string {
  const hash = createHash("sha256");
  // A single thread can contain megabytes of text and several agent views of it. Do not clone that whole
  // read or join its canonical form into one string: feed the same representation to the hash in chunks.
  let pending = "";
  const write = (text: string) => {
    if (pending.length + text.length >= 64 * 1024) {
      if (pending) hash.update(pending);
      pending = "";
      if (text.length >= 64 * 1024) hash.update(text);
      else pending = text;
    } else pending += text;
  };
  for (const [name, value] of everyReadParts(store, options)) {
    const read = value instanceof Map || value instanceof Set ? plain(value) : value;
    if (!Array.isArray(read)) {
      write(`${name}\n`);
      canonical(write, read);
      write("\n");
      continue;
    }
    write(`${name}[${read.length}]\n`);
    for (const item of read) {
      canonical(write, item);
      write("\n");
    }
  }
  if (pending) hash.update(pending);
  return hash.digest("hex");
}

/** The canonical representation of plain(value), without building a copy or a full serialized string. */
function canonical(write: (text: string) => void, value: unknown): void {
  if (value instanceof Map || value instanceof Set) {
    canonical(write, plain(value));
  } else if (value === null || typeof value !== "object") {
    write(JSON.stringify(value) ?? "null");
  } else if (Array.isArray(value)) {
    write("[");
    for (let i = 0; i < value.length; i++) {
      if (i > 0) write(",");
      if (i in value) canonical(write, value[i]);
    }
    write("]");
  } else {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined && typeof v !== "function")
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    write("{");
    for (let i = 0; i < entries.length; i++) {
      if (i > 0) write(",");
      const [key, item] = entries[i]!;
      write(`${JSON.stringify(key)}:`);
      canonical(write, item);
    }
    write("}");
  }
}
