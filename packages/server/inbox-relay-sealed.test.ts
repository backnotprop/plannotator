/**
 * Sealed means sealed, on the computer's side (adr/implementation/inbox-mobile.md, section 4, "What the relay can
 * and cannot see"): one sentinel phrase is written into every place an agent's or a person's words can be (a
 * project, a subject, a question, its context and a choice, a failed turn's note, a permission prompt, a new thread,
 * a reply sent up from the phone and the door's answer echoing it), and everything the Inbox's relay client sends a
 * loopback stand-in relay (each request's path, headers and body, each socket frame) is searched for it, for every
 * message's id, the question's key and the agent's session id. None is found. The Inbox's own relay log holds no
 * words and no session. As a control, the phone's key opens the same pushes and items and finds the phrase.
 *
 * What can regress: a new push field, item field or log line carrying words or ids in the clear. The relay itself
 * is run by Plannotator; this checks only what the Inbox hands it. No network beyond loopback.
 */
import { afterAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decryptWithKey, deriveRelayKeys, encryptWithKey } from "@plannotator/core/crypto";
import type { InboxLine } from "@plannotator/core/inbox-types";
import { InboxDevices } from "@plannotator/shared/inbox/devices";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxRelay } from "./inbox-relay";

type Json = Record<string, any>;
const SENTINEL = "Quokka-Vellum-4417";
const PHONE = "dev_01K7SEALEDPHONE00000000000";
const AGENT = { kind: "agent" as const, host: "claude-code", session: "ses_sealed", name: null };

const cleanup: (() => void)[] = [];
afterAll(() => {
  for (const run of cleanup.splice(0).reverse()) run();
});

async function until<T>(read: () => T | Promise<T>, done: (value: T) => boolean, what: string): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

