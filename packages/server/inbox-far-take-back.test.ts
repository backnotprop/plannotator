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
import { INBOX_ASKER_RESTART_GRACE_MS } from "./inbox-sessions";
import { createFarTakeBack, TAKE_BACK_ASKS_MARK, WAKES_TOGETHER_MARK } from "./inbox-far-take-back";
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
let link: (online?: boolean) => Promise<void>;
/** Between the two: `down` answers nothing; `deaf` lets a take-back's question in and no answer out; `mute` stops the question; `lost` and `unanswered` go down with the first wake, not let in or its answer not out; `unlisted` never answers for its list. */
let line: "unlisted" | "up" | "down" | "deaf" | "mute" | "lost" | "unanswered" = "up";
/** The way back answers nothing either. */
let backDown = false;
/** How far this computer's clock for its sessions is ahead: past the time after a start in which every agent counts as there. */
let ahead = 0;
let restartThere = async () => {};
let restartHere = async () => {};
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
    const server = await startInboxServer({ dataDir: join(root, name), binaryPath: null, phones: false, ...(name === "studio" ? { sessionsNow: () => Date.now() + ahead } : {}), tailscale: () => ({ status: 0, stdout: "{}", stderr: "" }) });
    undo.push(() => server.stop());
    return server;
  };
  here = await start("studio");
  there = await start("laptop");
  restartThere = async () => {
    await there.stop();
    there = await start("laptop");
  };
  restartHere = async () => {
    await here.stop();
    here = await start("studio");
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
      if (line === "unlisted" && url.pathname.endsWith("/threads")) return new Response(null, { status: 502 });
      if (line === "lost" && url.pathname.endsWith("/far-wake")) {
        line = "down";
        return new Response(null, { status: 502 });
      }
      const body = req.method === "GET" ? undefined : await req.text();
      if (line === "mute" && body?.includes('"withdrawn":true')) return new Response(null, { status: 502 });
      const answer = await fetch(`${at(there)}${url.pathname}${url.search}`, { method: req.method, headers: req.headers, body, signal: AbortSignal.any([req.signal, cut.signal]), decompress: false }).catch(() => new Response(null, { status: 502 }));
      if (line === "unanswered" && url.pathname.endsWith("/far-wake")) {
        line = "down";
        return new Response(null, { status: 502 });
      }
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
      return fetch(`${at(here)}${url.pathname}${url.search}`, { method: req.method, headers: req.headers, body: req.method === "GET" ? undefined : await req.text(), signal: AbortSignal.any([req.signal, cut.signal]), decompress: false }).catch(() => new Response(null, { status: 502 }));
    },
  });
  undo.push(() => wayBack.stop(true));
  link = async (online = true) => {
    const offered = (await post(there, "/api/inbox/machines/offer", {})).json;
    expect((await post(here, "/api/inbox/machines/link", { link: offered.link, address: `http://127.0.0.1:${door.port}`, back: `http://127.0.0.1:${wayBack.port}` })).status).toBe(201);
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
  expect(refused).toMatchObject({ status: 422, json: { code: "cannot_take_back", machine: thereId } });
  expect(givenUp(id)).toBe(true);
  line = "up";
  await arrives(id);
  await event({ type: "given_back" });
  await waitFor("online again", async () => (await stateThere()) === "online");
  expect((await takeBack(id)).status).toBe(200);
  expect(await asks()).not.toContain(id);
}, 60_000);

