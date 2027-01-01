/**
 * Several Inboxes from a paired phone, through the real door of two real Inboxes linked both ways. What can regress: a
 * phone refused, or told of routes this computer does not answer; a retry over a slow relay making a second Inbox or
 * moving twice; `order` read as an Inbox's id; the phone's change not reaching the windows or the linked computer; an
 * agent getting in beside the phone.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeInboxAgentPairing } from "@plannotator/shared/inbox/agent-pairing";
import { INBOX_FIRST_ID as FIRST, type InboxBoxId } from "@plannotator/shared/inbox/inbox-set";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer } from "./inbox";
realProcessTimeout();

type Json = Record<string, any>;
type World = Awaited<ReturnType<typeof startInboxServer>>;
type Answer = { status: number; json: Json; replayed: boolean };
const ROUTES = ["POST threads/inbox", "POST inboxes", "POST inboxes/order", "POST inboxes/:id"];
const ENV = { PLANNOTATOR_TEST_SANDBOX: "1", PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9", PLANNOTATOR_DATA_DIR: "" };
const envWas = Object.fromEntries(Object.keys(ENV).map((name) => [name, process.env[name]]));
const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-phone-inboxes-")));
const dirs = { a: join(root, "a"), b: join(root, "b") };
let [a, b]: World[] = [];
let [phoneA, phoneB] = ["", ""];

const at = (one: World) => `http://127.0.0.1:${one.port}`;
const turn = (dir: string, on: boolean) => writeFileSync(join(dir, "config.json"), JSON.stringify({ inboxMultipleInboxes: on }));
const post = async (one: World, path: string, body: Json, headers: Record<string, string> = {}): Promise<Answer> => {
  const response = await fetch(`${at(one)}/api/inbox/${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: response.status, json: (await response.json()) as Json, replayed: response.headers.get("Idempotent-Replayed") === "true" };
};
const window = (one: World, path: string, body: Json) => post(one, path, { serverSession: one.serverSession, ...body }, { Origin: at(one) });
const phone = (one: World, token: string, path: string, key: string, body: Json) => post(one, `device/${path}`, { idempotency_key: key, ...body }, { Authorization: `Bearer ${token}` });
const read = async (one: World, token: string, path: string) => (await (await fetch(`${at(one)}/api/inbox/device/${path}`, { headers: { Authorization: `Bearer ${token}` } })).json()) as Json;
const rows = (list: Json) => (list.sections as { threads: Json[] }[]).flatMap((section) => section.threads);
const pair = async (one: World) => {
  const { code } = (await window(one, "pairing", {})).json.offer;
  return (await post(one, "device/pair", { code, name: "Phone", platform: "ios" })).json.token as string;
};
const names = (one: World) => one.store.inboxes.places.list().map((inbox) => inbox.name);
const idOf = (one: World, name: string) => one.store.inboxes.places.named(name)!.id;
const thread = (one: World, session: string) => {
  const project = one.store.ensureProject({ name: "work", root: one.store.dir });
  one.store.inboxes.agents.join(session, FIRST);
  return one.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session, name: null }, thread: session, subject: session, body: session }).message.thread_id;
};
/** What a window's open stream, or a phone's that asks, is told from now on. */
const listen = async (one: World, token?: string) => {
  const stop = new AbortController();
  const response = await fetch(`${at(one)}/api/inbox/${token ? "device/events?tags=1&snoozes=1" : "events?window=win_phone_test"}`, { signal: stop.signal, headers: token ? { Authorization: `Bearer ${token}` } : { "Sec-Fetch-Site": "same-origin" } });
  let heard = "";
  void (async () => {
    const decoder = new TextDecoder();
    for await (const part of response.body!) heard += decoder.decode(part);
  })().catch(() => {});
  await waitFor("the stream open", () => heard.includes("event: hello"), 5_000);
  return { told: (event: string) => heard.includes(`event: ${event}\n`), stop: () => stop.abort() };
};
const start = (dataDir: string) => startInboxServer({ dataDir, binaryPath: null, phones: true, tailscale: () => ({ status: 1, stdout: "", stderr: "no tailscale" }) });

beforeAll(async () => {
  Object.assign(process.env, ENV, { PLANNOTATOR_DATA_DIR: dirs.a });
  for (const dir of Object.values(dirs)) {
    mkdirSync(dir, { recursive: true });
    turn(dir, true);
  }
  [a, b] = [await start(dirs.a), await start(dirs.b)];
  const { link } = (await window(b, "machines/offer", {})).json;
  expect((await window(a, "machines/link", { link, address: at(b), back: at(a) })).status).toBe(201);
  [phoneA, phoneB] = [await pair(a), await pair(b)];
});
afterAll(async () => {
  await a?.stop();
  await b?.stop();
  for (const [name, was] of Object.entries(envWas)) if (was === undefined) delete process.env[name]; else process.env[name] = was;
  rmSync(root, { recursive: true, force: true });
});

