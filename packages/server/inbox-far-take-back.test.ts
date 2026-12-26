/**
 * Take back on the thread's computer while the reply's agent runs on a linked one: two real Inboxes, the agent's
 * connection played by its own polls. What regresses: a reply both taken back and delivered, or one refused here and
 * lost there.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { inboxClaimName, type InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer, type InboxServer } from "./inbox";
import { createFarTakeBack, TAKE_BACK_ASKS_MARK } from "./inbox-far-take-back";
import type { OutboxEntry } from "./inbox-outbox";
realProcessTimeout();

type Json = Record<string, any>;
const SESSION = "ses_far_owner";
const undo: (() => unknown)[] = [];
let here: InboxServer;
let there: InboxServer;
let thereId = "";
let thread = "";
let root = "";
/** Between the two: `down` answers nothing; `deaf` lets a take-back's question in and no answer out. */
let line: "up" | "down" | "deaf" = "up";

const at = (s: InboxServer) => `http://127.0.0.1:${s.port}`;
const post = async (s: InboxServer, path: string, body: object) => {
  const answer = await fetch(`${at(s)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(s), "Sec-Fetch-Site": "same-origin", Authorization: `Bearer ${s.token}` }, body: JSON.stringify({ serverSession: s.serverSession, ...body }) });
  return { status: answer.status, json: (await answer.json().catch(() => ({}))) as Json };
};
const stateThere = async () => (((await (await fetch(`${at(here)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((m) => m.id === thereId)?.state as string;

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-far-take-back-")));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  for (const [key, value] of [["PLANNOTATOR_TEST_SANDBOX", "1"], ["PLANNOTATOR_DATA_DIR", root]] as const) {
    const before = process.env[key];
    process.env[key] = value;
    undo.push(() => (before === undefined ? delete process.env[key] : (process.env[key] = before)));
  }
  const start = async (name: string) => {
    mkdirSync(join(root, name), { recursive: true });
    const server = await startInboxServer({ dataDir: join(root, name), binaryPath: null, phones: false, tailscale: () => ({ status: 0, stdout: "{}", stderr: "" }) });
    undo.push(() => server.stop());
    return server;
  };
  here = await start("studio");
  there = await start("laptop");
  thereId = ((await (await fetch(`${at(there)}/api/inbox/health`)).json()) as Json).inbox_id;
  const door = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    fetch: async (req) => {
      if (line === "down") return new Response(null, { status: 502 });
      const url = new URL(req.url);
      const body = req.method === "GET" ? undefined : await req.text();
      const answer = await fetch(`${at(there)}${url.pathname}${url.search}`, { method: req.method, headers: req.headers, body, signal: req.signal, decompress: false });
      if (line === "deaf" && body?.includes('"withdrawn":true')) return new Response(null, { status: 502 });
      return answer;
    },
  });
  undo.push(() => door.stop(true));
  const offered = (await post(there, "/api/inbox/machines/offer", {})).json;
  expect((await post(here, "/api/inbox/machines/link", { link: offered.link, address: `http://127.0.0.1:${door.port}`, back: at(here) })).status).toBe(201);
  await waitFor("the laptop is online", async () => (await stateThere()) === "online");
  const project = here.store.ensureProject({ name: "harbor", root });
  thread = here.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "pi", session: SESSION, name: "Pi", machine: thereId }, body: "Which order?", wakes: true }).message.thread_id;
}, 120_000);

afterAll(async () => {
  for (const one of undo.splice(0).reverse()) await one();
});

const reply = async (words: string) => (await post(here, `/api/inbox/messages/${thread}/reply`, { idempotency_key: words, words })).json.reply.id as string;
const takeBack = (id: string) => post(here, `/api/inbox/messages/${id}/take-back`, {});
const bridge = async (route: string, body: object) =>
  (await (await fetch(`${at(there)}/api/inbox/bridge/${route}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${there.token}` }, body: JSON.stringify({ session: SESSION, host: "pi", wake_id: "w1", ...body }) })).json()) as Json;
/** What the agent's connection is handed when it asks for something to put in now. */
const asks = async () => ((await bridge("poll", { waitMs: 0, tags: true })).commands as Json[]).map((c) => c.id as string);
const event = (body: object) => bridge("event", body);
const arrives = (id: string) => waitFor("the reply is there", async () => (await asks()).includes(id));

test("refused while the agent's connection there takes the reply or has claimed it, and it still goes in; given back, it is taken back", async () => {
  const id = await reply("Taking it.");
  await arrives(id);
  expect(await takeBack(id)).toMatchObject({ status: 409, json: { code: "agent_has_it", by: "handing" } });
  await event({ type: "given_back" });
  const claim = join(root, "laptop", "inbox", "claims", inboxClaimName(id, SESSION));
  mkdirSync(claim, { recursive: true });
  expect(await takeBack(id)).toMatchObject({ status: 409, json: { code: "agent_has_it", by: "handed" } });
  rmSync(claim, { recursive: true });
  expect(await asks()).toContain(id);
  await event({ type: "given_back" });
  expect((await takeBack(id)).status).toBe(200);
  expect(await asks()).not.toContain(id);

  const kept = await reply("Delivered.");
  await arrives(kept);
  expect((await takeBack(kept)).status).toBe(409);
  await event({ type: "delivered", id: kept });
  await waitFor("told", () => !!here.store.message(kept)?.delivery);
  expect((await takeBack(kept)).status).toBe(409);
}, 60_000);

