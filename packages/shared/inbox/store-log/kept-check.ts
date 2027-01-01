/**
 * What the record directory, the message indexes and the thread summaries (`InboxStore.kept()`) say, beside what
 * today's maps and scans say, as two plain values to compare whole: every record's kind, seqs, thread and the line
 * its place points at on disk; every thread's messages in order; what changed after a seq; every idempotency key's
 * messages; what waits to settle; sessions by host; blobs and attachments; and each thread's kept summary against
 * the one worked out again from its messages, with and without the read-time decoration.
 *
 * Test-only.
 */
import { closeSync, openSync, readSync } from "node:fs";
import { mayHoldInboxHtmlBlock } from "@plannotator/core/inbox-html-blocks";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { inboxQuestionState } from "@plannotator/core/inbox-questions";
import { isPersonAuthor, type InboxAnnotationRecord, type InboxLine, type InboxListRow, type InboxMessage, type InboxQuestionRecord } from "@plannotator/core/inbox-types";
import { isGrillMeSkill } from "@plannotator/core/grill-me";
import { splitInboxSkillsBlock } from "@plannotator/core/skill-reference-block";
import { GRILL_ME_TEXT, grillMeTipAnswered } from "../grill-me-tip";
import { inboxHabitAnswered } from "../habit";
import { toInboxQuestion } from "@plannotator/core/inbox-questions";
import { revealDay } from "../reveals";
import { routinesIntroSend } from "../routines-intro";
import type { InboxDecideFacts, InboxStore } from "../store";
import { picturedOf } from "../store-indexes";
import { InboxUsageDays, usageFirstAgentOf, usageFirstBefore, usageMessageOf, usageQuestionOf } from "../usage-days";

const ALL_DAYS = "9999-12-31";

