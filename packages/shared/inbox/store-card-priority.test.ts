import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_RECORD_VERSION, type InboxAuthor, type InboxCard } from "@plannotator/core/inbox-types";
import { InboxError } from "./schema";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };
const PERSON: InboxAuthor = { kind: "person" };

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-priority-"));
  roots.push(dir);
  let now = Date.parse("2026-12-01T12:00:00.000Z");
  const store = InboxStore.open(dir, { now: () => new Date(now) });
  const project = store.ensureProject({ name: "app", root: "/work/app" });
  return { dir, store, project, advance: (ms: number) => (now += ms) };
}

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof InboxError) return error.code;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("card priority: the store", () => {
  test("the person sets and clears it without touching the card's age or unread; an agent and a bad value are refused; it reads back after a restart", () => {
    const { dir, store, project, advance } = world();
    const { card } = store.createCard({ project_id: project.id, by: AGENT, title: "Hover cards" });
    const heardSeq = store.cardWire(card).heard_seq;
    advance(60_000);
    expect(store.setCardPriority(card.id, "high", PERSON).priority).toBe("high");
    const wire = store.cardWire(store.card(card.id)!);
    expect([wire.heard_at, wire.heard_by, wire.heard_seq]).toEqual([card.heard_at, AGENT, heardSeq]);
    expect(store.cardHistory(card.id)[0]).toEqual({ at: wire.priority_at!, by: PERSON, kind: "priority", priority: "high" });
    expect(wire.priority_at).not.toBe(card.heard_at);
    expect(refusal(() => store.setCardPriority(card.id, "low", AGENT))).toBe("card_person_only");
    expect(refusal(() => store.setCardPriority(card.id, "critical", PERSON))).toBe("validation_error");
    expect(store.card(card.id)!.priority).toBe("high");
    expect(InboxStore.open(dir).card(card.id)!.priority).toBe("high");
    expect(store.setCardPriority(card.id, null, PERSON).priority).toBeNull();
    expect(InboxStore.open(dir).card(card.id)!.priority).toBeNull();
  });

  test("every other write keeps it: an agent's move, say, link, drop and ship, the person's edit and restore", () => {
    const { store, project, advance } = world();
    const { card } = store.createCard({ project_id: project.id, by: AGENT, title: "Diff wrap" });
    store.setCardPriority(card.id, "urgent", PERSON);
    const writes: (() => unknown)[] = [
      () => store.updateCard(card.id, { by: AGENT, column: "in_progress" }),
      () => store.updateCard(card.id, { by: AGENT, say: "halfway" }),
      () => store.updateCard(card.id, { by: AGENT, prs: ["https://github.com/acme/app/pull/12"] }),
      () => store.updateCard(card.id, { by: PERSON, title: "Diff wrap v2", notes: "keep it" }),
      () => store.updateCard(card.id, { by: AGENT, column: "dropped", reason: "not needed" }),
      () => store.updateCard(card.id, { by: PERSON, restore: true }),
      () => store.updateCard(card.id, { by: AGENT, column: "done" }),
    ];
    for (const write of writes) {
      advance(1000);
      write();
      expect(store.card(card.id)!.priority).toBe("urgent");
    }
  });

  test("history says each change once, and an older Inbox's later line without the field keeps it", () => {
    const { dir, store, project, advance } = world();
    const { card } = store.createCard({ project_id: project.id, by: AGENT, title: "Old card" });
    advance(1000);
    store.setCardPriority(card.id, "medium", PERSON);
    advance(1000);
    store.updateCard(card.id, { by: AGENT, say: "on it" });
    const file = join(dir, "inbox", "projects", project.key, "cards.jsonl");
    const latest = { ...store.card(card.id)!, said: "older inbox wrote this" } as InboxCard;
    delete latest.priority;
    appendFileSync(file, `${JSON.stringify({ v: INBOX_RECORD_VERSION, seq: store.cursor() + 1, at: latest.heard_at, kind: "card", id: latest.id, record: latest })}\n`);
    const again = InboxStore.open(dir);
    expect(again.card(card.id)!.said).toBe("older inbox wrote this");
    expect(again.card(card.id)!.priority).toBe("medium");
    expect(again.cardWire(latest).priority).toBe("medium");
    advance(1000);
    again.setCardPriority(card.id, null, PERSON);
    expect(again.cardHistory(card.id).filter((entry) => entry.kind === "priority")).toEqual([
      { at: expect.any(String), by: PERSON, kind: "priority", priority: null },
      { at: expect.any(String), by: PERSON, kind: "priority", priority: "medium" },
    ]);
    expect(readFileSync(file, "utf8")).toContain('"priority":null');
  });

  test("a card made with one has it in its first line: no separate priority entry, an invalid or an agent's priority is refused, and the key replays that card", () => {
    const { dir, store, project } = world();
    const made = store.createCard({ project_id: project.id, by: PERSON, title: "Made with High", priority: "high", idempotency_key: "made-with-high" });
    expect(made.card.priority).toBe("high");
    expect(store.cardWire(made.card).priority).toBe("high");
    // The card's first snapshot holds it, so history has its created line and no priority change.
    expect(store.cardHistory(made.card.id).map((entry) => entry.kind)).toEqual(["created"]);
    expect(store.cardHistory(made.card.id).some((entry) => entry.kind === "priority")).toBe(false);
    // Absent or null: no priority, and no key written for it.
    for (const priority of [undefined, null]) {
      const plain = store.createCard({ project_id: project.id, by: PERSON, title: `Plain ${String(priority)}`, ...(priority === undefined ? {} : { priority }) });
      expect(plain.card.priority ?? null).toBeNull();
      expect(InboxStore.open(dir).card(plain.card.id)!.priority ?? null).toBeNull();
    }
    expect(refusal(() => store.createCard({ project_id: project.id, by: PERSON, title: "Critical", priority: "critical" }))).toBe("validation_error");
    expect(refusal(() => store.createCard({ project_id: project.id, by: AGENT, title: "By an agent", priority: "high" }))).toBe("card_person_only");
    // The same key, whatever priority it now names, answers the card it made: nothing is made or rewritten.
    const replay = store.createCard({ project_id: project.id, by: PERSON, title: "Made with High", priority: "low", idempotency_key: "made-with-high" });
    expect(replay.replayed).toBe(true);
    expect(replay.card.id).toBe(made.card.id);
    expect(replay.card.priority).toBe("high");
    expect(InboxStore.open(dir).card(made.card.id)!.priority).toBe("high");
    expect(store.cardHistory(made.card.id).filter((entry) => entry.kind === "priority")).toEqual([]);
  });
});