test("nothing the Inbox sends the relay holds a word, a message id, a question key or a session id; the phone's key finds the words", async () => {
  /** Everything the client sent: requests (method, path, headers, body) and socket frames. */
  const sent: string[] = [];
  const pushes: Json[] = [];
  let lives = 0;
  const items: Json[] = [];
  const sockets = new Set<{ send: (text: string) => void }>();
  const relay = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req, server) {
      const path = new URL(req.url).pathname;
      if (path.endsWith("/socket")) return server.upgrade(req) ? undefined : new Response(null, { status: 400 });
      const body = await req.text();
      sent.push(JSON.stringify({ method: req.method, url: req.url, headers: Object.fromEntries(req.headers), body }));
      if (req.method === "POST" && path === "/v1/mailboxes") return Response.json({ mailbox_id: "mbx_sealed" }, { status: 201 });
      if (req.method === "POST" && path.endsWith("/push")) {
        const push = JSON.parse(body) as Json;
        if (push.kind === "live") lives++;
        else pushes.push(push);
        return Response.json({ sent: true });
      }
      return Response.json({});
    },
    websocket: {
      open(ws) {
        sockets.add(ws);
        ws.send(JSON.stringify({ type: "hello", version: "1.1", devices: [{ device_id: PHONE, cursor: 0, carriage: true, apns: true, topic: true }] }));
      },
      close(ws) {
        sockets.delete(ws);
      },
      message(_ws, text) {
        sent.push(String(text));
        const frame = JSON.parse(String(text)) as Json;
        if (frame.type === "item") items.push(frame);
      },
    },
  });
  cleanup.push(() => relay.stop(true));
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-relay-sealed-"));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const store = InboxStore.open(dataDir);
  const devices = InboxDevices.open(dataDir);
  const secret = randomBytes(32).toString("base64url");
  const device = devices.add({ id: PHONE, name: "Phone", platform: "ios", token: "tok_sealed", secret, at: new Date().toISOString() });
  const inboxLog: string[] = [];
  const client = createInboxRelay({
    dataDir,
    store,
    devices,
    // The event stream's `record` payload, as inbox.ts writes it: the record in full.
    payload: (line: InboxLine) => ({ seq: line.seq, kind: line.kind, id: line.id, [line.kind]: line.record }),
    // The door's answer echoes the words it was sent, as a reply's answer carries them back.
    apply: async (_deviceId, command) => Response.json({ ok: true, echo: command.body }),
    url: `http://127.0.0.1:${relay.port}`,
    log: (line) => void inboxLog.push(line),
  });
  cleanup.push(() => client.stop());
  expect(await client.paired(device)).not.toBeNull();
  client.start();
  await until(() => client.relayVersion(), (version) => version === "1.1", "hello from relay 1.1");
  const keys = await deriveRelayKeys(secret, PHONE);

  const project = store.ensureProject({ name: `ledger-${SENTINEL}`, root: `/work/${SENTINEL}` });
  const asked = store.sendMessage({
    project_id: project.id,
    author: AGENT,
    subject: `Ship ${SENTINEL} today?`,
    body: [":::question", `Ship ${SENTINEL} today?`, "", `Stopped: ${SENTINEL} waits on this`, "", `- [ ] Yes, ship ${SENTINEL}`, "- [ ] No", ":::"].join("\n"),
  }).message;
  const failed = store.sendMessage({ project_id: project.id, author: AGENT, body: `The turn failed on ${SENTINEL}.`, reply_to: asked.id, turn_error: true }).message;
  const prompt = store.sendMessage({ project_id: project.id, author: { ...AGENT, session: "perm:ses_sealed" }, permission: true, reply_to: asked.id, body: [":::question", `Claude Code wants to run \`rm ${SENTINEL}\``, "", "- [ ] Allow once", "- [ ] Deny", ":::"].join("\n") }).message;
  const fresh = store.sendMessage({ project_id: project.id, author: AGENT, subject: `Migrated ${SENTINEL}`, body: `Done with ${SENTINEL}.` }).message;
  await until(() => pushes.length, (n) => n >= 4, "four pushes");

  // The phone sends a reply up, its words the sentinel; the Inbox's answer echoes them back down.
  const command = { v: 1, id: "key-sealed-1", method: "POST", path: `/api/inbox/device/messages/${asked.id}/reply`, body: { idempotency_key: "key-sealed-1", words: `Yes: ${SENTINEL}` }, not_after: new Date(Date.now() + 60_000).toISOString() };
  const ciphertext = await encryptWithKey(JSON.stringify(command), keys.upKey);
  for (const ws of sockets) ws.send(JSON.stringify({ type: "command", device_id: PHONE, id: command.id, ciphertext }));
  const opened = async () => Promise.all(items.map(async (item) => JSON.parse(await decryptWithKey(item.ciphertext, keys.key)) as Json));
  const plaintexts = await until(opened, (all) => all.some((p) => p.type === "result" && p.id === command.id), "the reply's result");
  expect(await client.live(PHONE, { working: 1, stopped_on_you: 1, ended: false })).toBe("sent");

  // Control: the phone's key opens what the relay was handed and finds the sentinel there.
  expect(plaintexts.some((p) => p.type === "record" && JSON.stringify(p).includes(SENTINEL))).toBe(true);
  const result = plaintexts.find((p) => p.type === "result" && p.id === command.id)!;
  expect(Buffer.from(result.body_b64, "base64").toString()).toContain(SENTINEL);
  const summaries = await Promise.all(pushes.map(async (push) => JSON.parse(await decryptWithKey(push.ciphertext, keys.key)) as Json));
  expect(summaries.map((s) => s.kind).sort()).toEqual(["new_thread", "permission", "question", "turn_error"]);
  expect(summaries.every((s) => JSON.stringify(s).includes(SENTINEL))).toBe(true);

  const words = [SENTINEL, SENTINEL.toLowerCase(), "Vellum"];
  const key = store.questionsOf(asked.id)[0]!.key;
  // The thread's id is its first message's.
  const ids = [...new Set([asked.thread_id, asked.id, failed.id, prompt.id, fresh.id, key, "ses_sealed"])];
  expect(ids.length).toBe(6);
  const everything = sent.join("\n");
  expect(lives).toBe(1);
  for (const text of [...words, ...ids]) if (everything.includes(text)) throw new Error(`what the Inbox sent the relay holds "${text}"`);
  // A result's body travels as base64 inside the sealed item: in the clear it would hide the words from the check above.
  expect(everything.includes(result.body_b64)).toBe(false);
  // The Inbox's relay log names message and device ids by design (ids and codes only): words and the session only.
  const log = inboxLog.join("\n");
  expect(log.length).toBeGreaterThan(0);
  for (const text of [...words, "ses_sealed"]) if (log.includes(text)) throw new Error(`the Inbox's relay log holds "${text}"`);
}, 30_000);
