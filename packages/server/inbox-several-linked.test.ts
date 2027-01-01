/**
 * Several Inboxes on two real Inboxes linked both ways. What can regress: two Inboxes of one name made apart staying
 * two; a move of a linked computer's thread taken from a bare call; one made while that computer is away lost, not
 * shown, or done there after its Undo; a New message landing in another Inbox than the one it was written in; an agent
 * there not joining the Inbox its thread here moved to; a page of one Inbox showing that computer's other threads.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxId } from "@plannotator/core/inbox-types";
import { INBOX_FIRST_ID as FIRST, type InboxBoxId } from "@plannotator/shared/inbox/inbox-set";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer } from "./inbox";
realProcessTimeout();

type Json = Record<string, any>;
type World = Awaited<ReturnType<typeof startInboxServer>>;
const box = (n: number): InboxBoxId => `box_${"0".repeat(25)}${n}`;
const [WORK, WORK_B, HOME] = [box(1), box(2), box(3)];
const envWas = { PLANNOTATOR_TEST_SANDBOX: process.env.PLANNOTATOR_TEST_SANDBOX, PLANNOTATOR_DATA_DIR: process.env.PLANNOTATOR_DATA_DIR };
const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-several-linked-")));
const dirs = { a: join(root, "a"), b: join(root, "b") };
let [a, b]: World[] = [];
let [onA, onB] = ["", ""];

const at = (one: World) => `http://127.0.0.1:${one.port}`;
const get = async (one: World, path: string) => (await (await fetch(`${at(one)}/api/inbox/${path}`)).json()) as Json;
let keys = 0;
const press = async (one: World, path: string, body: Json, window = true) => {
  const { serverSession } = await get(one, "health");
  const response = await fetch(`${at(one)}/api/inbox/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(window ? { Origin: at(one) } : {}) },
    body: JSON.stringify({ ...(window ? { serverSession } : {}), idempotency_key: `several-${++keys}`, ...body }),
  });
  return { status: response.status, json: (await response.json()) as Json };
};
const thread = (store: InboxStore, session: string, inbox: InboxBoxId, words = session): string => {
  const project = store.ensureProject({ name: "work", root: store.dir });
  store.inboxes.agents.join(session, inbox);
  return store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session, name: "Claude Code" }, thread: words, subject: words, body: words }).message.thread_id;
};
const make = (store: InboxStore, id: InboxBoxId, name: string) => store.inboxes.places.create({ id, name, colour: "blue", created_at: "2026-01-01T00:00:00.000Z" }, () => store.threadIds("all"));
/** Where the next thread of B's agent starts there; the thread goes again. */
const nextOnB = (session: string): InboxBoxId => {
  const project = b.store.ensureProject({ name: "work", root: b.store.dir });
  const { id } = b.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session, name: "Claude Code" }, body: "Next." }).message;
  const inbox = b.store.inboxes.inboxOf(id);
  b.store.deleteThread(id);
  return inbox;
};
const rowOn = async (one: World, id: string) => ((await get(one, "threads?machines=1")).sections as { threads: Json[] }[]).flatMap((section) => section.threads).find((row) => row.thread_id === id);
const start = (dataDir: string) => startInboxServer({ dataDir, binaryPath: null, phones: false, scheduled: true, tailscale: () => ({ status: 1, stdout: "", stderr: "no tailscale" }) });

beforeAll(async () => {
  process.env.PLANNOTATOR_TEST_SANDBOX = "1";
  process.env.PLANNOTATOR_DATA_DIR = dirs.a;
  for (const dir of Object.values(dirs)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "config.json"), JSON.stringify({ inboxMultipleInboxes: true, experimental: { super: true } }));
  }
  [a, b] = [await start(dirs.a), await start(dirs.b)];
  thread(a.store, "ses_a0", FIRST);
  thread(b.store, "ses_b0", FIRST);
  make(a.store, WORK, "Work");
  make(b.store, WORK_B, "work");
  make(b.store, HOME, "Home");
});
afterAll(() => {
  a?.stop();
  b?.stop();
  for (const [name, was] of Object.entries(envWas)) {
    if (was === undefined) delete process.env[name];
    else process.env[name] = was;
  }
  rmSync(root, { recursive: true, force: true });
});

