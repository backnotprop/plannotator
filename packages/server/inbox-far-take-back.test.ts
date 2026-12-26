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
import { createFarTakeBack, TAKE_BACK_ASKS_MARK, WAKES_TOGETHER_MARK } from "./inbox-far-take-back";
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
let link: (online?: boolean) => Promise<void>;
/** Between the two: `down` answers nothing; `deaf` lets a take-back's question in and no answer out; `lost` and `unanswered` go down with the first wake, not let in or its answer not out. */
let line: "up" | "down" | "deaf" | "lost" | "unanswered" = "up";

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
      if (line === "lost" && url.pathname.endsWith("/far-wake")) {
        line = "down";
        return new Response(null, { status: 502 });
      }
      const body = req.method === "GET" ? undefined : await req.text();
      const answer = await fetch(`${at(there)}${url.pathname}${url.search}`, { method: req.method, headers: req.headers, body, signal: req.signal, decompress: false });
      if (line === "unanswered" && url.pathname.endsWith("/far-wake")) {
        line = "down";
        return new Response(null, { status: 502 });
      }
      if (line === "deaf" && body?.includes('"withdrawn":true')) return new Response(null, { status: 502 });
      return answer;
    },
  });
  undo.push(() => door.stop(true));
  link = async (online = true) => {
    const offered = (await post(there, "/api/inbox/machines/offer", {})).json;
    expect((await post(here, "/api/inbox/machines/link", { link: offered.link, address: `http://127.0.0.1:${door.port}`, back: at(here) })).status).toBe(201);
    if (online) await waitFor("the laptop is online", async () => (await stateThere()) === "online");
  };
  await link();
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
/** The laptop's own record says it gave the reply up. */
const givenUp = (id: string) => readFileSync(join(root, "laptop", "inbox", "far-wakes.jsonl"), "utf8").split("\n").some((one) => one.includes(id) && one.includes('"withdrawn":true'));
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
  expect(givenUp(id)).toBe(true);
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

for (const waits of ["a reply on its way back", "a reply that never left"]) {
  test(`unlinked while ${waits} waits for that computer: linked again, its agent gets it, once`, async () => {
    const id = await (async () => {
      if (waits === "a reply that never left") {
        line = "down";
        await reply("Finds nobody there.");
        await waitFor("away", async () => (await stateThere()) !== "online");
        return reply("Waits.");
      }
      const given = await reply("On its way back.");
      await arrives(given);
      await event({ type: "given_back" });
      line = "deaf";
      const refused = takeBack(given);
      await waitFor("given up there", () => givenUp(given));
      line = "down";
      expect((await refused).status).toBe(422);
      return given;
    })();
    expect((await post(here, `/api/inbox/machines/${thereId}/unlink`, {})).status).toBe(200);
    line = "up";
    await link();
    await arrives(id);
    await event({ type: "delivered", id });
    await waitFor("told", () => !!here.store.message(id)?.delivery);
    await Bun.sleep(500);
    expect(await asks()).not.toContain(id);
  }, 60_000);
}

for (const [cut, name] of [["lost", "before the wake got there"], ["unanswered", "after it got there, before its answer"]] as const) {
  test(`a correction written while unlinked, the line gone ${name}, unlinked again: linked again, the agent is handed the old words and the correction together, once`, async () => {
    await event({ type: "given_back" });
    line = "down";
    await reply(`Finds nobody there, ${cut}.`);
    await waitFor("away", async () => (await stateThere()) !== "online");
    const old = await reply(`Yes, delete it (${cut}).`);
    const unlink = async () => expect((await post(here, `/api/inbox/machines/${thereId}/unlink`, {})).status).toBe(200);
    await unlink();
    const newer = await reply(`Stop, do not (${cut}).`);
    // What the agent's connection is handed, answer by answer, as it waits for its next words the whole time.
    const handed: string[][] = [];
    let looking = true;
    const agent = (async () => {
      while (looking) {
        const got = ((await bridge("poll", { waitMs: 500, tags: true })).commands as Json[]).map((c) => c.id as string).filter((id) => id === old || id === newer);
        if (got.length > 0) handed.push(got);
        for (const id of got) await event({ type: "delivered", id });
        if (got.length === 0) await event({ type: "given_back" });
      }
    })();
    try {
      line = cut;
      const first = link(false);
      await waitFor("the line went", () => line === "down");
      await Bun.sleep(1_000);
      expect(handed).toEqual(cut === "lost" ? [] : [[old, newer]]);
      await unlink();
      await first;
      line = "up";
      await link();
      await waitFor("handed", () => handed.length > 0);
      await Bun.sleep(1_500);
    } finally {
      line = "up";
      looking = false;
      await agent;
    }
    expect(handed).toEqual([[old, newer]]);
  }, 90_000);
}

