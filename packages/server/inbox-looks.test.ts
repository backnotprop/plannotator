/**
 * Review's items and the person's Looks good (inbox-looks.ts), on two real Inboxes linked both ways. Starts two
 * Inboxes: CI runs it.
 *
 * What regresses if this fails: a thing made on the other computer missing from Review, or answered only there; Looks
 * good on merged work waking its agent; on unmerged work never reaching it (a restart in between), reaching it twice, or
 * reaching it after a newer version or the person's "hold on"; "All look good" merging something never looked at; a
 * change merged since the last release, never seen, not named before the next one; "Not delivered" for a mere look.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxLookWord } from "@plannotator/core/inbox-looks";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer, type InboxServer } from "./inbox";
import { everyThreadWorld, unindexed, withReads } from "../../tests/helpers/every-thread-world";
import { ownLooksRead } from "./inbox-looks";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
const envWas = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME };
let root = "";
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-looks-")));
  process.env.PLANNOTATOR_TEST_SANDBOX = root;
  process.env.HOME = join(root, "home");
  mkdirSync(process.env.HOME, { recursive: true });
});
afterAll(() => {
  for (const [name, was] of [["PLANNOTATOR_TEST_SANDBOX", envWas.sandbox], ["HOME", envWas.home]] as const) {
    if (was === undefined) delete process.env[name];
    else process.env[name] = was;
  }
  rmSync(root, { recursive: true, force: true });
});

const at = (server: InboxServer) => `http://127.0.0.1:${server.port}`;
const start = (name: string, setAsideDelayMs: number, coordinator = false) => {
  const dataDir = join(root, name);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), "{}");
  return startInboxServer({ dataDir, binaryPath: null, phones: false, coordinator, setAsideDelayMs, threadPullFixture: () => ({}), tailscale: () => ({ status: 1, stdout: "", stderr: "" }) });
};
const post = async (url: string, body: Json) => {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, json: (await response.json()) as Json };
};
const looks = async (server: InboxServer, search = "?machines=1") => (await (await fetch(`${at(server)}/api/inbox/looks${search}`)).json()) as Json;
const states = (answer: Json) => (answer.items as Json[]).map((i) => [i.id, i.state]);

/** An agent's message with pictures in it, as the store keeps one. Each picture is its own bytes. */
let shot = 0;
const send = async (server: InboxServer, folder: string, args: { body: string; subject?: string; reply_to?: string; look?: InboxLookWord; look_name?: string }, pictures: string[]): Promise<string> => {
  const project = server.store.ensureProject({ name: folder, root: `/work/${folder}` });
  const { look, look_name, ...rest } = args;
  const images = pictures.map(() => {
    const n = ++shot;
    return { ref: `${n}.png`, id: `att_${String(n).padStart(26, "0")}`, path: `/work/${folder}/${n}.png`, named_path: null, name: `${n}.png`, kind: "image" as const, sent_sha256: String(n).padStart(64, "0"), size: 1, sent_mtime: new Date().toISOString() };
  });
  const body = [args.body, ...pictures.map((label, i) => `![${label}](${images[i]!.ref})`)].join("\n\n");
  const { message } = server.store.sendMessage({ ...rest, body, project_id: project.id, author: { kind: "agent", host: "codex", session: `ses_${folder}`, name: null }, ...(look ? { look: { word: look, name: look_name ?? null } } : {}), inline_images: images } as never);
  await Bun.sleep(3);
  return message.id;
};
const pull = (server: InboxServer, message: string, number: number, state: "open" | "merged" | "unknown") => {
  const thread = server.store.message(message)!.thread_id;
  const key = `github.com/acme/shop#${number}`;
  server.store.changeThreadPulls({ thread_id: thread, add: [{ key, url: `https://github.com/acme/shop/pull/${number}` }], by: { kind: "person" } });
  server.store.setThreadPullState(thread, server.store.threadPulls(thread)[0]!.pull, { state, title: null, base: null, head: null });
};
const repliesTo = (server: InboxServer, message: string) =>
  server.store.threadMessageIds(server.store.message(message)!.thread_id).map((id) => server.store.message(id)!).filter((m) => m.author.kind === "person" && m.reply_to === message);