test("two Inboxes of one name made apart are one once the computers are linked, with both computers' threads", async () => {
  const there = thread(b.store, "ses_b1", WORK_B);
  const offered = (await press(b, "machines/offer", {})).json;
  expect((await press(a, "machines/link", { link: offered.link, address: at(b), back: at(a) })).status).toBe(201);
  [onA, onB] = [a.store.inboxes.self, b.store.inboxes.self];
  const names = (one: World) => one.store.inboxes.places.list().map((inbox) => [inbox.id, inbox.name]);
  await waitFor("the same Inboxes on both", () => JSON.stringify(names(a)) === JSON.stringify(names(b)) && names(a).length === 3, 15_000);
  expect(new Map(names(a) as [string, string][])).toEqual(new Map([[FIRST, "Inbox"], [WORK, "Work"], [HOME, "Home"]]));
  expect(b.store.inboxes.inboxOf(there)).toBe(WORK);
  await waitFor("B's thread in Work on A", async () => (await rowOn(a, there))?.inbox === WORK, 15_000);
});

test("a move of a linked computer's thread: only from the window, done there, and one Inbox's pages follow", async () => {
  const id = thread(b.store, "ses_b2", FIRST, "zebraword");
  await waitFor("the thread on A", async () => (await rowOn(a, id))?.inbox === FIRST, 15_000);
  const go = (body: Json, window = true) => press(a, `m/${onB}/threads/inbox`, body, window);
  expect((await go({ items: [{ id, after: null }], inbox: WORK, move: "move-far-1" }, false)).status).toBe(403);
  expect(b.store.inboxes.inboxOf(id)).toBe(FIRST);
  const done = await go({ items: [{ id, after: null }], inbox: WORK, move: "move-far-1" });
  expect([done.status, done.json.moved]).toEqual([200, [{ id, from: FIRST }]]);
  expect(b.store.inboxes.inboxOf(id)).toBe(WORK);
  expect(await rowOn(a, id)).toMatchObject({ inbox: WORK, moved: "move-far-1" });
  const other = thread(a.store, "ses_a2", FIRST);
  await waitFor("A's thread on B", async () => (await rowOn(b, other))?.inbox === FIRST, 15_000);
  expect((await press(b, `m/${onA}/threads/inbox`, { items: [{ id: other, after: null }], inbox: HOME, move: "move-far-2" })).status).toBe(200);
  expect(a.store.inboxes.inboxOf(other)).toBe(HOME);
  const found = async (inbox: InboxBoxId) => ((await get(a, `search?q=zebraword&machines=1&inbox=${inbox}`)).groups.threads as Json[]).length;
  expect([await found(WORK), await found(FIRST)]).toEqual([1, 0]);
  const everywhere = (await get(a, "search?q=zebraword&machines=1")).groups.threads as Json[];
  expect(everywhere.map((row) => [row.thread_id, row.project.machine, row.inbox])).toEqual([[id, onB, WORK]]);
  const project = async (inbox: InboxBoxId) => ((await get(a, `projects?machines=1&inbox=${inbox}`)).projects as Json[]).find((one) => one.machine === onB)!.listed;
  expect([await project(WORK), await project(HOME)]).toEqual([2, 0]);
});