for (const [taken, when] of [[false, "at once"], [true, "at once"], [false, "with the reply on its way back"], [true, "with the reply on its way back"]] as const) {
  test(`given up there and its answer lost, with a newer one ${taken ? "its agent took while unlinked" : "still waiting there"}, then unlinked ${when} and linked again: the agent gets it once, ${taken ? "after it" : "first"}`, async () => {
    const older = await reply(`Given up, ${taken}, ${when}.`);
    const newer = await reply(`Behind it, ${taken}, ${when}.`);
    await arrives(newer);
    await event({ type: "given_back" });
    line = "deaf";
    const refused = takeBack(older);
    await waitFor("given up there", () => givenUp(older));
    if (when !== "at once") {
      line = "down";
      expect((await refused).status).toBe(422);
    }
    expect((await post(here, `/api/inbox/machines/${thereId}/unlink`, {})).status).toBe(200);
    expect((await refused).status).toBe(422);
    const mine = async () => (await asks()).filter((id) => id === older || id === newer);
    expect(await mine()).toEqual([newer]);
    await event({ type: taken ? "delivered" : "given_back", ...(taken ? { id: newer } : {}) });
    line = "up";
    await link();
    await arrives(older);
    expect(await mine()).toEqual(taken ? [older] : [older, newer]);
    for (const id of [older, newer]) await event({ type: "delivered", id });
    await waitFor("told", () => !!here.store.message(older)?.delivery);
    await restartHere();
    await waitFor("online again", async () => (await stateThere()) === "online", 60_000);
    await Bun.sleep(1_000);
    expect(await mine()).toEqual([]);
  }, 120_000);
}

test("unlinked: a reply that waits promises no next turn, though its agent was last seen there; one that may have gone stays saved", async () => {
  const get = async (path: string) => (await (await fetch(`${at(here)}${path}`, { headers: { "Sec-Fetch-Site": "same-origin" } })).json()) as Json;
  const reasonOf = async () => ((await get("/api/inbox/threads")).sections as Json[]).flatMap((s) => s.threads as Json[]).find((r) => r.thread_id === thread)?.delivery?.reason as string;
  const asker = async () => (await get(`/api/inbox/threads/${thread}/sessions?asker=${SESSION}`)).asker as Json;
  await bridge("poll", { waitMs: 0, tags: true, project_path: root, started_at: Date.now() });
  await waitFor("its agent is listed here", async () => ((await get(`/api/inbox/threads/${thread}/taggable`)).sessions as Json[]).some((s) => s.session === SESSION), 20_000);

  const maybe = await reply("May have gone.");
  await arrives(maybe);
  await event({ type: "given_back" });
  await event({ type: "delivered", id: maybe });
  await waitFor("told", () => !!here.store.message(maybe)?.delivery);
  line = "unanswered";
  const gone = await reply("No answer to its wake.");
  await waitFor("it went, unanswered", () => line === "down");
  expect((await post(here, `/api/inbox/machines/${thereId}/unlink`, {})).status).toBe(200);
  expect(await asker()).toMatchObject({ connection: { busy: null, send_now: false, uncertain: [gone] } });
  expect(await reasonOf()).toBe("reads");

  const written = await reply("Written while unlinked.");
  expect(await asker()).toMatchObject({ session: SESSION, connection: null });
  expect(await reasonOf()).toBe("away");

  line = "up";
  await link();
  await arrives(written);
  for (const id of [gone, written]) await event({ type: "delivered", id });
  await waitFor("told", () => !!here.store.message(written)?.delivery);
}, 120_000);

