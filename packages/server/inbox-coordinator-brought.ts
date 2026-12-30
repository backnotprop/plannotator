/**
 * What a coordinator brought before the person, and where each item stands now (docs/agent-guides/inbox-coordinator.md,
 * "Passed-up questions"). The one owner of that state: it is the worker's own question or plan in the store, read here
 * and said on the coordinators' answer (`passed_up[].now`). No window works it out from the threads it happens to hold.
 *
 * A held thread's permission prompt is one more item (`permission`): only the person can answer it, so the Inbox puts
 * it before them itself. The number and the cards are then one list. The newest `PERMISSIONS_KEPT` answered ones stay,
 * so a card folds where it was pressed; the record of all of them is their own thread.
 *
 * Each held thread's items are kept until a store line touches that thread, so a read costs what changed, not every
 * message of every thread held, and a thread no coordinator holds costs one lookup.
 */
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { isInboxNote, type InboxLine, type InboxMessage, type InboxThread } from "@plannotator/core/inbox-types";
import { isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { passedUpNow, questionParts } from "@plannotator/shared/inbox/coordinator-pass-up";
import type { InboxCoordinator, InboxCoordinatorPassedUp, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";

export const PERMISSIONS_KEPT = 20;

type Brought = InboxCoordinatorPassedUp;

export interface CoordinatorBrought {
  /** The coordinator with each item's `now`, and its threads' permission prompts. */
  withNow(coordinator: InboxCoordinator): InboxCoordinator;
  /** Called after an item came, or one's `now` moved; answers the unsubscribe. */
  subscribe(listener: () => void): () => void;
  stop(): void;
}

export interface CoordinatorBroughtOptions {
  on: () => boolean;
  store: Pick<InboxStore, "message" | "questionsOf" | "threadSubject" | "thread" | "threadMessageIds" | "subscribe">;
  /** A thread on a linked computer as it was last read (inbox-coordinator-linked.ts); its Inbox says when that moves. */
  linked?: (threadId: string) => InboxThread | null;
  /** How long lines gather before the windows are told. */
  settleMs?: number;
}

export function createCoordinatorBrought(options: CoordinatorBroughtOptions): CoordinatorBrought {
  const { store } = options;
  const listeners = new Set<() => void>();
  /** Each thread's permission prompts, in order; read once, then kept by the lines. */
  const prompts = new Map<string, string[]>();
  /** What a thread's items last read as, for the `passed_up` it was read with (the same text: the same items). Only threads a window's read asked about. */
  const kept = new Map<string, { of: string; raw: readonly Brought[]; items: Brought[]; permissions: Brought[] }>();

  const isPrompt = (id: string) => {
    const m = store.message(id);
    return m?.author.kind === "agent" && isInboxPermissionSession(m.author.session);
  };
  const promptsOf = (threadId: string) => {
    let ids = prompts.get(threadId);
    if (!ids) prompts.set(threadId, (ids = store.threadMessageIds(threadId).filter(isPrompt)));
    return ids;
  };

  type Source = Pick<InboxStore, "message" | "questionsOf" | "threadSubject" | "thread">;
  /** A linked thread's reading, as the store would say it. */
  const sourceOf = (thread: InboxThread): Source => ({
    message: (id) => (thread.messages.find((m) => m.id === id) as InboxMessage | undefined) ?? null,
    questionsOf: (id) => thread.messages.find((m) => m.id === id)?.questions ?? [],
    threadSubject: () => thread.subject,
    thread: () => thread,
  });
  const nameOf = (threadId: string, store: Source) => {
    const name = store.message(threadId)?.thread_name ?? store.threadSubject(threadId);
    return name ? { thread_name: name } : {};
  };
  const questionNow = (item: Brought, threadId: string, store: Source): Brought => {
    const parts = questionParts(item.id);
    const message = parts ? store.message(parts.message) : null;
    // Its own message alone: a thread's every message is never read for one question.
    const here = message && message.thread_id === threadId && !message.taken_back_at ? { messages: [{ ...message, questions: store.questionsOf(message.id) }] } : null;
    const { state, ...rest } = passedUpNow(item, here);
    const q = here?.messages[0]!.questions.find((x) => x.key === parts!.key);
    return { ...item, now: { state, ...("answered_by" in rest ? { answered_by: rest.answered_by } : {}), ...nameOf(threadId, store), ...(q ? { revision: q.revision } : {}), ...(q?.state === "picked" && q.answer ? { picked: { answer: q.answer, number: q.position + 1 } } : {}) } };
  };
  const itemNow = (item: Brought, threadId: string, store: Source): Brought => {
    if (item.kind === "question") return questionNow(item, threadId, store);
    const { state, ...rest } = passedUpNow(item, store.thread(threadId));
    return { ...item, now: { state, ...("answered_by" in rest ? { answered_by: rest.answered_by } : {}), ...nameOf(threadId, store) } };
  };

  const brought = (threadId: string, raw: readonly Brought[], prompts: readonly string[], store: Source) => {
    const permissions = prompts.flatMap((id): Brought[] => {
      const message = store.message(id);
      const q = message ? store.questionsOf(id)[0] : undefined;
      if (!message || !q) return [];
      const item = questionNow({ id: `${id}/${q.key}`, kind: "question", prompt: q.prompt, at: message.created_at, permission: true }, threadId, store);
      // One answered in Terminal, or that no hook waits on any more, has nothing to show here.
      return item.now!.state === "waiting" || item.now!.state === "answered" ? [item] : [];
    });
    return { items: raw.map((item) => itemNow(item, threadId, store)), permissions };
  };
  const read = (threadId: string, raw: readonly Brought[]) => {
    const of = JSON.stringify(raw);
    const have = kept.get(threadId);
    if (have?.of === of) return have;
    const next = { of, raw, ...brought(threadId, raw, promptsOf(threadId), store) };
    kept.set(threadId, next);
    return next;
  };
  /** One on a linked computer: from its last reading; not read yet, its items as they are (a window reads the thread itself). */
  const readEntry = (entry: InboxCoordinatorThread): { items: Brought[]; permissions: Brought[] } => {
    const raw = entry.passed_up ?? [];
    if (!entry.machine) return read(entry.thread_id, raw);
    const thread = options.linked?.(entry.thread_id) ?? null;
    if (!thread) return { items: raw, permissions: [] };
    const prompts = thread.messages.filter((m) => m.author.kind === "agent" && isInboxPermissionSession(m.author.session)).map((m) => m.id);
    return brought(entry.thread_id, raw, prompts, sourceOf(thread));
  };

  /** Where in the chat a prompt stands: under the last message there when it came. */
  const chatMessageAt = (chatId: string, at: string): string | null => {
    const ids = store.threadMessageIds(chatId);
    for (let i = ids.length - 1; i >= 0; i--) {
      const m = store.message(ids[i]!);
      if (m && m.created_at <= at && !m.taken_back_at && !isInboxNote(m)) return m.id;
    }
    return null;
  };

  const withNow = (coordinator: InboxCoordinator): InboxCoordinator => {
    if (coordinator.ended_at) return coordinator;
    const live = coordinator.managed.filter(isLiveEntry);
    const asked = live.flatMap((entry) => readEntry(entry).permissions);
    const keep = new Set(
      asked
        .filter((p) => p.now!.state === "answered")
        .sort((a, b) => (a.at < b.at ? 1 : -1))
        .slice(0, PERMISSIONS_KEPT)
        .map((p) => p.id),
    );
    const managed = coordinator.managed.map((entry) => {
      const held = isLiveEntry(entry);
      if (!held && !entry.passed_up?.length) return entry;
      const { items, permissions } = readEntry(entry);
      const shown = held ? permissions.filter((p) => p.now!.state === "waiting" || keep.has(p.id)).map((p) => ({ ...p, from_message_id: chatMessageAt(coordinator.thread_id, p.at) })) : [];
      return items.length + shown.length > 0 ? { ...entry, passed_up: [...items, ...shown] } : entry;
    });
    return { ...coordinator, managed, says_now: true };
  };

  let timer: ReturnType<typeof setTimeout> | null = null;
  /** The threads whose items may have moved, with what they read as before. */
  const touched = new Map<string, { raw: readonly Brought[]; said: string }>();
  const saidOf = (k: { items: Brought[]; permissions: Brought[] }) => JSON.stringify([k.items, k.permissions]);
  const settle = () => {
    timer = null;
    let moved = false;
    for (const [threadId, before] of touched) if (saidOf(read(threadId, kept.get(threadId)?.raw ?? before.raw)) !== before.said) moved = true;
    touched.clear();
    if (moved && options.on()) for (const listener of listeners) listener();
  };
  const threadOfLine = (line: InboxLine): string | null => {
    if (line.kind === "message") return line.record.thread_id;
    if (line.kind !== "question") return null;
    return store.message(line.record.message_id)?.thread_id ?? null;
  };
  const stopLines = store.subscribe((line) => {
    const threadId = threadOfLine(line);
    if (!threadId) return;
    if (line.kind === "message") {
      const ids = prompts.get(threadId);
      if (ids && !ids.includes(line.record.id) && isPrompt(line.record.id)) ids.push(line.record.id);
    }
    const before = kept.get(threadId);
    if (!before) return;
    kept.delete(threadId);
    if (listeners.size === 0 || !options.on()) return;
    if (!touched.has(threadId)) touched.set(threadId, { raw: before.raw, said: saidOf(before) });
    if (timer) return;
    timer = setTimeout(settle, options.settleMs ?? 30);
    (timer as { unref?: () => void }).unref?.();
  });

  return {
    withNow,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stop() {
      stopLines();
      if (timer) clearTimeout(timer);
    },
  };
}