test("a thread here takes the linked computer's agent into its Inbox", async () => {
  const id = thread(a.store, "ses_a1", FIRST);
  const project = a.store.message(id)!.project_id;
  a.store.sendMessage({ project_id: project, author: { kind: "agent", host: "claude-code", session: "ses_b1", name: "B", machine: onB } as never, thread: "ses_a1", subject: "ses_a1", body: "From there." });
  await waitFor("the agent of B in the first Inbox too", () => b.store.inboxes.agents.of("ses_b1").includes(FIRST), 15_000);
  expect(b.store.inboxes.agents.of("ses_b1")).toContain(WORK);
  expect(nextOnB("ses_b1")).toBe(WORK);
  a.store.sendReply(id, { words: "For you.", questions: [], idempotency_key: "tag-b1", tags: [{ host: "claude-code", session: "ses_b1", machine: onB, wakes: true }] } as never);
  await waitFor("B's agent starts where the person wrote to it on A", () => nextOnB("ses_b1") === FIRST, 15_000);
  const moved = await press(a, "threads/inbox", { items: [{ id, after: null }], inbox: HOME, move: "move-here-1" });
  expect(moved.json.moved).toEqual([{ id, from: FIRST }]);
  await waitFor("the agent of B in Home", () => b.store.inboxes.agents.of("ses_b1").includes(HOME), 15_000);
  expect(nextOnB("ses_b1")).toBe(HOME);
  await press(a, "threads/inbox", { undo: "move-here-1", move: "move-here-2" });
  await waitFor("Undo takes it out", () => !b.store.inboxes.agents.of("ses_b1").includes(HOME), 15_000);
  expect(nextOnB("ses_b1")).toBe(FIRST);
  expect(a.store.inboxes.inboxOf(id)).toBe(FIRST);
});

test("while that computer is away a move is shown and waits, its Undo waits behind it, and both are done when it is back", async () => {
  const [undone, stays] = [thread(b.store, "ses_b3", FIRST), thread(b.store, "ses_b4", FIRST)];
  await waitFor("the threads on A", async () => (await rowOn(a, stays))?.inbox === FIRST && (await rowOn(a, undone))?.inbox === FIRST, 15_000);
  b.stop();
  await waitFor("B away", async () => ((await get(a, "machines")).machines as Json[]).find((one) => one.id === onB)?.state === "offline", 30_000);
  const go = (body: Json) => press(a, `m/${onB}/threads/inbox`, body);
  expect((await go({ items: [undone, stays].map((id) => ({ id, after: null })), inbox: WORK, move: "move-held-1" })).status).toBe(202);
  expect([(await rowOn(a, undone))!.inbox, (await rowOn(a, stays))!.inbox]).toEqual([WORK, WORK]);
  expect((await go({ undo: "move-held-1", move: "move-held-2" })).status).toBe(202);
  expect([(await rowOn(a, undone))!.inbox, (await rowOn(a, stays))!.inbox]).toEqual([FIRST, FIRST]);
  expect((await go({ items: [{ id: stays, after: "move-held-2" }], inbox: HOME, move: "move-held-3" })).status).toBe(202);
  expect(await rowOn(a, stays)).toMatchObject({ inbox: HOME, moved: "move-held-3" });
  b = await start(dirs.b);
  await waitFor("the held moves on B", () => b.store.inboxes.inboxOf(stays) === HOME, 45_000);
  expect([b.store.inboxes.inboxOf(undone), b.store.inboxes.places.lastMove(undone)]).toEqual([FIRST, "move-held-2"]);
  await waitFor("A reads it from B", async () => (await rowOn(a, stays))?.inbox === HOME && (await rowOn(a, undone))?.inbox === FIRST, 15_000);
});

