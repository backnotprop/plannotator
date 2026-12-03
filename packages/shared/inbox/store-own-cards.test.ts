import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxError } from "./schema";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };
const PERSON: InboxAuthor = { kind: "person" };

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-own-cards-"));
  roots.push(dir);
  let now = Date.parse("2026-12-01T12:00:00.000Z");
  const store = InboxStore.open(dir, { now: () => new Date(now) });
  const harbor = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const fern = store.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  return { dir, store, harbor, fern, advance: (ms: number) => (now += ms) };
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

function linesOf(path: string, id: string): number {
  if (!existsSync(path)) return 0;
  return readFileSync(path, "utf8").split("\n").filter((line) => line.includes(id)).length;
}

describe("cards with no project", () => {
  test("the person makes one at the top level; it reads back after a restart; an agent can neither make, see nor write one", () => {
    const { dir, store, harbor } = world();
    const { card } = store.createCard({ project_id: null, by: PERSON, title: "Renew passport" });
    expect(card.project_id).toBeNull();
    expect(card.column).toBe("backlog");
    expect(linesOf(join(store.dir, "cards.jsonl"), card.id)).toBe(1);
    expect(InboxStore.open(dir).card(card.id)?.project_id).toBeNull();
    expect(refusal(() => store.createCard({ project_id: null, by: AGENT, title: "Mine" }))).toBe("project_not_found");
    expect(refusal(() => store.updateCard(card.id, { by: AGENT, say: "on it" }))).toBe("card_not_found");
    expect(refusal(() => store.setCardProject(card.id, harbor.id, AGENT))).toBe("card_not_found");
    expect(store.listCards({ projectIds: new Set([harbor.id]) }).map((c) => c.id)).not.toContain(card.id);
    expect(store.card(card.id)?.project_id).toBeNull();
  });

  test("sending one gives it the thread's project in the same line; its lines stay at the top level, and deleting that project takes it along", () => {
    const { dir, store, harbor, advance } = world();
    const { card } = store.createCard({ project_id: null, by: PERSON, title: "Retry budget" });
    const { message } = store.startPersonThread({ project_id: harbor.id, body: "Retry budget", to: { host: "codex", session: "ses_x" }, idempotency_key: "k1" });
    advance(1000);
    const sent = store.sendCard(card.id, { thread_id: message.id });
    expect(sent.project_id).toBe(harbor.id);
    expect(sent.sent?.thread_id).toBe(message.thread_id);
    expect(store.cardHistory(card.id).filter((e) => e.kind === "project" || e.kind === "sent").map((e) => e.kind).sort()).toEqual(["project", "sent"]);
    expect(store.cardHistory(card.id).find((e) => e.kind === "project")).toMatchObject({ project_id: harbor.id, by: PERSON });
    expect(linesOf(join(store.dir, "cards.jsonl"), card.id)).toBe(2);
    expect(linesOf(join(store.dir, "projects", harbor.key, "cards.jsonl"), card.id)).toBe(0);
    expect(InboxStore.open(dir).card(card.id)?.project_id).toBe(harbor.id);
    store.deleteProject(harbor.id);
    expect(store.card(card.id)).toBeNull();
    expect(InboxStore.open(dir).card(card.id)).toBeNull();
  });

  test("the person gives it a project once, by the project op or by linking a thread; after that the op changes nothing", () => {
    const { store, harbor, fern } = world();
    const { card } = store.createCard({ project_id: null, by: PERSON, title: "Pricing page" });
    expect(refusal(() => store.setCardProject(card.id, "prj_nope", PERSON))).toBe("project_not_found");
    expect(store.setCardProject(card.id, harbor.id, PERSON).project_id).toBe(harbor.id);
    expect(store.cardHistory(card.id)[0]).toMatchObject({ kind: "project", project_id: harbor.id });
    const lines = linesOf(join(store.dir, "cards.jsonl"), card.id);
    expect(store.setCardProject(card.id, fern.id, PERSON).project_id).toBe(harbor.id);
    expect(linesOf(join(store.dir, "cards.jsonl"), card.id)).toBe(lines);
    expect(store.updateCard(card.id, { by: AGENT, say: "seen it" }).said).toBe("seen it");

    const other = store.createCard({ project_id: null, by: PERSON, title: "Docs pass" }).card;
    const thread = store.startPersonThread({ project_id: fern.id, body: "Docs pass", to: { host: "codex", session: "ses_y" }, idempotency_key: "k2" }).message;
    expect(store.updateCard(other.id, { by: PERSON, threads: [thread.id] }).project_id).toBe(fern.id);
  });
});
