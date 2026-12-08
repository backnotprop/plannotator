/**
 * The relay client in a runtime with no Node globals (React Native's Hermes has
 * no `Buffer` and no `node:crypto`): the command it posts and the answer it
 * reads must be the same there as on Bun. The relay behaviour itself is held
 * by packages/shared/inbox/agent-relay-client.test.ts.
 *
 * What can regress: a Node-only call coming back into the client (the call
 * then throws where `Buffer` is missing), or a non-ASCII answer body read as
 * Latin-1 instead of UTF-8.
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

test("with no Buffer, the command id is base64url and a UTF-8 answer body reads back exactly", async () => {
  const keys = await deriveRelayKeys(pairing.secret, pairing.device_id);
  const body = JSON.stringify({ title: "Café ✓ 日本 🚀" });
  const bodyB64 = btoa(String.fromCharCode(...new TextEncoder().encode(body)));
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

  expect(outcome).toEqual({ kind: "answer", status: 200, body });
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatch(/^cmd_[A-Za-z0-9_-]{22}$/);
});