test("the person's tick for a linked computer's agent is written there; away, it is shown at once and lands when it is back", async () => {
  const session = "ses_b_tick";
  const id = thread(b.store, session, FIRST);
  thread(b.store, "ses_b_beside", FIRST);
  const poll = (session: string) => {
    const { token } = JSON.parse(readFileSync(join(dirs.b, "inbox", "inbox.json"), "utf8")) as Json;
    return fetch(`${at(b)}/api/inbox/bridge/poll`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ session, host: "claude-code", waitMs: 0 }) });
  };
  await poll(session);
  await poll("ses_b_beside");
  const shown = (one = session) => a.store.inboxes.links!.inboxesOf(one);
  await waitFor("the agents on A", () => shown()?.join() === FIRST && shown("ses_b_beside")?.join() === FIRST, 15_000);
  const tick = (inbox: InboxBoxId, isIn: boolean, window = true) => press(a, `m/${onB}/agents/inboxes`, { session, inbox, in: isIn }, window);
  expect((await tick(WORK, true, false)).status).toBe(403);
  expect((await tick(WORK, true)).json).toMatchObject({ session, inboxes: [FIRST, WORK] });
  expect([b.store.inboxes.agents.of(session), a.store.inboxes.agents.of(session)]).toEqual([[FIRST, WORK], []]);
  await waitFor("A shows it in both", () => shown()?.join() === [FIRST, WORK].join(), 15_000);
  await press(b, "agents/inboxes", { session, inbox: HOME, in: true });
  await waitFor("a tick in B's own window on A", () => shown()?.includes(HOME) === true, 15_000);
  await press(b, "agents/inboxes", { session, inbox: HOME, in: false });
  await waitFor("and taken off", () => shown()?.includes(HOME) === false, 15_000);
  b.stop();
  await waitFor("B away", async () => ((await get(a, "machines")).machines as Json[]).find((one) => one.id === onB)?.state === "offline", 30_000);
  expect([(await tick(HOME, true)).status, (await tick(FIRST, false)).status]).toEqual([202, 202]);
  expect([shown(), shown("ses_b_beside")]).toEqual([[WORK, HOME], [FIRST]]);
  b = await start(dirs.b);
  await waitFor("both ticks on B", () => b.store.inboxes.agents.of(session).join() === [WORK, HOME].join(), 45_000);
  expect(b.store.inboxes.inboxOf(id)).toBe(FIRST);
});

test("while an Inbox is deleted both computers show a linked computer's agent where its threads are, and only in its own once it is back", async () => {
  const poll = (session: string) => {
    const { token } = JSON.parse(readFileSync(join(dirs.b, "inbox", "inbox.json"), "utf8")) as Json;
    return fetch(`${at(b)}/api/inbox/bridge/poll`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ session, host: "claude-code", waitMs: 0 }) });
  };
  const all = ["ses_b_moved", "ses_b_undone", "ses_b_unticked", "ses_b_wrote"];
  const [moved, undone, unticked] = all.slice(0, 3).map((session) => thread(b.store, session, WORK));
  b.store.inboxes.agents.join("ses_b_unticked", HOME);
  thread(b.store, "ses_b_wrote", HOME);
  const here = thread(a.store, "ses_a_work", WORK);
  for (const session of all) await poll(session);
  const both = (what: string, ...expected: InboxBoxId[][]) =>
    waitFor(what, () => all.every((session, i) => [a.store.inboxes.lookIn(session), b.store.inboxes.agents.of(session)].every((shown) => shown?.join() === expected[i]!.join())), 20_000);
  await both("the agents on A", [WORK], [WORK], [WORK, HOME], [HOME]);
  await press(a, `inboxes/${WORK}`, { deleted: true });
  await both("the first stands in on both", [FIRST], [FIRST], [FIRST, HOME], [HOME]);
  // One it starts on its own computer, and one it starts on this one.
  const started = [a, b].map((one) => {
    const project_id = one.store.ensureProject({ name: "work", root: one.store.dir }).id;
    return one.store.sendMessage({ project_id, author: { kind: "agent", host: "claude-code", session: "ses_b_undone", name: "B", ...(one === a ? { machine: onB } : {}) } as never, thread: "started", subject: "started", body: "New." }).message.thread_id;
  });
  const startedIn = async (inbox: InboxBoxId) => (await Promise.all([a, b].map((one) => Promise.all(started.map(async (id) => (await rowOn(one, id))?.inbox === inbox))))).flat().every(Boolean);
  await waitFor("both new threads in the first on both", () => startedIn(FIRST), 15_000);
  thread(b.store, "ses_b_joins", WORK);
  const joined = await fetch(`${at(b)}/api/inbox/join`, { method: "POST", headers: { "Content-Type": "application/json", "X-Plannotator-Reader": "agent" }, body: JSON.stringify({ by: { session: "ses_b_joins" }, name: "Home" }) });
  expect(((await joined.json()) as Json).text).toBe('You are in "Home" now, and still in "Inbox". Your new threads start in "Inbox".');

  const move = (body: Json) => press(a, `m/${onB}/threads/inbox`, body);
  expect((await move({ items: [moved, undone].map((id) => ({ id, after: null })), inbox: HOME, move: "move-stand-1" })).status).toBe(200);
  await both("moved to Home", [FIRST, HOME], [FIRST, HOME], [FIRST, HOME], [HOME]);
  expect((await move({ undo: "move-stand-1", move: "move-stand-2" })).status).toBe(200);
  expect((await move({ items: [{ id: moved, after: "move-stand-2" }], inbox: HOME, move: "move-stand-3" })).status).toBe(200);
  expect((await press(a, `m/${onB}/agents/inboxes`, { session: "ses_b_unticked", inbox: FIRST, in: false })).json.inboxes).toEqual([HOME]);
  expect((await press(a, `m/${onB}/agents/inboxes`, { session: "ses_b_undone", inbox: FIRST, in: false })).json.code).toBe("agent_last_inbox");
  a.store.sendMessage({ project_id: a.store.message(here)!.project_id, author: { kind: "agent", host: "claude-code", session: "ses_b_wrote", name: "B", machine: onB } as never, thread: "ses_a_work", subject: "ses_a_work", body: "From there." });
  await both("each where its threads are", [FIRST, HOME], [FIRST], [HOME], [HOME, FIRST]);

  await press(b, `inboxes/${WORK}`, { deleted: false });
  await both("each only in its own", [WORK, HOME], [WORK], [HOME], [HOME, WORK]);
  await waitFor("the new threads with their agent", () => startedIn(WORK), 15_000);
  await waitFor("their threads too", async () => (await rowOn(a, undone!))?.inbox === WORK && (await rowOn(a, unticked!))?.inbox === WORK && (await rowOn(a, moved!))?.inbox === HOME, 15_000);
});

