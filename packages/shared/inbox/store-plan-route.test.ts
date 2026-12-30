/**
 * A plan card's answer when the plan is not the reply's own target (shared/inbox/plan-reply.ts). The failures these
 * guard: the agent sent a later message after its plan (a progress note, "also attached the mock"), so the Send's one
 * reply to that session answers the later message, and the Send back (or Start) is dropped: no "Don't start" lead,
 * no `plan_result`, the card still waiting with Start offered; the agent reading a different comment count than the
 * card's button showed; a Start taken back after it wrote the agent's checklist; a plan named on a reply to another
 * session's message; and a plan refused by the window gate in the permission prompt's words.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxPlanStates, inboxPlanWindowRefusal as planWindowRefusal } from "@plannotator/core/inbox-actions";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxError } from "./schema";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };
const OTHER: InboxAuthor = { kind: "agent", host: "codex", session: "ses_b", name: "Codex" };

const PLAN = [":::plan", "Replace harbor's email-code sign-in with passkeys.", "1. Add the webauthn_credentials table", "2. Build the enrol and sign-in routes", "3. Roll out behind passkeys_enabled", ":::"].join("\n");

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-plan-route-"));
  roots.push(dir);
  const store = InboxStore.open(dir, { now: () => new Date("2026-12-10T20:52:00.000Z") });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const plan = store.sendMessage({ project_id: project.id, author: AGENT, body: PLAN, subject: "Passkeys" }).message;
  const later = store.sendMessage({ project_id: project.id, author: AGENT, body: "Also attached the mock of the sign-in page.", reply_to: plan.id }).message;
  return { store, project, plan, later };
}

const comment = (id: string, originalText: string, text: string) => ({ id, type: "COMMENT", blockId: "block-2", startOffset: 0, endOffset: originalText.length, originalText, text, createdA: 1 });

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof InboxError) return `${error.code}: ${error.message}`;
    throw error;
  }
  throw new Error("expected a refusal");
}

const stateOf = (store: InboxStore, threadId: string, planId: string) => inboxPlanStates(store.thread(threadId)!.messages).get(planId)!.state;

test("the same agent wrote after its plan: Send back on the reply to that later message still sends the plan back", () => {
  const { store, plan, later } = world();
  store.saveMessageAnnotation(plan.id, comment("ann-plan", "Build the enrol and sign-in routes", "Split enrol from sign-in."));
  // A comment on the later message rides the same reply (one reply per session); the agent's count is the plan's own.
  store.saveMessageAnnotation(later.id, comment("ann-later", "Also attached the mock", "Which mock?"));
  const { reply } = store.sendReply(later.id, {
    idempotency_key: "k1",
    words: "",
    questions: [],
    feedback: "Split enrol from sign-in.\n\nWhich mock?",
    annotation_ids: ["ann-plan", "ann-later"],
    plan: { outcome: "send_back", message_id: plan.id },
  });
  expect(reply.body.split("\n\n")[0]).toBe(`The person sent your plan (message ${plan.id}, version 1) back with 1 comment, below. Don't start: change the plan and send a new version as a :::plan block.`);
  expect(reply.plan_result).toMatchObject({ message_id: plan.id, outcome: "send_back", comments: 1 });
  expect(stateOf(store, plan.thread_id, plan.id)).toBe("sent_back");
  expect(store.listRow(plan.thread_id)!.plan_waiting).toBeUndefined();
});

test("the same agent wrote after its plan: Start on the reply to the later message starts the plan and writes its checklist", () => {
  const { store, plan, later } = world();
  const { reply } = store.sendReply(later.id, { idempotency_key: "k1", words: "", questions: [], plan: { outcome: "start", message_id: plan.id } });
  expect(reply.plan_result).toMatchObject({ message_id: plan.id, outcome: "start", checklist: true });
  expect(stateOf(store, plan.thread_id, plan.id)).toBe("started");
  expect(store.stepsOf(plan.thread_id, "ses_a")!.steps.map((s) => s.step)).toEqual(["Add the webauthn_credentials table", "Build the enrol and sign-in routes", "Roll out behind passkeys_enabled"]);
});

test("Start sent to another session (picked, the author ended): its lead says it was picked, and the checklist is that session's", () => {
  const { store, project, plan } = world();
  store.sendMessage({ project_id: project.id, author: OTHER, body: "I can take the rollout.", reply_to: plan.id });
  const { reply } = store.sendReply(plan.id, { idempotency_key: "k1", words: "", questions: [], to: { host: "codex", session: "ses_b" }, plan: { outcome: "start", message_id: plan.id } });
  expect(reply.body.split("\n\n")[0]).toBe(`The person approved the plan in message ${plan.id} (version 1) and picked you to carry it out: start now. Its 3 steps are now this thread's checklist: update them as you work.`);
  expect(store.stepsOf(plan.thread_id, "ses_b")!.steps.map((s) => s.step)).toEqual(["Add the webauthn_credentials table", "Build the enrol and sign-in routes", "Roll out behind passkeys_enabled"]);
  expect(store.stepsOf(plan.thread_id, "ses_a")).toBeNull();
});

test("Start anyway sent to another session: the picked lead takes the comments into account", () => {
  const { store, plan } = world();
  store.saveMessageAnnotation(plan.id, comment("ann-1", "Build the enrol and sign-in routes", "Split enrol from sign-in."));
  store.saveMessageAnnotation(plan.id, comment("ann-2", "Roll out behind passkeys_enabled", "Start at 5%."));
  const { reply } = store.sendReply(plan.id, { idempotency_key: "k1", words: "", questions: [], feedback: "Split.\n\nStart at 5%.", annotation_ids: ["ann-1", "ann-2"], to: { host: "codex", session: "ses_b" }, plan: { outcome: "start_anyway", message_id: plan.id } });
  expect(reply.body.split("\n\n")[0]).toBe(`The person approved the plan in message ${plan.id} (version 1) and picked you to carry it out: start now, and take their 2 comments below into account. Its 3 steps are now this thread's checklist: update them as you work.`);
});

test("a plan named on a reply to another agent's message is refused, and nothing is written", () => {
  const { store, project, plan } = world();
  const other = store.sendMessage({ project_id: project.id, author: OTHER, body: "I can take the rollout.", reply_to: plan.id }).message;
  expect(refusal(() => store.sendReply(other.id, { idempotency_key: "k1", words: "Go.", questions: [], plan: { outcome: "start", message_id: plan.id } }))).toStartWith("validation_error");
  expect(store.thread(plan.thread_id)!.messages).toHaveLength(3);
  expect(stateOf(store, plan.thread_id, plan.id)).toBe("open");
});

test("a Start is not taken back: the checklist it wrote stays the agent's", () => {
  const { store, plan } = world();
  const { reply } = store.sendReply(plan.id, { idempotency_key: "k1", words: "", questions: [], plan: { outcome: "start" } });
  expect(refusal(() => store.takeBack(reply.id))).toBe("cannot_take_back: Only a message of words and files can be taken back.");
  expect(stateOf(store, plan.thread_id, plan.id)).toBe("started");
});

test("the window gate refuses a plan in the plan's own words, and leaves every other refusal its own", () => {
  expect(planWindowRefusal({ plan: { outcome: "start" } })).toBe("A plan is started or sent back in the Inbox window.");
  expect(planWindowRefusal({ words: "Allow" })).toBeNull();
});