test("a thing made on either computer is in Review on both, and Looks good there is the same here", async () => {
  const studio = await start("studio", 60_000);
  const laptop = await start("laptop", 60_000);
  try {
    const offered = await post(`${at(laptop)}/api/inbox/machines/offer`, {});
    expect((await post(`${at(studio)}/api/inbox/machines/link`, { link: offered.json.link, address: at(laptop), back: at(studio) })).status).toBe(201);
    const there = await send(laptop, "phone", { body: "The list fits now.", subject: "Phone list", look: "new", look_name: "The list" }, ["List before", "List after"]);
    const here = await send(studio, "desk", { body: "The menu is in.", subject: "Menu", look: "picked" }, ["Menu now"]);
    for (const [server, far] of [[studio, there], [laptop, here]] as const) {
      await waitFor("the other computer's thing", async () => (await looks(server)).items.length === 2, 15_000);
      const item = ((await looks(server)).items as Json[]).find((i) => i.id === far)!;
      expect(typeof item.machine).toBe("string");
      // Looks good, pressed on the computer that does not hold the thread, then its Undo.
      expect(await post(`${at(server)}/api/inbox/m/${item.machine}/messages/${far}/look`, { good: true, idempotency_key: `good-${far}` })).toMatchObject({ status: 200 });
      for (const each of [studio, laptop]) expect((await looks(each)).items.map((i: Json) => i.id)).not.toContain(far);
      expect(states(await looks(server, "?machines=1&good=1"))).toContainEqual([far, "good"]);
      expect((await post(`${at(server)}/api/inbox/m/${item.machine}/messages/${far}/look`, { good: false, idempotency_key: `undo-${far}` })).json).toEqual({ look: null });
      expect((await looks(server)).items).toHaveLength(2);
    }
    const item = ((await looks(studio)).items as Json[]).find((i) => i.id === there)!;
    expect(item).toMatchObject({ title: "The list", word: "new", state: "finished", ships: false, agent: { host: "codex" } });
    expect(item.views.map((v: Json) => v.side)).toEqual(["before", "after"]);
    laptop.stop();
    await waitFor("Studio alone", async () => (await looks(studio)).away.length === 1, 15_000);
    expect(states(await looks(studio))).toEqual([[here, "picked"]]);
  } finally {
    studio.stop();
    laptop.stop();
  }
}, 60_000);

