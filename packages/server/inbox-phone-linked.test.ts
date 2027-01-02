/**
 * A paired phone on a linked computer's threads, through the real door of two real Inboxes linked both ways, each with
 * a phone of its own. What can regress: a write lost or landing twice when that computer sleeps, a refusal shown as
 * done, a route a phone may not use opening through the other computer, and an older app's list changing.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { decryptWithKey, deriveRelayKeys, encryptWithKey } from "@plannotator/core/crypto";
import { inboxMachineTags } from "@plannotator/core/inbox-types";
import { INBOX_FIRST_ID as FIRST, type InboxBoxId } from "@plannotator/shared/inbox/inbox-set";
import { inboxMarkupsDir } from "@plannotator/shared/inbox/markups";
import { readInboxUpload } from "@plannotator/shared/inbox/uploads";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer } from "./inbox";
import { doorRouteOf, doorRouteTable } from "./inbox-devices";
import { createInboxPhoneLinked, type PhoneAsk } from "./inbox-phone-linked";
import type { PeerLink } from "./inbox-peer-link";
realProcessTimeout();

type Json = Record<string, any>;
type World = Awaited<ReturnType<typeof startInboxServer>>;
type Side = { one: World; token: string; far: World; gate: ReturnType<typeof gate>; device: string };
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-phone-linked-")));
const dirs = { a: join(root, "a"), b: join(root, "b") };

/** The relay, on loopback: what each phone is pushed, still sealed. */
const pushes: { device_id: string; ciphertext: string }[] = [];
const registered = new Set<string>();
const sockets = new Set<Bun.ServerWebSocket<unknown>>();
const items: Json[] = [];
const relay = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req, server) {
    const path = new URL(req.url).pathname;
    if (path.endsWith("/socket")) return server.upgrade(req) ? undefined : new Response(null, { status: 400 });
    if (req.method === "POST" && path === "/v1/mailboxes") return Response.json({ mailbox_id: "mbx_test" }, { status: 201 });
    if (req.method === "POST" && path.endsWith("/push")) pushes.push((await req.json()) as (typeof pushes)[number]);
    if (req.method === "PUT") registered.add(path.split("/").at(-1)!);
    return Response.json({});
  },
  websocket: {
    open: (ws) => (sockets.add(ws), void ws.send(JSON.stringify({ type: "hello", version: "1.1", devices: [...registered].map((device_id) => ({ device_id, cursor: 0, carriage: true, apns: true, fcm: false, topic: true })) }))),
    close: (ws) => void sockets.delete(ws),
    message: (_ws, said) => void items.push(JSON.parse(String(said))),
  },
});
const ENV = { PLANNOTATOR_TEST_SANDBOX: "1", PLANNOTATOR_RELAY_URL: `http://127.0.0.1:${relay.port}`, PLANNOTATOR_DATA_DIR: dirs.a };
const envWas = Object.fromEntries(Object.keys(ENV).map((name) => [name, process.env[name]]));

/** The way to one computer, which can fall asleep. `way.on`: what one request meets; "cut" before it lands there, "lost" after. */
function gate(to: () => World) {
  const way: { on: ((path: string) => unknown) | null } = { on: null };
  const serve = (port: number) =>
    Bun.serve({
      hostname: "127.0.0.1",
      port,
      idleTimeout: 0,
      fetch: async (req) => {
        const url = new URL(req.url);
        const meets = await way.on?.(url.pathname);
        if (meets === "cut") return void server.stop(true) as never;
        const headers = new Headers(req.headers);
        headers.delete("host");
        const response = await fetch(`${at(to())}${url.pathname}${url.search}`, { method: req.method, headers, body: req.body, signal: req.signal, redirect: "manual", decompress: false }).catch(() => new Response(null, { status: 502 }));
        if (meets === "lost") await server.stop(true);
        return response;
      },
    });
  let server = serve(0);
  const port = server.port!;
  return { way, url: `http://127.0.0.1:${port}`, sleep: () => server.stop(true), wake: () => void (server = serve(port)), stop: () => server.stop(true) };
}

