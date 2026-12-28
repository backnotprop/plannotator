/**
 * A New message that mentions a thread and comes back unsent (Send later's Cancel, a held Send that could not go) is a
 * draft with its mention again. What regresses: the box then holds the agent's own reference and list
 * ("[thread 1: msg_…]"), which the person never wrote, and the next Send adds a second list below the first.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxLater } from "@plannotator/core/inbox-later";
import { inboxThreadMentionWords } from "@plannotator/core/inbox-thread-mention";
import { listInboxDrafts } from "@plannotator/shared/inbox/drafts";
import type { OutboxEntry } from "./inbox-outbox";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { laterPutBack } from "./inbox-later-putback";
import { keepUnsentInDrafts } from "./inbox-outbox-keep-unsent";

const dir = mkdtempSync(join(tmpdir(), "plannotator-draft-mentions-back-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const THREAD = "msg_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const WORDS = "Read Retry worker first";
const MENTION = { thread_id: THREAD, title: "Retry worker", label: "Retry worker", at: 5 };
const SENT = inboxThreadMentionWords(WORDS, [MENTION]);

test("Send later's Cancel gives back the words and the mention", () => {
  const record = { kind: "new", request: { body: SENT, uploads: [] } } as unknown as InboxLater;
  const draft = laterPutBack({ dir } as unknown as InboxStore, record);
  expect(draft).toMatchObject({ body: WORDS, mentions: [MENTION] });
});

test("a held Send that could not go keeps the words and the mention in Drafts", () => {
  const entry = { route: "messages", body: { body: SENT } } as unknown as OutboxEntry;
  keepUnsentInDrafts(dir, entry, "2026-12-28T04:00:00.000Z");
  expect(listInboxDrafts(dir).find((draft) => draft.updated_at === "2026-12-28T04:00:00.000Z")).toMatchObject({ body: WORDS, mentions: [MENTION] });
});

test("Send later's Cancel of a reply gives back the words and the mention, before the words typed since", () => {
  const saved: Record<string, unknown>[] = [];
  const kept = { updated_at: "2026-12-28T04:00:00.000Z", body: "And Retry worker", mentions: [{ ...MENTION, at: 4 }] };
  const store = { replyDraft: () => kept, saveReplyDraft: (_: string, input: Record<string, unknown>) => void saved.push(input) } as unknown as InboxStore;
  laterPutBack(store, { kind: "reply", thread_id: "msg_1", request: { body: SENT, uploads: [] } } as unknown as InboxLater);
  expect(saved).toMatchObject([{ body: `${WORDS}\n\nAnd Retry worker`, mentions: [MENTION, { ...MENTION, at: WORDS.length + 6 }] }]);
});