test("seen on either computer is seen on both, for that version only, and nothing else happens", async () => {
  const studio = await start("seen-studio", 300);
  const laptop = await start("seen-laptop", 300);
  try {
    const offered = await post(`${at(laptop)}/api/inbox/machines/offer`, {});
    expect((await post(`${at(studio)}/api/inbox/machines/link`, { link: offered.json.link, address: at(laptop), back: at(studio) })).status).toBe(201);
    const there = await send(laptop, "phone", { body: "It fits.", subject: "Phone list", look: "new" }, ["List"]);
    const here = await send(studio, "desk", { body: "It is in.", subject: "Menu", look: "new" }, ["Menu"]);
    const seen = async (server: InboxServer, id: string) => ((await looks(server)).items as Json[]).find((i) => i.id === id)?.seen_at;
    for (const [server, holder, far, folder] of [[studio, laptop, there, "phone"], [laptop, studio, here, "desk"]] as const) {
      await waitFor("the other computer's thing", async () => (await looks(server)).items.length === 2, 15_000);
      pull(holder, far, 1, "open");
      const { machine } = ((await looks(server)).items as Json[]).find((i) => i.id === far)!;
      const mark = (id: string, value: boolean, key: string) => post(`${at(server)}/api/inbox/m/${machine}/messages/${id}/look-seen`, { seen: value, idempotency_key: key });
      expect(await seen(server, far)).toBeNull();
      const first = await mark(far, true, `s1-${far}`);
      expect(first.status).toBe(200);
      await mark(far, true, `s2-${far}`);
      for (const each of [studio, laptop]) expect(await seen(each, far)).toBe(first.json.seen_at);
      // A yes would have told the agent to merge by now.
      await Bun.sleep(700);
      holder.store.settleLooks(0);
      expect(repliesTo(holder, far)).toEqual([]);
      expect(states(await looks(server))).toContainEqual([far, "finished"]);
      // A newer version is new, also when the mark for the old one comes late.
      const next = await send(holder, folder, { body: "Again.", reply_to: far, look: "new" }, ["Again"]);
      expect((await mark(far, true, `late-${far}`)).status).toBe(200);
      for (const each of [studio, laptop]) expect(await seen(each, next)).toBeNull();
      expect((await post(`${at(holder)}/api/inbox/looks`, { seen: [next, "msg_nope"] })).json).toEqual({ done: [next], skipped: ["msg_nope"] });
      expect(typeof (await seen(server, next))).toBe("string");
      expect((await mark(next, false, `undo-${far}`)).json).toEqual({ seen_at: null });
      // One that cannot land (gone there, or an older Plannotator) says nothing to the person: they only looked.
      expect((await mark("msg_gone", true, `gone-${far}`)).status).toBeGreaterThanOrEqual(400);
      const held = (await (await fetch(`${at(server)}/api/inbox/outbox`)).json()) as Json;
      expect(held.notices).toEqual([]);
      for (const each of [studio, laptop]) expect(await seen(each, next)).toBeNull();
      // Their words on it say they saw it.
      holder.store.sendReply(next, { words: "Too dense.", questions: [], idempotency_key: `w-${far}` } as never);
      expect(typeof (await seen(server, next))).toBe("string");
    }
  } finally {
    studio.stop();
    laptop.stop();
  }
}, 60_000);

test("sent back, it waits again as the new version; the old one takes no more looks", async () => {
  const server = await start("back", 60_000);
  try {
    const first = await send(server, "a", { body: "Here.", subject: "The list", look: "new" }, ["List"]);
    server.store.sendReply(first, { words: "Too dense.", questions: [], idempotency_key: "r1" } as never);
    expect(states(await looks(server))).toEqual([[first, "sent_back"]]);
    // A coordinator's words to its agent are not the person's.
    const managed = await send(server, "m", { body: "Here.", subject: "The menu", look: "new" }, ["Menu"]);
    server.store.sendReply(managed, { words: "Go on.", questions: [], idempotency_key: "c1", coordinator_note: { coordinator: "coo_x", name: "Tot", host: null, kind: "send" } } as never);
    expect(states(await looks(server))).toContainEqual([managed, "finished"]);
    server.store.markLook(managed, true);
    const second = await send(server, "a", { body: "Roomier.", reply_to: first, look: "redone" }, ["List"]);
    const { items } = await looks(server);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: second, state: "waiting", asked: { text: "Too dense.", sent_back: true }, earlier: [{ id: first, said: "Too dense." }] });
    expect(await post(`${at(server)}/api/inbox/messages/${first}/look`, { good: true })).toMatchObject({ status: 409, json: { code: "look_replaced" } });
  } finally {
    server.stop();
  }
}, 60_000);