const at = (one: World) => `http://127.0.0.1:${one.port}`;
/** Everything a phone was answered, for the walk at the end. */
const answered: { path: string; text: string }[] = [];
const post = async (one: World, path: string, body: Json, headers: Record<string, string> = {}) => {
  const response = await fetch(`${at(one)}/api/inbox/${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const text = await response.text();
  if (path.startsWith("device/")) answered.push({ path, text });
  return { status: response.status, json: JSON.parse(text) as Json };
};
const window = (one: World, path: string, body: Json) => post(one, path, { serverSession: one.serverSession, ...body }, { Origin: at(one) });
let keys = 0;
const phone = (side: Side, path: string, body: Json = {}, key = `key-${++keys}`, until?: number) =>
  post(side.one, `device/${path}`, { idempotency_key: key, ...body }, { Authorization: `Bearer ${side.token}`, ...(until === undefined ? {} : { "X-Plannotator-Not-After": new Date(until).toISOString() }) });
const get = (side: Side, path: string) => fetch(`${at(side.one)}/api/inbox/device/${path}`, { headers: { Authorization: `Bearer ${side.token}` } });
const read = async (side: Side, path: string) => {
  const response = await get(side, path);
  const text = await response.text();
  answered.push({ path, text });
  return { status: response.status, size: text.length, json: JSON.parse(text) as Json };
};
const rows = (list: Json) => (list.sections as { threads: Json[] }[]).flatMap((section) => section.threads);
const upload = async (side: Side, name: string) =>
  ((await (await fetch(`${at(side.one)}/api/inbox/device/uploads?name=${name}&idempotency_key=up-${++keys}`, { method: "POST", headers: { Authorization: `Bearer ${side.token}`, "Content-Type": "text/plain" }, body: "From the phone.\n" })).json()) as Json).upload.upload_id as string;
const word = ":::question\nRetry?\n\n- [ ] Yes\n- [ ] No\n:::";
/** A thread written by an agent of `one`, with a question, a picture and a document, listed on the other computer. */
const thread = async (side: Side, name: string) => {
  const dir = join(root, `${side.far.port}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "shot.png"), PNG);
  writeFileSync(join(dir, "note.md"), "# Plan\n\nRetry twice.\n");
  writeFileSync(join(dir, "page.html"), "<!doctype html><html><head></head><body><img src='shot.png'></body></html>");
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${at(side.far)}/mcp`)));
  const sent = (await client.callTool({ name: "send_message", arguments: { project_path: dir, agent_session: `ses_${name}`, agent_name: "Claude Code", agent_host: "claude-code", subject: name, body: `Look.\n\n${word}`, attachments: ["shot.png", "note.md", "page.html"].map((file) => join(dir, file)) } })) as Json;
  await client.close();
  const id = sent.structuredContent.thread_id as string;
  await waitFor(`${name} listed`, async () => rows((await read(side, "threads?machines=1")).json).some((row) => row.thread_id === id), 15_000);
  return id;
};
const replies = (one: World, id: string) => one.store.thread(id)!.messages.filter((message) => message.author.kind === "person").map((message) => message.body.trim().split("\n")[0]);

let sides: Side[] = [];
const worlds: World[] = [];
const start = (dataDir: string) => {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxMultipleInboxes: true }));
  return startInboxServer({ dataDir, version: "0.29.64", binaryPath: null, phones: true, tailscale: () => ({ status: 1, stdout: "", stderr: "no tailscale" }), machineLinkTimings: { backoffMinMs: 50, backoffMaxMs: 200 } });
};
const own = (side: Side, subject: string) =>
  side.one.store.sendMessage({ project_id: side.one.store.ensureProject({ name: "work", root }).id, author: { kind: "agent", host: "claude-code", session: "ses_own", name: null }, subject, body: subject }).message.thread_id;
const seenThere = async (side: Side, state: "online" | "away") =>
  void (await waitFor(state, async () => {
    const list = (await read(side, "threads?machines=1")).json;
    return (list.machines.find((machine: Json) => !machine.self).state === "online") === (state === "online");
  }, 15_000));
/** The first side's own computer starts again. */
const restart = async () => {
  await worlds[0]!.stop();
  worlds[0] = await start(dirs.a);
};
beforeAll(async () => {
  Object.assign(process.env, ENV);
  const [a, b] = [await start(dirs.a), await start(dirs.b)];
  worlds.push(a, b);
  const [toA, toB] = [gate(() => worlds[0]!), gate(() => worlds[1]!)];
  const { link } = (await window(b, "machines/offer", {})).json;
  expect((await window(a, "machines/link", { link, address: toB.url, back: toA.url })).status).toBe(201);
  const pair = async (mine: number, way: ReturnType<typeof gate>): Promise<Side> => {
    const one = worlds[mine]!;
    const { code } = (await window(one, "pairing", {})).json.offer;
    const { token, device } = (await post(one, "device/pair", { code, name: "Phone", platform: "ios" })).json;
    return { get one() { return worlds[mine]!; }, get far() { return worlds[1 - mine]!; }, token, gate: way, device: device.id };
  };
  sides = [await pair(0, toB), await pair(1, toA)];
});
afterAll(async () => {
  for (const side of sides) {
    side.gate.stop();
    await side.one.stop();
  }
  await relay.stop(true);
  for (const [name, was] of Object.entries(envWas)) if (was === undefined) delete process.env[name]; else process.env[name] = was;
  // A send cut off by the stops above still writes what became of it.
  process.once("exit", () => rmSync(root, { recursive: true, force: true }));
});

test("an app that never asks for the linked computers sees none of them", async () => {
  for (const side of sides) {
    const id = await thread(side, `old-${side.one.port}`);
    const plain = (await read(side, "threads?archived=exclude&same=1&since=")).json;
    expect([rows(plain).some((row) => row.thread_id === id), plain.machines]).toEqual([false, undefined]);
    expect(JSON.stringify((await read(side, "search?q=Retry")).json)).not.toContain(id);
  }
});

test("everything a phone does on its own computer's thread lands on the linked one's", async () => {
  for (const side of sides) {
    const name = `every-${side.one.port}`;
    const id = await thread(side, name);
    const { store } = side.far;
    expect((await read(side, "health")).json.door.linked_threads).toBe(1);

    const opened = (await read(side, `threads/${id}`)).json.thread;
    const files = opened.messages[0].attachments as Json[];
    const [picture, doc, page] = ["shot.png", "note.md", "page.html"].map((file) => files.find((one) => one.name === file)!.id);
    expect(Buffer.from(await (await get(side, `attachments/${picture}/image`)).arrayBuffer()).equals(PNG)).toBe(true);
    expect((await read(side, `attachments/${doc}/view`)).status).toBe(200);
    expect((await read(side, `threads/${id}/attachments`)).json.attachments.length).toBe(3);
    const html = (await read(side, `attachments/${page}/view`)).json;
    const base = /\/api\/html-assets\/[^"'\\]+\//.exec(JSON.stringify(html))![0];
    expect([JSON.stringify(html).includes("/api/inbox/m/"), (await get(side, `${base.slice("/api/".length)}shot.png`)).status]).toEqual([false, 200]);

    const done = async (path: string, body: Json) => expect([path, await phone(side, path, body)]).toMatchObject([path, { status: 200 }]);
    const question = store.questionsOf(id)[0]!;
    // A picture in an answer, sent to the phone's own computer as it always was, is a file of the other's.
    const shot = await upload(side, "crop.txt");
    await done(`messages/${id}/picks`, { questions: [{ key: question.key, revision: question.revision, answer: { v: 1, key: question.key, kind: "single", prompt: question.prompt, selected: ["Yes"], images: [{ path: `${shot}/crop.txt`, name: "crop", kind: "file" }] } }] });
    const kept = store.questionsOf(id)[0]!.answer!.images![0]!.path;
    expect([kept.startsWith(shot), readInboxUpload(store.dir, kept.split("/")[0]!)?.name]).toEqual([false, "crop.txt"]);
    await done(`messages/${id}/reply`, { words: "Twice is enough.", uploads: [await upload(side, "log.txt")], questions: [{ key: question.key, revision: store.questionsOf(id)[0]!.revision, answer: { v: 1, key: question.key, kind: "single", prompt: question.prompt, selected: ["Yes"] } }] });
    const reply = store.thread(id)!.messages.at(-1)!;
    expect([reply.body, reply.attachments.map((file) => file.name), store.questionsOf(id)[0]!.state]).toEqual([expect.stringContaining("Twice is enough."), ["log.txt", "crop.txt"], "sent"]);

    await done(`threads/${id}/name`, { name: "Renamed" });
    await done(`threads/${id}/pin`, { pinned: true });
    await done(`threads/${id}/priority`, { priority: true });
    expect([store.thread(id)!.thread_name, store.pins().some((pin) => pin.thread_id === id), store.priorityRanking().some((one) => one.thread_id === id)]).toEqual(["Renamed", true, true]);
    await done("pins", { order: [id] });
    await done(`messages/${id}/ack`, { ack: true });
    const drawn = ((await (await fetch(`${at(side.one)}/api/inbox/device/markups?idempotency_key=draw-${++keys}`, { method: "POST", headers: { Authorization: `Bearer ${side.token}`, "Content-Type": "image/png" }, body: PNG })).json()) as Json).path as string;
    await done("annotations", { attachment_id: doc, version: "current", annotation: { id: `an-${name}`, blockId: "b", startOffset: 0, endOffset: 2, type: "COMMENT", text: "Why twice?", originalText: "Pl", createdA: 1, images: [{ path: drawn, name: "sketch" }] } });
    // A comment made there, known here only from what the phone read.
    const theirs = await window(side.far, "annotations", { attachment_id: doc, version: "current", annotation: { id: `their-${name}`, blockId: "b", startOffset: 0, endOffset: 2, type: "COMMENT", text: "Mine", originalText: "Pl", createdA: 1 } });
    expect(theirs.status).toBe(200);
    await read(side, `threads/${id}/attachments`);
    await done(`annotations/their-${name}/remove`, {});
    expect(readdirSync(inboxMarkupsDir(store.dir))).toEqual([basename(drawn)]);
    await done(`annotations/an-${name}/remove`, {});
    await done(`threads/${id}/snooze`, { until: new Date(Date.now() + 9e6).toISOString() });
    expect(store.snoozedThreads().has(id)).toBe(true);
    await done(`threads/${id}/snooze`, { until: null });

    // One move of a thread of each computer: each does its own part, and one Undo takes both back.
    const project = side.one.store.ensureProject({ name: "work", root: root });
    const own = side.one.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_own", name: null }, subject: "Own", body: "Own" }).message.thread_id;
    const made = (await phone(side, "inboxes", { name: name, colour: "blue" })).json.id as InboxBoxId;
    await waitFor("the new Inbox there", () => store.inboxes.places.named(name) !== undefined, 15_000);
    const inboxes = () => [side.one.store.inboxes.inboxOf(own), store.inboxes.inboxOf(id)];
    const moved = (await phone(side, "threads/inbox", { items: [{ id: own, after: null }, { id, after: null }], inbox: made, move: `move-${name}` })).json;
    expect([moved.moved.map((one: Json) => one.id).sort(), moved.skipped, inboxes()]).toEqual([[own, id].sort(), [], [made, made]]);
    await done("threads/inbox", { undo: `move-${name}`, move: `undo-${name}` });
    expect(inboxes()).toEqual([FIRST, FIRST]);

    await done(`messages/${id}/resolve`, { resolved: true });
    expect(store.message(id)!.resolved_at).not.toBeNull();
    await done(`threads/${id}/delete`, {});
    expect(store.thread(id)).toBeNull();
  }
});

test("the merged list answers short while nothing changed, and its next read has a change made on the other computer", async () => {
  const [side] = sides as [Side];
  const id = await thread(side, "delta");
  const list = (since = "") => read(side, `threads?machines=1&archived=exclude&same=1&since=${since}`);
  expect((await list((await read(side, "threads?archived=exclude&same=1&since=")).json.list_version)).json.sections).toBeDefined();
  let whole = await list();
  let same = whole;
  await waitFor("the list at rest", async () => {
    same = await list(whole.json.list_version);
    if (same.json.delta?.rows.length === 0) return true;
    whole = await list();
  }, 15_000);
  expect([same.json.sections, same.size < whole.size / 2]).toEqual([undefined, true]);
  expect((await read(side, "projects?machines=1")).json.projects.some((project: Json) => project.machine === side.far.store.inboxes.self)).toBe(true);
  for (const path of ["projects", "threads/archived", "search"]) expect([path, JSON.stringify((await read(side, `${path}?machines=1&q=Retry`)).json).includes(side.gate.url.slice(7))]).toEqual([path, false]);
  expect(whole.json.machines.every((machine: Json) => !("address" in machine) && !("reason" in machine))).toBe(true);

  side.far.store.renameThread(id, "Changed there");
  await waitFor("the change in the next read", async () => {
    const { json } = await list(whole.json.list_version);
    return JSON.stringify(json).includes("Changed there");
  }, 15_000);
});

test("while the other computer sleeps a write waits, says so, and lands once; a file is refused, not held", async () => {
  for (const side of sides) {
    const id = await thread(side, `sleep-${side.one.port}`);
    const project = side.one.store.ensureProject({ name: "work", root });
    const own = side.one.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_own", name: null }, subject: "Own", body: "Own" }).message.thread_id;
    const stop = new AbortController();
    const stream = await fetch(`${at(side.one)}/api/inbox/device/events?machines=1`, { headers: { Authorization: `Bearer ${side.token}` }, signal: stop.signal });
    let heard = "";
    void (async () => {
      for await (const part of stream.body!) heard += new TextDecoder().decode(part);
    })().catch(() => {});
    await side.gate.sleep();
    await waitFor("asleep", async () => (await read(side, "threads?machines=1")).json.machines.find((machine: Json) => !machine.self).state !== "online", 15_000);

    const say = () => phone(side, `messages/${id}/reply`, { words: "Once." }, `once-${id}`);
    const first = await say();
    expect(first).toMatchObject({ status: 202, json: { outbox: { state: "queued" }, machine: { id: side.far.store.inboxes.self } } });
    expect((await say()).status).toBe(202);
    const order = () => phone(side, "grid/seen", { seen: [{ thread: own, through: 1, at: 1 }, { thread: id, through: 1, at: 1 }] }, `seen-${id}`);
    expect((await order()).status).toBe(202);
    expect(await phone(side, `messages/${id}/reply`, { words: "A late one" }, `late-${id}`)).toMatchObject({ status: 202 });
    expect((await phone(side, "annotations", { attachment_id: side.far.store.message(id)!.attachments[0]!.id, version: "current", annotation: {} })).status).not.toBe(200);
    expect(replies(side.far, id)).toEqual([]);

    side.gate.wake();
    await waitFor("landed", () => replies(side.far, id).length === 2, 20_000);
    const settled = await say();
    expect([settled.status, (await say()).status, (await order()).status]).toEqual([200, 200, 200]);
    expect(replies(side.far, id)).toEqual(["Once.", "A late one"]);
    await waitFor("the phone's stream told", () => /event: outbox\ndata: .*"state":"delivered"/.test(heard) && heard.includes("event: machine\n"), 10_000);
    expect([heard.includes('"words"'), heard.includes('"address"')]).toEqual([false, false]);
    stop.abort();
  }
});

test("what a phone may not do here it may not do there, and a removed phone stops at once", async () => {
  const [side] = sides as [Side];
  const id = await thread(side, "closed");
  const there = side.far.store.inboxes.self;
  // No route of a linked computer's only is also read as a phone's, whatever its words.
  const machineOnly = doorRouteTable().filter((row) => row.grant === "machine");
  for (const row of machineOnly) {
    const path = row.route.replace(/:\w+/g, id);
    expect([row.name, doorRouteOf(row.method, path)?.grant ?? "machine"]).toEqual([row.name, "machine"]);
    const answer = row.method === "GET" ? await get(side, `${path}?machine=${there}`) : await fetch(`${at(side.one)}/api/inbox/device/${path}?machine=${there}&idempotency_key=no-${++keys}`, { method: "POST", headers: { Authorization: `Bearer ${side.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ idempotency_key: `no-${keys}` }) });
    expect([row.name, answer.status]).toEqual([row.name, 404]);
  }
  for (const path of ["threads", "health", "projects", "search"]) expect([path, (await get(side, `${path}?machine=${there}`)).status]).toEqual([path, 422]);
  for (const path of ["inboxes", "inboxes/order", "pins", "threads/inbox"]) expect([path, (await phone(side, `${path}?machine=${there}`)).status]).toEqual([path, 422]);
  expect((await get(side, `m/${there}/threads/${id}`)).status).toBe(404);
  for (const path of ["sessions", `threads/${id}`]) expect([path, (await get(side, `${path}?machine=..%2F..%2Fsettings%3Fx`)).status]).toEqual([path, 400]);
  const project = side.far.store.thread(id)!.messages[0]!.project_id;
  expect(await phone(side, "messages", { to: { launch: { agent: "claude-code", project_id: project, trust: "x" } }, body: "Start" })).toMatchObject({ status: 403, json: { code: "window_only" } });

  const { code } = (await window(side.one, "pairing", {})).json.offer;
  const second: Side = { ...side, token: (await post(side.one, "device/pair", { code, name: "Old phone", platform: "ios" })).json.token };
  expect((await phone(second, `threads/${id}/pin`, { pinned: true })).status).toBe(200);
  expect((await phone(second, "revoke")).status).toBe(200);
  expect([(await phone(second, `messages/${id}/reply`, { words: "Gone" })).status, (await get(second, `threads/${id}`)).status, replies(side.far, id)]).toEqual([401, 401, []]);
});

