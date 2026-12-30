/**
 * When a swarm member is "waiting on you" (swarm-asks.ts, `swarmWire`). The failure this guards: the owner saw
 * "1 waiting on you" on a member that had only posted a plain reply the person had not read yet, with nothing to
 * answer anywhere. Waiting is only something open the person must answer in this thread, from that member: an open
 * question card, an open action item or its permission prompt. It wins over busy, as the thread pane's "Waiting on
 * you" lists it whether the agent works on or not.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "./store";
import { joinSwarm, startSwarm, swarmWire, type SwarmCaller, type SwarmLiveState } from "./swarm";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Agent = Extract<InboxAuthor, { kind: "agent" }>;
const HARBOR: Agent = { kind: "agent", host: "claude-code", session: "ses_harbor", name: "harbor-ops" };
const FERN: Agent = { kind: "agent", host: "codex", session: "ses_fern", name: "fern-api" };
const FAR_QUILL: SwarmCaller = { session: "ses_quill", host: "pi", name: "quill-docs", machine: "ibx_01KAZ0000000000000000000ST", machine_name: "Studio" };
const QUESTION = ":::question\nShip the ledger migration tonight?\n\n- [ ] Yes\n- [ ] Wait for Monday\n:::";
const ACTION = ":::action\nRotate the ledger API key\n:::";

/** Every member busy: so a member the wire calls waiting is waiting because of an open ask, never because it is idle. */
const busy: SwarmLiveState = () => "working";

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-swarm-asks-"));
  roots.push(dir);
  const store = InboxStore.open(dir, { now: () => new Date() });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const thread = store.sendMessage({ project_id: project.id, author: HARBOR, body: "Split the ledger work.", subject: "Ledger" }).message.id;
  startSwarm(store, thread);
  joinSwarm(store, thread, { session: HARBOR.session!, host: HARBOR.host, name: HARBOR.name ?? null });
  joinSwarm(store, thread, { session: FERN.session!, host: FERN.host, name: FERN.name ?? null });
  let n = 0;
  const send = (author: Agent, body: string, extra: Record<string, unknown> = {}) =>
    store.sendMessage({ project_id: project.id, author, body, reply_to: thread, idempotency_key: `k${++n}`, ...extra }).message;
  const states = (live: SwarmLiveState = busy) => Object.fromEntries(swarmWire(store, thread, live)!.members.map((m) => [m.name, { state: m.state, open_asks: m.open_asks }]));
  const answer = (messageId: string, selected: string[], extra: Record<string, unknown> = {}) => {
    const q = store.questionsOf(messageId)[0]!;
    store.sendReply(messageId, { questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected, ...extra } }], idempotency_key: `k${++n}` });
  };
  return { store, project, thread, send, states, answer };
}

test("a plain reply the person has not read is not waiting on you", () => {
  const w = world();
  w.send(HARBOR, "Here is my swarm proposal: I take the migration, fern-api takes the routes.");
  // The thread waits on the person in the list (its last word is an agent's, unread): the old rule's only signal.
  expect(w.store.listRow(w.thread)?.waiting_on_person).toBe(true);
  expect(w.states()).toEqual({ "harbor-ops": { state: "working", open_asks: 0 }, "fern-api": { state: "working", open_asks: 0 } });
  expect(w.states(() => "idle")["harbor-ops"]).toEqual({ state: "idle", open_asks: 0 });
});

test("an open question waits on the person for the member that asked it only, and wins over busy", () => {
  const w = world();
  w.send(HARBOR, `The migration is ready.\n\n${QUESTION}`);
  // fern-api speaks last: the asker is still the one waiting.
  w.send(FERN, "Routes are done.");
  expect(w.states()).toEqual({ "harbor-ops": { state: "waiting", open_asks: 1 }, "fern-api": { state: "working", open_asks: 0 } });
});

test("answered, skipped or superseded: no longer waiting", () => {
  const answered = world();
  const a = answered.send(HARBOR, QUESTION);
  answered.answer(a.id, ["Yes"]);
  expect(answered.states()["harbor-ops"]).toEqual({ state: "working", open_asks: 0 });

  const skipped = world();
  const s = skipped.send(HARBOR, QUESTION);
  skipped.answer(s.id, [], { skipped: true });
  expect(skipped.states()["harbor-ops"]).toEqual({ state: "working", open_asks: 0 });

  const superseded = world();
  const q = superseded.send(HARBOR, QUESTION);
  superseded.send(HARBOR, "Never mind, I will wait for Monday.", { supersedes: [`${q.id}/${superseded.store.questionsOf(q.id)[0]!.key}`] });
  expect(superseded.states()["harbor-ops"]).toEqual({ state: "working", open_asks: 0 });
});

test("an open action item waits on the person; one the person marked done does not", () => {
  const w = world();
  const asked = w.send(FERN, `Need one thing from you.\n\n${ACTION}`);
  expect(w.states()["fern-api"]).toEqual({ state: "waiting", open_asks: 1 });
  w.store.markAction(asked.id, w.store.questionsOf(asked.id)[0]!.key, { outcome: "done", note: "Rotated." });
  expect(w.states()["fern-api"]).toEqual({ state: "working", open_asks: 0 });
});

test("a permission prompt of the member's own session waits on the person", () => {
  const w = world();
  w.send({ ...HARBOR, session: `perm:${HARBOR.session}` }, ":::question\nClaude Code wants to run `bun test`\n\n- [ ] Allow once\n- [ ] Deny\n:::", { permission: true });
  expect(w.states()["harbor-ops"]).toEqual({ state: "waiting", open_asks: 1 });
  expect(w.states()["fern-api"]).toEqual({ state: "working", open_asks: 0 });
});

test("an archived thread waits on nobody", () => {
  const w = world();
  w.send(HARBOR, QUESTION);
  w.store.resolveThread(w.thread, true, "person");
  expect(w.states()["harbor-ops"]).toEqual({ state: "working", open_asks: 0 });
});

test("a member on a linked computer follows the same rule", () => {
  const w = world();
  joinSwarm(w.store, w.thread, FAR_QUILL);
  const far: Agent = { kind: "agent", host: "pi", session: FAR_QUILL.session, name: "quill-docs" };
  w.send(far, "Docs draft is up.");
  expect(w.states()["quill-docs"]).toEqual({ state: "working", open_asks: 0 });
  w.send(far, QUESTION);
  expect(w.states()["quill-docs"]).toEqual({ state: "waiting", open_asks: 1 });
});