test("Looks good tells the agent to merge what is not merged, once, after Undo; merged work wakes nobody", async () => {
  const server = await start("ship", 300);
  try {
    const open = await send(server, "b", { body: "Ready.", subject: "One", look: "new" }, ["One"]);
    const undone = await send(server, "c", { body: "Ready.", subject: "Two", look: "new" }, ["Two"]);
    const merged = await send(server, "d", { body: "Shipped.", subject: "Three", look: "new" }, ["Three"]);
    pull(server, open, 1, "open");
    pull(server, undone, 2, "open");
    pull(server, merged, 3, "merged");
    // All look good never merges: only what is merged already goes.
    expect((await post(`${at(server)}/api/inbox/looks`, { good: [open, merged, "msg_nope"] })).json).toEqual({ done: [merged], skipped: [open, "msg_nope"] });
    for (const id of [open, undone]) await post(`${at(server)}/api/inbox/messages/${id}/look`, { good: true });
    await post(`${at(server)}/api/inbox/messages/${undone}/look`, { good: false });
    await waitFor("the agent told", async () => repliesTo(server, open).length === 1, 10_000);
    await Bun.sleep(700);
    server.store.settleLooks(0);
    expect([open, undone, merged].map((id) => repliesTo(server, id).length)).toEqual([1, 0, 0]);
    // Their yes is not read as words sending it back, and cannot be undone once the agent has it.
    expect(states(await looks(server, "?good=1"))).toContainEqual([open, "good"]);
    expect((await post(`${at(server)}/api/inbox/messages/${open}/look`, { good: false })).json.code).toBe("look_sent");
  } finally {
    server.stop();
  }
}, 60_000);

test("Looks good survives a restart, and is not passed on once a newer version or the person's own words came", async () => {
  let server = await start("again", 1_200);
  try {
    const kept = await send(server, "e", { body: "Ready.", subject: "One", look: "new" }, ["One"]);
    const newer = await send(server, "f", { body: "Ready.", subject: "Two", look: "new" }, ["Two"]);
    const held = await send(server, "g", { body: "Ready.", subject: "Three", look: "new" }, ["Three"]);
    for (const [i, id] of [kept, newer, held].entries()) {
      // Nobody read the pull request's state yet: still something to merge.
      pull(server, id, i + 1, "unknown");
      expect((await post(`${at(server)}/api/inbox/messages/${id}/look`, { good: true })).json.look.ship).toBe(true);
    }
    const second = await send(server, "f", { body: "One more try.", reply_to: newer, look: "new" }, ["Two"]);
    server.store.sendReply(held, { words: "Hold on.", questions: [], idempotency_key: "hold" } as never);
    server.stop();
    server = await start("again", 1_200);
    await waitFor("the agent told after the restart", async () => repliesTo(server, kept).length === 1, 10_000);
    expect(repliesTo(server, newer)).toEqual([]);
    expect(repliesTo(server, held).map((m) => m.own_words)).toEqual(["Hold on."]);
    const now = states(await looks(server, "?good=1"));
    expect(now).toContainEqual([kept, "good"]);
    expect(now).toContainEqual([second, "finished"]);
    expect(now).toContainEqual([held, "sent_back"]);
  } finally {
    server.stop();
  }
}, 60_000);

test("a comment on the picture alone sends it back with that comment; two good looks tell their agent once", async () => {
  const server = await start("marks", 300);
  try {
    const list = await send(server, "h", { body: "Ready.", subject: "Both", look: "new", look_name: "The list" }, ["List"]);
    const menu = await send(server, "h", { body: "And this.", reply_to: list, look: "new", look_name: "The menu" }, ["Menu"]);
    pull(server, list, 1, "open");
    // Pressed one after the other, as a person does: the second is due after the first was sent.
    for (const id of [list, menu]) {
      await post(`${at(server)}/api/inbox/messages/${id}/look`, { good: true });
      await Bun.sleep(450);
    }
    await waitFor("the agent told", async () => (await looks(server, "?good=1")).items.every((i: Json) => i.looked?.undo_until === null), 10_000);
    expect([list, menu].flatMap((id) => repliesTo(server, id))).toHaveLength(1);
    const picture = server.store.message(list)!.inline_images![0]!;
    server.store.saveAnnotation({ attachment_id: picture.id, version: picture.sent_sha256, annotation: { id: "ann-1", blockId: "b", startOffset: 0, endOffset: 1, type: "COMMENT", text: "Too dense here", originalText: "x", createdA: 1 } } as never);
    server.store.sendReply(list, { words: "", feedback: "Too dense here", annotation_ids: ["ann-1"], questions: [], idempotency_key: "m1" } as never);
    const item = ((await looks(server)).items as Json[]).find((i) => i.id === list)!;
    expect(item.state).toBe("sent_back");
    await send(server, "h", { body: "Roomier.", reply_to: list, look: "new", look_name: "The list" }, ["List"]);
    expect((await looks(server)).items[0]).toMatchObject({ state: "waiting", asked: { text: "Too dense here" } });
  } finally {
    server.stop();
  }
}, 60_000);