describe("agents on two linked computers", () => {
  const OTHER = "ses_far_two";
  let third: InboxServer;
  let thirdId = "";
  let thirdDown = false;
  let door: ReturnType<typeof Bun.serve>;
  const ask = async (route: string, body: object) =>
    (await (await fetch(`${at(third)}/api/inbox/bridge/${route}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${third.token}` }, body: JSON.stringify({ session: OTHER, host: "pi", wake_id: "w1", project_path: root, ...body }) })).json()) as Json;
  const look = async () => {
    const got = ((await ask("poll", { waitMs: 0, tags: true })).commands as Json[]).map((c) => c.id as string);
    await ask("event", { type: "given_back" });
    return got;
  };
  const linkThird = async () => {
    const offered = (await post(third, "/api/inbox/machines/offer", {})).json;
    expect((await post(here, "/api/inbox/machines/link", { link: offered.link, address: `http://127.0.0.1:${door.port}`, back: at(here) })).status).toBe(201);
    await waitFor("the third is online", async () => (await stateOf(here, thirdId)) === "online");
  };

  beforeAll(async () => {
    mkdirSync(join(root, "third"), { recursive: true });
    third = await startInboxServer({ dataDir: join(root, "third"), binaryPath: null, phones: false, tailscale: () => ({ status: 0, stdout: "{}", stderr: "" }) });
    undo.push(() => third.stop());
    thirdId = ((await (await fetch(`${at(third)}/api/inbox/health`)).json()) as Json).inbox_id;
    door = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      idleTimeout: 0,
      fetch: async (req) => {
        const url = new URL(req.url);
        if (thirdDown) return new Response(null, { status: 502 });
        return fetch(`${at(third)}${url.pathname}${url.search}`, { method: req.method, headers: req.headers, body: req.method === "GET" ? undefined : await req.text(), signal: req.signal, decompress: false }).catch(() => new Response(null, { status: 502 }));
      },
    });
    undo.push(() => door.stop(true));
    await look();
    await linkThird();
  });

  for (const restarts of [false, true]) {
    test(`one linked again while a reply for both is being taken back, and a new one is written${restarts ? ", then this Inbox restarts" : ""}: its agent gets all, in order, once`, async () => {
      const project = here.store.ensureProject({ name: "harbor", root });
      const both = here.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "pi", session: SESSION, name: "Pi", machine: thereId }, body: "Both?", wakes: true }).message.thread_id;
      const write = async (words: string) => {
        await fetch(`${at(here)}/api/inbox/threads/${both}/taggable`);
        const sent = await post(here, `/api/inbox/messages/${both}/reply`, { idempotency_key: `${words} ${restarts}`, words, tags: [{ host: "pi", session: OTHER, machine: thirdId }] });
        expect(sent.status).toBe(200);
        return sent.json.reply.id as string;
      };
      await look();
      const first = await write("First.");
      await waitFor("the third has it", async () => (await look()).includes(first));
      await ask("event", { type: "delivered", id: first });
      thirdDown = true;
      // A write that finds nobody there is how the link learns it.
      await write("Finds nobody.");
      await waitFor("the third is away", async () => (await stateOf(here, thirdId)) !== "online");
      const a = await write("a");
      const b = await write("b");
      await arrives(b);
      await event({ type: "given_back" });
      expect((await post(here, `/api/inbox/machines/${thirdId}/unlink`, {})).status).toBe(200);
      thirdDown = false;
      line = "mute";
      const pressed = takeBack(b).catch(() => ({ status: 0 }));
      await linkThird();
      const e = await write("e");
      await Bun.sleep(1_000);
      expect(await look()).toEqual([]);
      if (restarts) await restartHere();
      expect((await pressed).status).not.toBe(200);
      line = "up";
      await waitFor("the third has the new one", async () => (await look()).includes(e), 60_000);
      expect(await look()).toEqual([a, b, e]);
      for (const id of [a, b, e]) await ask("event", { type: "delivered", id });
      await waitFor("online again", async () => (await stateThere()) === "online" && (await stateHere()) === "online", 60_000);
      for (const id of (await asks()).filter((one) => here.store.message(one)?.thread_id === both)) await event({ type: "delivered", id });
      await event({ type: "given_back" });
      await waitFor("told", () => [a, b, e].every((id) => here.store.message(id)?.tags?.every((tag) => tag.delivery)));
    }, 120_000);
  }

  afterAll(async () => {
    await post(here, `/api/inbox/machines/${thirdId}/unlink`, {});
  });
});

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