/** This Inbox alone, its outbox played by hand: what a start finds when the one before it ended while the other computer was asked. */
function ended(ask: Partial<OutboxEntry> | null, wakeEntry: Partial<OutboxEntry> = {}, marks = [TAKE_BACK_ASKS_MARK, WAKES_TOGETHER_MARK]) {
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
    held.set(key, { key, machine, route: "far-wake", n: held.size + 1, body: { reply_id: reply.id, ...body }, state: "delivered", left: true, answer: { kept: true }, ...more } as OutboxEntry).get(key)!;
  put(wake, {}, wakeEntry);
  if (ask) put(`${wake}:ask:1`, { ask: true }, ask);
  const sent: { key: unknown; follows?: string; again?: boolean; earlier?: string[] }[] = [];
  const start = () =>
    createFarTakeBack({
      store,
      online: () => false,
      marks: () => marks,
      nameOf: () => "Laptop",
      hold: async (_machine, _route, body, _thread, _wait, own) => {
        const key = String(body.idempotency_key);
        if (held.has(key) && !own.again) return held.get(key)!;
        sent.push({ key, ...own, ...(body.earlier ? { earlier: (body.earlier as { key: string }[]).map((e) => e.key) } : {}) });
        return put(key, body, { state: "queued", left: false, answer: null });
      },
      held: (key) => {
        const carrier = [...held.values()].findLast((e) => (e.body.earlier as { key: string }[] | undefined)?.some((one) => one.key === key));
        return carrier ? { ...carrier, key } : (held.get(key) ?? null);
      },
      allHeld: () => [...held.values()],
      cancel: (key) => {
        const one = held.get(key);
        return one?.state === "queued" && !one.left ? put(key, one.body, { ...one, state: "cancelled" }) : (one ?? null);
      },
      commandFor: () => ({ type: "reply", id: reply.id }) as unknown as InboxReplyCommand,
    });
  return { store, machine, reply, wake, put, sent, start };
}

const late: Partial<OutboxEntry> = { state: "sending", left: true, answer: null };
const lost: Partial<OutboxEntry> = { state: "cancelled", left: true, answer: null };

for (const [name, ask] of Object.entries({ late, lost, "in time": { answer: { kept: false } } })) {
  test(`the Inbox ended while the other computer was asked, its answer ${name}: the reply goes to its agent again, once, also when that computer is away`, () => {
    const w = ended(ask);
    w.start().catchUp();
    w.start().catchUp();
    expect(w.sent).toEqual([{ key: `${w.wake}:back:1`, follows: `${w.wake}:ask:1` }]);
  });
}

test("at a start: a wake cancelled for a take-back goes again; nothing goes when nothing was given up or the reply is taken back", () => {
  const cancelled = ended(null, { state: "cancelled", left: false, answer: null });
  cancelled.start().catchUp();
  cancelled.start().catchUp();
  expect(cancelled.sent).toEqual([{ key: `${cancelled.wake}:back:1` }]);
  for (const ask of [{ state: "queued", left: false, answer: null }, { answer: { had: true } }] as Partial<OutboxEntry>[]) {
    const w = ended(ask);
    w.start().catchUp();
    expect(w.sent).toEqual([]);
  }
  const taken = ended(late);
  taken.store.takeBack(taken.reply.id);
  taken.start().catchUp();
  expect(taken.sent).toEqual([]);
});

test("an older computer is never asked: it could not hand the reply to its agent again", async () => {
  const w = ended(null, {}, []);
  await w.start().before(w.reply);
  expect(w.sent).toEqual([]);
});

const dropped: Partial<OutboxEntry> = { state: "dropped", left: false, answer: null, unlinked: true };

test("linked again: a reply the unlink dropped goes once, never at a start, never one an older version dropped or one that had left", () => {
  const w = ended(null, dropped);
  w.start().catchUp();
  expect(w.sent).toEqual([]);
  w.start().relinked(w.machine);
  w.start().relinked(w.machine);
  expect(w.sent).toEqual([{ key: w.wake, again: true }]);
  for (const quiet of [{ ...dropped, unlinked: undefined }, { ...dropped, left: true }]) {
    const old = ended(null, quiet);
    old.start().relinked(old.machine);
    old.start().catchUp();
    expect(old.sent).toEqual([]);
  }
});