test("only words about it call a Looks good off: not an answer beside it, and one sent back beside it holds the merge", async () => {
  const server = await start("beside", 300);
  try {
    const asks = (body: string) => `${body}\n\n:::question\nWhich one?\n\n- [ ] Roomy — ![Roomy](menu-1.png)\n- [ ] Tight — ![Tight](menu-2.png)\n:::`;
    const plain = await send(server, "i", { body: asks("Ready."), subject: "One", look: "new" }, ["One"]);
    const list = await send(server, "j", { body: "Ready.", subject: "Both", look: "new", look_name: "The list" }, ["List"]);
    const menu = await send(server, "j", { body: "And this.", reply_to: list, look: "new", look_name: "The menu" }, ["Menu"]);
    pull(server, plain, 1, "open");
    pull(server, list, 2, "open");
    for (const id of [plain, list]) await post(`${at(server)}/api/inbox/messages/${id}/look`, { good: true });
    const question = server.store.questionsOf(plain)[0]!;
    server.store.sendReply(plain, { words: "", questions: [{ key: question.key, revision: question.revision, answer: { v: 1, key: question.key, kind: question.kind, prompt: question.prompt, selected: ["Roomy"] } }], idempotency_key: "q1" } as never);
    server.store.sendReply(menu, { words: "Wrong colour.", questions: [], idempotency_key: "w1" } as never);
    await waitFor("the agent told", async () => repliesTo(server, plain).length === 2, 10_000);
    await Bun.sleep(300);
    expect(repliesTo(server, list)).toEqual([]);
    const now = states(await looks(server, "?good=1"));
    for (const each of [[plain, "good"], [list, "good"], [menu, "sent_back"]]) expect(now).toContainEqual(each);
  } finally {
    server.stop();
  }
}, 60_000);