test("no answer came: refused, and the reply the other computer had given up goes to its agent all the same", async () => {
  const id = await reply("No answer.");
  await arrives(id);
  await event({ type: "given_back" });
  line = "deaf";
  const refused = await takeBack(id);
  expect(refused).toMatchObject({ status: 422, json: { code: "cannot_take_back" } });
  expect(await asks()).not.toContain(id);
  line = "up";
  await arrives(id);
  await event({ type: "given_back" });
  await waitFor("online again", async () => (await stateThere()) === "online");
  expect((await takeBack(id)).status).toBe(200);
  expect(await asks()).not.toContain(id);
}, 60_000);

test("while that computer is away: refused for a reply it may have, at once for one that never left", async () => {
  const had = await reply("It has this.");
  await arrives(had);
  await event({ type: "given_back" });
  line = "down";
  // A write that finds nobody there is how the link learns it.
  const never = await reply("Never left.");
  await waitFor("away", async () => (await stateThere()) !== "online");
  const later = await reply("Never left either.");
  expect(await takeBack(had)).toMatchObject({ status: 422, json: { code: "cannot_take_back" } });
  expect((await takeBack(later)).status).toBe(200);
  expect(here.store.message(had)?.taken_back_at).toBeFalsy();
  line = "up";
  await arrives(never);
  expect(await asks()).toContain(had);
  expect(await asks()).not.toContain(later);
}, 60_000);

/** This Inbox alone, its outbox played by hand: what a start finds when the one before it ended while the other computer was asked. */
function ended(marks: string[]) {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-far-take-back-start-"));
  undo.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const store = InboxStore.open(dataDir);
  const machine = `ibx_01JZ${"0".repeat(20)}A1`;
  const author: InboxAuthor = { kind: "agent", host: "pi", session: SESSION, name: null, machine };
  const asked = store.sendMessage({ project_id: store.ensureProject({ name: "api", root: "/work/api" }).id, author, body: "Which order?", wakes: true }).message;
  const reply = store.sendReply(asked.id, { idempotency_key: "k", words: "By date." }).reply;
  const wake = `far-wake:${reply.id}:${SESSION}`;
  const held = new Map<string, OutboxEntry>();
  const outbox = (key: string, more: Partial<OutboxEntry>) => held.set(key, { key, state: "delivered", left: true, answer: { kept: true }, ...more } as OutboxEntry);
  const sent: Record<string, unknown>[] = [];
  const start = (on = store) =>
    createFarTakeBack({
      store: on,
      online: () => true,
      marks: () => marks,
      nameOf: () => "Laptop",
      hold: (_machine, _route, body, _thread, _wait, own) => {
        const key = String(body.idempotency_key);
        if (held.has(key)) return Promise.resolve(held.get(key)!);
        sent.push({ ...body, ...own });
        outbox(key, body.ask ? { answer: { kept: false } } : {});
        return body.ask ? new Promise<never>(() => {}) : Promise.resolve(null);
      },
      held: (key) => held.get(key) ?? null,
      cancel: (key) => (held.get(key)?.state === "queued" ? (outbox(key, { state: "cancelled", left: false }), held.get(key)!) : (held.get(key) ?? null)),
      commandFor: () => ({ type: "reply", id: reply.id }) as unknown as InboxReplyCommand,
    });
  return { store, reply, wake, outbox, sent, start, dataDir, file: join(store.dir, "far-taking-back.json") };
}

test("the Inbox ended while the other computer was asked: the next start gives the reply to its agent again, once", async () => {
  const w = ended([TAKE_BACK_ASKS_MARK]);
  w.outbox(w.wake, {});
  void w.start().before(w.reply);
  await waitFor("asked", () => w.sent.length === 1);
  const store = InboxStore.open(w.dataDir);
  const kept = readFileSync(w.file, "utf8");
  await w.start(store).atStart(async () => expect.unreachable());
  expect(w.sent.at(-1)).toMatchObject({ idempotency_key: `${w.wake}:back:1`, restores: true, follows: `${w.wake}:ask:1` });
  // It ended again before it noted that this was done.
  writeFileSync(w.file, kept);
  await w.start(store).atStart(async () => expect.unreachable());
  expect(w.sent).toHaveLength(2);
  expect(JSON.parse(readFileSync(w.file, "utf8"))).toEqual([]);
  for (const text of ["", '[{"reply":"ms', "null", "7", "[null,{}]"]) {
    writeFileSync(w.file, text);
    await w.start(store).atStart(async () => expect.unreachable());
  }
  expect(w.sent).toHaveLength(2);
});

test("ended there with an older computer, which cannot hand it out again: the person gets it back; one taken back already is left alone", async () => {
  const w = ended([]);
  w.outbox(w.wake, {});
  void w.start().before(w.reply);
  await waitFor("asked", () => w.sent.length === 1);
  const kept = readFileSync(w.file, "utf8");
  const back: string[] = [];
  const takeBack = async (message: { id: string }) => void (back.push(message.id), w.store.takeBack(message.id));
  await w.start().atStart(takeBack);
  writeFileSync(w.file, kept);
  await w.start().atStart(takeBack);
  expect(back).toEqual([w.reply.id]);
  expect(w.sent).toHaveLength(1);
});
