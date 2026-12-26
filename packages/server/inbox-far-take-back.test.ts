/**
 * Take back, or Send to another session, on the thread's computer while the reply's agent runs on a linked one: two real Inboxes, the agent's
 * connection played by its own polls. What regresses: a reply both taken back and delivered, or one refused here and
 * lost there.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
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
let hereId = "";
let thread = "";
let root = "";
/** Between the two: `down` answers nothing; `deaf` lets a take-back's question in and no answer out; `mute` stops the question. */
let line: "up" | "down" | "deaf" | "mute" = "up";
/** The way back answers nothing either. */
let backDown = false;
let restartThere = async () => {};
/** Ends what is open between the two. */
let cut = new AbortController();

const at = (s: InboxServer) => `http://127.0.0.1:${s.port}`;
const post = async (s: InboxServer, path: string, body: object) => {
  const answer = await fetch(`${at(s)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(s), "Sec-Fetch-Site": "same-origin", Authorization: `Bearer ${s.token}` }, body: JSON.stringify({ serverSession: s.serverSession, ...body }) });
  return { status: answer.status, json: (await answer.json().catch(() => ({}))) as Json };
};
const stateOf = async (from: InboxServer, id: string) => (((await (await fetch(`${at(from)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((m) => m.id === id)?.state as string;
const stateThere = () => stateOf(here, thereId);
const stateHere = () => stateOf(there, hereId);

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-far-take-back-")));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  // A write to the other computer that the stop cut off is still being saved.
  undo.push(() => Bun.sleep(1_000));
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
  restartThere = async () => {
    await there.stop();
    there = await start("laptop");
  };
  hereId = ((await (await fetch(`${at(here)}/api/inbox/health`)).json()) as Json).inbox_id;
  thereId = ((await (await fetch(`${at(there)}/api/inbox/health`)).json()) as Json).inbox_id;
  const door = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    fetch: async (req) => {
      if (line === "down") return new Response(null, { status: 502 });
      const url = new URL(req.url);
      const body = req.method === "GET" ? undefined : await req.text();
      if (line === "mute" && body?.includes('"withdrawn":true')) return new Response(null, { status: 502 });
      const answer = await fetch(`${at(there)}${url.pathname}${url.search}`, { method: req.method, headers: req.headers, body, signal: AbortSignal.any([req.signal, cut.signal]), decompress: false });
      if (line === "deaf" && body?.includes('"withdrawn":true')) return new Response(null, { status: 502 });
      return answer;
    },
  });
  undo.push(() => door.stop(true));
  const wayBack = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    fetch: async (req) => {
      if (backDown) return new Response(null, { status: 502 });
      const url = new URL(req.url);
      return fetch(`${at(here)}${url.pathname}${url.search}`, { method: req.method, headers: req.headers, body: req.method === "GET" ? undefined : await req.text(), signal: AbortSignal.any([req.signal, cut.signal]), decompress: false });
    },
  });
  undo.push(() => wayBack.stop(true));
  const offered = (await post(there, "/api/inbox/machines/offer", {})).json;
  expect((await post(here, "/api/inbox/machines/link", { link: offered.link, address: `http://127.0.0.1:${door.port}`, back: `http://127.0.0.1:${wayBack.port}` })).status).toBe(201);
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
  expect(refused).toMatchObject({ status: 422, json: { code: "cannot_take_back", machine: thereId } });
  const wakes = readFileSync(join(root, "laptop", "inbox", "far-wakes.jsonl"), "utf8").split("\n");
  expect(wakes.some((one) => one.includes(id) && one.includes('"withdrawn":true'))).toBe(true);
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
  expect(await takeBack(had)).toMatchObject({ status: 422, json: { code: "cannot_take_back", machine: thereId } });
  expect((await takeBack(later)).status).toBe(200);
  expect(here.store.message(had)?.taken_back_at).toBeFalsy();
  line = "up";
  await arrives(never);
  expect(await asks()).toContain(had);
  expect(await asks()).not.toContain(later);
}, 60_000);