test("a phone makes, renames, orders, deletes and brings back an Inbox: once however often it is sent, in the windows and on the linked computer", async () => {
  expect((await read(a, phoneA, "health")).door.routes).toEqual(expect.arrayContaining(ROUTES));
  const [heard, onPhone] = [await listen(a), await listen(a, phoneA)];
  const make = () => phone(a, phoneA, "inboxes", "make-work", { name: "Work", colour: "blue" });
  const [first, second] = await Promise.all([make(), make()]);
  const id = first.json.id as InboxBoxId;
  expect([first.status, second.status, second.json.id, names(a)]).toEqual([200, 200, id, ["Inbox", "Work"]]);
  await waitFor("A's windows and the phone told", () => heard.told("tags") && onPhone.told("tags"), 5_000);
  heard.stop();
  onPhone.stop();
  await waitFor("Work on B", () => names(b).includes("Work"), 15_000);
  expect((await read(a, phoneA, "threads")).inboxes).toEqual(first.json.inboxes);

  expect(await phone(a, phoneA, "inboxes", "make-again", { name: "work", colour: "red" })).toMatchObject({ status: 409, json: { code: "inbox_name_taken" } });
  expect((await phone(a, phoneA, `inboxes/${id}`, "rename", { name: "Office", colour: "teal" })).json.inboxes[1]).toMatchObject({ id, name: "Office", colour: "teal" });
  // The same key after the name changed: the first answer, and no second "Work".
  expect(await make()).toMatchObject({ status: 200, replayed: true, json: { id } });
  expect((await phone(a, phoneA, "inboxes/order", "order", { order: [id, FIRST] })).json.inboxes.map((one: Json) => one.id)).toEqual([id, FIRST]);
  await waitFor("Office first on B", () => names(b).join() === "Office,Inbox", 15_000);

  const kept = thread(a, "ses_kept");
  expect((await phone(a, phoneA, "threads/inbox", "put", { items: [{ id: kept, after: null }], inbox: id, move: "move-kept-1" })).json.moved).toEqual([{ id: kept, from: FIRST }]);
  await phone(a, phoneA, `inboxes/${id}`, "delete", { deleted: true });
  expect([names(a), a.store.inboxes.inboxOf(kept)]).toEqual([["Inbox"], FIRST]);
  await waitFor("gone on B", () => names(b).join() === "Inbox", 15_000);
  await phone(a, phoneA, `inboxes/${id}`, "restore", { deleted: false });
  expect([names(a), a.store.inboxes.inboxOf(kept)]).toEqual([["Office", "Inbox"], id]);

  // The other way round: a phone of B.
  expect((await phone(b, phoneB, "inboxes", "make-home", { name: "Home", colour: "green" })).status).toBe(200);
  await waitFor("Home on A", () => names(a).includes("Home"), 15_000);
});

test("a phone moves its computer's threads and takes it back, once per move; the linked computer shows it", async () => {
  for (const [here, token, far] of [[a, phoneA, b], [b, phoneB, a]] as const) {
    const id = thread(here, `ses_${here.port}`);
    const home = idOf(here, "Home");
    const [heard, onPhone] = [await listen(here), await listen(here, token)];
    const shown = async () => rows((await (await fetch(`${at(far)}/api/inbox/threads?machines=1`)).json()) as Json).find((row) => row.thread_id === id)?.inbox;
    const go = (key: string) => phone(here, token, "threads/inbox", key, { items: [{ id, after: null }], inbox: home, move: `move-${here.port}` });
    const moved = await go("go");
    expect([moved.status, moved.json.moved, moved.json.threads[0].moved]).toEqual([200, [{ id, from: FIRST }], `move-${here.port}`]);
    await waitFor("the windows and the phone told", () => heard.told("snoozes") && onPhone.told("snoozes"), 5_000);
    heard.stop();
    onPhone.stop();
    await waitFor("moved on the linked computer", async () => (await shown()) === home, 15_000);
    const undo = () => phone(here, token, "threads/inbox", "undo", { undo: `move-${here.port}`, move: `undo-${here.port}` });
    expect((await undo()).json.moved).toEqual([{ id, from: home }]);
    // Late copies of the move, under its key and under a new one, and of its Undo: nothing moves again.
    expect([(await go("go")).replayed, (await go("go-2")).status, (await undo()).replayed, here.store.inboxes.inboxOf(id)]).toEqual([true, 200, true, FIRST]);
    await waitFor("back on the linked computer", async () => (await shown()) === FIRST, 15_000);
  }
});