test("a question on the linked computer pushes to a phone whose app reads its threads, and to no other", async () => {
  const [side] = sides as [Side];
  const { code } = (await window(side.one, "pairing", {})).json.offer;
  const paired = (await post(side.one, "device/pair", { code, name: "New phone", platform: "ios" })).json;
  const { token, device, secret } = paired;
  const reader: Side = { ...side, token, device: device.id };
  const { code: again } = (await window(side.one, "pairing", {})).json.offer;
  const old = (await post(side.one, "device/pair", { code: again, name: "Older app", platform: "ios" })).json;
  await waitFor("both on the relay", () => registered.has(device.id) && registered.has(old.device.id), 5_000);
  await read(reader, "threads?machines=1");

  const from = pushes.length;
  const id = await thread(side, "pushed");
  await waitFor("the push", () => pushes.slice(from).some((push) => push.device_id === device.id), 10_000);
  const { key, upKey } = await deriveRelayKeys(secret, device.id);
  const summary = JSON.parse(await decryptWithKey(pushes.slice(from).find((push) => push.device_id === device.id)!.ciphertext, key)) as Json;
  expect(summary).toMatchObject({ kind: "question", thread_id: id, subject: "pushed" });
  expect(summary.badge).toBeGreaterThan(0);
  expect(pushes.slice(from).filter((push) => push.device_id === device.id).length).toBe(1);
  expect(pushes.slice(from).some((push) => push.device_id === old.device.id)).toBe(false);

  // The same reads and writes as sealed commands up the relay.
  const command = async (method: string, path: string, body?: Json) => {
    const commandId = `cmd_${++keys}`;
    const ciphertext = await encryptWithKey(JSON.stringify({ v: 1, id: commandId, method, path: `/api/inbox/device/${path}`, body }), upKey);
    for (const socket of sockets) socket.send(JSON.stringify({ type: "command", device_id: device.id, id: commandId, ciphertext }));
    return waitFor("the result", async () => {
      for (const item of items.filter((one) => one.type === "item" && one.device_id === device.id)) {
        const opened = JSON.parse(await decryptWithKey(item.ciphertext, key)) as Json;
        if (opened.id === commandId) return opened;
      }
    }, 10_000);
  };
  const list = await command("GET", "threads?machines=1&archived=exclude&same=1&since=");
  expect([list.status, Buffer.from(list.body_b64, "base64").toString().includes(id)]).toEqual([200, true]);
  expect((await command("POST", `threads/${id}/pin`, { idempotency_key: "by-relay", pinned: true })).status).toBe(200);
  expect(side.far.store.pins().some((pin) => pin.thread_id === id)).toBe(true);
});