test("all of a linked computer's agent's open threads moved from here: its next one there goes with them, and Undo takes that back", async () => {
  const session = "ses_b_all";
  const next = () => nextOnB(session);
  const ids = ["all one", "all two"].map((words) => thread(b.store, session, FIRST, words));
  for (const id of ids) await waitFor("the threads on A", async () => (await rowOn(a, id))?.inbox === FIRST, 15_000);
  const go = (body: Json) => press(a, `m/${onB}/threads/inbox`, body);
  expect((await go({ items: [{ id: ids[0], after: null }], inbox: WORK, move: "move-all-1" })).status).toBe(200);
  expect(next()).toBe(FIRST);
  expect((await go({ items: [{ id: ids[1], after: null }], inbox: WORK, move: "move-all-2" })).status).toBe(200);
  expect([next(), b.store.inboxes.agents.of(session)]).toEqual([WORK, [FIRST, WORK]]);
  expect((await go({ undo: "move-all-2", move: "move-all-3" })).status).toBe(200);
  expect(next()).toBe(FIRST);
});

test("a card made for a linked computer's project starts in the Inbox it was made in, and is on that Inbox's Board alone", async () => {
  const project = b.store.message(thread(b.store, "ses_b5", FIRST))!.project_id;
  const made = await press(a, `m/${onB}/cards`, { project, title: "Far card", inbox: HOME });
  expect(made.json).toHaveProperty("card");
  const id = made.json.card.id as string;
  expect(b.store.inboxes.inboxOf(id)).toBe(HOME);
  const on = async (inbox: InboxBoxId) => ((await get(a, `cards?machines=1&inbox=${inbox}`)).cards as Json[]).some((card) => card.id === id);
  await waitFor("the card on Home's Board", () => on(HOME), 15_000);
  expect(await on(FIRST)).toBe(false);
});

test("a move to an Inbox that computer has not heard of yet arrives with it", async () => {
  const id = thread(b.store, "ses_b8", FIRST);
  await waitFor("the thread on A", async () => (await rowOn(a, id))?.inbox === FIRST, 15_000);
  make(a.store, box(4), "New");
  expect((await press(a, `m/${onB}/threads/inbox`, { items: [{ id, after: null }], inbox: box(4), move: "move-new-1" })).json.moved).toEqual([{ id, from: FIRST }]);
  expect(b.store.inboxes.inboxOf(id)).toBe(box(4));
});