test("a coordinator keeps the Review list: what it chose, seen or not, their words; on both computers and after a restart", async () => {
  let studio = await start("coo-studio", 60_000, true);
  const laptop = await start("coo-laptop", 60_000, true);
  try {
    const offered = await post(`${at(laptop)}/api/inbox/machines/offer`, {});
    expect((await post(`${at(studio)}/api/inbox/machines/link`, { link: offered.json.link, address: at(laptop), back: at(studio) })).status).toBe(201);
    const project = studio.store.ensureProject({ name: "desk", root: "/work/desk" });
    const chat = studio.store.startPersonThread({ project_id: project.id, body: "Keep it moving.", to: { host: "codex", session: "ses_coo" }, idempotency_key: "chat" }).message;
    const made = await fetch(`${at(studio)}/api/inbox/coordinators`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(studio), "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ serverSession: studio.serverSession, thread_id: chat.id, name: "Release week" }) });
    expect(made.status).toBe(200);
    const menu = await send(studio, "menu", { body: "The menu is in.", subject: "Menu", look: "new" }, ["Menu"]);
    const list = await send(studio, "list", { body: "The list is in.", subject: "List", look: "new" }, ["List"]);
    await send(studio, "other", { body: "Not its thread.", subject: "Other", look: "new" }, ["Other"]);
    const run = (server: InboxServer, body: Json) => post(`${at(server)}/api/inbox/coordinator`, body);
    const by = { host: "codex", session: "ses_coo" };
    for (const thread of [menu, list]) expect((await run(studio, { verb: "adopt", thread, by })).status).toBe(200);
    studio.store.sendReply(list, { words: "Too dense.", questions: [], idempotency_key: "l1" } as never);
    pull(studio, menu, 1, "merged");
    // Merged, never seen, nobody chose: named to the coordinator, on nobody's list. What was sent back is not merged.
    const first = (await run(studio, { verb: "review", by })).json;
    expect(first.json).toMatchObject({ on_list: [], not_chosen: [menu] });
    expect(first.text).toContain("you have not chosen: 1");

    expect((await run(studio, { verb: "review", op: "add", threads: [list], by })).status).toBe(422);
    expect((await run(studio, { verb: "review", op: "add", threads: [menu, "msg_nope"], why: "Moved.", by })).json.code).toBe("look_not_found");
    expect((await run(studio, { verb: "review", by })).json.json.on_list).toEqual([]);
    expect((await run(studio, { verb: "review", op: "add", threads: [menu, list], why: "The menu moved.", by })).status).toBe(200);
    const listOf = async (server: InboxServer, id: string) => ((await looks(server)).items as Json[]).find((i) => i.id === id)?.list;
    await waitFor("the list on the laptop", async () => (await listOf(laptop, menu))?.choice === "show", 15_000);
    for (const each of [studio, laptop]) expect(await listOf(each, menu)).toMatchObject({ choice: "show", why: "The menu moved." });

    // One that waits for their yes still waits once they saw it; a yes settles it.
    const held = await send(studio, "held", { body: "Ready.", subject: "Held", look: "new" }, ["Held"]);
    expect((await run(studio, { verb: "adopt", thread: held, by })).status).toBe(200);
    pull(studio, held, 2, "open");
    expect((await run(studio, { verb: "review", op: "skip", threads: [held], why: "No.", hold: true, by })).status).toBe(422);
    await run(studio, { verb: "review", op: "add", threads: [held], why: "They asked to see it first.", hold: true, by });
    studio.store.markLooksSeen([held], true);
    expect((await run(studio, { verb: "review", by })).json.text).toContain("waits for their yes");
    for (const each of [studio, laptop]) expect(await listOf(each, held)).toMatchObject({ holds: true });
    studio.store.markLook(held, true);
    expect((await run(studio, { verb: "review", by })).json.text).not.toContain("waits for their yes");
    await run(studio, { verb: "review", op: "remove", threads: [held], by });

    // Two drafts and a named thing in one thread: a choice about one never takes another's hold, and remove takes every choice about its item.
    const one = await send(studio, "shelf", { body: "A first try.", subject: "Shelf" }, ["Before", "After"]);
    expect((await run(studio, { verb: "adopt", thread: one, by })).status).toBe(200);
    await run(studio, { verb: "review", op: "add", threads: [one], why: "Asked to see it.", hold: true, by });
    const named = await send(studio, "shelf", { body: "It is in.", reply_to: one, look: "new", look_name: "The shelf" }, ["Shelf"]);
    expect(await listOf(studio, named)).toMatchObject({ holds: true });
    const two = await send(studio, "shelf", { body: "Something else.", reply_to: one }, ["Before", "After"]);
    await run(studio, { verb: "review", op: "skip", threads: [two], why: "Small.", by });
    expect(await listOf(studio, named)).toMatchObject({ holds: true });
    await run(studio, { verb: "review", op: "add", threads: [two], why: "Look at the edge.", by });
    const again = await send(studio, "shelf", { body: "Wider.", reply_to: one, look: "new", look_name: "The shelf" }, ["Shelf"]);
    expect((await listOf(studio, again))?.choice).toBe("show");
    await run(studio, { verb: "review", op: "remove", threads: [again], by });
    expect(await listOf(studio, again)).toBeNull();

    // Seen on the laptop, read by the coordinator on the studio, with their words.
    const { machine } = ((await looks(laptop)).items as Json[]).find((i) => i.id === menu)!;
    await post(`${at(laptop)}/api/inbox/m/${machine}/messages/${menu}/look-seen`, { seen: true, idempotency_key: "seen-menu" });
    const read = (await run(studio, { verb: "review", by })).json;
    expect(read.json.not_chosen).toEqual([]);
    expect(read.json.items.map((i: Json) => [i.id, i.said])).toEqual(expect.arrayContaining([[list, "Too dense."], [menu, undefined]]));
    expect(read.text).toContain("2 seen");
    expect(read.text).toContain("They said: Too dense.");
    // What they said stands before the coordinator whenever it chooses; a mere look never does.
    expect(read.json.they_said.map((one: Json) => [one.id, one.text])).toEqual([[list, "Too dense."]]);

    // A newer version stays listed and is new again; left out, it is off the list and not asked about.
    const next = await send(studio, "menu", { body: "Again.", reply_to: menu, look: "new" }, ["Menu"]);
    expect((await run(studio, { verb: "review", by })).json.text).toContain(`${next}  on the list  new to them`);
    await run(studio, { verb: "review", op: "skip", threads: [next], why: "Nothing to notice.", by });
    expect((await run(studio, { verb: "review", by })).json.json).toMatchObject({ on_list: [list], not_chosen: [] });
    // Left out was said of that version: the one after it is asked about.
    const third = await send(studio, "menu", { body: "Moved too.", reply_to: menu, look: "different" }, ["Menu"]);
    expect((await run(studio, { verb: "review", op: "skip", threads: [next], why: "Nothing to notice.", by })).json.code).toBe("look_replaced");
    expect((await run(studio, { verb: "review", by })).json.json.not_chosen).toEqual([third]);
    // A thread it let go is off its list.
    await run(studio, { verb: "review", op: "add", threads: [third], why: "It moved.", by });
    expect((await listOf(studio, third))?.choice).toBe("show");
    expect((await run(studio, { verb: "release", thread: menu, by })).status).toBe(200);
    expect(await listOf(studio, third)).toBeNull();

    // Any agent reads it from the other computer; only its coordinator changes it.
    await waitFor("the laptop knows the coordinator", async () => (await run(laptop, { verb: "review", of: "Release week" })).status === 200, 15_000);
    expect((await run(laptop, { verb: "review", of: "Release week" })).json.json.on_list).toEqual([list]);
    expect((await run(laptop, { verb: "review", of: "Release week", op: "remove", threads: [list], by: { host: "codex", session: "ses_else" } })).status).not.toBe(200);
    expect((await run(studio, { verb: "review", by })).json.json.on_list).toEqual([list]);

    studio.stop();
    studio = await start("coo-studio", 60_000, true);
    const after = (await run(studio, { verb: "review", by })).json;
    expect(after.json.on_list).toEqual([list]);
    expect(after.text).toContain("Why: The menu moved.");
  } finally {
    studio.stop();
    laptop.stop();
  }
}, 60_000);

test("what is merged and not in a release is named to the coordinator, on either computer; what is out is not", async () => {
  let studio = await start("rel-studio", 60_000, true);
  const laptop = await start("rel-laptop", 60_000, true);
  /** A Plannotator checkout: #1 and #3 are in v1.0.0, #2 is merged after it. */
  const checkout = (name: string) => {
    const cwd = join(root, name);
    mkdirSync(cwd, { recursive: true });
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
    git("init", "-q", "-b", "main");
    git("remote", "add", "origin", "https://github.com/backnotprop/plannotator.git");
    git("commit", "-qm", "Start", "--allow-empty");
    for (const number of [1, 3, 2]) {
      git("checkout", "-qb", `work${number}`);
      git("commit", "-qm", "Work", "--allow-empty");
      git("checkout", "-q", "main");
      git("merge", "--no-ff", "-qm", `Merge pull request #${number} from example/work`, `work${number}`);
      if (number === 3) git("tag", "v1.0.0");
    }
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    return cwd;
  };
  const make = (server: InboxServer, folder: string, cwd: string, name: string, pulls: number[]) => {
    const project = server.store.ensureProject({ name: folder, root: cwd });
    const n = ++shot;
    const image = { ref: `${n}.png`, id: `att_${String(n).padStart(26, "0")}`, path: join(cwd, `${n}.png`), named_path: null, name: `${n}.png`, kind: "image" as const, sent_sha256: String(n).padStart(64, "0"), size: 1, sent_mtime: new Date().toISOString() };
    const { message } = server.store.sendMessage({ subject: name, body: `Done.\n\n![${name}](${n}.png)`, project_id: project.id, author: { kind: "agent", host: "codex", session: `ses_${name}`, name: null }, look: { word: "new", name: null }, inline_images: [image] } as never);
    for (const number of pulls) {
      const key = `github.com/backnotprop/plannotator#${number}`;
      server.store.changeThreadPulls({ thread_id: message.id, add: [{ key, url: `https://github.com/backnotprop/plannotator/pull/${number}` }], by: { kind: "person" } });
      server.store.setThreadPullState(message.id, key, { state: "merged", title: null, base: null, head: null });
    }
    return message.id;
  };
  try {
    const offered = await post(`${at(laptop)}/api/inbox/machines/offer`, {});
    expect((await post(`${at(studio)}/api/inbox/machines/link`, { link: offered.json.link, address: at(laptop), back: at(studio) })).status).toBe(201);
    const project = studio.store.ensureProject({ name: "desk", root: "/work/desk" });
    const chat = studio.store.startPersonThread({ project_id: project.id, body: "Keep it moving.", to: { host: "codex", session: "ses_rel" }, idempotency_key: "chat" }).message;
    expect((await fetch(`${at(studio)}/api/inbox/coordinators`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(studio), "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ serverSession: studio.serverSession, thread_id: chat.id, name: "Release" }) })).status).toBe(200);
    const by = { host: "codex", session: "ses_rel" };
    const run = (body: Json) => post(`${at(studio)}/api/inbox/coordinator`, { ...body, by });
    const here = checkout("here");
    const there = checkout("there");
    const out = [make(studio, "here", here, "Out here", [1, 3]), make(laptop, "there", there, "Out there", [1])];
    // One released, one merged since: not out.
    const next = [make(studio, "here", here, "Both here", [1, 2]), make(laptop, "there", there, "Next there", [2])];
    await waitFor("the laptop's threads", async () => (await looks(studio)).items.length === 4, 15_000);
    for (const thread of [out[0], next[0]]) expect((await run({ verb: "adopt", thread })).status).toBe(200);
    // What a start on the laptop leaves on the record.
    const { machine } = ((await looks(studio)).items as Json[]).find((i) => i.id === out[1])!;
    studio.stop();
    const file = join(root, "rel-studio", "inbox", "coordinators.json");
    const kept = JSON.parse(readFileSync(file, "utf8")) as Json;
    for (const thread of [out[1], next[1]]) kept.coordinators[0].managed.push({ thread_id: thread, how: "started", from_message_id: null, added_at: new Date().toISOString(), machine });
    writeFileSync(file, JSON.stringify(kept));
    studio = await start("rel-studio", 60_000, true);
    await waitFor("every thread held", async () => (await run({ verb: "review", all: true })).json.json.items.length === 4, 15_000);
    const read = (await run({ verb: "review" })).json;
    expect([...read.json.not_chosen].sort()).toEqual([...next].sort());
    expect((await run({ verb: "review", all: true })).json.text).toContain("v1.0.0");
  } finally {
    studio.stop();
    laptop.stop();
  }
}, 60_000);

test("Review's items read only the threads where an agent sent pictures or files, and are the ones reading every thread gave", () => {
  const w = everyThreadWorld();
  try {
    const before = ownLooksRead(unindexed(w.store), [], 5_000);
    expect(before.items.length).toBeGreaterThan(3);
    expect(ownLooksRead(w.store, [], 5_000)).toEqual(before);
    const evicted = w.evicted();
    const { value, reads } = withReads(evicted, () => ownLooksRead(evicted, [], 5_000));
    expect(value).toEqual(before);
    const agentFiles = w.store.threadIds().filter((id) =>
      w.store.threadMessageIds(id).some((m) => {
        const message = w.store.message(m)!;
        return message.author.kind === "agent" && (!!message.attachments?.length || !!message.inline_images?.length);
      }),
    );
    expect(reads).toBeLessThanOrEqual(agentFiles.length);
    expect(reads).toBeLessThan(w.store.threadIds().length / 2);
  } finally {
    w.remove();
  }
});
