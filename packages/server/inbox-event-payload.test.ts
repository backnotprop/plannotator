/**
 * A catch-up sends a message's record as the JSON text it was written as (no parse, no write again): the text every
 * catch-up sends equals, byte for byte, the payload read the parsed way. Lines written by older versions or laid out
 * otherwise (a legacy diagram id, a subject shown differently, a held or moved alert, spaces, another key order, an
 * extra key, no seq) and a torn last line are read exactly as before.
 */
import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxLine, InboxMessage } from "@plannotator/core/inbox-types";
import { InboxStore, isStoredMessageLine } from "@plannotator/shared/inbox/store";
import { writeInboxWorld } from "../shared/inbox/store-log/world";
import { InboxByteChunks, inboxEventPayload, inboxEventPayloadParts } from "./inbox-event-payload";

/** The payload's bytes as a window or a phone decodes them. */
function sent(store: InboxStore, line: Parameters<typeof inboxEventPayloadParts>[1]): string {
  const chunks = new InboxByteChunks();
  for (const piece of inboxEventPayloadParts(store, line)) chunks.add(piece);
  return new TextDecoder().decode(chunks.take());
}

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function messageFiles(dataDir: string): string[] {
  const projects = join(dataDir, "inbox", "projects");
  return readdirSync(projects)
    .map((name) => join(projects, name, "messages.jsonl"))
    .filter((file) => {
      try {
        return readFileSync(file, "utf8").length > 0;
      } catch {
        return false;
      }
    });
}

/** Each message's latest line in `file`. */
function latestMessages(file: string): InboxLine[] {
  const byId = new Map<string, InboxLine>();
  for (const text of readFileSync(file, "utf8").split("\n")) {
    if (!text.trim()) continue;
    const line = JSON.parse(text) as InboxLine;
    if (line.kind === "message") byId.set(line.id, line);
  }
  return [...byId.values()];
}