/** What the store's indexes over every question say, worked out from every record (`kept().questionIndexes`). */
function scanQuestionIndexes(questions: readonly InboxQuestionRecord[], pictured: ReadonlyMap<string, { refs: string[] }>) {
  const ids = (keep: (q: InboxQuestionRecord) => boolean) => questions.filter(keep).map((q) => q.id).sort();
  const dontAsk: Record<string, string[]> = {};
  for (const q of [...questions].sort((a, b) => a.id.localeCompare(b.id))) {
    const reply = q.dont_ask?.reply_id;
    if (reply) (dontAsk[reply] ??= []).push(q.id);
  }
  return {
    setAside: ids((q) => !!q.set_aside && !q.superseded_by),
    unsentAnswers: ids((q) => (q.answer !== null || q.action_result != null) && !(q.revision > 0 && q.sent_revision === q.revision)),
    answerPictures: ids((q) => (q.answer?.images?.length ?? 0) > 0),
    habitAnswers: Object.fromEntries(
      questions
        .filter((q) => inboxHabitAnswered(q) && Number.isFinite(Date.parse(q.picked_at ?? "")))
        .map((q) => [q.id, Date.parse(q.picked_at!)] as const)
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
    blockAnswers: ids(grillMeTipAnswered),
    cardPictures: ids((q) => {
      const shown = q.kind === "action" ? undefined : pictured.get(q.message_id);
      if (!shown?.refs.length || (!q.answered_in_reply && q.answer === null)) return false;
      const texts = [false, true].map((closed) => JSON.stringify(toInboxQuestion(q, closed)));
      return shown.refs.some((ref) => texts.some((text) => text.includes(JSON.stringify(ref).slice(1, -1))));
    }),
    dontAsk: Object.fromEntries(Object.entries(dontAsk).sort(([a], [b]) => a.localeCompare(b))),
    odd: Object.fromEntries(questions.filter((q) => q.id.slice(0, q.id.indexOf("/")) !== q.message_id).map((q) => [q.id, q.message_id] as const).sort(([a], [b]) => a.localeCompare(b))),
  };
}

/** Every message a question names (asking, sent reply, replacing), sorted. */
function questionRefIds(store: InboxStore): string[] {
  const ids = new Set<string>();
  for (const q of store.allQuestionRecords()) for (const ref of [q.message_id, q.sent_reply_id, q.superseded_by?.message_id]) if (typeof ref === "string") ids.add(ref);
  return [...ids].sort();
}

/** The row's keys `decoratedRow` adds at read time. */
const DECORATION = ["unsent", "delivery", "project", "super", "section", "unread", "session_ended", "decide_key"] as const;

function undecorated(row: object | null): Record<string, unknown> | null {
  if (!row) return null;
  const out: Record<string, unknown> = { ...row };
  for (const key of DECORATION) delete out[key];
  return out;
}

function lineAt(place: { file: string; offset: number; length: number } | null): string | null {
  if (!place) return null;
  const fd = openSync(place.file, "r");
  try {
    const bytes = Buffer.alloc(place.length);
    readSync(fd, bytes, 0, place.length, place.offset);
    const line = JSON.parse(bytes.toString("utf8")) as InboxLine;
    return `${line.kind}:${line.id}@${line.seq}`;
  } catch {
    return "unreadable";
  } finally {
    closeSync(fd);
  }
}

const HOSTS = ["claude-code", "codex", "pi"];

export function keptAgainstToday(store: InboxStore): { kept: Record<string, unknown>; today: Record<string, unknown> } {
  const { directory, indexes, questionsWaiting, summary, row, freshRow, freshDecide, latestLines, annotations } = store.kept();
  const decideShape = (facts: InboxDecideFacts | null) =>
    facts && { asks: facts.asks.map(({ body: _b, excerpt: _e, ...head }) => head), reask: facts.reask };
  const lines = store.changesSince(0);
  const keyOf = new Map<number, string>();
  const cursor = (id: string) => store.messageCursor(id) ?? 0;
  const messages = [...store.streamMessages("all")].sort((a, b) => cursor(a.id) - cursor(b.id));
  const threadOf = (line: InboxLine): string | null => {
    switch (line.kind) {
      case "message":
        return line.record.thread_id;
      case "question":
        return store.message(line.record.message_id)?.thread_id ?? null;
      case "annotation":
      case "steps":
      case "thread_pull":
      case "swarm":
        return line.record.thread_id;
      default:
        return null;
    }
  };

  const keptRecords = lines.map((line) => {
    const entry = directory.find(line.kind as Parameters<typeof directory.find>[0], line.id);
    if (entry < 0) return { key: `${line.kind}:${line.id}`, missing: true };
    keyOf.set(entry, `${line.kind}:${line.id}`);
    return {
      key: `${line.kind}:${line.id}`,
      kind: directory.kindOf(entry),
      seq: directory.latestSeqOf(entry),
      ...(line.kind === "message" ? { firstSeq: directory.firstSeqOf(entry) } : {}),
      thread: directory.threadOf(entry),
      onDisk: lineAt(directory.placeOf(entry)),
    };
  });
  const todayRecords = lines.map((line) => ({
    key: `${line.kind}:${line.id}`,
    kind: line.kind,
    seq: line.seq,
    ...(line.kind === "message" ? { firstSeq: cursor(line.id) } : {}),
    thread: threadOf(line),
    onDisk: `${line.kind}:${line.id}@${line.seq}`,
  }));

  const threads = store.threadIds("all");
  const messageId = (entry: number) => keyOf.get(entry)?.replace(/^message:/, "") ?? `?${entry}`;
  const cursors = [0, ...[0.25, 0.5, 0.9].map((share) => lines[Math.floor(lines.length * share)]?.seq ?? 0)];

  const byKey = new Map<string, string[]>();
  for (const message of messages) if (message.idempotency_key) (byKey.get(message.idempotency_key) ?? byKey.set(message.idempotency_key, []).get(message.idempotency_key)!).push(message.id);
  const sortedIds = (ids: Iterable<string>) => [...ids].sort((a, b) => cursor(a) - cursor(b) || a.localeCompare(b));
  const ids = (list: readonly InboxMessage[]) => sortedIds(list.map((m) => m.id));
  const routines = new Set<string>([...indexes.scheduledChanges.keys()]);
  for (const message of messages) if (message.scheduled_change) routines.add(message.scheduled_change.scheduled_id);
  const attachmentIds = new Set<string>([...indexes.attachments.keys()]);
  for (const message of messages) for (const a of [...(message.attachments ?? []), ...(message.inline_images ?? [])]) attachmentIds.add(a.id);

  const keptRows = Object.fromEntries(
    threads.map((id) => {
      const facts = summary(id);
      const decorated = facts ? row(id, facts) : null;
      return [id, { row: decorated ? undecorated(facts!.row) : null, decorated, decide: decideShape(facts?.decide ?? null) }];
    }),
  );
  const todayRows = Object.fromEntries(
    threads.map((id) => {
      const listed: InboxListRow | null = freshRow(id);
      return [id, { row: undecorated(listed), decorated: listed, decide: decideShape(freshDecide(id)) }];
    }),
  );

  const scans = scansAgainstStore(store, messages, latestLines(), annotations(), cursors);

  // Every message read back from its line on disk (the thread cache emptied first) against the record `latest` holds.
  const { cache } = store.kept();
  const held = latestLines().filter((line) => line.kind === "message");
  cache.evictAll();
  const readBack = held.map((line) => [line.id, store.message(line.id)]);
  const heldRecords = held.map((line) => [line.id, line.record]);

  const kept = {
    scans: scans.kept,
    records: keptRecords,
    size: directory.size(),
    threads: Object.fromEntries(threads.map((id) => [id, directory.threadEntries(id).filter((e) => directory.kindOf(e) === "message").map(messageId)])),
    changed: cursors.map((c) => directory.changedSince(c).map((e) => keyOf.get(e) ?? `?${e}`)),
    keys: Object.fromEntries([...byKey.keys()].map((key) => [key, sortedIds(indexes.keys.get(key).map(messageId).filter((id) => store.message(id)?.idempotency_key === key))])),
    acks: indexes.acks.size,
    looks: indexes.looks.size > 0,
    handoffs: indexes.handoffs.size,
    heldAlerts: sortedIds(indexes.heldAlerts),
    tidy: sortedIds(indexes.tidy),
    routines: Object.fromEntries([...routines].map((id) => [id, sortedIds(indexes.scheduledChanges.get(id) ?? [])])),
    hosts: HOSTS.map((host) => ({ agents: [...indexes.agentSessions.sessionsOf(host)].sort(), woke: [...indexes.wokeSessions.sessionsOf(host)].sort(), waking: [...indexes.wakingSessions.sessionsOf(host)].sort() })),
    blobs: [...indexes.blobs.keys()].sort(),
    attachments: Object.fromEntries([...attachmentIds].map((id) => [id, sortedIds(indexes.attachments.get(id) ?? [])[0] ?? null])),
    files: Object.fromEntries([...indexes.files].sort(([a], [b]) => a.localeCompare(b))),
    marks: threads.map((id) => {
      const m = indexes.threadMarks.get(id);
      return [id, m?.artifacts ?? 0, m?.lookShows ?? 0, m?.lookCounts ?? 0, m?.reviews ?? 0, m?.images ?? 0, store.threadLastAt(id), store.threadFirstAgentAt(id), m?.permissionAsks ?? 0, m?.approvalAsks ?? 0];
    }),
    agentHosts: [...store.agentHostsLastAt()].sort(([a], [b]) => a.localeCompare(b)),
    usageDays: indexes.usageDays.snapshot(),
    usageFirstAgent: ((input) => threads.map((id) => input.firstAgentAt(id, ALL_DAYS)))(store.usageDayInput()),
    usageRefs: questionRefIds(store).map((id) => store.usageQuestionRef(id) ?? null),
    usageQuestions: [...store.allQuestionRecords()].map((q) => q.id).sort().map((id) => store.usageQuestion(id) ?? null),
    rootAgentHosts: [...indexes.rootAgentHosts.keys()].sort(),
    htmlMessages: [...indexes.htmlMessages].sort(),
    questionsWaiting: [...questionsWaiting].sort(),
    questionIndexes: store.kept().questionIndexes(),
    reopenHeld: sortedIds(indexes.reopenHeld),
    setAsideNotes: Object.fromEntries([...indexes.setAsideNotes].sort(([a], [b]) => a.localeCompare(b))),
    approvalsTold: sortedIds(indexes.approvalsTold),
    goodMarks: sortedIds(indexes.goodMarks),
    pictured: Object.fromEntries([...indexes.pictured].sort(([a], [b]) => a.localeCompare(b))),
    personReplied: Object.fromEntries([...indexes.personReplied.keys()].sort().map((id) => [id, indexes.personReplied.count(id)])),
    personTo: Object.fromEntries(
      [...indexes.personTo].flatMap(([session, threads]) => [...threads.keys()].map((t) => [`${session} ${t}`, threads.count(t)] as const)).sort(([a], [b]) => a.localeCompare(b)),
    ),
    threadFacts: {
      rootSeen: Object.fromEntries([...indexes.rootSeen].sort(([a], [b]) => a.localeCompare(b))),
      seenOf: threads.map((id) => store.rootSeenSeq(id)),
      agentLatestAt: Object.fromEntries([...indexes.agentLatestAt].sort(([a], [b]) => a.localeCompare(b))),
      agentProjectThreads: Object.fromEntries([...indexes.agentProjectThreads].map(([p, t]) => [p, [...t].sort()] as const).sort(([a], [b]) => a.localeCompare(b))),
      grillMe: store.grillMeMessages().map((m) => m.id),
      sendDays: Object.fromEntries([...indexes.sendDays.keys()].sort().map((day) => [day, indexes.sendDays.count(day)])),
    },
    rows: keptRows,
    readBack,
  };
  const today = {
    scans: scans.today,
    records: todayRecords,
    size: lines.length,
    threads: Object.fromEntries(threads.map((id) => [id, [...store.threadMessageIds(id)]])),
    changed: cursors.map((c) => latestLines().filter((line) => line.seq > c).map((line) => `${line.kind}:${line.id}`)),
    keys: Object.fromEntries([...byKey].map(([key, list]) => [key, sortedIds(list)])),
    acks: messages.filter((m) => m.ack && m.ack.settled_seq == null).length,
    looks: messages.some((m) => m.looked?.ship && !m.looked.note_id),
    handoffs: messages.filter((m) => !!m.handoff && !m.handoff.settled_at && !m.handoff.undone_at).length,
    heldAlerts: ids(messages.filter((m) => m.alert_held_until !== undefined)),
    tidy: ids(messages.filter((m) => m.tidy)),
    routines: Object.fromEntries([...routines].map((id) => [id, ids(messages.filter((m) => m.scheduled_change?.scheduled_id === id))])),
    hosts: HOSTS.map((host) => ({ agents: [...scanAgentSessions(messages, host, false)].sort(), woke: [...scanAgentSessions(messages, host, true)].sort(), waking: [...scanWakingSessions(store, messages, host)].sort() })),
    blobs: [...scanBlobs(messages)].sort(),
    attachments: Object.fromEntries([...attachmentIds].map((id) => [id, messages.find((m) => [...(m.attachments ?? []), ...(m.inline_images ?? [])].some((a) => a.id === id))?.id ?? null])),
    files: Object.fromEntries(
      messages
        .filter((m) => m.guide || m.attachments?.length || m.inline_images?.length)
        .map((m) => [m.id, { project: m.project_id, thread: m.thread_id, blobs: [...(m.attachments ?? []), ...(m.inline_images ?? [])].map((a) => a.sent_sha256).concat(m.guide ? [m.guide.sha256] : []), attachments: (m.attachments ?? []).map((a) => a.id) }] as const)
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
    marks: threads.map((id) => scanMarks(id, store.threadMessageIds(id).map((m) => store.message(m)!))),
    agentHosts: scanAgentHosts(threads.flatMap((id) => store.threadMessageIds(id).map((m) => store.message(m)!))),
    usageDays: ((days) => {
      days.countFrom(indexes.usageDays.countsFrom);
      for (const m of messages) days.message(undefined, m);
      return days.snapshot();
    })(new InboxUsageDays()),
    usageFirstAgent: ((byThread, sinceMs) =>
      threads.map((id) => {
        const first = usageFirstAgentOf(byThread.get(id) ?? [], ALL_DAYS);
        return first !== undefined && first < sinceMs ? usageFirstBefore(sinceMs) : first;
      }))(
      messages.reduce((out, m) => ((out.get(m.thread_id) ?? out.set(m.thread_id, []).get(m.thread_id)!).push(m), out), new Map<string, InboxMessage[]>()),
      indexes.usageDays.countsFrom ? Date.parse(`${indexes.usageDays.countsFrom}T00:00:00Z`) : Number.NEGATIVE_INFINITY,
    ),
    ...((byId) => ({
      usageRefs: questionRefIds(store).map((id) => (byId.has(id) ? usageMessageOf(byId.get(id)!) : null)),
      usageQuestions: [...store.allQuestionRecords()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((q) => usageQuestionOf(q, byId)),
    }))(new Map(messages.map((m) => [m.id, m]))),
    rootAgentHosts: [...new Set(messages.flatMap((m) => (m.id === m.thread_id && m.author.kind === "agent" && m.author.host ? [m.author.host] : [])))].sort(),
    htmlMessages: messages.filter((m) => m.author.kind === "agent" && mayHoldInboxHtmlBlock(m.body)).map((m) => m.id).sort(),
    questionsWaiting: [...store.allQuestionRecords()]
      .filter((q) => {
        const state = inboxQuestionState(q, false);
        return state === "open" || (state === "picked" && (q.kind !== "action" || (q.action_result?.by === "person" && q.action_result.staged === true)));
      })
      .map((q) => q.id)
      .sort(),
    questionIndexes: scanQuestionIndexes([...store.allQuestionRecords()], indexes.pictured),
    reopenHeld: ids(messages.filter((m) => m.reopen_held_at != null)),
    setAsideNotes: Object.fromEntries(
      messages
        .filter((m) => isPersonAuthor(m.author) && !m.taken_back_at && (m.set_aside?.length || m.reopened?.length))
        .map((m) => [m.id, { thread: m.thread_id, set_aside: m.set_aside ?? [], reopened: m.reopened ?? [] }] as const)
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
    approvalsTold: ids(messages.filter((m) => m.approvals?.[""]?.told)),
    goodMarks: ids(messages.filter((m) => m.author.kind === "agent" && (m.looked?.at || (m.ack && !m.ack.reaction)))),
    pictured: Object.fromEntries(messages.flatMap((m) => (picturedOf(m) ? [[m.id, picturedOf(m)] as const] : [])).sort(([a], [b]) => a.localeCompare(b))),
    personReplied: countsOf(messages.flatMap((m) => (isPersonAuthor(m.author) && m.reply_to ? [m.reply_to] : []))),
    personTo: countsOf(messages.flatMap((m) => (isPersonAuthor(m.author) && m.to?.session ? [`${m.to.session} ${m.thread_id}`] : []))),
    threadFacts: scanThreadFacts(messages, threads),
    rows: todayRows,
    readBack: heldRecords,
  };
  return { kept, today };
}

function scanMarks(threadId: string, thread: readonly InboxMessage[]): unknown[] {
  const files = (m: InboxMessage) => !!m.attachments?.length || !!m.inline_images?.length;
  const count = (test: (m: InboxMessage) => boolean) => thread.filter(test).length;
  const firstAgent = thread.find((m) => m.author.kind === "agent");
  return [
    threadId,
    count((m) => files(m) || !!m.guide || (m.author.kind === "agent" && mayHoldInboxHtmlBlock(m.body))),
    count((m) => !!picturedOf(m)?.shows),
    count((m) => !!picturedOf(m)?.stands),
    count((m) => m.author.kind === "agent" && !!m.guide?.review),
    count((m) => [...(m.attachments ?? []), ...(m.inline_images ?? [])].some((f) => f.kind === "image")),
    Date.parse(thread.at(-1)?.created_at ?? ""),
    firstAgent ? Date.parse(firstAgent.created_at) : null,
    count((m) => m.author.kind === "agent" && isInboxPermissionSession(m.author.session)),
    count((m) => m.author.kind === "agent" && !!m.attachments?.some((f) => f.needs_approval)),
  ];
}

function scanAgentHosts(messages: readonly InboxMessage[]): [string, string][] {
  const out = new Map<string, string>();
  for (const m of messages) if (m.author.kind === "agent" && m.author.host && (out.get(m.author.host) ?? "") <= m.created_at) out.set(m.author.host, m.created_at);
  return [...out].sort(([a], [b]) => a.localeCompare(b));
}

function countsOf(keys: readonly string[]): Record<string, number> {
  const out = new Map<string, number>();
  for (const key of keys) out.set(key, (out.get(key) ?? 0) + 1);
  return Object.fromEntries([...out].sort(([a], [b]) => a.localeCompare(b)));
}

/** What the per-thread indexes replaced: each root's look, the agent messages' latest time and projects, grill-me signs, sends per day. */
function scanThreadFacts(messages: readonly InboxMessage[], threads: readonly string[]) {
  const byId = new Map(messages.map((m) => [m.id, m]));
  const seen = (m: InboxMessage | undefined) => (typeof m?.person_seen_seq === "number" ? m.person_seen_seq : null);
  const agentLatestAt = new Map<string, number>();
  const agentProjectThreads = new Map<string, Set<string>>();
  const sendDays = new Map<string, number>();
  for (const m of messages) {
    if (m.author.kind === "agent") {
      const at = Date.parse(m.created_at);
      if (!Number.isNaN(at)) agentLatestAt.set(m.thread_id, Math.max(at, agentLatestAt.get(m.thread_id) ?? at));
      agentProjectThreads.set(m.project_id, (agentProjectThreads.get(m.project_id) ?? new Set()).add(m.thread_id));
    }
    const at = Date.parse(m.created_at);
    if (routinesIntroSend(m) && !Number.isNaN(at)) sendDays.set(revealDay(at), (sendDays.get(revealDay(at)) ?? 0) + 1);
  }
  const grillMe = (m: InboxMessage) =>
    (isPersonAuthor(m.author) && m.body.includes("**Skills referenced**") && (splitInboxSkillsBlock(m.body)?.skills ?? []).some((skill) => isGrillMeSkill(skill.name))) ||
    (m.id === m.thread_id && [m.subject, m.thread_name].some((text) => !!text && GRILL_ME_TEXT.test(text))) ||
    (m.author.kind === "agent" && GRILL_ME_TEXT.test(m.body));
  return {
    rootSeen: Object.fromEntries(messages.filter((m) => m.id === m.thread_id && seen(m) !== null).map((m) => [m.id, seen(m)] as const).sort(([a], [b]) => a.localeCompare(b))),
    seenOf: threads.map((id) => seen(byId.get(id))),
    agentLatestAt: Object.fromEntries([...agentLatestAt].sort(([a], [b]) => a.localeCompare(b))),
    agentProjectThreads: Object.fromEntries([...agentProjectThreads].map(([p, t]) => [p, [...t].sort()] as const).sort(([a], [b]) => a.localeCompare(b))),
    grillMe: messages.filter(grillMe).map((m) => m.id),
    sendDays: Object.fromEntries([...sendDays].sort(([a], [b]) => a.localeCompare(b))),
  };
}

function scanAgentSessions(messages: readonly InboxMessage[], host: string, woke: boolean): Set<string> {
  const out = new Set<string>();
  for (const m of messages) if (m.author.kind === "agent" && (!woke || m.wakes === true) && m.author.host === host && m.author.session) out.add(m.author.session);
  return out;
}

function scanWakingSessions(store: InboxStore, messages: readonly InboxMessage[], host: string): Set<string> {
  const out = new Set<string>();
  for (const m of messages) {
    if (m.author.kind === "agent" && !store.isGhostSay(m)) {
      if (m.wakes === true && m.author.host === host && m.author.session) out.add(m.author.session);
      continue;
    }
    if (m.to?.host === host) out.add(m.to.session);
    for (const tag of m.tags ?? []) if (tag.host === host && tag.wakes) out.add(tag.session);
  }
  return out;
}

function scanBlobs(messages: readonly InboxMessage[]): Set<string> {
  const used = new Set<string>();
  for (const m of messages) {
    for (const a of m.attachments ?? []) used.add(a.sent_sha256);
    for (const image of m.inline_images ?? []) used.add(image.sent_sha256);
    if (m.guide) used.add(m.guide.sha256);
  }
  return used;
}

function scanSessionMachine(messages: readonly InboxMessage[], session: string, rootsHere: boolean): string | null {
  let found: string | null = null;
  for (const m of messages) {
    if (m.author.kind === "agent") {
      if (m.author.session === session) {
        if (!m.author.machine) return "here";
        found ??= m.author.machine;
      }
      continue;
    }
    if (rootsHere && m.id === m.thread_id && ((m.to?.session === session && !m.to.machine) || m.tags?.some((t) => t.session === session && !t.machine))) return "here";
    for (const tag of m.tags ?? []) if (tag.session === session && tag.machine) found ??= tag.machine;
    if (m.to?.session === session && m.to.machine) found ??= m.to.machine;
  }
  return found;
}

/**
 * What the store answers from its indexes (`kept`) beside the walk of every record each answer replaced (`today`):
 * sessions' machines and owed threads, each project's threads, the idempotency keys' look-ups, live reviews, a
 * reply's answers and comments, action items waiting, and what changed after a seq.
 */
function scansAgainstStore(
  store: InboxStore,
  messages: readonly InboxMessage[],
  latest: readonly InboxLine[],
  annotations: readonly InboxAnnotationRecord[],
  cursors: readonly number[],
): { kept: Record<string, unknown>; today: Record<string, unknown> } {
  // The sessions any index still names too, so a place a line should have taken out is checked.
  const { indexes } = store.kept();
  const sessions = new Set<string>([...indexes.sessionsHere.keys(), ...indexes.sessionsRootHere.keys(), ...indexes.sessionMachines.keys()]);
  for (const m of messages) {
    if (m.author.kind === "agent" && m.author.session) sessions.add(m.author.session);
    if (m.to?.session) sessions.add(m.to.session);
    for (const tag of m.tags ?? []) sessions.add(tag.session);
  }
  const projects = [...new Set(messages.map((m) => m.project_id))].sort();
  const keys = [...new Set(messages.flatMap((m) => (m.idempotency_key ? [m.idempotency_key] : [])))].sort();
  const liveKeys = [...new Set(messages.flatMap((m) => (m.review_live?.key ? [m.review_live.key] : [])))].sort();
  const threads = store.threadIds("all");
  const questions = [...store.allQuestionRecords()];
  const idOf = (m: InboxMessage | null | undefined) => m?.id ?? null;
  const threadsOfToday = (projectId: string) =>
    messages
      .filter((m) => m.thread_id === m.id && !store.ghostParentOf(m.id) && store.sameProject(m.project_id, projectId))
      .flatMap((m) => store.threadSummary(m.id) ?? [])
      .sort((a, b) => b.last_at.localeCompare(a.last_at) || b.thread_id.localeCompare(a.thread_id));
  const annotationLists = (threadId: string) => {
    const pending: InboxAnnotationRecord[] = [];
    const earlier: InboxAnnotationRecord[] = [];
    const onMessages: InboxAnnotationRecord[] = [];
    for (const r of annotations) {
      if (r.thread_id !== threadId || r.removed_at !== null) continue;
      if (r.sent_reply_id === null) pending.push(r);
      else if (!r.guide && store.message(r.sent_reply_id)?.author.kind === "person") (r.message ? onMessages : earlier).push(r);
    }
    const byTime = (a: InboxAnnotationRecord, b: InboxAnnotationRecord) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
    return { pending: pending.sort(byTime), earlier: earlier.sort(byTime), onMessages: onMessages.sort(byTime) };
  };
  const sentAnnotations = (threadId: string) =>
    Object.fromEntries(
      (store.windowThread(threadId)?.messages ?? []).filter((m) => isPersonAuthor(m.author)).map((m) => [m.id, annotations.filter((r) => r.thread_id === threadId && r.removed_at === null && r.sent_reply_id === m.id).length]),
    );
  const keptSent = (threadId: string) =>
    Object.fromEntries((store.windowThread(threadId)?.messages ?? []).filter((m) => isPersonAuthor(m.author)).map((m) => [m.id, (m as { sent_annotations?: number }).sent_annotations ?? null]));
  const waitingAction = (q: (typeof questions)[number]) => q.kind === "action" && q.action_result?.by === "person" && !q.action_result.staged && inboxQuestionState(q, false) === "picked";

  return {
    kept: {
      changes: cursors.map((c) => store.changesSince(c).map((line) => `${line.kind}:${line.id}@${line.seq}`)),
      machines: [...sessions].map((s) => [s, store.sessionMachine(s), store.sessionMachine(s, { rootsHere: true })]),
      tagged: [...sessions].map((s) => [s, store.taggedThreadsOf(s), store.addressedThreadsOf(s)]),
      threadsOf: projects.map((p) => store.threadsOf(p, "all")),
      agentByKey: projects.map((p) => keys.map((k) => idOf(store.agentMessageByKey(p, k)))),
      personByKey: keys.map((k) => idOf(store.personThreadByKey(k))),
      assistantByKey: keys.map((k) => idOf(store.assistantNoteByKey(k))),
      replyByKey: messages.filter((m) => m.idempotency_key && m.reply_to).map((m) => idOf(store.replyByKey(m.reply_to!, m.idempotency_key!))),
      reviewLive: projects.map((p) => liveKeys.map((k) => idOf(store.reviewLiveThread(p, k)))),
      carriesAnswers: messages.map((m) => store.carriesAnswers(m.id)),
      actionsPending: store.actionsPending(),
      annotations: threads.map((t) => [store.threadAnnotationLists(t), [...store.repliesWithComments(t)].sort(), keptSent(t)]),
      inOrder: [store.heldAlerts(), store.tidyNotes(), ...[...indexes.scheduledChanges.keys()].map((id) => store.scheduledChangeLines(id))].map((list) => list.map((m) => m.id)),
    },
    today: {
      changes: cursors.map((c) => latest.filter((line) => line.seq > c).map((line) => `${line.kind}:${line.id}@${line.seq}`)),
      machines: [...sessions].map((s) => [s, scanSessionMachine(messages, s, false), scanSessionMachine(messages, s, true)]),
      tagged: [...sessions].map((s) => [
        s,
        [...new Set(messages.filter((m) => isPersonAuthor(m.author) && !store.isOwner(m, s) && m.tags?.some((t) => t.session === s && !t.delivery && !t.read_at && !t.handed_away)).map((m) => m.thread_id))],
        [...new Set(messages.filter((m) => isPersonAuthor(m.author) && m.to?.session === s && store.owedTo(m, s)).map((m) => m.thread_id))],
      ]),
      threadsOf: projects.map(threadsOfToday),
      agentByKey: projects.map((p) => keys.map((k) => idOf(messages.find((m) => m.project_id === p && m.idempotency_key === k && m.author.kind === "agent")))),
      personByKey: keys.map((k) => idOf(messages.find((m) => m.started_by_person && m.idempotency_key === k))),
      assistantByKey: keys.map((k) => idOf(messages.find((m) => m.idempotency_key === k && m.coordinator_note?.kind === "assistant"))),
      replyByKey: messages.filter((m) => m.idempotency_key && m.reply_to).map((m) => idOf(messages.find((r) => r.reply_to === m.reply_to && isPersonAuthor(r.author) && r.idempotency_key === m.idempotency_key))),
      reviewLive: projects.map((p) =>
        liveKeys.map((k) => idOf(messages.filter((m) => m.project_id === p && m.thread_id === m.id && m.review_live?.key === k && !m.resolved_at).reduce<InboxMessage | null>((found, m) => (!found || m.created_at > found.created_at ? m : found), null))),
      ),
      carriesAnswers: messages.map((m) => questions.some((q) => q.sent_reply_id === m.id)),
      actionsPending: questions.filter(waitingAction).length,
      annotations: threads.map((t) => [annotationLists(t), [...new Set(annotations.filter((r) => r.thread_id === t && r.removed_at === null && r.sent_reply_id !== null).map((r) => r.sent_reply_id!))].sort(), sentAnnotations(t)]),
      inOrder: [messages.filter((m) => m.alert_held_until !== undefined), messages.filter((m) => m.tidy), ...[...indexes.scheduledChanges.keys()].map((id) => messages.filter((m) => m.scheduled_change?.scheduled_id === id))].map((list) => list.map((m) => m.id)),
    },
  };
}
