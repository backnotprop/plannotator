/**
 * What the record directory, the message indexes and the thread summaries (`InboxStore.kept()`) say, beside what
 * today's maps and scans say, as two plain values to compare whole: every record's kind, seqs, thread and the line
 * its place points at on disk; every thread's messages in order; what changed after a seq; every idempotency key's
 * messages; what waits to settle; sessions by host; blobs and attachments; and each thread's summary against its
 * list row without the read-time decoration.
 *
 * Test-only.
 */
import { closeSync, openSync, readSync } from "node:fs";
import type { InboxLine, InboxListRow, InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxStore } from "../store";

/** The row's keys `decoratedRow` adds at read time. */
const DECORATION = ["unsent", "delivery", "project", "super", "section", "unread", "session_ended"] as const;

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
  const { directory, indexes, summary, row } = store.kept();
  const lines = store.changesSince(0);
  const keyOf = new Map<number, string>();
  const messages = [...store.everyMessage()];
  const cursor = (id: string) => store.messageCursor(id) ?? 0;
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

  const threads = store.threadIds();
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
      return [id, { row: decorated ? undecorated(facts!.row) : null, decorated }];
    }),
  );
  const todayRows = Object.fromEntries(
    threads.map((id) => {
      const listed: InboxListRow | null = store.listRow(id);
      return [id, { row: undecorated(listed), decorated: listed }];
    }),
  );

  const kept = {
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
    rows: keptRows,
  };
  const today = {
    records: todayRecords,
    size: lines.length,
    threads: Object.fromEntries(threads.map((id) => [id, [...store.threadMessageIds(id)]])),
    changed: cursors.map((c) => store.changesSince(c).map((line) => `${line.kind}:${line.id}`)),
    keys: Object.fromEntries([...byKey].map(([key, list]) => [key, sortedIds(list)])),
    acks: store.acksPending(),
    looks: store.looksPending(),
    handoffs: store.handoffsPending(),
    heldAlerts: ids(store.heldAlerts()),
    tidy: ids(store.tidyNotes()),
    routines: Object.fromEntries([...routines].map((id) => [id, ids(store.scheduledChangeLines(id))])),
    hosts: HOSTS.map((host) => ({ agents: [...store.agentSessionsOfHost(host)].sort(), woke: [...store.sessionsThatWoke(host)].sort(), waking: [...store.wakingSessionsOfHost(host)].sort() })),
    blobs: [...store.usedBlobs()].sort(),
    attachments: Object.fromEntries([...attachmentIds].map((id) => [id, store.attachment(id)?.message.id ?? null])),
    rows: todayRows,
  };
  return { kept, today };
}