for (const seed of [3, 17]) {
  test(`every catch-up payload as stored equals the parsed one, older lines and a torn last line included (seed ${seed})`, () => {
    const dataDir = mkdtempSync(join(tmpdir(), "plannotator-event-payload-"));
    roots.push(dataDir);
    const world = writeInboxWorld({ dataDir, seed, steps: 400 });
    let seq = world.store.cursor();

    const file = messageFiles(dataDir)[0]!;
    const candidates = latestMessages(file).filter((line) => !(line.record as InboxMessage).page_actions);
    const subjects = candidates.filter((line) => (line.record as InboxMessage).subject);
    const replies = candidates.filter((line) => !(line.record as InboxMessage).subject);
    expect(subjects.length).toBeGreaterThan(2);
    expect(replies.length).toBeGreaterThan(7);
    const at = world.now().toISOString();
    const next = (line: InboxLine, record: InboxMessage) => ({ v: 1, seq: ++seq, at, kind: "message", id: line.id, record });
    const plain = (line: InboxLine) => JSON.stringify(next(line, line.record as InboxMessage));
    const variants: { id: string; text: string }[] = [];
    const add = (line: InboxLine, text: string) => variants.push({ id: line.id, text });
    const withRecord = (line: InboxLine, change: (record: InboxMessage) => InboxMessage) => JSON.stringify(next(line, change(structuredClone(line.record as InboxMessage))));
    const legacyAttachment = { id: "att_legacy", path: "/work/a.md", named_path: null, name: "a.md", kind: "markdown", sent_sha256: "0".repeat(64), size: 1, sent_at: "", sent_mtime: at };
    // A subject shown differently from how it is stored (a second line, trailing space).
    add(subjects[0]!, withRecord(subjects[0]!, (r) => ({ ...r, subject: `${r.subject}\nsecond line ` })));
    // An older store's diagram id, normalized as read: a padded one, and one too long to keep.
    add(subjects[1]!, withRecord(subjects[1]!, (r) => ({ ...r, attachments: [...(r.attachments ?? []), { ...legacyAttachment, diagram_id: "  root-7  " }] as InboxMessage["attachments"] })));
    add(replies[0]!, withRecord(replies[0]!, (r) => ({ ...r, attachments: [{ ...legacyAttachment, diagram_id: "x".repeat(300) }] as InboxMessage["attachments"] })));
    // A held alert, and an alert that moved to a later line.
    add(replies[1]!, withRecord(replies[1]!, (r) => ({ ...r, alert_held_until: "2099-01-01T00:00:00.000Z" })));
    add(replies[2]!, withRecord(replies[2]!, (r) => ({ ...r, alerted: { seq } }) as InboxMessage));
    // Spaces between the keys, another key order, and an extra key after the record.
    add(replies[3]!, plain(replies[3]!).replace(/","/g, '", "').replace(/,"record":/, ', "record": '));
    const reordered = next(replies[4]!, replies[4]!.record as InboxMessage);
    add(replies[4]!, JSON.stringify({ record: reordered.record, v: reordered.v, seq: reordered.seq, at, kind: "message", id: replies[4]!.id }));
    add(replies[5]!, JSON.stringify({ ...next(replies[5]!, replies[5]!.record as InboxMessage), legacy: true }));
    // The store's own fields.
    add(replies[7]!, withRecord(replies[7]!, (r) => ({ ...r, repeats: {}, supersede_skipped: [] }) as InboxMessage));
    // An older version's line, laid out as today's.
    add(replies[6]!, JSON.stringify({ ...next(replies[6]!, replies[6]!.record as InboxMessage), v: 0 }));
    // A line with no seq (refused as before).
    const { seq: _dropped, ...noSeq } = next(subjects[2]!, { ...(subjects[2]!.record as InboxMessage), subject: "Never read" });
    add(subjects[2]!, JSON.stringify(noSeq));
    appendFileSync(file, `${variants.map((variant) => variant.text).join("\n")}\n{"v":1,"seq":`);

    const store = InboxStore.open(dataDir, { now: world.now });
    {
      const parsed = store.changesSince(0);
      const stored = [...store.eachChangeSince(0, true)];
      expect(stored.map((line) => line.seq)).toEqual(parsed.map((line) => line.seq));
      let asStored = 0;
      for (let i = 0; i < parsed.length; i++) {
        if (isStoredMessageLine(stored[i]!)) asStored++;
        expect(sent(store, stored[i]!)).toBe(JSON.stringify(inboxEventPayload(store, parsed[i]!)));
      }
      expect(asStored).toBeGreaterThan(parsed.filter((line) => line.kind === "message").length / 2);
      // Every variant is parsed; today's lines (the world's) go as stored.
      const storedIds = new Set(stored.filter(isStoredMessageLine).map((line) => line.id));
      expect(variants.filter((variant) => variant.id !== subjects[2]!.id && storedIds.has(variant.id)).map((variant) => variant.id)).toEqual([]);
      // A read of the thread leaves the store's own fields out, so no line carries them.
      expect(stored.map((line) => sent(store, line)).filter((text) => /"(repeats|supersede_skipped)":/.test(text))).toEqual([]);
      // A tail catch-up from part way reads the same.
      const from = parsed[Math.floor(parsed.length / 2)]!.seq;
      expect([...store.eachChangeSince(from, true)].map((line) => sent(store, line))).toEqual(store.changesSince(from).map((line) => JSON.stringify(inboxEventPayload(store, line))));
    }
  });
}

test("a catch-up's question payloads read no thread and equal the ones a store holding every message sends (archived, held alerts)", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-event-payload-"));
  roots.push(dataDir);
  writeInboxWorld({ dataDir, seed: 11, steps: 400 });
  const held = InboxStore.open(dataDir);
  const questions = [...held.eachChangeSince(0)].filter((line) => line.kind === "question");
  expect(questions.length).toBeGreaterThan(20);
  const limited = InboxStore.open(dataDir, { threadCache: { maxThreads: 1, maxBytes: 0, idleMs: 0 } });
  limited.kept().cache.evictAll();
  const reads = limited.kept().cache.stats().reads;
  const payloads = questions.map((line) => sent(limited, line));
  expect(limited.kept().cache.stats().reads).toBe(reads);
  // As the payload was built from the message itself: its held alert, its thread, its archive (`questionsOf`).
  const expected = questions.map((line) => {
    const record = line.record as { message_id: string; key: string };
    const message = held.message(record.message_id)!;
    if (message.alert_held_until) return JSON.stringify({ seq: line.seq, kind: "swarm", id: line.id, thread_id: message.thread_id });
    return JSON.stringify({ seq: line.seq, kind: "question", id: line.id, thread_id: message.thread_id, question: held.questionsOf(message.id).find((q) => q.key === record.key) });
  });
  expect(payloads).toEqual(expected);
  expect(payloads.some((text) => text.includes('"kind":"swarm"'))).toBe(true);
  expect(payloads.some((text) => text.includes('"state":"closed"'))).toBe(true);
});
