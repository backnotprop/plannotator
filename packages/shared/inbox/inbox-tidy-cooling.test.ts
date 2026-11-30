/**
 * Tidy's cool-down (tidy.ts `cooling`): a session asked a moment ago is not asked again. A Nudge from Fallen behind
 * travels as a Tidy note but is no Tidy: it must never hold Tidy back. A stand-in store; no Inbox runs.
 */
import { expect, test } from "bun:test";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { cooling } from "./tidy";

const NOW = Date.parse("2026-11-30T12:00:00Z");

function storeWith(notes: InboxMessage[]) {
  return {
    tidyNotes: () => notes,
    messageCursor: (id: string) => notes.findIndex((n) => n.id === id) + 1,
    threadIds: () => [],
    threadMessageIds: () => [],
    message: () => null,
    recipientOf: () => null,
  } as unknown as Parameters<typeof cooling>[0];
}

const note = (run: string, delivered: boolean): InboxMessage =>
  ({ id: `msg_${run}`, thread_id: "msg_t", author: { kind: "person" }, body: "", created_at: new Date(NOW - 60_000).toISOString(), to: { host: "pi", session: "s1" }, tidy: { id: run, wake: true }, ...(delivered ? { delivery: { host: "pi", session: "s1", at: new Date(NOW).toISOString() } } : {}) }) as unknown as InboxMessage;

test("a Tidy wake a minute ago cools the session, delivered or not", () => {
  expect(cooling(storeWith([note("tdy_a", false)]), "s1", NOW)).toBe(true);
  expect(cooling(storeWith([note("tdy_a", true)]), "s1", NOW)).toBe(true);
});

test("a Nudge's wake, delivered or not, never holds Tidy back", () => {
  expect(cooling(storeWith([note("ndg_a", false)]), "s1", NOW)).toBe(false);
  expect(cooling(storeWith([note("ndg_a", true)]), "s1", NOW)).toBe(false);
});
