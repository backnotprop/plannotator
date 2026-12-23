/**
 * A paired cloud agent through the relay, on the computer's side (adr/implementation/inbox-mobile.md, section 13,
 * "Through the relay"): the Inbox's relay client against a loopback stand-in relay speaking the socket's frames.
 * The relay service itself is run by Plannotator; this checks what the Inbox does with what it is handed.
 *
 * What can regress: the agent registered without `kind: "agent"` or with its relay secret or signal token in the
 * clear; a sealed `agent_call` applied twice when the relay hands it again; an envelope the agent's up key does not
 * open (sealed under another key, or filed under another command's id) applied; the agent's signal not bumped when a
 * line it is woken for lands. No network beyond loopback.
 */
import { afterAll, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decryptWithKey, deriveRelayKeys, deriveRelaySignalToken, encryptWithKey } from "@plannotator/core/crypto";
import { InboxDevices } from "@plannotator/shared/inbox/devices";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxRelay } from "./inbox-relay";
import { AGENT_PLATFORM } from "./inbox-devices";

type Json = Record<string, any>;
const AGENT_DEV = "dev_01K7AGENTROUTINE0000000000";
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const cleanup: (() => void)[] = [];
afterAll(() => {
  for (const run of cleanup.splice(0).reverse()) run();
});

async function until<T>(read: () => T, done: (value: T) => boolean, what: string): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

test("a cloud agent's sealed call is applied once, only under its own up key and id; its signal moves when its line lands", async () => {
  const requests: { method: string; path: string; body: string }[] = [];
  const frames: Json[] = [];
  const sockets = new Set<{ send: (text: string) => void }>();
  const relay = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req, server) {
      const path = new URL(req.url).pathname;
      if (path.endsWith("/socket")) return server.upgrade(req) ? undefined : new Response(null, { status: 400 });
      requests.push({ method: req.method, path, body: await req.text() });
      if (req.method === "POST" && path === "/v1/mailboxes") return Response.json({ mailbox_id: "mbx_agent" }, { status: 201 });
      return Response.json({});
    },
    websocket: {
      open(ws) {
        sockets.add(ws);
        ws.send(JSON.stringify({ type: "hello", version: "1.1", devices: [] }));
      },
      close(ws) {
        sockets.delete(ws);
      },
      message(_ws, text) {
        frames.push(JSON.parse(String(text)));
      },
    },
  });
  cleanup.push(() => relay.stop(true));
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-relay-agent-"));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const store = InboxStore.open(dataDir);
  const devices = InboxDevices.open(dataDir);
  const secret = randomBytes(32).toString("base64url");
  const device = devices.add({ id: AGENT_DEV, name: "Routine", platform: AGENT_PLATFORM, token: "tok_agent", secret, at: new Date().toISOString() });
  const calls: { tool: string; id: string }[] = [];
  const client = createInboxRelay({
    dataDir,
    store,
    devices,
    payload: () => ({}),
    apply: async () => new Response(null, { status: 404 }),
    url: `http://127.0.0.1:${relay.port}`,
    agents: {
      apply: async (_deviceId, request, commandId) => {
        calls.push({ tool: request.tool, id: commandId });
        return Response.json({ ok: true, tool: request.tool, n: calls.length });
      },
      signalsFor: (line) => (line.kind === "message" ? [AGENT_DEV] : []),
    },
  });
  cleanup.push(() => client.stop());
  expect(await client.paired(device)).not.toBeNull();
  client.start();
  const keys = await deriveRelayKeys(secret, AGENT_DEV);
  const signalToken = await deriveRelaySignalToken(secret, AGENT_DEV);

  // Registered as an agent, by hashes only.
  const put = await until(() => requests.find((r) => r.method === "PUT" && r.path.endsWith(`/devices/${AGENT_DEV}`)), Boolean, "the agent's registration");
  const body = JSON.parse(put!.body) as Json;
  expect(body).toMatchObject({ kind: "agent", secret_sha256: sha256(keys.relaySecret), signal_sha256: sha256(signalToken) });
  for (const clear of [secret, keys.relaySecret, signalToken]) expect(requests.some((r) => r.body.includes(clear))).toBe(false);
  await until(() => sockets.size, (n) => n > 0, "the Inbox's socket");

  const hand = (frame: Json) => {
    for (const ws of sockets) ws.send(JSON.stringify(frame));
  };
  const appliedCount = (id: string) => frames.filter((f) => f.type === "applied" && f.id === id).length;
  const results = async (id: string) =>
    Promise.all(frames.filter((f) => f.type === "item" && f.device_id === AGENT_DEV).map(async (f) => JSON.parse(await decryptWithKey(f.ciphertext, keys.key)) as Json)).then((all) => all.filter((r) => r.type === "result" && r.id === id));
  const call = (id: string, key = keys.upKey, sealedId = id) => encryptWithKey(JSON.stringify({ v: 1, type: "agent_call", id: sealedId, tool: "list_threads", arguments: {} }), key);

  // A sealed call: applied, answered under its id, reported applied.
  const first = { type: "command", device_id: AGENT_DEV, id: "cmd-1", ciphertext: await call("cmd-1") };
  hand(first);
  await until(() => appliedCount("cmd-1"), (n) => n === 1, "cmd-1 applied");
  expect(calls).toEqual([{ tool: "list_threads", id: "cmd-1" }]);
  const answered = await results("cmd-1");
  expect(answered.length).toBe(1);
  expect(JSON.parse(Buffer.from(answered[0]!.body_b64, "base64").toString())).toEqual({ ok: true, tool: "list_threads", n: 1 });

  // Handed again (a reconnect re-sends what was never acknowledged): answered again from the log, never applied twice.
  hand(first);
  await until(() => appliedCount("cmd-1"), (n) => n === 2, "cmd-1 reported again");
  expect(calls.length).toBe(1);
  expect((await results("cmd-1")).map((r) => JSON.parse(Buffer.from(r.body_b64, "base64").toString()).n)).toEqual([1, 1]);

  // Sealed under the down key (a reflected item), or filed under another command's id: let go, never applied.
  hand({ type: "command", device_id: AGENT_DEV, id: "cmd-2", ciphertext: await call("cmd-2", keys.key) });
  hand({ type: "command", device_id: AGENT_DEV, id: "cmd-3", ciphertext: await call("cmd-3", keys.upKey, "cmd-4") });
  await until(() => appliedCount("cmd-2") + appliedCount("cmd-3"), (n) => n === 2, "the refused commands let go");
  expect(calls.length).toBe(1);
  expect((await results("cmd-2")).length + (await results("cmd-3")).length + (await results("cmd-4")).length).toBe(0);

  // A line the agent is woken for moves its signal.
  const project = store.ensureProject({ name: "billing-svc", root: "/work/billing-svc" });
  store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: null }, subject: "Deploy?", body: "Ready." });
  await until(() => requests.filter((r) => r.method === "POST" && r.path.endsWith(`/devices/${AGENT_DEV}/signal`)).length, (n) => n >= 1, "the agent's signal");
}, 30_000);
