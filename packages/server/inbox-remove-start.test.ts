/**
 * Remove on an agent a message here started that has no words yet, on two linked Inboxes with the launch engine's fake
 * host. What regresses if this fails: an agent that would not stop leaves the thread and runs on, listed nowhere.
 */
import "../../tests/setup/sandbox-data-dir";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxMessageWire } from "@plannotator/core/inbox-types";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { removeOnceFree } from "../../tests/helpers/fake-program";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer, type InboxServer } from "./inbox";
realProcessTimeout();

type Json = Record<string, any>;
const noTailscale: TailscaleRunner = () => ({ status: 1, stdout: "", stderr: "tailscale: not here" });
const fake = fakeLaunchHost();
/** A start waits on it: Remove is pressed while the agent still starts. */
let gate: Promise<void> | null = null;
const host = { ...fake.host, start: async (...args: Parameters<typeof fake.host.start>) => (await gate, fake.host.start(...args)) };
const servers: InboxServer[] = [];
let root = "";
let a: InboxServer;
let b: InboxServer;
let B = "";

const url = (server: InboxServer, path: string) => `http://127.0.0.1:${server.port}${path}`;
const getJson = async (server: InboxServer, path: string) => (await (await fetch(url(server, path))).json()) as Json;
const post = async (server: InboxServer, path: string, body: Json) => {
  const res = await fetch(url(server, path), { method: "POST", headers: { "Content-Type": "application/json", Origin: url(server, "") }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
  return { status: res.status, ...((await res.json()) as Json) } as Json;
};
const PLACES = ["own", "linked"] as const;
type Place = (typeof PLACES)[number];
const from = (place: Place) => (place === "own" ? { server: b, at: "/api/inbox" } : { server: a, at: `/api/inbox/m/${B}` });

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-remove-start-")));
  mkdirSync(join(root, "harbor"));
  const start = async (name: string) => {
    const dataDir = join(root, name);
    await Bun.write(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
    const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: noTailscale, launchHosts: () => [host] });
    servers.push(server);
    return server;
  };
  a = await start("a");
  b = await start("b");
  const offer = await post(b, "/api/inbox/machines/offer", {});
  expect((await post(a, "/api/inbox/machines/link", { link: offer.link, address: url(b, ""), back: url(a, "") })).status).toBe(201);
  B = offer.machine.id;
  await waitFor("b is online", async () => ((await getJson(a, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === B)?.state === "online", 30_000);
});
afterAll(async () => {
  for (const server of servers) server.stop();
  await removeOnceFree(root);
});

let n = 0;
/** A reply to a busy agent that starts one more. */
async function starting(place: Place) {
  const key = `remove-${++n}`;
  const project = b.store.ensureProject({ name: "harbor", root: join(root, "harbor") });
  const asked = b.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `ses-${key}`, name: "Claude Code" }, body: "Ship it?", wakes: true, idempotency_key: key }).message;
  const { server, at } = from(place);
  const sent = await post(server, `${at}/messages/${asked.id}/reply`, { words: "Yes. @New Fake Agent write the notes.", idempotency_key: key, starts: [{ label: "New Fake Agent", launch: { agent: FAKE, project_id: project.id } }], seen_through_seq: Number.MAX_SAFE_INTEGER });
  expect([place, sent.status, sent.error]).toEqual([place, 200, undefined]);
  const message = async () => ((await getJson(b, `/api/inbox/threads/${asked.thread_id}`)).thread.messages as InboxMessageWire[]).find((m) => m.started_with)!;
  const remove = async (session?: string) => post(server, `${at}/threads/${asked.thread_id}/remove-agent`, { session: session ?? (await message()).to!.session, idempotency_key: crypto.randomUUID() });
  const removed = () => [...b.store.removedFrom(asked.thread_id).keys()];
  return { message, remove, removed };
}

test("an agent that would not stop stays in the thread and Remove says so; pressed again once it stops, it is stopped and gone, here and from a linked computer", async () => {
  for (const place of PLACES) {
    const { message, remove, removed } = await starting(place);
    await waitFor(`${place}: started`, async () => !!(await message()).launch?.session_ref, 30_000);
    const { session_ref: ref } = (await message()).launch!;
    fake.faults.stopFails = "It would not stop.";
    try {
      expect(await remove()).toMatchObject({ status: 502, code: "close_failed", error: "Its agent did not stop. Try again." });
    } finally {
      delete fake.faults.stopFails;
    }
    expect([place, (await message()).launch!.deleted_at ?? null, removed()]).toEqual([place, null, []]);
    expect(b.store.pendingReplies((await message()).to!.session).map((m) => m.id)).toEqual([(await message()).id]);
    expect(await remove()).toMatchObject({ status: 200, called_off: true });
    expect(fake.calls.slice(-3)).toContain(`remove ${ref}`);
    expect((await message()).launch!.deleted_at).toBeTruthy();
  }
}, 60_000);

test("removed while it still starts, and it would not stop once it had: it is listed again, never running out of sight", async () => {
  for (const place of PLACES) {
    let go = () => {};
    gate = new Promise((resolve) => (go = resolve));
    const { message, remove, removed } = await starting(place);
    expect(await remove()).toMatchObject({ status: 200, called_off: true });
    fake.faults.stopFails = "It would not stop.";
    try {
      go();
      gate = null;
      await waitFor(`${place}: listed again`, async () => !(await message()).launch!.deleted_at, 30_000);
    } finally {
      delete fake.faults.stopFails;
    }
    const now = await message();
    expect([place, !!now.launch!.session_ref, removed().includes(now.to!.session)]).toEqual([place, true, false]);
  }
}, 60_000);
