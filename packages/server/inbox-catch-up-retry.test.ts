/**
 * A catch-up that cannot read a line (its file failed to read) stops just before it and tries again from the same
 * seq: the phone's relay pump, a window's event stream and a tab's `once=1` fetch each get every line once, in order,
 * none skipped. Messages' latest lines are read from their files, so a read can fail where memory never did.
 */
import { afterEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decryptWithKey, deriveRelayKeys } from "@plannotator/core/crypto";
import type { InboxLine } from "@plannotator/core/inbox-types";
import { InboxDevices } from "@plannotator/shared/inbox/devices";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { startInboxServer, type InboxServer } from "./inbox";
import { createInboxRelay } from "./inbox-relay";

const AGENT = { kind: "agent" as const, host: "claude-code", session: "ses_retry", name: null };
const PHONE = "dev_01K7RETRYPHONE000000000000";
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const run of cleanup.splice(0).reverse()) run();
});

function scratch(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-catch-up-retry-")));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function until<T>(read: () => T | Promise<T>, done: (value: T) => boolean, what: string): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

/** Three messages in one project; the seqs a catch-up from 0 owes. */
function written(store: InboxStore): number[] {
  const project = store.ensureProject({ name: "billing-svc", root: "/work/billing-svc" });
  const first = store.sendMessage({ project_id: project.id, author: AGENT, subject: "One", body: "One." }).message;
  store.sendMessage({ project_id: project.id, author: AGENT, body: "Two.", reply_to: first.id });
  store.sendMessage({ project_id: project.id, author: AGENT, subject: "Three", body: "Three." });
  return store.changesSince(0).map((line) => line.seq);
}

/** The next read of a messages file fails, once. */
function failOnce(store: InboxStore): () => boolean {
  let failed = false;
  store.kept().failReads((file) => {
    if (failed || !file.endsWith("messages.jsonl")) return false;
    failed = true;
    return true;
  });
  return () => failed;
}

const idsOf = (text: string) => [...text.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));

async function inbox(): Promise<InboxServer> {
  const root = scratch();
  const server = await startInboxServer({ dataDir: join(root, "data"), htmlContent: "<!doctype html><title>Inbox</title>" });
  cleanup.push(() => server.stop());
  return server;
}

test("once=1: an unreadable line fails the answer; the tab's next fetch from the same cursor gets every line once", async () => {
  const server = await inbox();
  const owed = written(server.store);
  const failed = failOnce(server.store);
  const url = `http://127.0.0.1:${server.port}/api/inbox/events?cursor=0&once=1`;
  await expect(fetch(url).then((res) => res.text())).rejects.toBeDefined();
  expect(failed()).toBe(true);
  const ids = idsOf(await (await fetch(url)).text());
  expect(ids).toEqual(owed);
});

test("the event stream: it ends before an unreadable line, before any live line; reconnecting from the last id gets the rest once", async () => {
  const server = await inbox();
  const owed = written(server.store);
  failOnce(server.store);
  const first = await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/events?cursor=0`)).text();
  const got = idsOf(first);
  // The lines before the first message's (the project's) came; the stream ended there.
  expect(got).toEqual(owed.slice(0, got.length));
  expect(got.length).toBeLessThan(owed.length);
  const res = await fetch(`http://127.0.0.1:${server.port}/api/inbox/events`, { headers: { "Last-Event-ID": String(got.at(-1) ?? 0) } });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  await until(
    async () => {
      const { value } = await reader.read();
      text += decoder.decode(value ?? new Uint8Array());
      return idsOf(text);
    },
    (ids) => got.length + ids.length >= owed.length,
    "the rest of the lines",
  );
  await reader.cancel();
  expect([...got, ...idsOf(text)]).toEqual(owed);
});

test("the phone's relay pump: it stops before an unreadable line, keeps the phone's cursor, and sends the rest once on its next pass", async () => {
  const items: Record<string, any>[] = [];
  const relay = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req, server) {
      const path = new URL(req.url).pathname;
      if (path.endsWith("/socket")) return server.upgrade(req) ? undefined : new Response(null, { status: 400 });
      if (req.method === "POST" && path === "/v1/mailboxes") return Response.json({ mailbox_id: "mbx_retry" }, { status: 201 });
      return Response.json({ sent: true });
    },
    websocket: {
      open(ws) {
        ws.send(JSON.stringify({ type: "hello", version: "1.1", devices: [{ device_id: PHONE, cursor: 0, carriage: true, apns: false, topic: false }] }));
      },
      message(_ws, text) {
        const frame = JSON.parse(String(text)) as Record<string, any>;
        if (frame.type === "item") items.push(frame);
      },
    },
  });
  cleanup.push(() => relay.stop(true));
  const dataDir = scratch();
  const store = InboxStore.open(dataDir);
  const owed = written(store);
  const failed = failOnce(store);
  const devices = InboxDevices.open(dataDir);
  const secret = randomBytes(32).toString("base64url");
  const device = devices.add({ id: PHONE, name: "Phone", platform: "ios", token: "tok_retry", secret, at: new Date().toISOString() });
  const log: string[] = [];
  const client = createInboxRelay({
    dataDir,
    store,
    devices,
    payload: (line: InboxLine) => ({ seq: line.seq, kind: line.kind, id: line.id }),
    apply: async () => new Response(null, { status: 404 }),
    url: `http://127.0.0.1:${relay.port}`,
    log: (line) => void log.push(line),
  });
  cleanup.push(() => client.stop());
  expect(await client.paired(device)).not.toBeNull();
  client.start();
  const { key } = await deriveRelayKeys(secret, PHONE);
  const seqs = async () => (await Promise.all(items.map(async (item) => JSON.parse(await decryptWithKey(item.ciphertext, key)) as { type: string; seq: number })))
    .filter((p) => p.type === "record")
    .map((p) => p.seq);
  expect(await until(seqs, (got) => got.length >= owed.length, "every line on the phone")).toEqual(owed);
  expect(failed()).toBe(true);
  expect(log.some((line) => line.includes("catch-up for"))).toBe(true);
});