test("a write with a time never lands after it, and one whose answer was lost is asked about, not denied", async () => {
  const [side] = sides as [Side];
  const id = await thread(side, "timed");
  const pinned = () => side.far.store.pins().some((pin) => pin.thread_id === id);
  const pin = (key: string, until: number) => phone(side, `threads/${id}/pin`, { pinned: true }, key, until);
  const gone = Date.now() - 3_600_000;
  // In time when this computer took it, too late once it reached the other.
  side.gate.way.on = (path) => (path.endsWith("/pin") ? Bun.sleep(2_500) : null);
  expect(await pin("slow", Date.now() - 4_000)).toMatchObject({ status: 410, json: { code: "command_expired" } });
  expect(pinned()).toBe(false);

  for (const meets of ["cut", "lost"]) {
    side.gate.way.on = (path) => (path.endsWith("/pin") ? meets : null);
    const first = await pin(meets, Date.now() + 60_000);
    expect([meets, first.status, first.json.code, JSON.stringify(first.json).includes("Nothing was sent")]).toEqual([meets, 504, "machine_unanswered", false]);
    expect([meets, pinned()]).toEqual([meets, meets === "lost"]);
    side.gate.way.on = null;
    await seenThere(side, "away");
    expect([meets, (await pin(meets, gone)).status]).toEqual([meets, 504]);
    side.gate.wake();
    await seenThere(side, "online");
    if (meets === "lost") {
      await restart();
      await seenThere(side, "online");
    }
    expect([meets, (await pin(meets, gone)).status]).toEqual([meets, meets === "lost" ? 200 : 410]);
  }
  expect((await pin("never-sent", gone)).status).toBe(410);

  // Files go with a write that has a time too, though no outbox entry carries them.
  const reply = await phone(side, `messages/${id}/reply`, { words: "With a log.", uploads: [await upload(side, "timed.txt")] }, "timed-reply", Date.now() + 60_000);
  expect([reply.status, side.far.store.thread(id)!.messages.at(-1)!.attachments.map((file) => file.name)]).toEqual([200, ["timed.txt"]]);
});