test("every page of one Inbox shows only the linked computer's things that are in it, and all of them when given none", async () => {
  const { store } = b;
  const seeded: Record<string, string[]> = { alphaword: [], omegaword: [] };
  const at = new Date().toISOString();
  let n = 0;
  for (const [word, inbox] of [["alphaword", FIRST], ["omegaword", HOME]] as const) {
    const session = `ses_${word}`;
    store.inboxes.agents.join(session, inbox);
    const project_id = store.ensureProject({ name: "work", root: store.dir }).id;
    const file = (name: string, kind: "image" | "markdown") => ({ id: inboxId("att"), path: `/work/shop/${name}`, named_path: null, name, kind, sent_sha256: String(++n).padStart(64, "0"), size: 1, sent_mtime: at, sent_at: at });
    const send = (subject: string, body: string, more: Json = {}) => {
      const { message } = store.sendMessage({ project_id, author: { kind: "agent", host: "codex", session, name: null }, thread: `${word} ${subject}`, subject: `${word} ${subject}`, body, ...more } as never);
      seeded[word]!.push(message.id);
      return message.id;
    };
    const plan = send("plan", `${word} words\n\nDecided: ${word} went first.`, { attachments: [file(`${word}.md`, "markdown")] });
    store.setArtifactPinned(plan, store.message(plan)!.attachments![0]!.id, true);
    store.saveReplyDraft(plan, { body: `${word} unsent`, idempotency_key: word } as never);
    send("question", `:::question\nWhich ${word}?\n\n- [ ] One\n- [ ] Two\n:::`);
    send("look", `![${word}](${word}.png)`, { look: { word: "finished", name: `${word} screen` }, inline_images: [{ ref: `${word}.png`, ...file(`${word}.png`, "image") }] });
    const picked = send("picked", `:::question\nWhich ${word} box?\n\n- [ ] Line — ![Line](pick.png)\n- [ ] Bubbles\n:::`, { inline_images: [{ ref: "pick.png", ...file("pick.png", "image") }] });
    const q = store.questionsOf(picked)[0]!;
    store.sendReply(picked, { idempotency_key: `answer-${word}`, questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: ["Line"] } }] } as never);
    store.resolveThread(send("old", `${word} is over`), true, "person");
    const routine = (id: string, more: Json = {}) => store.putScheduledThread({ id: `sch_${"0".repeat(25)}${id}`, name: `${word} ${id}`, enabled: true, approved_at: at, prompt: "Check.", schedule: null, if_missed: "skip", runs_on: "this_computer", folder: { project_id }, agent: "claude-code", attachments: [], thread_id: null, handled_through: null, created_at: at, updated_at: at, ...more } as never, inbox);
    routine(inbox === FIRST ? "1" : "2", { schedule: { kind: "daily", time: "09:00" } });
    routine(inbox === FIRST ? "3" : "4", { triggers: [{ kind: "github" }] });
  }
  const says = (answer: Json) => {
    const text = JSON.stringify(answer);
    return Object.entries(seeded).filter(([word, ids]) => text.includes(word) || ids.some((id) => text.includes(id))).map(([word]) => word);
  };
  const pages = ["decisions", "decided", "approvals", "looks", "artifacts", "artifact-pins", "drafts", "threads/archived", "scheduled", "super"];
  await waitFor("the seeded threads on A", async () => says(await get(a, "threads?machines=1")).length === 2, 15_000);
  const of = async (page: string, inbox?: string) => says(await get(a, `${page}?machines=1${inbox ? `&inbox=${inbox}` : ""}`));
  const seen = await Promise.all(pages.map(async (page) => [page, await of(page), await of(page, FIRST), await of(page, HOME), await of(page, WORK)]));
  expect(seen).toEqual(pages.map((page) => [page, ["alphaword", "omegaword"], ["alphaword"], ["omegaword"], []]));
});

