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

const experimentalWas = process.env.PLANNOTATOR_EXPERIMENTAL;
beforeAll(async () => {
  process.env.PLANNOTATOR_EXPERIMENTAL = "swarm";
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-remove-start-")));
  mkdirSync(join(root, "harbor"));
  const start = async (name: string) => {
    const dataDir = join(root, name);
    await Bun.write(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
    const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: noTailscale, launchHosts: () => [fake.host] });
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
  if (experimentalWas === undefined) delete process.env.PLANNOTATOR_EXPERIMENTAL;
  else process.env.PLANNOTATOR_EXPERIMENTAL = experimentalWas;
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
  return { thread: asked.thread_id, message, remove, removed };
}

test("an agent that would not stop stays in the thread and Remove says so; pressed again once it stops, it is stopped and gone, here and from a linked computer", async () => {
  for (const place of PLACES) {
    const { message, remove, removed } = await starting(place);
    await waitFor(`${place}: started`, async () => !!(await message()).launch?.session_ref, 30_000);
    const { session_ref: ref } = (await message()).launch!;
    fake.faults.stopFails = "It would not stop.";
    try {
      expect(await remove()).toMatchObject({ status: 400, code: "close_failed", error: "Its agent did not stop. Try again." });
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

test("removed while it still starts: Remove waits, and is refused with it still listed when it then would not stop; pressed twice, both presses say the same", async () => {
  for (const place of PLACES) for (const stops of [false, true]) {
    let go = () => {};
    fake.faults.startGate = new Promise((resolve) => (go = resolve));
    const { message, remove, removed } = await starting(place);
    const pressed = Promise.all([remove(), remove()]);
    if (!stops) fake.faults.stopFails = "It would not stop.";
    try {
      await waitFor(`${place}: called off`, async () => !!(await message()).launch!.ending_at, 30_000);
      go();
      expect((await pressed).map((one) => [place, stops, one.code ?? null, one.called_off ?? false])).toEqual([0, 1].map(() => [place, stops, stops ? null : "close_failed", stops]));
    } finally {
      delete fake.faults.stopFails;
      fake.faults.startGate = null;
    }
    const now = await message();
    expect([place, stops, !!now.launch!.deleted_at, removed().includes(now.to!.session)]).toEqual([place, stops, stops, stops]);
  }
}, 60_000);

test("an agent started here that has the words and wrote nothing yet can be removed by its name, like any other", async () => {
  for (const place of PLACES) {
    const { message, remove, removed } = await starting(place);
    await waitFor(`${place}: started`, async () => !!(await message()).launch?.session_ref, 30_000);
    const { id, to } = await message();
    b.store.recordDelivery(id, { host: to!.host, session: to!.session });
    expect(await remove()).toMatchObject({ status: 200, removal: { session: to!.session } });
    expect([place, removed()]).toEqual([place, [to!.session]]);
  }
}, 60_000);

test("another agent that read the thread since is not the new one: Remove on the new agent still stops it", async () => {
  for (const place of PLACES) {
    const { thread, message, remove } = await starting(place);
    await waitFor(`${place}: started`, async () => !!(await message()).launch?.session_ref, 30_000);
    b.store.markAgentChecked(thread);
    expect(await remove()).toMatchObject({ status: 200, called_off: true });
    expect((await message()).launch!.deleted_at).toBeTruthy();
  }
}, 60_000);

/** A new thread whose first agent is new, beside a running one in To that has taken the message already. */
async function besideOneThatHasIt(place: Place) {
  const key = `beside-${++n}`;
  const project = b.store.ensureProject({ name: "harbor", root: join(root, "harbor") });
  const { server, at } = from(place);
  const one = { launch: { agent: FAKE, project_id: project.id } };
  const sent = await post(server, `${at}/messages`, { to: one, starts: [{ label: "New Fake Agent 2", ...one }], body: `Survey the harbor, ${key}.`, idempotency_key: key });
  expect([place, sent.status, sent.error]).toEqual([place, 200, undefined]);
  const id = sent.thread_id as string;
  const tag = `ses-tag-${key}`;
  const store = b.store as unknown as { appendMessage(message: object, at: string): void };
  store.appendMessage({ ...b.store.message(id)!, tags: [{ host: "claude-code", session: tag, wakes: true }] }, new Date().toISOString());
  b.store.recordDelivery(id, { host: "claude-code", session: tag });
  return { id, launch: () => b.store.message(id)!.launch!, press: (session: string) => post(server, `${at}/threads/${id}/remove-agent`, { session, idempotency_key: crypto.randomUUID() }) };
}

test("the running agent beside it has the message, the new first agent has not: Remove stops the new one, started or still starting", async () => {
  for (const place of PLACES) {
    const started = await besideOneThatHasIt(place);
    await waitFor(`${place}: started`, async () => !!started.launch().session_ref, 30_000);
    const ref = started.launch().session_ref;
    expect(await started.press(b.store.message(started.id)!.to!.session)).toMatchObject({ status: 200, called_off: true });
    expect(fake.calls).toContain(`stop ${ref}`);

    let go = () => {};
    fake.faults.startGate = new Promise((resolve) => (go = resolve));
    const starting = await besideOneThatHasIt(place);
    const pressed = starting.press(`launch:${starting.launch().id}`);
    try {
      await waitFor(`${place}: being stopped`, async () => !!starting.launch().ending_at || !!starting.launch().deleted_at, 30_000);
    } finally {
      go();
      fake.faults.startGate = null;
    }
    expect(await pressed).toMatchObject({ status: 200, called_off: true });
    expect(starting.launch().deleted_at).toBeTruthy();
  }
}, 60_000);

test("one its words are on the way to is not stopped, so Remove never says it is gone", async () => {
  for (const place of PLACES) {
    const { message, remove, removed } = await starting(place);
    await waitFor(`${place}: started`, async () => !!(await message()).launch?.session_ref, 30_000);
    const { id } = await message();
    const holder = b.store.handover.holder;
    b.store.handover.holder = ((m) => (m.id === id ? { by: "handing", session: m.to!.session, host: m.to!.host } : holder.call(b.store.handover, m))) as typeof holder;
    try {
      expect(await remove()).toMatchObject({ status: 409, code: "agent_has_it" });
    } finally {
      b.store.handover.holder = holder;
    }
    expect([place, removed()]).toEqual([place, []]);
  }
}, 60_000);

test("the Inbox stops between a new thread and its other new agents: the same Send again starts them, each once", async () => {
  for (const place of PLACES) {
    const key = `cut-${place}`;
    const project = b.store.ensureProject({ name: "harbor", root: join(root, "harbor") });
    const { server, at } = from(place);
    const one = { launch: { agent: FAKE, project_id: project.id } };
    const send = () => post(server, `${at}/messages`, { to: one, starts: [1, 2].map((i) => ({ label: `New Fake Agent ${i + 1}`, ...one })), body: `Sound the bay, ${key}.`, idempotency_key: key });
    const { sendReply } = b.store;
    b.store.sendReply = () => {
      throw new Error("the Inbox stopped");
    };
    try {
      expect((await send()).status).not.toBe(200);
    } finally {
      b.store.sendReply = sendReply;
    }
    const id = b.store.personThreadByKey(key)!.thread_id;
    const others = () => b.store.threadMessageIds(id).flatMap((m) => b.store.message(m) ?? []).filter((m) => m.started_with);
    expect(others()).toEqual([]);
    for (let press = 0; press < 2; press++) expect(await send()).toMatchObject({ status: 200, thread_id: id });
    await waitFor(`${place}: both started`, async () => others().filter((m) => m.launch?.session_ref).length === 2, 30_000);
    expect(others().map((m) => m.started_with!.label)).toEqual(["New Fake Agent 2", "New Fake Agent 3"]);
  }
}, 60_000);