test("linked again: a reply goes only with every newer one of its thread, those written while unlinked too; an older computer gets the newest alone", () => {
  const both = (marks?: string[]) => {
    const w = ended(null, dropped, marks);
    const newer = w.store.sendReply(w.reply.thread_id, { idempotency_key: "newer", words: "Stop, do not." }).reply;
    return { ...w, newer, key: `far-wake:${newer.id}:${SESSION}` };
  };
  const w = both();
  w.start().relinked(w.machine);
  w.start().relinked(w.machine);
  expect(w.sent).toEqual([{ key: w.key, earlier: [w.wake] }]);
  // Dropped again, landed or not: the same wake with both goes again, for as long as that computer knows what it was given.
  w.put(w.key, { earlier: [{ key: w.wake }] }, { ...dropped, left: true, settled_at: new Date().toISOString() });
  w.start().relinked(w.machine);
  expect(w.sent.slice(1)).toEqual([{ key: w.key, again: true, earlier: [w.wake] }]);
  w.put(w.key, { earlier: [{ key: w.wake }] }, { ...dropped, left: true, settled_at: new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString() });
  w.start().relinked(w.machine);
  expect(w.sent).toHaveLength(2);
  // The correction taken back since: the old words go on their own.
  w.put(w.key, { earlier: [{ key: w.wake }] }, { ...dropped, left: true, settled_at: new Date().toISOString() });
  w.store.takeBack(w.newer.id);
  w.start().relinked(w.machine);
  expect(w.sent.slice(2)).toEqual([{ key: w.wake, again: true }]);
  // Refused there, or given up on after its answers failed: linked again, it is tried again with the old words.
  for (const [state, carries] of [["refused", false], ["parked", true]] as const) {
    const given = both();
    given.put(given.key, carries ? { earlier: [{ key: given.wake }] } : {}, { state, left: true, answer: null, settled_at: new Date().toISOString() });
    given.start().relinked(given.machine);
    expect(given.sent).toEqual([{ key: given.key, again: true, earlier: [given.wake] }]);
  }
  const old = both([]);
  old.start().relinked(old.machine);
  expect(old.sent).toEqual([{ key: old.key }]);
  for (const newerEntry of [{ ...dropped, left: true }, { ...dropped, unlinked: undefined }]) {
    const quiet = both();
    quiet.put(quiet.key, {}, newerEntry);
    quiet.start().relinked(quiet.machine);
    expect(quiet.sent).toEqual([]);
  }
});

test("linked again: a reply on its way back that had left goes for 7 days only: that computer then forgets that its agent took it", () => {
  const days = (n: number) => new Date(Date.now() - n * 24 * 60 * 60_000).toISOString();
  const back = (more: Partial<OutboxEntry>, ask: Partial<OutboxEntry> = { answer: { kept: false } }) => {
    const w = ended(ask);
    w.put(`${w.wake}:back:1`, {}, { ...dropped, ...more });
    w.start().relinked(w.machine);
    return w.sent.length;
  };
  expect(back({ left: true, settled_at: days(6) })).toBe(1);
  expect(back({ left: true, settled_at: days(8) })).toBe(0);
  // Given up there for sure, and the way back never left: nobody there has it.
  expect(back({ settled_at: days(8) })).toBe(1);
  // Whether it was given up is not known.
  expect(back({ settled_at: days(8) }, { state: "dropped", answer: null, settled_at: days(8) })).toBe(0);
});

for (const [name, settle] of Object.entries<(w: ReturnType<typeof ended>) => unknown>({
  "taken back": ({ store, reply }) => store.takeBack(reply.id),
  "its thread archived": ({ store, reply }) => store.resolveThread(reply.thread_id, true, "person"),
  "its thread deleted": ({ store, reply }) => store.deleteThread(reply.thread_id),
  "sent to another agent": ({ store, reply }) => store.readdressMessage(reply.id, { host: "pi", session: "ses_other" }, { askerEnded: true }),
  "its agent removed from the thread": ({ store, reply }) => {
    store.sendMessage({ project_id: reply.project_id, reply_to: reply.thread_id, author: { kind: "agent", host: "pi", session: "ses_other", name: null }, body: "Here too.", wakes: true });
    store.removeFromThread(reply.thread_id, SESSION);
  },
  "a newer reply delivered": ({ store, reply }) => {
    const newer = store.sendReply(reply.thread_id, { idempotency_key: "newer", words: "By name." }).reply;
    store.recordDelivery(newer.id, { host: "pi", session: SESSION });
  },
  "its agent wrote since": ({ store, reply, machine }) =>
    store.sendMessage({ project_id: reply.project_id, reply_to: reply.thread_id, author: { kind: "agent", host: "pi", session: SESSION, name: null, machine }, body: "Done.", wakes: true }),
})) {
  test(`linked again, ${name}: the dropped reply and the one on its way back stay quiet`, () => {
    for (const back of [false, true]) {
      const w = ended(back ? { answer: { kept: false } } : null, back ? {} : dropped);
      if (back) w.put(`${w.wake}:back:1`, {}, dropped);
      settle(w);
      w.start().relinked(w.machine);
      expect(w.sent).toEqual([]);
    }
  });
}