test("a write of several threads after a restart: refused while one is unknown, done once, and its Undo finds both", async () => {
  const [side] = sides as [Side];
  const id = await thread(side, "several");
  const [x, y] = [own(side, "X"), own(side, "Y")];
  for (const one of [x, y, id]) expect((await phone(side, `threads/${one}/pin`, { pinned: true })).status).toBe(200);
  const order = () => side.one.store.pins().map((pin) => pin.thread_id).filter((one) => one === x || one === y);
  const made = (await phone(side, "inboxes", { name: "several", colour: "blue" })).json.id as InboxBoxId;
  await waitFor("the new Inbox there", () => side.far.store.inboxes.places.named("several") !== undefined, 15_000);
  const inboxes = () => [side.one.store.inboxes.inboxOf(x), side.far.store.inboxes.inboxOf(id)];

  await side.gate.sleep();
  await seenThere(side, "away");
  const arrange = () => phone(side, "pins", { order: [y, x, id] }, "arrange");
  expect([(await arrange()).status, order()]).toEqual([202, [y, x]]);
  expect((await window(side.one, "pins", { order: [x, y] })).status).toBe(200);
  await restart();
  // This computer has no list of the other one now: what it held for it is still known, a new write's thread is not.
  expect([(await arrange()).status, order()]).toEqual([202, [x, y]]);
  const move = () => phone(side, "threads/inbox", { items: [{ id: x, after: null }, { id, after: null }], inbox: made, move: "move-several" }, "move", Date.now() + 60_000);
  for (const [path, body] of [["grid/seen", { seen: [{ thread: id, through: 1, at: 1 }] }], ["pins", { order: [id, x] }]] as const) expect([path, await phone(side, path, body)]).toMatchObject([path, { status: 503, json: { code: "machine_offline" } }]);
  expect([(await move()).status, inboxes()]).toEqual([503, [FIRST, FIRST]]);

  side.gate.wake();
  await seenThere(side, "online");
  await waitFor("the order landed", async () => (await arrange()).status === 200, 15_000);
  expect(order()).toEqual([x, y]);
  expect([(await move()).status, inboxes()]).toEqual([200, [made, made]]);
  await restart();
  await seenThere(side, "online");
  const undone = await phone(side, "threads/inbox", { undo: "move-several", move: "undo-several" });
  expect([undone.status, undone.json.moved.length, inboxes()]).toEqual([200, 2, [FIRST, FIRST]]);
});