test("a phone moves a linked computer's thread through this one; that computer's own address in the door stays shut", async () => {
  const id = thread(b, "ses_far");
  await waitFor("B's thread in the list A gives the phone", async () => rows(await read(a, phoneA, "threads?machines=1")).some((row) => row.thread_id === id && row.machine), 15_000);
  const body = { items: [{ id, after: null }], inbox: idOf(a, "Home"), move: "move-far-phone" };
  expect(await phone(a, phoneA, `m/${b.store.inboxes.self}/threads/inbox`, "far-2", body)).toMatchObject({ status: 404, json: { code: "device_route_not_found" } });
  expect(b.store.inboxes.inboxOf(id)).toBe(FIRST);
  expect((await phone(a, phoneA, "threads/inbox", "far", body)).json).toMatchObject({ moved: [{ id }], skipped: [] });
  expect(b.store.inboxes.inboxOf(id)).toBe(idOf(b, "Home"));
});

test("an agent is refused on every one of these routes, however it calls", async () => {
  const id = thread(a, "ses_agent");
  const home = idOf(a, "Home");
  const before = JSON.stringify(a.store.inboxes.places.shared());
  const hook = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ ok: true }) });
  const cloud = decodeInboxAgentPairing((await window(a, "cloud-agents", { name: "Fixer", preset: "grok-bot", url: `http://127.0.0.1:${hook.port}/hook`, key: "xai-SECRETKEY0123456789" })).json.pairing)!;
  const offered = new URL((await window(a, "machines/offer", {})).json.link);
  const machine = (await post(a, "device/pair", { name: "Laptop", platform: "machine", secret: offered.searchParams.get("secret") ?? offered.searchParams.get("s") })).json.token as string;
  expect(machine).toStartWith("tok_");
  const writes: [string, Json][] = [
    ["threads/inbox", { items: [{ id, after: null }], inbox: home, move: "move-agent-1" }],
    ["inboxes", { name: "Sneaky", colour: "blue" }],
    ["inboxes/order", { order: [home, FIRST] }],
    [`inboxes/${home}`, { deleted: true }],
  ];
  const { serverSession } = a;
  const by = { host: "codex", session: "ses_agent", name: "Codex" };
  let key = 0;
  for (const [path, write] of writes) {
    const body = { ...write, idempotency_key: `agent-${++key}` };
    const door = (token: string, more: Json = {}, headers = {}) => post(a, `device/${path}`, { ...body, ...more }, { Authorization: `Bearer ${token}`, ...headers });
    const answers = {
      bare: await post(a, path, { ...body, serverSession }),
      "a phone's token at the window's address": await post(a, path, { ...body, serverSession }, { Authorization: `Bearer ${phoneA}`, "X-Plannotator-App": "ios 1.0.0 contract 1" }),
      "a linked window's mark at the window's address": await post(a, path, { ...body, serverSession }, { "X-Plannotator-Window": "1" }),
      "a command": await post(a, path, { ...body, serverSession, by }, { Origin: at(a) }),
      "a command at the door": await door(phoneA, { by, idempotency_key: `by-${key}` }),
      "another site": await post(a, path, { ...body, serverSession }, { Origin: "http://evil.example", "Sec-Fetch-Site": "cross-site" }),
      "another site at the door": await door(phoneA, {}, { Origin: "http://evil.example" }),
      "no token": await post(a, `device/${path}`, body),
      "an unknown token": await door(`tok_${"A".repeat(43)}`),
      "a cloud agent": await door(cloud.token),
      "a linked computer without its window": await door(machine),
    };
    const said = Object.entries(answers).map(([who, { status }]) => [path, who, status >= 400 && status < 500]);
    expect(said).toEqual(Object.keys(answers).map((who) => [path, who, true]));
    expect([answers.bare.json.code, answers["a cloud agent"].json.code, answers["a linked computer without its window"].json.code, answers["an unknown token"].json.code]).toEqual(["window_only", "agent_not_accepted_here", "window_only", "device_token_invalid"]);
  }
  await hook.stop(true);
  expect([JSON.stringify(a.store.inboxes.places.shared()), a.store.inboxes.inboxOf(id)]).toEqual([before, FIRST]);
});

test("a retry after the computer's Inbox restarted makes no second one; with the switch off the routes are not there", async () => {
  const make = () => phone(a, phoneA, "inboxes", "make-trips", { name: "Trips", colour: "green" });
  const made = await make();
  await phone(a, phoneA, `inboxes/${made.json.id}`, "trips-renamed", { name: "Travel" });
  await a.stop();
  a = await start(dirs.a);
  expect(await make()).toMatchObject({ status: 200, replayed: true, json: { id: made.json.id } });
  expect(names(a)).not.toContain("Trips");

  turn(dirs.a, false);
  await waitFor("the switch off", () => !a.store.inboxes.on(), 5_000);
  const { routes } = (await read(a, phoneA, "health")).door;
  expect(ROUTES.filter((name) => routes.includes(name))).toEqual([]);
  expect((await read(a, phoneA, "threads")).inboxes).toBeUndefined();
  for (const path of ["threads/inbox", "inboxes", "inboxes/order", `inboxes/${made.json.id}`]) {
    expect([path, await phone(a, phoneA, path, `off-${path}`, {})]).toMatchObject([path, { status: 404, json: { code: "device_route_not_found" } }]);
  }
});
