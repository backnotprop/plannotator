/**
 * The relay client in a runtime with no Node globals (React Native's Hermes has
 * no `Buffer` and no `node:crypto`): the command it posts and the answer it
 * reads must be the same there as on Bun. The relay behaviour itself is held
 * by packages/shared/inbox/agent-relay-client.test.ts.
 *
 * What can regress: a Node-only call coming back into the client (the call
 * then throws where `Buffer` is missing), a non-ASCII answer body read as
 * Latin-1 instead of UTF-8, or a body that reads differently from the
 * `Buffer.from(b64, "base64").toString("utf8")` the client used before it moved
 * here (a leading BOM dropped, base64 after a `=` read on).
 */
import { afterEach, expect, test } from "bun:test";
import { decryptWithKey, deriveRelayKeys, encryptWithKey } from "./crypto";
import { callInboxThroughRelay, type InboxAgentPairing, type InboxAgentPairingRelay } from "./inbox-agent-relay-client";

const pairing: InboxAgentPairing & { relay: InboxAgentPairingRelay } = {
  device_id: "dev_01HZZZZZZZZZZZZZZZZZZZZZZZ",
  token: `tok_${"A".repeat(43)}`,
  secret: "A".repeat(43),
  relay: { url: "https://relay.example.test", mailbox_id: `mbx_${"B".repeat(22)}` },
};

const realBuffer = globalThis.Buffer;
afterEach(() => {
  globalThis.Buffer = realBuffer;
});

/** The client's answer for an Inbox result carrying `bodyB64`, run with no `Buffer` (as on Hermes). */
async function answerFor(bodyB64: string) {
  const keys = await deriveRelayKeys(pairing.secret, pairing.device_id);
  const posted: string[] = [];
  let answer: { n: number; ciphertext: string } | null = null;
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url);
    if (path.endsWith("/commands")) {
      const { id, ciphertext } = JSON.parse(String(init!.body)) as { id: string; ciphertext: string };
      posted.push(id);
      const call = JSON.parse(await decryptWithKey(ciphertext, keys.upKey)) as { id: string };
      const sealed = JSON.stringify({ v: 1, type: "result", id: call.id, status: 200, body_b64: bodyB64, now: new Date().toISOString() });
      answer = { n: 1, ciphertext: await encryptWithKey(sealed, keys.key) };
      return Response.json({ inbox_online: true });
    }
    if (path.endsWith("/ack")) return new Response(null, { status: 204 });
    return Response.json({ items: answer ? [answer] : [], inbox_online: true });
  }) as typeof globalThis.fetch;

  // @ts-expect-error: a runtime without Node's Buffer, as on Hermes.
  delete globalThis.Buffer;
  const outcome = await callInboxThroughRelay(pairing, "read_thread", {}, { fetch, pollMs: 1 });
  globalThis.Buffer = realBuffer;
  return { outcome, posted };
}

const b64 = (bytes: number[]) => realBuffer.from(bytes).toString("base64");

test("with no Buffer, the command id is base64url and a UTF-8 answer body reads back exactly", async () => {
  const body = JSON.stringify({ title: "Café ✓ 日本 🚀" });
  const { outcome, posted } = await answerFor(btoa(String.fromCharCode(...new TextEncoder().encode(body))));

  expect(outcome).toEqual({ kind: "answer", status: 200, body });
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatch(/^cmd_[A-Za-z0-9_-]{22}$/);
});

test("an answer body reads as Node's Buffer reads it: a leading BOM kept, odd base64 and bad UTF-8 alike", async () => {
  const bom = b64([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('{"ok":true}')]);
  const cases = [
    bom,
    b64([0xef, 0xbb, 0xbf]),
    "YWJj-_",
    "YWJjZ",
    "YW=Jj",
    "YQ==YWJj",
    "YWJ jZA\n",
    "=YWJj",
    "",
    b64([0xf0, 0x9f, 0x98]),
    b64([0xed, 0xa0, 0x80, 0x61]),
    b64([0xc0, 0xaf, 0xff, 0x62]),
  ];
  for (const bodyB64 of cases) {
    const { outcome } = await answerFor(bodyB64);
    expect({ bodyB64, outcome }).toEqual({ bodyB64, outcome: { kind: "answer", status: 200, body: realBuffer.from(bodyB64, "base64").toString("utf8") } });
  }
  const { outcome } = await answerFor(bom);
  expect(outcome).toEqual({ kind: "answer", status: 200, body: '﻿{"ok":true}' });
});