describe("the agent's connection there stopped with the reply claimed (Not delivered)", () => {
  const NEAR = "ses_near";
  const claimOf = (id: string) => join(root, "laptop", "inbox", "claims", inboxClaimName(id, SESSION));
  const stops = (id: string) => {
    mkdirSync(claimOf(id), { recursive: true });
    writeFileSync(join(claimOf(id), "reported"), "1");
  };
  const waitsThere = async () => (await asks()).filter((id) => here.store.message(id)?.thread_id === thread);
  const nearAsks = async () =>
    ((await (await fetch(`${at(here)}/api/inbox/bridge/poll`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${here.token}` }, body: JSON.stringify({ session: NEAR, host: "pi", project_path: root, waitMs: 0, tags: true }) })).json()) as Json).commands.map((c: Json) => c.id) as string[];
  const stuck = async () => (((await (await fetch(`${at(here)}/api/inbox/threads/${thread}/sessions?asker=${SESSION}`)).json()) as Json).asker?.stuck ?? []) as string[];
  const move = (id: string) => post(here, `/api/inbox/messages/${id}/to`, { to: { host: "pi", session: NEAR } });
  const notDelivered = async (words: string) => {
    const id = await reply(words);
    await arrives(id);
    await event({ type: "given_back" });
    stops(id);
    await waitFor("not delivered here", async () => (await stuck()).includes(id));
    await nearAsks();
    return id;
  };

  beforeAll(async () => {
    const project = here.store.ensureProject({ name: "harbor", root });
    thread = here.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "pi", session: SESSION, name: "Pi", machine: thereId }, body: "And now?", wakes: true }).message.thread_id;
    const reads = async (server: InboxServer) => ((await (await fetch(`${at(server)}/api/inbox/machines`)).json()) as Json).machines as Json[];
    await waitFor("each knows what the other takes", async () => {
      await asks();
      return (await Promise.all([here, there].map(reads))).every((all) => all.length === 2 && all.every((one) => one.state !== "offline" && one.marks?.includes("into-turn")));
    });
  });

  test("moved to another session: the first one is not given it again, with the earlier ones that went along", async () => {
    const earlier = await notDelivered("First.");
    const id = await notDelivered("Second.");
    expect((await move(id)).status).toBe(200);
    expect(await nearAsks()).toEqual([earlier, id]);
    rmSync(claimOf(id), { recursive: true });
    expect(await waitsThere()).toEqual([]);
    for (const one of [earlier, id]) here.store.recordDelivery(one, { host: "pi", session: NEAR });
  }, 60_000);

  test("its agent is back while a move waits for that computer: an earlier reply that goes along is not given to it, then or later", async () => {
    const earlier = await notDelivered("Along.");
    const id = await notDelivered("Pressed.");
    line = "mute";
    let moved = 0;
    const moving = move(id).then(({ status }) => (moved = status));
    for (const one of [earlier, id]) rmSync(claimOf(one), { recursive: true });
    const seen: string[] = [];
    while (!moved) seen.push(...(await waitsThere()));
    line = "up";
    const until = Date.now() + 3_000;
    while (Date.now() < until) seen.push(...(await waitsThere()));
    expect(await moving).toBe(200);
    expect(seen).toEqual([]);
    expect(await nearAsks()).toEqual([earlier, id]);
    for (const one of [earlier, id]) here.store.recordDelivery(one, { host: "pi", session: NEAR });
  }, 90_000);

  test("its agent goes on while a move waits for that computer: the move is refused, and it gets the earlier reply too", async () => {
    const earlier = await notDelivered("Along, refused.");
    const id = await notDelivered("Pressed, refused.");
    line = "mute";
    const moving = move(id);
    for (const one of [earlier, id]) rmSync(join(claimOf(one), "reported"));
    const until = Date.now() + 2_500;
    while (Date.now() < until) expect(await waitsThere()).toEqual([]);
    line = "up";
    expect(await moving).toMatchObject({ status: 422, json: { code: "session_still_live" } });
    for (const one of [earlier, id]) await arrives(one);
    expect(await nearAsks()).toEqual([]);
    for (const one of [earlier, id]) {
      await event({ type: "delivered", id: one });
      await waitFor("told", () => here.store.message(one)?.delivery?.session === SESSION);
    }
  }, 90_000);

  /** Neither computer reaches the other. */
  const away = async (is: boolean) => {
    line = is ? "down" : "up";
    backDown = is;
    cut.abort();
    cut = new AbortController();
    if (is) await waitFor("each finds the other gone", async () => (await stateThere()) !== "online" && (await stateHere()) !== "online");
  };
  const settledThere = (id: string) => {
    const kept = readFileSync(join(root, "laptop", "inbox", "far-wakes.jsonl"), "utf8").split("\n").filter((one) => one.includes(id)).at(-1)!;
    return (JSON.parse(kept) as Json).withdrawn === true;
  };

  test("moved while that computer is away, and its agent is back before the link is: it is not given it, then or later", async () => {
    const id = await notDelivered("While away.");
    await away(true);
    expect((await move(id)).status).toBe(200);
    rmSync(join(claimOf(id), "reported"));
    const until = Date.now() + 3_000;
    while (Date.now() < until) expect(await asks()).not.toContain(id);
    await away(false);
    const seen: string[] = [];
    await waitFor("given up there", async () => {
      seen.push(...(await asks()));
      return settledThere(id);
    }, 60_000);
    seen.push(...(await asks()));
    expect(seen).not.toContain(id);
    expect(await nearAsks()).toContain(id);
    await waitFor("online again", async () => (await stateThere()) === "online" && (await stateHere()) === "online", 60_000);
    here.store.recordDelivery(id, { host: "pi", session: NEAR });
  }, 120_000);

  test("its agent is back before the link is, nothing was moved: it gets the reply once the link is back, also when its Inbox restarted meanwhile", async () => {
    const id = await notDelivered("Nothing moved.");
    await away(true);
    rmSync(claimOf(id), { recursive: true });
    expect(await asks()).not.toContain(id);
    await restartThere();
    expect(await asks()).not.toContain(id);
    await away(false);
    await waitFor("given to it", async () => (await asks()).includes(id), 60_000);
    expect(await stuck()).toEqual([]);
    await event({ type: "delivered", id });
    await waitFor("told", () => here.store.message(id)?.delivery?.session === SESSION);
    await waitFor("online again", async () => (await stateThere()) === "online" && (await stateHere()) === "online", 60_000);
  }, 180_000);

  test("its agent goes on after all: a move is refused, and the thread's computer no longer says Not delivered", async () => {
    const id = await notDelivered("Goes on.");
    rmSync(join(claimOf(id), "reported"));
    expect(await move(id)).toMatchObject({ status: 422, json: { code: "session_still_live" } });
    await arrives(id);
    await waitFor("no longer not delivered", async () => (await stuck()).length === 0);
    await event({ type: "delivered", id });
    await waitFor("told", () => here.store.message(id)?.delivery?.session === SESSION);
  }, 60_000);

  test("taken back: that agent is not given it again", async () => {
    const id = await notDelivered("Taken back.");
    expect((await takeBack(id)).status).toBe(200);
    rmSync(claimOf(id), { recursive: true });
    expect(await asks()).not.toContain(id);
  }, 60_000);

  // Last: it ends the link.
  test("unlinked since: still the person's to move, so its agent is not given it once it is back", async () => {
    const id = await notDelivered("Unlinked.");
    await waitFor("the laptop knows it was told", () => readFileSync(join(root, "laptop", "inbox", "far-wakes.jsonl"), "utf8").split("\n").some((line) => line.includes(id) && line.includes('"stuck_told":true')));
    expect((await post(here, `/api/inbox/machines/${thereId}/unlink`, {})).status).toBe(200);
    await waitFor("unlinked on both", async () => (await stateThere()) === undefined && (await stateHere()) === undefined);
    rmSync(claimOf(id), { recursive: true });
    const until = Date.now() + 4_000;
    while (Date.now() < until) expect(await asks()).not.toContain(id);
    expect((await move(id)).status).toBe(200);
    expect(await nearAsks()).toContain(id);
  }, 60_000);
});

/** This Inbox alone, its outbox played by hand: what a start finds when the one before it ended while the other computer was asked. */
function ended(ask: Partial<OutboxEntry> | null, wakeEntry: Partial<OutboxEntry> = {}, marks = [TAKE_BACK_ASKS_MARK]) {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-far-take-back-start-"));
  undo.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const store = InboxStore.open(dataDir);
  const machine = `ibx_01JZ${"0".repeat(20)}A1`;
  const author: InboxAuthor = { kind: "agent", host: "pi", session: SESSION, name: null, machine };
  const question = store.sendMessage({ project_id: store.ensureProject({ name: "api", root: "/work/api" }).id, author, body: "Which order?", wakes: true }).message;
  const reply = store.sendReply(question.id, { idempotency_key: "k", words: "By date." }).reply;
  const wake = `far-wake:${reply.id}:${SESSION}`;
  const held = new Map<string, OutboxEntry>();
  const put = (key: string, body: Record<string, unknown>, more: Partial<OutboxEntry>) =>
    held.set(key, { key, route: "far-wake", body: { reply_id: reply.id, ...body }, state: "delivered", left: true, answer: { kept: true }, ...more } as OutboxEntry).get(key)!;
  put(wake, {}, wakeEntry);
  if (ask) put(`${wake}:ask:1`, { ask: true }, ask);
  const sent: { key: unknown; follows?: string }[] = [];
  const start = () =>
    createFarTakeBack({
      store,
      online: () => false,
      marks: () => marks,
      nameOf: () => "Laptop",
      hold: async (_machine, _route, body, _thread, _wait, own) => {
        const key = String(body.idempotency_key);
        if (held.has(key)) return held.get(key)!;
        sent.push({ key, ...own });
        return put(key, body, { state: "queued", left: false, answer: null });
      },
      held: (key) => held.get(key) ?? null,
      allHeld: () => [...held.values()],
      cancel: (key) => {
        const one = held.get(key);
        return one?.state === "queued" && !one.left ? put(key, one.body, { ...one, state: "cancelled" }) : (one ?? null);
      },
      commandFor: () => ({ type: "reply", id: reply.id }) as unknown as InboxReplyCommand,
    });
  return { store, reply, wake, sent, start };
}

const late: Partial<OutboxEntry> = { state: "sending", left: true, answer: null };
const lost: Partial<OutboxEntry> = { state: "cancelled", left: true, answer: null };

for (const [name, ask] of Object.entries({ late, lost, "in time": { answer: { kept: false } } })) {
  test(`the Inbox ended while the other computer was asked, its answer ${name}: the reply goes to its agent again, once, also when that computer is away`, () => {
    const w = ended(ask);
    w.start().atStart();
    w.start().atStart();
    expect(w.sent).toEqual([{ key: `${w.wake}:back:1`, follows: `${w.wake}:ask:1` }]);
  });
}

test("at a start: a wake cancelled for a take-back goes again; nothing goes when nothing was given up or the reply is taken back", () => {
  const cancelled = ended(null, { state: "cancelled", left: false, answer: null });
  cancelled.start().atStart();
  cancelled.start().atStart();
  expect(cancelled.sent).toEqual([{ key: `${cancelled.wake}:back:1` }]);
  for (const ask of [{ state: "queued", left: false, answer: null }, { answer: { had: true } }] as Partial<OutboxEntry>[]) {
    const w = ended(ask);
    w.start().atStart();
    expect(w.sent).toEqual([]);
  }
  const taken = ended(late);
  taken.store.takeBack(taken.reply.id);
  taken.start().atStart();
  expect(taken.sent).toEqual([]);
});

test("an older computer is never asked: it could not hand the reply to its agent again", async () => {
  const w = ended(null, {}, []);
  await w.start().before(w.reply);
  expect(w.sent).toEqual([]);
});
