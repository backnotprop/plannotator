/**
 * Tidy (owner-approved design, 2026-10-28): who the person's Tidy asks, what
 * each session's wake lists, and where a run stands. Read from the store
 * alone; the server says how each session is reached now (`reachOf`). See
 * packages/core/inbox-tidy.ts for the rules and the record.
 */

import { type InboxScope } from "./inbox-set";
import { isAgentAuthor, isPersonAuthor } from "@plannotator/core/inbox-types";
import {
  INBOX_CARD_COLUMN_LABELS,
  INBOX_CARD_LIVE_COLUMNS,
  INBOX_TIDY_CARD_IDLE_MS,
  INBOX_TIDY_COOLDOWN_MS,
  INBOX_TIDY_HOW,
  INBOX_TIDY_INSTRUCTION,
  INBOX_TIDY_OPEN_ITEM_MS,
  INBOX_TIDY_PERSON_LAST_MS,
  INBOX_TIDY_PICKED_INSTRUCTION,
  INBOX_TIDY_RUN_SHOWN_MS,
  inboxAgentName,
  inboxHostName,
  inboxSessionRef,
  inboxStepsProgress,
  inboxTidySessionLine,
  inboxTidyWordsLine,
  isInboxCombineRun,
  isInboxNote,
  type InboxCard,
  type InboxCardColumn,
  type InboxAgentRuntime,
  type InboxMessage,
  type InboxSteps,
  type InboxTidyAgent,
  type InboxTidyItem,
  type InboxTidyReach,
  type InboxTidyRun,
  type InboxTidyRunAgent,
} from "@plannotator/core/inbox-types";
import { inboxSearchReplyText } from "./search";
import type { InboxStore } from "./store";

/** The columns where a card that has not moved is asked about: the agent's own work (Backlog is not asked for yet; In review waits on the person). */
const TIDY_CARD_COLUMNS: ReadonlySet<InboxCardColumn> = new Set(["todo", "in_progress"]);

/** Where Tidy was pressed: the list (every open thread in scope) or the Board (the agents owning cards in view). */
export type InboxTidySurface = "list" | "board";

export interface InboxTidyOptions {
  /** The Inbox whose list or Board it is pressed on. */
  inbox: InboxScope;
  /** The list's or the Board's project filter; null for every project. */
  projectId: string | null;
  surface: InboxTidySurface;
  now: number;
  /** How a session is reached now; null when it has ended. */
  reachOf: (session: string) => InboxTidyReach | null;
  /** The app a session runs in when not its host's own (Oh My Pi on a `pi` session): what names it. */
  runtimeOf?: (session: string) => InboxAgentRuntime | undefined;
  /** The Board is on: its cards count. */
  boardOn: boolean;
  /**
   * Thread steps (approval "inbox-thread-steps", part 5): whether a session's list in a thread has gone stale (a step
   * still doing while the session has been idle 2 h or more, or has ended; the server's `inboxStepsStale`). Absent or
   * null: the person's switch is off, and Tidy says nothing of steps.
   */
  stepsStale?: ((record: InboxSteps) => boolean) | null;
  /**
   * Threads the person picked (approval "inbox-multi-select"): only these are looked at, Board cards are not, and
   * each one its owner can be asked about is listed, flagged or not. Absent or null: the list's or the Board's Tidy.
   */
  threadIds?: ReadonlySet<string> | null;
}

/** One item with what its wake lists. */
interface PlanItem extends InboxTidyItem {
  reply_to: string | null;
  lines: string[];
  /** The Board cards it lists. */
  cards: string[];
}

/** A session Tidy can ask, with each item's wake lines (server-side only). */
export interface InboxTidyPlanAgent extends Omit<InboxTidyAgent, "items"> {
  items: PlanItem[];
}

export interface InboxTidyPlanResult {
  agents: InboxTidyPlanAgent[];
  /** Picked threads (`threadIds`) no agent is asked about: no reachable owner (`ended`), or its owner cooling (`asked`). */
  unreached?: { ended: number; asked: number };
}