test("a phone tags a thread on either computer, by name or by the id its list has, awake or asleep", async () => {
  for (const side of sides) {
    const word = `tag-${side.one.port}`;
    const id = await thread(side, word);
    const mine = own(side, word);
    const made = async (one: World, name: string) => (await window(one, "initiatives", { name })).json.initiative.id as string;
    const named = (one: World, of: string) => one.store.threadTags(of).map((tag) => one.store.shownTags().find((each) => each.id === tag)!.name).sort();
    const list = async () => (await read(side, "threads?machines=1")).json;
    const tag = (of: string, body: Json, key?: string) => phone(side, `threads/${of}/tags`, body, key);

    // A new name makes the tag there, and the answer's id is the one the phone's list has.
    const fresh = await tag(id, { name: `${word} new`, on: true });
    expect([fresh.status, named(side.far, id)]).toEqual([200, [`${word} new`]]);
    // One only this computer has, by its id, on the other's thread; and the answer names it by that id.
    const here = await made(side.one, `${word} here`);
    const both = await tag(id, { tag: here, on: true });
    expect([both.status, both.json.tags.includes(here), named(side.far, id)]).toEqual([200, true, [`${word} here`, `${word} new`]]);
    const shown = await list();
    expect(rows(shown).find((row) => row.thread_id === id)!.tags.sort()).toEqual([...both.json.tags].sort());
    expect(shown.tags.find((one: Json) => one.id === here).machines[side.far.store.inboxes.self]).toBeDefined();
    // One only the other computer has, on a thread here.
    await made(side.far, `${word} there`);
    const theirs = await waitFor("its tag listed", async () => (await list()).tags.find((one: Json) => one.name === `${word} there`)?.id as string | undefined, 15_000);
    expect([(await tag(mine, { tag: theirs, on: true })).status, named(side.one, mine)]).toEqual([200, [`${word} there`]]);
    expect([(await tag(id, { tag: here, on: false })).status, named(side.far, id)]).toEqual([200, [`${word} new`]]);

    await side.gate.sleep();
    await seenThere(side, "away");
    const late = () => tag(id, { tag: here, on: true }, `tag-late-${id}`);
    expect([(await late()).status, named(side.far, id)]).toEqual([202, [`${word} new`]]);
    side.gate.wake();
    await seenThere(side, "online");
    const landed = await waitFor("the tag landed", async () => {
      const now = await late();
      return now.status === 200 ? now : undefined;
    }, 15_000);
    expect([landed.json.tags.includes(here), named(side.far, id)]).toEqual([true, [`${word} here`, `${word} new`]]);

    expect(await tag(id, { tag: "ini_01K70000000000000000000099", on: true })).toMatchObject({ status: 404, json: { code: "initiative_not_found" } });
    const project = side.far.store.thread(id)!.messages[0]!.project_id;
    for (const path of [`initiatives/${here}`, `projects/${project}/tags`]) expect([path, await phone(side, path, { name: "No", on: true })]).toMatchObject([path, { status: 404, json: { code: "device_route_not_found" } }]);
  }
});

test("a phone reads the saved reactions, nothing else of the settings, and saves none", async () => {
  for (const side of sides) {
    const emoji = side === sides[0] ? "🚀" : "🎉";
    expect((await window(side.one, "settings", { reaction_change: { op: "add", emoji } })).status).toBe(200);
    const { json } = await read(side, "reactions");
    expect([Object.keys(json).sort(), json.reactions.find((one: Json) => one.emoji === emoji), json.reactions_rev > 0]).toEqual([["reactions", "reactions_rev"], { emoji }, true]);
    expect((await read(side, "health")).json.door.routes).toEqual(expect.arrayContaining(["GET reactions", "POST threads/:id/tags"]));
    for (const path of ["reactions", "settings"]) expect([path, (await phone(side, path, { reaction_change: { op: "remove", emoji } })).status]).toEqual([path, 404]);
  }
});

