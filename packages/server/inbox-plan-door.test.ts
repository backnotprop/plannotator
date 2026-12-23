/**
 * A plan card's Start and Send back from a paired phone, through the Inbox's real device door on loopback (a temp data
 * dir; the relay pointed at a port nothing answers on). The door forwards the reply's `plan` to the reply route
 * unchanged, and that route takes a plan only from the person: a window, a paired phone, a linked computer's window.
 *
 * What regresses: the door dropping or rejecting `plan` (the phone's Start writes a plain reply, or none, and the plan
 * never starts); the reply route's person-only check refusing a phone as if it were an agent's call (`window_only`);
 * a phone's retry after a lost answer refused as a second Start instead of replayed; a plan refusal not reaching the
 * phone by its code; and a cloud agent's pairing, or a token the Inbox does not know, starting the plan.
 */
import { afterEach, expect, test } from "bun:test";
import { inboxPlanStates } from "@plannotator/core/inbox-actions";
import type { InboxMessageWire } from "@plannotator/core/inbox-types";
import { doorCleanups, doorWorld } from "../../tests/helpers/inbox-agent-door-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const cleanups = doorCleanups();
afterEach(() => cleanups.run());

const PLAN = [":::plan", "Replace harbor's email-code sign-in with passkeys.", "1. Add the webauthn_credentials table", "2. Build the enrol and sign-in routes", ":::"].join("\n");

async function planWorld() {
  const w = await doorWorld(cleanups);
  const plan = await w.localSend({ body: PLAN, thread: "passkeys", project_path: w.project, idempotency_key: "plan-1" });
  const offer = await w.call("/api/inbox/pairing", {});
  expect(offer.status).toBe(201);
  const paired = await fetch(`${w.base}/api/inbox/device/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: (offer.json as { offer: { code: string } }).offer.code, name: "Ada's phone", platform: "ios" }),
  });
  expect(paired.status).toBe(201);
  const phone = ((await paired.json()) as { token: string }).token;
  const reply = (token: string | null, body: Record<string, unknown>) =>
    fetch(`${w.base}/api/inbox/device/messages/${plan.message_id}/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
  const state = async () => inboxPlanStates((await w.thread(plan.thread_id)).messages).get(plan.message_id)!.state;
  return { w, plan, phone, reply, state };
}

test("a paired phone's Start through the door starts the plan; its retry replays; a second Start is refused by its code", async () => {
  const { plan, phone, reply, state } = await planWorld();
  const start = { idempotency_key: "00000000-0000-4000-8000-000000000068", plan: { outcome: "start", message_id: plan.message_id } };
  const first = await reply(phone, start);
  expect(first.status).toBe(200);
  const answered = (await first.json()) as { reply: InboxMessageWire };
  expect(answered.reply.plan_result).toMatchObject({ message_id: plan.message_id, outcome: "start", version: 1, checklist: true });
  expect(await state()).toBe("started");

  // The phone lost the answer and sends the same key again: the same reply, not a refusal.
  const retry = await reply(phone, start);
  expect(retry.status).toBe(200);
  expect(((await retry.json()) as { reply: InboxMessageWire }).reply.id).toBe(answered.reply.id);

  const second = await reply(phone, { ...start, idempotency_key: "00000000-0000-4000-8000-000000000069" });
  expect(second.status).toBe(409);
  expect(((await second.json()) as { code: string }).code).toBe("plan_settled");
});

test("a paired phone's Send back with words sends the plan back; one with nothing in it is refused and writes nothing", async () => {
  const { w, plan, phone, reply, state } = await planWorld();
  const empty = await reply(phone, { idempotency_key: "k-empty", plan: { outcome: "send_back", message_id: plan.message_id } });
  expect(empty.status).toBe(422);
  expect(await empty.json()).toMatchObject({ code: "validation_error", field: "plan" });
  expect((await w.thread(plan.thread_id)).messages).toHaveLength(1);

  const back = await reply(phone, { idempotency_key: "k-back", words: "Split enrol from sign-in first.", plan: { outcome: "send_back", message_id: plan.message_id } });
  expect(back.status).toBe(200);
  expect(((await back.json()) as { reply: InboxMessageWire }).reply.plan_result).toMatchObject({ outcome: "send_back", comments: 0 });
  expect(await state()).toBe("sent_back");
});

test("a cloud agent's pairing, a token the Inbox does not know, and no token cannot start a plan through the phone's door", async () => {
  const { w, plan, reply, state } = await planWorld();
  const { pairing } = await w.pair();
  const body = { idempotency_key: "k-agent", plan: { outcome: "start", message_id: plan.message_id } };
  const agent = await reply(pairing.token, body);
  expect(agent.status).toBe(403);
  expect(((await agent.json()) as { code: string }).code).toBe("agent_not_accepted_here");
  const stranger = await reply("tok_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", body);
  expect(stranger.status).toBe(401);
  expect(((await stranger.json()) as { code: string }).code).toBe("device_token_invalid");
  const none = await reply(null, body);
  expect(none.status).toBe(401);
  expect(((await none.json()) as { code: string }).code).toBe("device_token_missing");
  expect((await w.thread(plan.thread_id)).messages).toHaveLength(1);
  expect(await state()).toBe("open");
});