test("an agent is told once that its thread moved, by its own computer, on its next send or read there; never of a move taken back", async () => {
  const line = "The person moved this thread to another of their Inboxes. Nothing changes for you: keep replying here.";
  const tool = async (one: World, session: string, name: string, args: Json) => {
    const response = await fetch(`${at(one)}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { agent_session: session, ...args } } }),
    });
    const text = await response.text();
    return (JSON.parse(text.startsWith("{") ? text : /^data: (.*)$/m.exec(text)![1]!) as Json).result as Json;
  };
  // An agent may be shown the words or the data alone: each says it, and the data without the sentence.
  const told = (result: Json) => {
    const text = result.content.map((part: Json) => part.text).join("\n") as string;
    expect(text).toContain("msg_");
    expect(JSON.stringify(result)).not.toMatch(/\b(Home|Work)\b/);
    const said = [...text.matchAll(/The person moved this thread to (another of their Inboxes)[^\n]*/g)];
    expect([said.length < 2, said[0]?.[1], JSON.stringify(result.structuredContent)]).toEqual([true, result.structuredContent.person_moved_thread_to_inbox, expect.not.stringContaining("The person moved")]);
    return said[0]?.[0] ?? null;
  };
  const id = thread(b.store, "ses_t1", FIRST);
  const project_id = b.store.message(id)!.project_id;
  // An agent of A in B's thread.
  b.store.sendMessage({ project_id, author: { kind: "agent", host: "claude-code", session: "ses_far", name: "A's", machine: onA } as never, reply_to: id, body: "From A." });
  await waitFor("the thread on A", async () => (await rowOn(a, id))?.inbox === FIRST, 15_000);
  const read = async (one: World, session: string, more: Json = {}) => told(await tool(one, session, "read_thread", { thread_id: id, ...more }));
  const send = async (one: World, session: string) => told(await tool(one, session, "send_message", { reply_to: id, body: "Going on.", project_path: b.store.dir, agent_host: "claude-code" }));
  let after: string | null = null;
  const move = async (inbox: InboxBoxId, name: string) => {
    expect((await press(a, `m/${onB}/threads/inbox`, { items: [{ id, after }], inbox, move: name })).json.moved).toHaveLength(1);
    after = name;
  };
  const undo = async (undone: string, name: string) => {
    expect((await press(a, `m/${onB}/threads/inbox`, { undo: undone, move: name })).json.moved).toHaveLength(1);
    after = name;
  };
  const owedOnA = () => Bun.file(join(dirs.a, "inbox", "moved-tell.json")).text().catch(() => "");

  expect(await read(b, "ses_t1")).toBeNull();
  await move(WORK, "move-tell-1");
  await move(HOME, "move-tell-2");
  await waitFor("A told of the last", async () => (await owedOnA()).includes("move-tell-2"), 15_000);
  expect([await send(b, "ses_t1"), await read(b, "ses_t1"), await send(b, "ses_t1")]).toEqual([line, null, null]);
  expect([await read(a, "ses_far"), await read(a, "ses_far"), await send(a, "ses_far")]).toEqual([line, null, null]);
  await move(WORK, "move-tell-3");
  await waitFor("A told", async () => (await owedOnA()).includes("move-tell-3"), 15_000);
  expect([await read(b, "ses_t1", { format: "full" }), await send(a, "ses_far"), await read(b, "ses_t1"), await read(a, "ses_far")]).toEqual([line, line, null, null]);
  await move(HOME, "move-tell-4");
  await waitFor("A told", async () => (await owedOnA()).includes("move-tell-4"), 15_000);
  await undo("move-tell-4", "undo-tell-4");
  await waitFor("A knows it was taken back", () => a.store.inboxes.places.wasUndone("move-tell-4"), 15_000);
  expect([await read(b, "ses_t1"), await send(b, "ses_t1"), await read(a, "ses_far"), await send(a, "ses_far")]).toEqual([null, null, null, null]);
});

test("a computer with one Inbox is in the first here: a move to another is refused, and nothing is held for it", async () => {
  const id = thread(b.store, "ses_b6", FIRST);
  b.store.inboxes.on = () => false;
  expect((await rowOn(b, id))!.inbox).toBeUndefined();
  thread(b.store, "ses_b7", FIRST);
  await waitFor("B's threads in the first on A", async () => {
    const rows = ((await get(a, "threads?machines=1")).sections as { threads: Json[] }[]).flatMap((section) => section.threads).filter((row) => row.machine === onB);
    return rows.length > 5 && rows.every((row) => row.inbox === FIRST);
  }, 15_000);
  const refused = await press(a, `m/${onB}/threads/inbox`, { items: [{ id, after: null }], inbox: WORK, move: "move-old-1" });
  const undo = await press(a, `m/${onB}/threads/inbox`, { undo: "move-far-1", move: "move-old-2" });
  const card = await press(a, `m/${onB}/cards`, { project: b.store.message(id)!.project_id, title: "Elsewhere", inbox: WORK });
  expect([refused, undo, card].map((one) => one.json.code)).toEqual(Array(3).fill("machine_needs_update"));
  expect((await get(a, `search?q=zebraword&machines=1&inbox=${WORK}`)).groups.threads).toEqual([]);
  for (const [page, list] of [["artifacts", "artifacts"], ["artifact-pins", "pins"]] as const) {
    const ofB = async (inbox?: string) => ((await get(a, `${page}?machines=1${inbox ? `&inbox=${inbox}` : ""}`))[list] as Json[]).filter((row) => row.machine === onB).map((row) => row.key);
    const all = await ofB();
    expect([page, all.length > 0, await ofB(FIRST), await ofB(WORK)]).toEqual([page, true, all, []]);
  }
  expect(b.store.inboxes.inboxOf(id)).toBe(FIRST);
  expect(((await get(a, "outbox")).waiting as Json[])).toEqual([]);
});

test("the same key asked again gives its first answer, though the Inboxes changed since", async () => {
  const id = thread(b.store, "ses_b9", FIRST);
  b.store.inboxes.on = () => true;
  thread(b.store, "ses_b10", FIRST);
  const go = () => press(a, `m/${onB}/threads/inbox`, { items: [{ id, after: null }], inbox: HOME, move: "move-same-1", idempotency_key: "same-key-1" });
  await waitFor("B takes moves again", async () => (await go()).status === 200, 15_000);
  const first = (await go()).json;
  a.store.inboxes.places.change(HOME, { name: "House" });
  expect((await go()).json).toEqual(first);
  b.store.inboxes.on = () => false;
  thread(b.store, "ses_b12", FIRST);
  await waitFor("A knows B has one Inbox again", async () => !((await get(a, "machines")).machines as Json[]).find((one) => one.id === onB)!.marks.includes("inboxes"), 15_000);
  expect((await go()).json).toEqual(first);
});

test("held for a computer whose list this Inbox has not read yet, a write for another Inbox is refused when it is back with one Inbox", async () => {
  const id = thread(b.store, "ses_b11", FIRST);
  const project = b.store.message(id)!.project_id;
  a.stop();
  b.stop();
  a = await start(dirs.a);
  const move = await press(a, `m/${onB}/threads/inbox`, { items: [{ id, after: null }], inbox: HOME, move: "move-unread-1", idempotency_key: "unread-1" });
  const message = await press(a, `m/${onB}/messages`, { project_id: project, body: "Go.", to: { host: "claude-code", session: "ses_b11" }, inbox: HOME, idempotency_key: "unread-2" });
  expect([move.status, message.status]).toEqual([202, 202]);
  b = await start(dirs.b);
  b.store.inboxes.on = () => false;
  const answers = () => Promise.all(["unread-1", "unread-2"].map(async (key) => (await get(a, `outbox/${key}`)).entry?.answer?.code));
  await waitFor("both refused", async () => (await answers()).every((code) => code === "machine_needs_update"), 45_000);
  expect(b.store.inboxes.inboxOf(id)).toBe(FIRST);
});