test("no answer a phone gets says how a linked computer is reached", async () => {
  const [side] = sides as [Side];
  const id = await thread(side, "walked");
  const there = side.far.store.inboxes.self;
  const file = side.far.store.message(id)!.attachments[0]!.id;
  const from = answered.length;
  const raw = async (path: string) => {
    const response = await fetch(`${at(side.one)}/api/inbox/device/${path}`, { method: "POST", headers: { Authorization: `Bearer ${side.token}`, "Content-Type": "image/png" }, body: PNG });
    answered.push({ path, text: await response.text() });
    return response.status;
  };
  const sweep = async () => {
    for (const row of doorRouteTable()) {
      if (row.grant === "machine" || row.route === "events" || row.route === "revoke") continue;
      const path = row.route.replace(/^(attachments)\/:\w+/, `$1/${file}`).replace(/:\w+/g, id);
      for (const query of ["", `?machine=${there}`, "?machines=1"]) {
        if (row.method !== "GET") await (/^(uploads|markups)$/.test(path) ? raw(`${path}?name=a.png&idempotency_key=w-${++keys}${query.replace("?", "&")}`) : phone(side, `${path}${query}`));
        else answered.push({ path: `${path}${query}`, text: await (await get(side, `${path}${query}`)).text() });
      }
    }
  };
  await sweep();
  expect(await raw(`uploads?name=a.png&idempotency_key=w-up&machine=${there}`)).toBe(200);
  const kept = await thread(side, "walked-asleep");
  await side.gate.sleep();
  await seenThere(side, "away");
  expect(await raw(`uploads?name=a.png&idempotency_key=w-down&machine=${there}`)).toBe(503);
  expect((await phone(side, `threads/${kept}/pin`, { pinned: true })).status).toBe(202);
  await sweep();
  side.gate.wake();
  await seenThere(side, "online");

  const told = new Set(["id", "name", "self", "state", "since", "version", "waiting", "snoozes", "marks", "launch", "message_deletions"]);
  const machines = new Set(worlds.map((world) => world.store.inboxes.self));
  const wrong: string[] = [];
  const walk = (path: string, value: unknown): void => {
    if (!value || typeof value !== "object") return;
    if (!Array.isArray(value)) {
      const more = Object.keys(value).filter((name) => name === "both_ways" || name === "address" || (machines.has((value as Json).id) && !told.has(name)));
      if (more.length > 0) wrong.push(`${path}: ${more}`);
    }
    for (const one of Object.values(value)) walk(path, one);
  };
  for (const { path, text } of answered) {
    if (/^[[{]/.test(text)) walk(path, JSON.parse(text));
    if (text.includes(side.gate.url.slice(7))) wrong.push(`${path}: its address`);
  }
  expect([answered.length - from > 200, wrong]).toEqual([true, []]);
}, 120_000);

test("what two computers claim goes to neither, and what an older one left alone is never told as done", async () => {
  const peer = (id: string) => ({ id, state: "online", list: { cursor: 7, rows: [], projects: [], agents: null }, row: () => ({}) }) as unknown as PeerLink;
  const peers = [peer("ibx_B"), peer("ibx_C")];
  const sent: string[] = [];
  const linked = createInboxPhoneLinked({ storeDir: root, selfId: () => "ibx_A", peers: () => peers, nameOf: () => "Mini", holds: () => false, liveHere: () => false, held: () => null, heldWrites: () => [], dismiss: () => {}, find: async () => null, tags: () => inboxMachineTags("ibx_A", [], []) });
  const ask = (said: Response): PhoneAsk => async (path, _search, body) => (sent.push(`${path} ${body}`), said);
  const write = async (said: Response, body: Json = {}) => {
    const { response } = await linked.write("threads/msg_X/read", new URL("http://x/"), { idempotency_key: "k", ...body }, true, async () => Response.json({}, { status: 404 }), ask(said), null, "dev_1");
    return [response.status, ((await response.json()) as Json).code];
  };
  expect([await write(Response.json({})), sent]).toEqual([[409, "machine_conflict"], []]);
  peers.pop();
  // The machine is part of the address the request goes on to: only a linked computer's exact id.
  for (const machine of ["../control", "../settings?x=", "ibx_Z", ""]) expect(linked.read("sessions", new URL(`http://x/?machine=${encodeURIComponent(machine)}`), true, async () => Response.json({}), ask(Response.json({})))).rejects.toThrow("No linked computer");
  // The accounts another computer's super threads read from are its settings.
  expect(linked.read("super/sources/github/status", new URL("http://x/?machine=ibx_B"), true, async () => Response.json({}), ask(Response.json({})))).rejects.toThrow("not taken here");
  expect(await write(Response.json({ error: "No such route.", code: "device_route_not_found" }, { status: 404 }))).toEqual([404, "device_route_not_found"]);
  expect(await write(Response.json({ thread: {}, skipped: "thread_moved_on" }))).toEqual([409, "thread_moved_on"]);
});

test("two that claim one id stay two, a lost write says it may have landed, and a folder's trust is not a phone's", async () => {
  const row = (id: string) => ({ id, state: "online", list: { cursor: 7, rows: [], projects: [], agents: null }, row: () => undefined }) as unknown as PeerLink;
  const peers = [row("ibx_B"), row("ibx_C")];
  const sent: string[] = [];
  let held: unknown = null;
  const linked = createInboxPhoneLinked({ storeDir: join(root, "a", "inbox"), selfId: () => "ibx_A", peers: () => peers, nameOf: () => "Mini", holds: () => false, liveHere: () => false, held: () => held as never, heldWrites: () => [], dismiss: () => {}, find: async () => null, tags: () => inboxMachineTags("ibx_A", [], []) });
  let said = () => Response.json({});
  const ask: PhoneAsk = async (path) => (sent.push(path), said());
  const write = async () => {
    const { response } = await linked.write("messages/msg_X/ack", new URL("http://x/"), { idempotency_key: "k", ack: true }, true, async () => Response.json({}, { status: 404 }), ask, null, "dev_1");
    return [response.status, ((await response.json()) as Json).code];
  };
  for (const machine of ["ibx_B", "ibx_C", "ibx_B"]) linked.pushed(machine, { thread_id: "msg_X", message_id: "msg_X" });
  expect([await write(), sent]).toEqual([[409, "machine_conflict"], []]);
  peers.pop();
  expect([await write(), sent]).toEqual([[200, undefined], ["/api/inbox/m/ibx_B/messages/msg_X/ack"]]);

  said = () => Response.json({ outbox: {} }, { status: 202, headers: { "X-Plannotator-Outbox": "dropped" } });
  for (const left of [true, false]) {
    held = { state: "dropped", left, body: {}, answer: null };
    expect([left, await write()]).toEqual([left, [409, left ? "may_have_been_delivered" : "not_delivered"]]);
  }
  said = () => Response.json({ launch: { agents: [{ agent: "claude-code", scratch_trusted: true, untrusted: { prj_1: { folder: "/work" } } }] } });
  expect(await (await linked.read("sessions", new URL("http://x/?machine=ibx_B"), true, async () => Response.json({}), ask)).json()).toEqual({ launch: { agents: [{ agent: "claude-code", scratch_trusted: true }] } });
});

/** Two threads here, one on ibx_B, and how often this computer did its own part. */
const split = (name: string) => {
  const peer = { id: "ibx_B", state: "online", version: "0.29.64", list: { cursor: 7, rows: [], projects: [], agents: null }, row: (id: string) => (id === "msg_far" ? {} : undefined), refreshList: async () => {} } as unknown as { -readonly [K in keyof PeerLink]: PeerLink[K] };
  const peers = [peer];
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const open = () => createInboxPhoneLinked({ storeDir: dir, selfId: () => "ibx_A", peers: () => peers, nameOf: () => "Mini", holds: (_kind, id) => id.startsWith("msg_here"), liveHere: () => false, held: () => null, heldWrites: () => [], dismiss: () => {}, find: async () => null, tags: () => inboxMachineTags("ibx_A", [], []) });
  const world = { peer, peers, linked: open(), here: 0, asked: [] as string[], far: () => Response.json({ pins: ["far"] }), restart: () => void (world.linked = open()) };
  const send = async (route: string, body: Json, until: string | null, device = "dev_1") => {
    const ask: PhoneAsk = async (_path, _search, sent) => (world.asked.push(JSON.parse(sent!).idempotency_key), world.far());
    const { response, record } = await world.linked.write(route, new URL("http://x/"), { idempotency_key: "k", ...body }, true, async () => ((world.here += 1), Response.json({ pins: [`here ${world.here}`] })), ask, until, device);
    return { status: response.status, record, json: (await response.json()) as Json };
  };
  return Object.assign(world, { send, pins: (until: string | null = null, device?: string) => send("pins", { order: ["msg_here", "msg_far"] }, until, device) });
};
const soon = () => new Date(Date.now() + 60_000).toISOString();
const offline = () => Response.json({ error: "Away.", code: "machine_offline" }, { status: 503 });

test("the rest of a split write stays owed after a restart, and this computer's part runs once", async () => {
  const world = split("owed");
  const { list, row } = world.peer;
  world.far = offline;
  expect(await world.pins(soon())).toMatchObject({ status: 503, json: { code: "partly_done" } });
  Object.assign(world.peer, { state: "unreachable", list: null, row: () => undefined });
  world.restart();
  const again = await world.pins(soon());
  expect([again.status, again.record, again.json.error.includes("Nothing was sent"), world.here]).toEqual([503, false, false, 1]);
  Object.assign(world.peer, { state: "online", list, row });
  world.far = () => Response.json({ pins: ["far"] });
  expect([await world.pins(soon()), world.here, world.asked.at(-1)]).toEqual([{ status: 200, record: true, json: { pins: ["here 1", "far"] } }, 1, "k:ibx_B"]);
});

test("a split write asked again once the other computer is unlinked does not run here twice", async () => {
  for (const left of [0, 1]) {
    const world = split(`unlinked-${left}`);
    world.far = offline;
    expect((await world.pins(soon())).status).toBe(503);
    world.peers.pop();
    if (left) world.peers.push({ ...world.peer, id: "ibx_C", row: () => undefined } as never);
    expect([left, (await world.pins(soon())).json, world.here]).toEqual([left, { pins: ["here 1"] }, 1]);
  }
});

test("past its time a write is asked about only where the time is known", async () => {
  const world = split("older");
  const pin = (until: string) => world.send("threads/msg_far/pin", { pinned: true }, until);
  world.far = () => Response.json({ code: "machine_unanswered" }, { status: 504 });
  expect((await pin(soon())).status).toBe(504);
  world.far = () => Response.json({});
  for (const [version, status, asked] of [["0.29.0", 504, 1], [null, 504, 1], ["0.29.1", 200, 2]] as const) {
    Object.assign(world.peer, { version });
    expect([version, (await pin("2020-01-01T00:00:00.000Z")).status, world.asked.length]).toEqual([version, status, asked]);
  }
});

test("two phones with one key each have their own write", async () => {
  const world = split("phones");
  await world.pins(soon(), "dev_1");
  expect([(await world.pins(soon(), "dev_2")).json.pins[0], world.here]).toEqual(["here 2", 2]);
  expect([world.linked.went("pins", "k", "dev_2"), world.linked.went("pins", "k", "dev_3")]).toEqual([true, false]);
});
