/**
 * For the server's reads of every thread: a generated Inbox (store-log/world.ts) with what those reads look for added
 * later (pictures, files, html blocks, review cards, a personal agent's thread, an old thread written in again), and
 * the same data opened again with one thread held at a time and none to start (`evicted`), as the thread cache's
 * limits leave it. `reads` counts the threads a call read back from disk.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAttachment, InboxAuthor, InboxGuideRef } from "../../packages/core/inbox-types";
import { InboxStore } from "../../packages/shared/inbox/store";
import { writeInboxWorld } from "../../packages/shared/inbox/store-log/world";

const READ_BACK = { maxThreads: 1, maxBytes: 0, idleMs: 0 };

export interface EveryThreadWorld {
  dataDir: string;
  /** Every thread held. */
  store: InboxStore;
  /** The clock both stores read, after the last line. */
  now: () => Date;
  /** The same data, one thread held at a time, none to start. */
  evicted(): InboxStore;
  remove(): void;
}

export function everyThreadWorld(seed = 7): EveryThreadWorld {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-every-thread-"));
  writeInboxWorld({ dataDir, seed, steps: 260 });
  let clock = Date.parse("2026-10-08T09:00:00.000Z");
  const now = () => new Date(clock);
  const store = InboxStore.open(dataDir, { now });
  const project = store.listProjects()[0]!;
  const agent = (host: string, n: number): Extract<InboxAuthor, { kind: "agent" }> => ({ kind: "agent", host, session: `ses_every_${host.replace(/[^a-z]/g, "")}_${n}`, name: null });
  let serial = 0;
  const file = (kind: "image" | "markdown"): InboxAttachment & { ref: string } => {
    const id = `att_EVERY${String(++serial).padStart(21, "0")}`;
    const name = kind === "image" ? `${id}.png` : `${id}.md`;
    return { id, path: `/work/every/${name}`, ref: `every/${name}`, named_path: null, name, kind, sent_sha256: serial.toString(16).padStart(64, "0"), size: 2_000_000, sent_at: "", sent_mtime: "2026-10-01T00:00:00.000Z", ...(kind === "image" ? { media_type: "image/png", width: 2400, height: 1600 } : {}) };
  };
  const guide = (n: number): InboxGuideRef => ({ sha256: n.toString(16).padStart(64, "a"), input_sha256: n.toString(16).padStart(64, "b"), bytes: 10, title: `Review ${n}`, sections: 1, files: 2, additions: 3, deletions: 1, review: true, chapters: ["One"] });
  const later = (hours: number) => (clock += hours * 3_600_000);
  const send = (input: Partial<Parameters<InboxStore["sendMessage"]>[0]> & { author: Extract<InboxAuthor, { kind: "agent" }> }) =>
    store.sendMessage({ project_id: project.id, body: "More.", subject: input.reply_to ? null : `Every ${++serial}`, reply_to: null, ...input }).message;

  const old = store.threadIds().slice(0, 3);
  for (let i = 0; i < 4; i++) {
    later(20);
    const root = send({ author: agent("claude-code", i), inline_images: [file("image")], look: { word: "finished", name: null } });
    later(1);
    send({ author: agent("codex", i), reply_to: root.id, attachments: [file("markdown"), file("image")] });
  }
  later(5);
  send({ author: agent("pi", 1), body: "A page.\n\n```html\n<p>Hi</p>\n```" });
  for (let i = 0; i < 3; i++) {
    later(7);
    const root = send({ author: agent("claude-code", 10 + i), guide: guide(i) });
    later(1);
    send({ author: agent("claude-code", 10 + i), reply_to: root.id, guide: guide(10 + i) });
  }
  later(3);
  send({ author: agent("openclaw", 1), body: "A personal agent's thread." });
  for (const id of old) {
    later(2);
    send({ author: agent("codex", 20), reply_to: id, body: "Back on this." });
  }
  later(1);
  store.startPersonThread({ project_id: project.id, body: "Mine.", to: { host: "codex", session: "ses_every_codex_30" }, idempotency_key: "every-person" });
  later(24);

  return {
    dataDir,
    store,
    now,
    evicted() {
      const reopened = InboxStore.open(dataDir, { now, threadCache: READ_BACK });
      reopened.kept().cache.evictAll();
      return reopened;
    },
    remove: () => rmSync(dataDir, { recursive: true, force: true }),
  };
}

/** What `read` gives and how many threads it read back from disk. */
export function withReads<T>(store: InboxStore, read: () => T): { value: T; reads: number } {
  const before = store.kept().cache.stats().reads;
  const value = read();
  return { value, reads: store.kept().cache.stats().reads - before };
}

/**
 * The store as the every-thread reads saw it before the thread marks: every "may hold" answers yes, and each time,
 * host and author is read from the thread's messages. What a read gives through it is what it gave then.
 */
export function unindexed(store: InboxStore): InboxStore {
  const messagesOf = (threadId: string) => store.threadMessageIds(threadId).flatMap((id) => store.message(id) ?? []);
  const readings: Partial<Record<keyof InboxStore, unknown>> = {
    threadMayHoldArtifacts: () => true,
    threadMayHoldLooks: () => true,
    threadMayHoldReview: () => true,
    threadHasImages: () => true,
    threadLastAt: (threadId: string) => {
      const ids = store.threadMessageIds(threadId);
      return Date.parse(store.message(ids[ids.length - 1] ?? threadId)?.created_at ?? "");
    },
    threadFirstAgentAt: (threadId: string) => {
      const first = messagesOf(threadId).find((m) => m.author.kind === "agent");
      return first ? Date.parse(first.created_at) : null;
    },
    rootAgentHosts: () => store.threadIds().flatMap((id) => {
      const author = store.message(id)?.author;
      return author?.kind === "agent" && author.host ? [author.host] : [];
    }),
    agentHostsLastAt: () => {
      const out = new Map<string, string>();
      for (const id of store.threadIds()) {
        for (const m of messagesOf(id)) {
          if (m.author.kind !== "agent" || !m.author.host || typeof m.created_at !== "string") continue;
          if (!out.has(m.author.host) || m.created_at > out.get(m.author.host)!) out.set(m.author.host, m.created_at);
        }
      }
      return out;
    },
  };
  return new Proxy(store, {
    get(target, key) {
      if (Object.hasOwn(readings, key)) return readings[key as keyof InboxStore];
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