for (const how of ["it went there", "it went there, its answer lost", "it never left"] as const) {
  test(`unlinked, then this Inbox restarts and the agent reads as ended, ${how}: ${how === "it never left" ? "it moves to another session" : "it is moved to no other session"}, and linked again one agent gets it, once`, async () => {
    const FAR = `ses_far ${how}`.replace(/\W+/g, "_");
    const OTHER = `ses_other ${how}`.replace(/\W+/g, "_");
    const poll = async (server: InboxServer, session: string) =>
      ((await (await fetch(`${at(server)}/api/inbox/bridge/poll`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` }, body: JSON.stringify({ session, host: "pi", wake_id: "w1", project_path: root, waitMs: 0, tags: true }) })).json()) as Json).commands.map((c: Json) => c.id) as string[];
    const unlink = async () => expect((await post(here, `/api/inbox/machines/${thereId}/unlink`, {})).status).toBe(200);
    await poll(there, FAR);
    const project = here.store.ensureProject({ name: "harbor", root });
    const asked = here.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "pi", session: FAR, name: "Pi", machine: thereId }, body: "Ship it?", wakes: true }).message.id;
    if (how === "it never left") await unlink();
    if (how === "it went there, its answer lost") line = "unanswered";
    const id = (await post(here, `/api/inbox/messages/${asked}/reply`, { idempotency_key: how, words: "Yes, once." })).json.reply.id as string;
    if (how === "it went there") await waitFor("it is there", async () => (await poll(there, FAR)).includes(id));
    if (how === "it went there, its answer lost") await waitFor("the line went", () => line === "down");
    if (how !== "it never left") await unlink();
    await restartHere();
    ahead += INBOX_ASKER_RESTART_GRACE_MS + 1_000;
    await poll(here, OTHER);

    const moved = await post(here, `/api/inbox/messages/${id}/to`, { to: { host: "pi", session: OTHER } });
    line = "up";
    await link();
    await Bun.sleep(1_500);
    const got = [...(await poll(there, FAR)).map((one) => [FAR, one]), ...(await poll(here, OTHER)).map((one) => [OTHER, one])];
    if (how === "it never left") {
      expect(moved.status).toBe(200);
      expect(got).toEqual([[OTHER, id]]);
    } else {
      expect(got).toEqual([[FAR, id]]);
      expect(moved).toMatchObject({ status: 422, json: { code: "session_still_live" } });
    }
  }, 60_000);
}

for (const between of ["its Inbox restarts", "a correction is written"] as const) {
  test(`linked again, and ${between} before it hears from that computer: the dropped reply goes there, a correction with it, and one taken back is withdrawn`, async () => {
    const taken = await reply(`Taken back, ${between}.`);
    await arrives(taken);
    await event({ type: "given_back" });
    line = "down";
    await reply(`Finds nobody there, ${between}.`);
    await waitFor("away", async () => (await stateThere()) !== "online");
    const old = await reply(`Dropped, ${between}.`);
    expect((await post(here, `/api/inbox/machines/${thereId}/unlink`, {})).status).toBe(200);
    expect((await takeBack(taken)).status).toBe(200);
    line = "unlisted";
    await link(false);
    const newer = between === "a correction is written" ? await reply("Dropped: corrected.") : null;
    if (!newer) await restartHere();
    await Bun.sleep(1_000);
    const mine = (ids: string[]) => ids.filter((id) => [taken, old, newer].includes(id));
    expect(mine(await asks())).toEqual([taken]);
    await event({ type: "given_back" });
    line = "up";
    let got: string[] = [];
    await waitFor("handed", async () => (got = mine(await asks())).some((id) => id !== taken), 60_000);
    expect(got).toEqual(newer ? [old, newer] : [old]);
    for (const id of got) await event({ type: "delivered", id });
    await waitFor("told", () => got.every((id) => here.store.message(id)?.delivery));
    // Nothing of it goes again at a later start.
    await restartHere();
    await waitFor("online again", async () => (await stateThere()) === "online", 60_000);
    await Bun.sleep(1_000);
    expect(mine(await asks())).toEqual([]);
  }, 120_000);
}

for (const [how, name] of [["lost", "before the wake got there"], ["unanswered", "after it got there, before its answer"]] as const) {
  test(`a correction written while unlinked, the line gone ${name}, unlinked again: linked again, the agent is handed the old words and the correction together, once`, async () => {
    await event({ type: "given_back" });
    line = "down";
    await reply(`Finds nobody there, ${how}.`);
    await waitFor("away", async () => (await stateThere()) !== "online");
    const old = await reply(`Yes, delete it (${how}).`);
    const unlink = async () => expect((await post(here, `/api/inbox/machines/${thereId}/unlink`, {})).status).toBe(200);
    await unlink();
    const newer = await reply(`Stop, do not (${how}).`);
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
      line = how;
      const first = link(false);
      await waitFor("the line went", () => line === "down");
      await Bun.sleep(1_000);
      expect(handed).toEqual(how === "lost" ? [] : [[old, newer]]);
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

  test("moved while that computer is away, then unlinked: linked again, it is told, and its agent is not given it, nor the earlier one that went along", async () => {
    const earlier = await notDelivered("Along, unlinked.");
    const id = await notDelivered("Moved, unlinked.");
    await away(true);
    expect((await move(id)).status).toBe(200);
    expect((await post(here, `/api/inbox/machines/${thereId}/unlink`, {})).status).toBe(200);
    await away(false);
    await link();
    await waitFor("given up there", () => settledThere(id) && settledThere(earlier), 60_000);
    for (const one of [earlier, id]) rmSync(claimOf(one), { recursive: true });
    expect(await waitsThere()).toEqual([]);
    expect(await nearAsks()).toEqual([earlier, id]);
    await waitFor("online again", async () => (await stateThere()) === "online" && (await stateHere()) === "online", 60_000);
    for (const one of [earlier, id]) here.store.recordDelivery(one, { host: "pi", session: NEAR });
  }, 120_000);

  test("two replies written while unlinked, gone together once linked again: the newer one is moved, and its first agent gets neither", async () => {
    expect((await post(here, `/api/inbox/machines/${thereId}/unlink`, {})).status).toBe(200);
    const earlier = await reply("Written unlinked.");
    const id = await reply("Written after it.");
    await link();
    for (const one of [earlier, id]) await arrives(one);
    await event({ type: "given_back" });
    for (const one of [earlier, id]) stops(one);
    await waitFor("not delivered here", async () => (await stuck()).includes(id));
    await nearAsks();
    expect((await move(id)).status).toBe(200);
    for (const one of [earlier, id]) rmSync(claimOf(one), { recursive: true });
    expect(await waitsThere()).toEqual([]);
    expect([earlier, id].map(settledThere)).toEqual([true, true]);
    expect(await nearAsks()).toEqual([earlier, id]);
    for (const one of [earlier, id]) here.store.recordDelivery(one, { host: "pi", session: NEAR });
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

  for (const back of [true, false]) {
    test(`moved right after a link was made again, its first list late: refused when it does not come, and pressed again as it comes ${back ? "it is refused, as its agent is back" : "it moves"}`, async () => {
      const id = await notDelivered(`Moved in the window, ${back}.`);
      expect((await post(here, `/api/inbox/machines/${thereId}/unlink`, {})).status).toBe(200);
      line = "unlisted";
      await link(false);
      expect(await move(id)).toMatchObject({ status: 422, json: { code: "cannot_take_back", error: expect.stringMatching(/ cannot be reached now\.$/), machine: thereId } });
      const pressed = move(id);
      await Bun.sleep(500);
      if (back) rmSync(join(claimOf(id), "reported"));
      expect(await nearAsks()).toEqual([]);
      line = "up";
      const answer = await pressed;
      if (back) {
        expect(answer).toMatchObject({ status: 422, json: { code: "session_still_live" } });
        rmSync(claimOf(id), { recursive: true });
        await arrives(id);
        expect(await nearAsks()).toEqual([]);
        await event({ type: "delivered", id });
        await waitFor("told", () => here.store.message(id)?.delivery?.session === SESSION);
      } else {
        expect(answer.status).toBe(200);
        rmSync(claimOf(id), { recursive: true });
        expect(await waitsThere()).toEqual([]);
        expect(await nearAsks()).toEqual([id]);
        here.store.recordDelivery(id, { host: "pi", session: NEAR });
      }
      await waitFor("online again", async () => (await stateThere()) === "online" && (await stateHere()) === "online", 60_000);
    }, 120_000);
  }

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
    held.set(key, { key, machine, route: "far-wake", n: held.size + 1, body: { reply_id: reply.id, session: SESSION, ...body }, state: "delivered", left: true, answer: { kept: true }, ...more } as OutboxEntry).get(key)!;
  put(wake, {}, wakeEntry);
  if (ask) put(`${wake}:ask:1`, { ask: true }, ask);
  const again: string[] = [];
  const sent: { key: unknown; follows?: string; again?: boolean; earlier?: string[] }[] = [];
  /** `asked`: the other computer's answer to a question, which it is there to give. */
  const start = (listed = true, asked?: Promise<OutboxEntry>) =>
    createFarTakeBack({
      store,
      online: () => !!asked,
      marks: () => (listed ? marks : null),
      justLinked: () => !listed || !!asked,
      goOver: (one) => void again.push(one),
      nameOf: () => "Laptop",
      hold: async (_machine, _route, body, _thread, _wait, own) => {
        const key = String(body.idempotency_key);
        if (asked && body.ask) return asked;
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
  return { store, machine, reply, wake, put, sent, again, start };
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

test("linked again: a reply goes only with every newer one of its thread, those written while unlinked too; an older computer gets each on its own, oldest first", () => {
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
  w.put(w.key, { reply_id: w.newer.id, earlier: [{ reply_id: w.reply.id, key: w.wake }] }, { ...dropped, left: true, settled_at: new Date().toISOString() });
  w.start().relinked(w.machine);
  expect(w.sent.slice(1)).toEqual([{ key: w.key, again: true, earlier: [w.wake] }]);
  w.put(w.key, { reply_id: w.newer.id, earlier: [{ reply_id: w.reply.id, key: w.wake }] }, { ...dropped, left: true, settled_at: new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString() });
  w.start().relinked(w.machine);
  expect(w.sent).toHaveLength(2);
  // The correction taken back since: the old words go on their own.
  w.put(w.key, { reply_id: w.newer.id, earlier: [{ reply_id: w.reply.id, key: w.wake }] }, { ...dropped, left: true, settled_at: new Date().toISOString() });
  w.store.takeBack(w.newer.id);
  w.start().relinked(w.machine);
  expect(w.sent.slice(2)).toEqual([{ key: `${w.key}:taken`, again: true }, { key: w.wake, again: true }]);
  // Refused there, or given up on after its answers failed: linked again, it is tried again with the old words.
  for (const [state, carries] of [["refused", false], ["parked", true]] as const) {
    const given = both();
    given.put(given.key, { reply_id: given.newer.id, ...(carries ? { earlier: [{ reply_id: given.reply.id, key: given.wake }] } : {}) }, { state, left: true, answer: null, settled_at: new Date().toISOString() });
    given.start().relinked(given.machine);
    expect(given.sent).toEqual([{ key: given.key, again: true, earlier: [given.wake] }]);
  }
  const old = both([]);
  old.start().relinked(old.machine);
  expect(old.sent).toEqual([{ key: old.wake, again: true }, { key: old.key }]);
  for (const newerEntry of [{ ...dropped, left: true }, { ...dropped, unlinked: undefined }]) {
    const quiet = both();
    quiet.put(quiet.key, { reply_id: quiet.newer.id }, newerEntry);
    quiet.start().relinked(quiet.machine);
    expect(quiet.sent).toEqual([]);
  }
});

test("linked again: a computer that may hold a reply taken back or moved since is told so once, with the older ones it carried", async () => {
  const moved = (w: ReturnType<typeof ended>, id = w.reply.id) => w.store.readdressMessage(id, { host: "pi", session: "ses_other" }, { askerEnded: true });
  const there = { ...dropped, left: true };
  for (const [ask, key] of [[null, ":ask:1"], [{ state: "dropped", left: true, answer: null }, ":ask:2"], [{ state: "dropped", left: false, answer: null }, ":ask:2"]] as const) {
    const w = ended(ask, there);
    moved(w);
    w.start().relinked(w.machine);
    w.start().relinked(w.machine);
    expect(w.sent).toEqual([{ key: `${w.wake}${key}` }]);
  }
  const taken = ended(null, there);
  taken.store.takeBack(taken.reply.id);
  taken.put(`${taken.wake}:taken`, { withdrawn: true }, { ...dropped });
  taken.start().relinked(taken.machine);
  taken.start().relinked(taken.machine);
  expect(taken.sent).toEqual([{ key: `${taken.wake}:taken`, again: true }]);

  // Written while unlinked: it only went along with the newer one, with no entry of its own.
  const w = ended(null, { state: "refused" });
  const [along, newer] = ["Along.", "Stop, do not."].map((words) => w.store.sendReply(w.reply.thread_id, { idempotency_key: words, words }).reply);
  const [alongKey, key] = [along!, newer!].map(({ id }) => `far-wake:${id}:${SESSION}`);
  w.put(key!, { reply_id: newer!.id, earlier: [{ reply_id: along!.id, key: alongKey }] }, there);
  moved(w, newer!.id);
  w.start().relinked(w.machine);
  expect(w.sent).toEqual([{ key: `${alongKey}:ask:1` }, { key: `${key}:ask:1` }]);
});

for (const refused of [false, true]) {
  test(`linked again while a newer reply is being taken back, then ${refused ? "refused: both go" : "taken back: the older one goes"}, once, with one written meanwhile`, async () => {
    const w = ended(null, dropped);
    const newer = w.store.sendReply(w.reply.thread_id, { idempotency_key: "newer", words: "By name." }).reply;
    const key = `far-wake:${newer.id}:${SESSION}`;
    w.put(key, { reply_id: newer.id }, { ...dropped, left: true, settled_at: new Date().toISOString() });
    let answer!: (entry: OutboxEntry) => void;
    const far = w.start(true, new Promise((done) => (answer = done)));
    const pressed = far.before(newer).then(() => void w.store.takeBack(newer.id), () => {});
    expect(far.relinked(w.machine)).toBe(false);
    // Nothing on its own there either, one written now included; the machine's other threads go on.
    expect([w.reply.thread_id, "msg_other"].map((id) => far.waits(w.machine, id))).toEqual([true, false]);
    const last = w.store.sendReply(w.reply.thread_id, { idempotency_key: "last", words: "And today." }).reply;
    const lastKey = `far-wake:${last.id}:${SESSION}`;
    expect(far.relinked(w.machine)).toBe(false);
    expect(w.sent).toEqual([]);
    answer(w.put(`${key}:ask:1`, { reply_id: newer.id, ask: true }, refused ? { ...dropped, left: true, settled_at: new Date().toISOString() } : { answer: { kept: false } }));
    await pressed;
    await waitFor("called again", () => w.again.length > 0);
    expect(w.sent).toEqual([]);
    expect(far.relinked(w.machine)).toBe(true);
    expect(w.sent).toEqual([{ key: lastKey, earlier: refused ? [w.wake, key] : [w.wake] }]);
  });
}

test("linked again while a reply of a thread deleted meanwhile is still being taken back: another thread left for later is still called again", async () => {
  const w = ended(null, dropped);
  const author: InboxAuthor = { kind: "agent", host: "pi", session: SESSION, name: null, machine: w.machine };
  const question = w.store.sendMessage({ project_id: w.reply.project_id, author, body: "And this?", wakes: true }).message;
  const gone = w.store.sendReply(question.id, { idempotency_key: "gone", words: "Never mind." }).reply;
  w.put(`far-wake:${gone.id}:${SESSION}`, { reply_id: gone.id }, { ...dropped, left: true });
  w.put(`far-wake:${gone.id}:${SESSION}:ask:1`, { reply_id: gone.id, ask: true }, { state: "sending", answer: null });
  let answer!: (entry: OutboxEntry) => void;
  const far = w.start(true, new Promise((done) => (answer = done)));
  const newer = w.store.sendReply(w.reply.thread_id, { idempotency_key: "newer", words: "By name." }).reply;
  w.put(`far-wake:${newer.id}:${SESSION}`, { reply_id: newer.id }, { ...dropped, left: true, settled_at: new Date().toISOString() });
  const pressed = [gone, newer].map((one) => far.before(one).catch(() => {}));
  w.store.deleteThread(question.id);
  expect(w.store.message(gone.id)).toBeNull();
  expect(far.relinked(w.machine)).toBe(false);
  expect(far.waits(w.machine, w.reply.thread_id)).toBe(true);
  answer(w.put(`far-wake:${newer.id}:${SESSION}:ask:1`, { reply_id: newer.id, ask: true }, { ...dropped, left: true, settled_at: new Date().toISOString() }));
  await Promise.all(pressed);
  await waitFor("called again", () => w.again.length > 0);
  expect(far.relinked(w.machine)).toBe(true);
  expect(w.sent.at(-1)).toMatchObject({ earlier: [w.wake] });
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
  "a newer reply delivered (only one whose Take back was refused follows it)": ({ store, reply }) => {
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
      expect(w.sent.map((one) => one.key)).toEqual(back && name.startsWith("a newer") ? [`${w.wake}:back:1`] : []);
    }
  });
}