/** "45 min", "6 h", "2 days". */
export function inboxTidyAge(ms: number): string {
  const minutes = Math.max(1, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h`;
  const days = Math.floor(hours / 24);
  return `${days} days`;
}

/** The short form the window's Details uses: "6 h", "2 d". */
function shortAge(ms: number): string {
  const age = inboxTidyAge(ms);
  return age.endsWith(" days") ? `${age.slice(0, -5)} d` : age;
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** A session's agent as the person sees it: its host's name, or the app's it runs in ("Oh My Pi" on a `pi` session). */
const hostName = (host: string | null | undefined, runtime?: InboxAgentRuntime): string => (host ? inboxHostName(host, runtime) : "An agent");

/**
 * Who Tidy would ask in scope, with what each wake lists. A session that
 * ended is not offered; sessions in their cool-down are left out. The
 * person's unsent picks are never listed (theirs to send).
 */
export function inboxTidyPlan(store: InboxStore, options: InboxTidyOptions): InboxTidyPlanResult {
  const { now, projectId } = options;
  const agents = new Map<string, InboxTidyPlanAgent>();
  const projectName = (id: string) => store.project(id)?.name ?? "";
  const runtimeOf = (session: string | null) => (session ? options.runtimeOf?.(session) : undefined);
  /** An author's name, unless the session runs in an app of its own: then that app's. */
  const authorName = (author: { kind: string; session: string | null; host?: string | null; name?: string | null }) => {
    const runtime = runtimeOf(author.session);
    return runtime ? hostName(author.host, runtime) : inboxAgentName(author);
  };

  const itemOf = (session: string, host: string | null, name: string, reach: InboxTidyReach, key: string, make: () => PlanItem): PlanItem => {
    let agent = agents.get(session);
    if (!agent) {
      agent = { session, host, name, reach, items: [] };
      agents.set(session, agent);
    }
    let item = agent.items.find((i) => (i.thread_id ?? i.subject) === key);
    if (!item) {
      item = make();
      agent.items.push(item);
    }
    return item;
  };

  // The cards in view, and on the Board the sessions and threads Tidy looks at.
  const projectIds = projectId ? new Set([projectId]) : null;
  const cards = options.boardOn ? store.listCards({ inbox: options.inbox, projectIds }) : [];
  const boardSessions = new Set<string>();
  const boardThreads = new Set<string>();
  if (options.surface === "board") {
    for (const card of cards) {
      if (card.agent?.kind !== "agent" || !card.agent.session) continue;
      if (!INBOX_CARD_LIVE_COLUMNS.includes(card.column)) continue;
      boardSessions.add(card.agent.session);
      for (const id of card.threads) boardThreads.add(id);
    }
  }
  const picked = options.threadIds ?? null;
  const inScope = (session: string | null) => picked !== null || options.surface === "list" || (session !== null && boardSessions.has(session));

  // A thread's item for a session (created on first use).
  const threadItem = (session: string, host: string | null, name: string, reach: InboxTidyReach, threadId: string, messages: readonly InboxMessage[]) =>
    itemOf(session, host, name, reach, threadId, () => {
      const root = store.message(threadId)!;
      const last = [...messages].reverse().find((m) => !isInboxNote(m)) ?? root;
      return {
        thread_id: threadId,
        subject: store.threadSubject(threadId) ?? "(no subject)",
        project: { id: store.canonicalProjectId(root.project_id), name: projectName(root.project_id) },
        reasons: [],
        reply_to: last.id,
        lines: [],
        cards: [],
      };
    });

  /** Lists a signal for `session`; a session that cannot be asked (ended) is not offered. */
  const signal = (who: { session: string | null; host: string | null; name: string }, threadId: string, messages: readonly InboxMessage[], reason: string, lines: string[]) => {
    if (!inScope(who.session)) return;
    const reach = who.session ? options.reachOf(who.session) : null;
    if (!who.session || !reach) return;
    const item = threadItem(who.session, who.host, who.name, reach, threadId, messages);
    item.reasons.push(reason);
    item.lines.push(...lines);
  };

  // Only a session in scope that can be asked gets a signal: the threads it wrote in or was written to in, and its steps.
  const asks = (session: string | null) => session !== null && inScope(session) && !!options.reachOf(session);
  const flagged = store.sessionThreads(asks);
  const stepsStale = options.stepsStale;
  if (stepsStale) for (const id of store.threadsWithSteps((record) => asks(record.agent.session) && stepsStale(record))) flagged.add(id);
  for (const threadId of store.threadIds(options.inbox)) {
    if (!flagged.has(threadId)) continue;
    const root = store.message(threadId);
    if (!root || root.resolved_at !== null) continue;
    if (picked) {
      if (!picked.has(threadId)) continue;
    } else {
      if (projectId && !store.sameProject(root.project_id, projectId)) continue;
      if (options.surface === "board" && !boardThreads.has(threadId)) continue;
    }
    const messages = store.threadMessageIds(threadId).map((id) => store.message(id)!).filter(Boolean);
    const reasked = store.reaskListedIds(threadId);

    // The person wrote last and the session it went to has had it a while without writing back.
    const real = messages.filter((m) => !isInboxNote(m));
    const last = real[real.length - 1];
    if (last && isPersonAuthor(last.author) && now - Date.parse(last.created_at) >= INBOX_TIDY_PERSON_LAST_MS) {
      const to = store.recipientOf(last);
      if (to) {
        const checked = (root.agent_checked_seq ?? 0) >= (store.messageCursor(last.id) ?? Number.MAX_SAFE_INTEGER);
        const reach = options.reachOf(to.session);
        // Still on its way to a session a connection wakes: it gets it anyway.
        if (last.delivery || checked || reach !== "wakes") {
          const words = oneLine(inboxSearchReplyText(last.body, last) || last.body, 120);
          signal({ session: to.session, host: to.host, name: hostName(to.host, runtimeOf(to.session)) }, threadId, messages, "you wrote last", [
            `The person wrote last, ${inboxTidyAge(now - Date.parse(last.created_at))} ago: "${words}"`,
          ]);
        }
      }
    }

    // Open questions and action items of each asking session, old enough.
    const bySession = new Map<string, { who: { session: string | null; host: string | null; name: string }; questions: string[]; actions: string[]; qAge: number; aAge: number }>();
    for (const message of messages) {
      if (!isAgentAuthor(message.author)) continue;
      for (const q of store.questionsOf(message.id)) {
        if (q.state !== "open" || q.orphaned || reasked.has(`${message.id}/${q.key}`)) continue;
        const age = now - Date.parse(message.created_at);
        if (age < INBOX_TIDY_OPEN_ITEM_MS) continue;
        const key = message.author.session ?? `none:${message.id}`;
        const entry =
          bySession.get(key) ??
          bySession.set(key, { who: { session: message.author.session, host: message.author.host, name: authorName(message.author) }, questions: [], actions: [], qAge: 0, aAge: 0 }).get(key)!;
        const line = `${message.id}/${q.key}  ${oneLine(q.prompt, 120)}`;
        if (q.kind === "action") {
          entry.actions.push(line);
          entry.aAge = Math.max(entry.aAge, age);
        } else {
          entry.questions.push(line);
          entry.qAge = Math.max(entry.qAge, age);
        }
      }
    }
    for (const { who, questions, actions, qAge, aAge } of bySession.values()) {
      if (questions.length > 0) {
        const n = questions.length;
        signal(who, threadId, messages, `${n === 1 ? "question" : `${n} questions`}, ${shortAge(qAge)}`, [
          `${n} open question${n === 1 ? "" : "s"}, asked ${inboxTidyAge(qAge)} ago:`,
          ...questions.map((line) => `  ${line}`),
        ]);
      }
      for (const line of actions) signal(who, threadId, messages, `action item, ${shortAge(aAge)}`, [`Action item open since ${inboxTidyAge(aAge)} ago: ${line}`]);
    }

    // Thread steps (only while the person's switch is on): a session's step still doing after it went quiet.
    if (options.stepsStale) {
      for (const record of store.threadSteps(threadId)) {
        if (!record.agent.session || !options.stepsStale(record)) continue;
        const { done, total, doing } = inboxStepsProgress(record.steps);
        if (doing === null) continue;
        const age = Math.max(0, now - Date.parse(record.updated_at));
        signal({ session: record.agent.session, host: record.agent.host, name: authorName(record.agent) }, threadId, messages, `step in progress, ${shortAge(age)}`, [
          `${TIDY_STEPS_LEAD}${done} of ${total} done; doing: ${oneLine(doing, 80)}, unchanged for ${inboxTidyAge(age)}. Update them if that changed (the steps action, thread_id ${threadId}).`,
        ]);
      }
    }
  }

  // Picked threads: each one its owner can be asked about, flagged or not (the person chose it).
  const ownerOf = new Map<string, string | null>();
  if (picked) {
    for (const threadId of picked) {
      const root = store.message(threadId);
      if (!root || root.thread_id !== threadId || root.resolved_at !== null) continue;
      const owner = store.threadOwner(threadId);
      const reach = owner ? options.reachOf(owner.session) : null;
      ownerOf.set(threadId, owner && reach ? owner.session : null);
      if (!owner || !reach) continue;
      const messages = store.threadMessageIds(threadId).map((id) => store.message(id)!).filter(Boolean);
      threadItem(owner.session, owner.host, hostName(owner.host, runtimeOf(owner.session)), reach, threadId, messages);
    }
  }

  // Board cards of a session that have not moved in a while (not for picked threads).
  for (const card of picked ? [] : cards) {
    if (!TIDY_CARD_COLUMNS.has(card.column) || card.agent?.kind !== "agent" || !card.agent.session) continue;
    const idle = now - Date.parse(card.moved_at);
    if (idle < INBOX_TIDY_CARD_IDLE_MS) continue;
    const session = card.agent.session;
    if (!inScope(session)) continue;
    const reach = options.reachOf(session);
    if (!reach) continue;
    const name = inboxAgentName(card.agent);
    const line = cardLine(card, idle);
    const reason = `card idle ${shortAge(idle)}`;
    const agent = agents.get(session);
    const linked = card.threads.find((id) => agent?.items.some((i) => i.thread_id === id)) ?? card.threads.find((id) => openThreadInScope(store, id, projectId));
    if (linked) {
      const messages = store.threadMessageIds(linked).map((id) => store.message(id)!).filter(Boolean);
      const item = threadItem(session, card.agent.host, name, reach, linked, messages);
      item.reasons.push(reason);
      item.lines.push(line);
      item.cards.push(card.id);
    } else {
      const item = itemOf(session, card.agent.host, name, reach, `card:${card.id}`, () => ({
        thread_id: null,
        subject: card.title,
        project: { id: store.canonicalProjectId(card.project_id), name: projectName(card.project_id) },
        reasons: [],
        reply_to: null,
        lines: [],
        cards: [],
      }));
      item.reasons.push(reason);
      item.lines.push(line);
      item.cards.push(card.id);
    }
  }

  // A session asked a moment ago is not asked again, unless the person wrote to it since.
  for (const session of [...agents.keys()]) if (cooling(store, session, now)) agents.delete(session);

  const sorted = [...agents.values()].sort((a, b) => b.items.length - a.items.length || a.name.localeCompare(b.name));
  if (!picked) return { agents: sorted };
  // A picked thread no agent is asked about: why, counted once each.
  const unreached = { ended: 0, asked: 0 };
  const listed = new Set(sorted.flatMap((agent) => agent.items.flatMap((item) => (item.thread_id ? [item.thread_id] : []))));
  for (const [threadId, owner] of ownerOf) {
    if (listed.has(threadId)) continue;
    if (owner === null) unreached.ended += 1;
    else unreached.asked += 1;
  }
  return { agents: sorted, unreached };
}

function openThreadInScope(store: InboxStore, threadId: string, projectId: string | null): boolean {
  const root = store.message(threadId);
  return !!root && root.thread_id === threadId && root.resolved_at === null && (!projectId || store.sameProject(root.project_id, projectId));
}

function cardLine(card: InboxCard, idle: number): string {
  const said = card.said ? ` Your last word on it: "${oneLine(card.said, 120)}".` : "";
  return `Board card "${oneLine(card.title, 80)}" (${card.id}) is in ${INBOX_CARD_COLUMN_LABELS[card.column]} and hasn't moved in ${inboxTidyAge(idle)}.${said}`;
}

/**
 * Whether `session` is not asked again now: its last wake is still
 * undelivered (one prompt at a time, whatever happened since), or it was
 * asked within the cool-down and the person has not written to it since.
 */
function cooling(store: InboxStore, session: string, now: number): boolean {
  const last = store
    .tidyNotes()
    .filter((m) => m.tidy?.wake && !isInboxCombineRun(m.tidy.id) && m.to?.session === session)
    .pop();
  if (!last) return false;
  if (!last.delivery) return true;
  // A wake the Inbox withdrew asked nothing: no cool-down.
  if (last.delivery.host === INBOX_TIDY_WITHDRAWN_HOST) return false;
  if (now - Date.parse(last.created_at) >= INBOX_TIDY_COOLDOWN_MS) return false;
  const after = store.messageCursor(last.id) ?? 0;
  // A person's message goes to the session it names (`to`) or to the one that wrote what it answers.
  const threads = store.sessionThreads((s) => s === session);
  for (const threadId of store.threadIds("all")) {
    if (!threads.has(threadId)) continue;
    for (const id of store.threadMessageIds(threadId)) {
      const m = store.message(id);
      if (!m || !isPersonAuthor(m.author) || isInboxNote(m) || (store.messageCursor(id) ?? 0) <= after) continue;
      if (store.recipientOf(m)?.session === session) return false;
    }
  }
  return true;
}

/** How a Tidy item's steps line starts (`inboxTidyPlan`), and how the body carries it (`inboxTidyBody`). */
const TIDY_STEPS_LEAD = "Your steps here: ";
const TIDY_STEPS_BODY_LINE = `   - ${TIDY_STEPS_LEAD}`;

/**
 * A stored Tidy body as it is handed to an agent while the person has steps
 * off: the body is written when the run starts, so a switch turned off before
 * delivery would still carry the steps lines. Without them: every steps line,
 * then every thread left with nothing listed, renumbered. Any other body is
 * returned as it is (a body with no steps line is byte-equal).
 */
export function inboxTidyBodyStepsOff(body: string): string {
  if (!body.includes(`\n${TIDY_STEPS_BODY_LINE}`)) return body;
  let n = 0;
  return body
    .split("\n\n")
    .flatMap((part) => {
      if (!/^\d+\. /.test(part)) return [part];
      const lines = part.split("\n").filter((line) => !line.startsWith(TIDY_STEPS_BODY_LINE));
      if (lines.length < 2) return [];
      n += 1;
      return [[lines[0]!.replace(/^\d+\. /, `${n}. `), ...lines.slice(1)].join("\n")];
    })
    .join("\n\n");
}

/** Whether a stored Tidy body, its steps lines dropped (`inboxTidyBodyStepsOff`), still lists anything. */
export function inboxTidyBodyListsAny(body: string): boolean {
  return body.split("\n\n").some((part) => /^\d+\. /.test(part));
}

/**
 * The host a Tidy wake is recorded delivered to when the Inbox withdrew it
 * itself: the person turned steps off before delivery and the wake listed only
 * steps, so no turn goes out (amendment 2: "turning the switch off stops a Tidy
 * that is already running"). The run reads that session "nothing" to change.
 */
export const INBOX_TIDY_WITHDRAWN_HOST = "plannotator-inbox";

/** Whether a Tidy body lists steps lines and nothing else (it lists nothing once they are dropped). */
export function inboxTidyIsStepsOnly(body: string): boolean {
  return body.includes(`\n${TIDY_STEPS_BODY_LINE}`) && !inboxTidyBodyListsAny(inboxTidyBodyStepsOff(body));
}

/** The undelivered Tidy wakes that list only steps (withdrawn when steps turn off). */
export function inboxTidyStepsOnlyWakes(store: InboxStore): InboxMessage[] {
  return store.tidyNotes().filter((note) => note.tidy?.wake && note.to && !note.delivery && inboxTidyIsStepsOnly(note.body));
}

/**
 * The body of a session's Tidy notes: the instruction (for picked threads, INBOX_TIDY_PICKED_INSTRUCTION), the
 * person's own words when they gave any, what tidying can mean, then the numbered list.
 */
export function inboxTidyBody(agent: InboxTidyPlanAgent, options: { picked?: boolean; words?: string } = {}): string {
  const items = agent.items.map((item, i) => {
    const head =
      item.thread_id !== null
        ? `${i + 1}. ${oneLine(item.subject, 100)} · ${item.project.name} (reply_to ${item.reply_to})`
        : `${i + 1}. ${oneLine(item.subject, 100)} · ${item.project.name}`;
    return [head, ...item.lines.map((line) => `   ${line.startsWith("  ") ? `  ${line.trim()}` : `- ${line}`}`)].join("\n");
  });
  const ref = inboxSessionRef(agent.host, agent.session);
  return [
    options.picked ? INBOX_TIDY_PICKED_INSTRUCTION : INBOX_TIDY_INSTRUCTION,
    ...(options.words ? [inboxTidyWordsLine(options.words)] : []),
    ref ? `${INBOX_TIDY_HOW} ${inboxTidySessionLine(ref)}` : INBOX_TIDY_HOW,
    ...items,
  ].join("\n\n");
}

/**
 * The thread a session's wake is written in: its first listed thread, else a
 * thread one of its listed cards links, else the last thread it wrote in.
 * Null when it never wrote anywhere (it cannot be asked).
 */
export function inboxTidyWakeThread(store: InboxStore, agent: InboxTidyPlanAgent): string | null {
  const listed = agent.items.find((i) => i.thread_id !== null)?.thread_id;
  if (listed) return listed;
  for (const card of agent.items.flatMap((i) => i.cards)) {
    const linked = store.card(card)?.threads.find((id) => store.message(id)?.thread_id === id);
    if (linked) return linked;
  }
  const latest = store.latestAgentMessages().get(agent.session);
  return latest?.thread_id ?? null;
}

/**
 * Where the last run stands (within INBOX_TIDY_RUN_SHOWN_MS), or null. A
 * session "tidied" once it wrote (a message, or a card) after its wake was
 * delivered; "nothing" to change once it went idle after delivery without a
 * write (`idleSince`: its last idle transition, kept through later turns and
 * its end; null when it does not say); "ended" when it ended before delivery,
 * or after it without writing or going idle.
 * `updated` counts only the threads this run sent it a note in.
 */
export function inboxTidyRun(
  store: InboxStore,
  options: { now: number; idleSince: (session: string) => number | null; reachOf: (session: string) => InboxTidyReach | null; runtimeOf?: (session: string) => InboxAgentRuntime | undefined },
): InboxTidyRun | null {
  // A Combine's wake travels as a Tidy note (inbox-combine.ts) but is no Tidy run.
  const notes = store.tidyNotes().filter((m) => !isInboxCombineRun(m.tidy?.id));
  const lastNote = notes[notes.length - 1];
  if (!lastNote?.tidy || options.now - Date.parse(lastNote.created_at) > INBOX_TIDY_RUN_SHOWN_MS) return null;
  const runId = lastNote.tidy.id;
  const wakes = notes.filter((m) => m.tidy?.id === runId && m.tidy.wake && m.to);
  const sessions = new Map(wakes.map((m) => [m.to!.session, m]));
  // The threads this run sent each session a note in.
  const listed = new Map<string, Set<string>>();
  for (const m of notes) {
    if (m.tidy?.id !== runId || !m.to) continue;
    (listed.get(m.to.session) ?? listed.set(m.to.session, new Set()).get(m.to.session)!).add(m.thread_id);
  }
  // Every thread each session wrote in since its delivery.
  const wrote = new Map<string, Set<string>>();
  const woken = store.sessionThreads((session) => sessions.has(session));
  for (const threadId of store.threadIds("all")) {
    if (!woken.has(threadId)) continue;
    for (const id of store.threadMessageIds(threadId)) {
      const m = store.message(id);
      if (!m || !isAgentAuthor(m.author) || !m.author.session) continue;
      const at = sessions.get(m.author.session)?.delivery?.at;
      if (!at || m.created_at <= at) continue;
      (wrote.get(m.author.session) ?? wrote.set(m.author.session, new Set()).get(m.author.session)!).add(threadId);
    }
  }
  const agents: InboxTidyRunAgent[] = wakes.map((note) => {
    const session = note.to!.session;
    const at = note.delivery?.at ?? null;
    const threads = [...(wrote.get(session) ?? [])].filter((id) => listed.get(session)?.has(id)).length;
    const wroteAny = (wrote.get(session)?.size ?? 0) > 0;
    const cardWrite = at !== null && store.listCards({ inbox: "all", agentSession: session }).some((c) => c.heard_by.kind === "agent" && c.heard_by.session === session && c.heard_at > at);
    const idle = options.idleSince(session);
    const reach = options.reachOf(session);
    const state: InboxTidyRunAgent["state"] =
      at === null
        ? reach === null
          ? "ended"
          : "waiting"
        : // Withdrawn (steps turned off, only steps listed): it was never asked, whatever it writes later.
          note.delivery?.host === INBOX_TIDY_WITHDRAWN_HOST
          ? "nothing"
          : wroteAny || cardWrite
          ? "tidied"
          : idle !== null && idle > Date.parse(at)
            ? "nothing"
            : // Delivered, then gone without a write (closed mid-turn, or the Inbox restarted): it never will.
              reach === null
              ? "ended"
              : "delivered";
    return { session, host: note.to!.host, name: hostName(note.to!.host, options.runtimeOf?.(session)), reach: reach ?? "wakes", state, updated: threads };
  });
  return {
    id: runId,
    at: wakes[0]?.created_at ?? lastNote.created_at,
    agents,
    done: agents.filter((a) => a.state === "tidied" || a.state === "nothing" || a.state === "ended").length,
    updated: agents.reduce((n, a) => n + a.updated, 0),
  };
}
