/**
 * Tag an agent on another linked computer (inbox-far-tags.ts, inbox-far-wakes.ts, inbox-mcp-far-reply.ts). Two
 * real stores in temp folders stand for the two computers: Studio holds the thread, Laptop runs the tagged agent.
 * The link between them is played by hand: each held write is handed to the other side's door handler, as the
 * outbox would carry it. What regresses: a far agent not offered, a far tag refused as "not live", the tag not
 * recorded on the thread's computer, no wake on the agent's computer, a wake with fields its computer does not word,
 * a second wake for the same reply, an answer written as a session of another computer, a later reply to the far
 * agent that never reaches it, an older or asleep computer breaking the list.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { InboxAuthor, InboxMessage } from "@plannotator/core/inbox-types";
import { INBOX_DONE_WAKE_LINE, inboxWakeText, type InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxFarTags, FAR_AGENT_REPLY_ROUTE, FAR_TAGGABLE_ROUTE, FAR_WAKE_ROUTE, TAG_ACROSS_MARK, type FarReplyInput } from "./inbox-far-tags";
import { createInboxFarWakes, farWakeCommand } from "./inbox-far-wakes";
import { farThreadRead } from "./inbox-mcp-far-read";
import { farAgentReply, heldFarReplies } from "./inbox-mcp-far-reply";
import { OUTBOX_MAX_BODY_BYTES, type OutboxEntry } from "./inbox-outbox";
import { withSlash } from "./inbox-person-words";
import type { PeerLink } from "./inbox-peer-link";

const id = (kind: string, last: string) => `${kind}_01JZ${"0".repeat(20)}${last}`;
const STUDIO = id("ibx", "S1");
const LAPTOP = id("ibx", "A1");
const OTHER = id("ibx", "B1");
const MSG = (n: number) => id("msg", String(n).padStart(2, "0"));
const OWNER: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_owner", name: null };
const FAR = "ses_far_agent";

const temp = (name: string) => mkdtempSync(join(tmpdir(), `plannotator-far-tags-${name}-`));

/** A linked computer's line as far as the far tags read it. */
function peer(id: string, answer: () => Response | Promise<Response>, marks = [TAG_ACROSS_MARK], state = "online") {
  const asked: string[] = [];
  const link = {
    id,
    state,
    list: { marks },
    request: async (route: string) => {
      asked.push(route);
      return answer();
    },
  };
  return { link: link as unknown as PeerLink, asked };
}

const agentsAnswer = (sessions: Record<string, unknown>[]) => () => Response.json({ sessions });
const laptopAgent = { session: FAR, host: "claude-code", kind: "live", name: null, project: { id: null, name: "web", root: null }, started_at: "2026-11-24T09:00:00.000Z", last_at: "2026-11-24T09:10:00.000Z", busy: false, idle_since: null, taggable: true };

/** The far tags' own clock (how old a computer's agents list is). */
const clock = { at: Date.parse("2026-11-24T09:00:00.000Z") };

function studio(peers: PeerLink[]) {
  let tick = Date.parse("2026-11-24T09:00:00.000Z");
  const store = InboxStore.open(temp("studio"), { now: () => new Date((tick += 1000)) });
  const project = store.ensureProject({ name: "api", root: "/work/api" });
  const asked = store.sendMessage({ project_id: project.id, author: OWNER, body: "Should the retry queue keep its order?", wakes: true }).message;
  const held: { machine: string; route: string; body: Record<string, unknown> }[] = [];
  const keys = new Set<string>();
  const sentAs: FarReplyInput[] = [];
  const arrived: string[] = [];
  const deps: Parameters<typeof createInboxFarTags>[0] = {
    store,
    now: () => clock.at,
    selfId: () => STUDIO,
    selfName: () => "Studio",
    peers: () => peers,
    nameOf: (id) => (id === LAPTOP ? "Laptop" : null),
    holdWrite: (machine, route, body) => {
      if (JSON.stringify(body).length > 256 * 1024) throw new InboxError("validation_error", "Too big to hold.");
      held.push({ machine, route, body });
      keys.add(String(body.idempotency_key));
      return Promise.resolve(null);
    },
    heldWrite: (key) => (keys.has(key) ? ({ key } as OutboxEntry) : null),
    commandFor: (reply: InboxMessage, session: string): InboxReplyCommand => withSlash(reply, {
      type: "reply",
      id: reply.id,
      thread_id: reply.thread_id,
      reply_to: reply.reply_to,
      subject: "Retry queue",
      body: reply.body,
      url: "http://studio/#thread",
      ...(reply.tags?.some((t) => t.session === session) ? { tagged: { owner: "Claude Code" } } : {}),
    }),
    sendAs: async (input) => {
      sentAs.push(input);
      const { body, reply_to, idempotency_key } = input.args as { body: string; reply_to: string; idempotency_key: string };
      const sent = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: input.host, session: input.session, name: null, machine: input.machine, machine_name: input.machine_name ?? undefined }, body, reply_to, idempotency_key, wakes: true });
      return { text: "Sent.", structured: { message_id: sent.message.id, thread_id: sent.message.thread_id } };
    },
    ownSession: (session) => session === "ses_live_here",
    arrived: (message) => void arrived.push(message.id),
  };
  const far = createInboxFarTags(deps);
  return { deps, store, project, asked, far, held, sentAs, arrived };
}

describe("the @ list on the thread's computer", () => {
  test("offers each linked computer's agents with that computer, read through its door", async () => {
    const laptop = peer(LAPTOP, agentsAnswer([laptopAgent]));
    const { far, asked } = studio([laptop.link]);
    const rows = await far.rows(asked.thread_id, OWNER.session, new Set([OWNER.session!]));
    expect(laptop.asked).toEqual([FAR_TAGGABLE_ROUTE]);
    expect(rows).toEqual([expect.objectContaining({ session: FAR, host: "claude-code", taggable: true, machine: LAPTOP, machine_name: "Laptop", project: { id: null, name: "web", root: null } })]);
    expect(far.self()).toEqual({ id: STUDIO, name: "Studio" });
  });

  test("an older computer (no mark) is never asked and none of its agents is offered; nothing linked offers nothing", async () => {
    const older = peer(LAPTOP, agentsAnswer([laptopAgent]), ["agent-read"]);
    const { far, asked } = studio([older.link]);
    expect(await far.rows(asked.thread_id, null, new Set())).toEqual([]);
    expect(older.asked).toEqual([]);
    expect(far.self()).toBeNull();
    const none = studio([]);
    expect(await none.far.rows(none.asked.thread_id, null, new Set())).toEqual([]);
  });

  test("an asleep computer keeps the agents it last listed; a door without the route lists none", async () => {
    let up = true;
    const laptop = peer(LAPTOP, () => (up ? Response.json({ sessions: [laptopAgent] }) : Response.json({ code: "device_route_not_found" }, { status: 404 })));
    const { far, asked } = studio([laptop.link]);
    expect((await far.rows(asked.thread_id, null, new Set())).map((r) => r.session)).toEqual([FAR]);
    (laptop.link as { state: string }).state = "offline";
    expect((await far.rows(asked.thread_id, null, new Set())).map((r) => r.session)).toEqual([FAR]);
    expect(far.lists(FAR)).toBe(true);
    // Online again with a door that no longer knows the route (read again once the list is old): nobody offered.
    (laptop.link as { state: string }).state = "online";
    up = false;
    clock.at += 10_000;
    expect(await far.rows(asked.thread_id, null, new Set())).toEqual([]);
  });

  test("a computer unlinked: its agents have no connection any more, and the windows are told (a swarm member there is not idle or working)", async () => {
    const peers = [peer(LAPTOP, agentsAnswer([laptopAgent])).link];
    const { far, asked } = studio(peers);
    await far.rows(asked.thread_id, null, new Set());
    const linked = far.liveSignature();
    expect(far.connectionOf(FAR)).not.toBeNull();
    peers.length = 0;
    expect(far.connectionOf(FAR)).toBeNull();
    expect(far.liveSignature()).not.toBe(linked);
  });

  test("the live signature (what the delivery watch tells the windows by) moves when a far agent goes or starts working, not on the same list read again", async () => {
    let sessions: Record<string, unknown>[] = [laptopAgent, { ...laptopAgent, session: "ses_far_pi", host: "pi" }];
    const laptop = peer(LAPTOP, () => Response.json({ sessions }));
    const { far, asked } = studio([laptop.link]);
    const readAgain = async () => {
      clock.at += 10_000;
      await far.rows(asked.thread_id, null, new Set());
      return far.liveSignature();
    };
    const first = await readAgain();
    expect(await readAgain()).toBe(first);
    // Laptop restarted without its Pi: a swarm member there is no longer idle.
    sessions = [laptopAgent];
    const gone = await readAgain();
    expect(gone).not.toBe(first);
    sessions = [{ ...laptopAgent, busy: true }];
    expect(await readAgain()).not.toBe(gone);
  });
});

describe("the tag, recorded on the thread's computer", () => {
  test("a far tag resolves against that computer's agents, is stored with its computer, and keeps the order typed", async () => {
    const laptop = peer(LAPTOP, agentsAnswer([laptopAgent]));
    const { far, store, asked } = studio([laptop.link]);
    await far.rows(asked.thread_id, null, new Set());
    const local = (value: unknown) => (value as { session: string }[]).map((t) => ({ host: "pi", session: t.session, wakes: true }));
    const tags = far.targets([{ session: FAR, host: "claude-code", label: "Claude Code (Laptop)", machine: LAPTOP }, { session: "ses_pi" }], local);
    expect(tags.map((t) => t.session)).toEqual([FAR, "ses_pi"]);
    expect(tags[0]).toEqual({ host: "claude-code", session: FAR, label: "Claude Code (Laptop)", wakes: true, machine: LAPTOP, machine_project: "web" });
    const reply = store.sendReply(asked.id, { idempotency_key: "k1", words: "@Claude Code (Laptop) check the order", tags: [tags[0]!] }).reply;
    expect(store.message(reply.id)!.tags).toEqual([expect.objectContaining({ session: FAR, machine: LAPTOP, machine_project: "web", wakes: true })]);
    expect(store.farSessions(asked.thread_id).get(FAR)).toEqual({ machine: LAPTOP, host: "claude-code" });
  });

  test("a session that computer does not list is not live, an older one there needs an update, and this computer's own tags go as before", async () => {
    const laptop = peer(LAPTOP, agentsAnswer([{ ...laptopAgent, session: "ses_old", taggable: false }]));
    const { far, asked } = studio([laptop.link]);
    await far.rows(asked.thread_id, null, new Set());
    const local = () => [];
    expect(() => far.targets([{ session: "ses_gone", machine: LAPTOP, mode: "add", label: "Pi" }], local, true)).toThrow(expect.objectContaining({ code: "session_not_live", message: expect.stringContaining("Pi is not running any more") }));
    // Tagged plainly, it goes out all the same, as one that is not woken.
    expect(far.targets([{ session: "ses_gone", machine: LAPTOP, host: "pi", label: "Pi" }], local, true)).toEqual([{ host: "pi", session: "ses_gone", label: "Pi", wakes: false, ended: true, machine: LAPTOP }]);
    expect(() => far.targets([{ session: "ses_old", machine: LAPTOP }], local)).toThrow(expect.objectContaining({ code: "tag_needs_update" }));
    // One that computer wakes because it started it: the person's tag reaches it, in a swarm too; one in Conductor's cloud can't join.
    const boat = studio([peer(LAPTOP, agentsAnswer([{ ...laptopAgent, started: true }, { ...laptopAgent, session: "ses_conductor", host: "conductor", started: true }])).link]);
    await boat.far.rows(boat.asked.thread_id, null, new Set());
    expect(boat.far.targets([{ session: FAR, machine: LAPTOP }], local)).toMatchObject([{ session: FAR, wakes: true }]);
    expect(boat.far.targets([{ session: FAR, machine: LAPTOP }], local, false, true)).toMatchObject([{ session: FAR, wakes: true }]);
    expect(() => boat.far.targets([{ session: "ses_conductor", machine: LAPTOP }], local, false, true)).toThrow(expect.objectContaining({ code: "session_not_live" }));
    // A tag naming this computer itself is this computer's.
    const seen: unknown[] = [];
    far.targets([{ session: "ses_here", machine: STUDIO }], (value) => (seen.push(value), []));
    expect(seen).toEqual([[{ session: "ses_here", machine: STUDIO }]]);
    expect(() => far.targets([{ session: 1 }], () => { throw new InboxError("validation_error", "x"); })).toThrow();
  });
});

describe("the wake, on the agent's own computer", () => {
  test("the thread's computer sends one wake per reply and session, with the tagged command; the agent's computer keeps it once and hands it on", async () => {
    const laptop = peer(LAPTOP, agentsAnswer([laptopAgent]));
    const { far, store, asked, held } = studio([laptop.link]);
    await far.rows(asked.thread_id, null, new Set());
    const tag = far.targets([{ session: FAR, machine: LAPTOP }], () => [])[0]!;
    const reply = store.sendReply(asked.id, { idempotency_key: "k2", words: "Laptop agent: check the order.", tags: [tag] }).reply;
    far.onPersonMessage(reply);
    far.onPersonMessage(reply);
    const wakes = held.filter((h) => h.route === FAR_WAKE_ROUTE);
    expect(wakes).toHaveLength(1);
    expect(wakes[0]!.machine).toBe(LAPTOP);
    expect(wakes[0]!.body).toMatchObject({ reply_id: reply.id, thread_id: asked.thread_id, session: FAR, command: { tagged: { owner: "Claude Code" } } });

    const laptopWakes = createInboxFarWakes({ dataDir: temp("laptop") });
    const url = (id: string) => `http://laptop/#thread=${id}`;
    expect(laptopWakes.receive(STUDIO, wakes[0]!.body, url)).toEqual({ kept: true });
    expect(laptopWakes.receive(STUDIO, wakes[0]!.body, url)).toEqual({ kept: false });
    const pending = laptopWakes.pendingFor(FAR);
    expect(pending.map((w) => w.command)).toEqual([expect.objectContaining({ id: reply.id, tagged: { owner: "Claude Code" }, url: url(asked.thread_id) })]);
    expect(laptopWakes.pendingFor("ses_someone_else")).toEqual([]);
    expect(laptopWakes.placeOf(reply.id)).toEqual({ machine: STUDIO, thread_id: asked.thread_id });
    // Delivered: no longer handed, kept across a restart.
    expect(laptopWakes.delivered(FAR, reply.id)?.delivered_at).toBeTruthy();
    expect(laptopWakes.pendingFor(FAR)).toEqual([]);
  });

  test("a reply's wake says when to move the thread to Done on the agent's computer too, when the thread's computer has Done", () => {
    const wakes = createInboxFarWakes({ dataDir: temp("laptop") });
    const command = { type: "reply", id: MSG(3), thread_id: MSG(1), reply_to: null, subject: null, body: "Go.", url: "http://studio/" };
    wakes.receive(STUDIO, { reply_id: MSG(3), thread_id: MSG(1), session: FAR, host: "claude-code", command: { ...command, done_known: true } }, (id) => id);
    wakes.receive(STUDIO, { reply_id: MSG(4), thread_id: MSG(1), session: FAR, host: "claude-code", command: { ...command, id: MSG(4) } }, (id) => id);
    expect(wakes.pendingFor(FAR).map((w) => inboxWakeText(w.command!).includes(INBOX_DONE_WAKE_LINE))).toEqual([true, false]);
  });

  test("a wake keeps the fields a reply's wake words, Send now and the details line included; never a Tidy or a far link", () => {
    const ids = { reply_id: "msg_01JZ0000000000000000000001", thread_id: "msg_01JZ0000000000000000000000" };
    const context = { messages: 4, open_questions: 1, open_actions: 0, last_agent_at: "2026-11-24T09:00:00.000Z", replying_to: { id: MSG(3), at: "2026-11-24T08:00:00.000Z", quote: "Should the retry queue", questions: 1, evil: "x" }, hostile: "\u001b[31m" };
    const cmd = farWakeCommand({ type: "reply", id: ids.reply_id, thread_id: ids.thread_id, reply_to: null, subject: "S", body: "B", url: "http://far/", now: true, tidy: true, added: true, tagged: { owner: "Pi" }, context }, ids, "http://here/#thread");
    expect(cmd).toEqual({
      type: "reply",
      id: ids.reply_id,
      thread_id: ids.thread_id,
      reply_to: null,
      subject: "S",
      body: "B",
      url: "http://here/#thread",
      tagged: { owner: "Pi" },
      added: true,
      now: true,
      context: { messages: 4, open_questions: 1, open_actions: 0, last_agent_at: "2026-11-24T09:00:00.000Z", replying_to: { id: MSG(3), at: "2026-11-24T08:00:00.000Z", quote: "Should the retry queue", questions: 1 } },
    });
    // A details line that does not count is left out, the wake kept.
    expect(farWakeCommand({ type: "reply", id: ids.reply_id, thread_id: ids.thread_id, body: "B", context: { messages: -1 } }, ids, "u")?.context).toBeUndefined();
    expect(farWakeCommand({ type: "reply", id: "msg_01JZ0000000000000000000009", thread_id: ids.thread_id, body: "B" }, ids, "u")).toBeNull();
    expect(farWakeCommand({ type: "tidy", id: ids.reply_id, thread_id: ids.thread_id, body: "B" }, ids, "u")).toBeNull();
    // A hand-off with no words, sent on from the thread's computer: still no note here, whatever lines its body holds.
    expect(farWakeCommand({ type: "reply", id: ids.reply_id, thread_id: ids.thread_id, body: "(They sent this from their linked computer `Studio`…)", handoff: { from: "Claude Code", no_note: true } }, ids, "u")?.handoff).toEqual({ from: "Claude Code", no_note: true });
  });

  // Catches: a slash command in a reply that tags an agent on another computer never running there.
  test("a wake keeps the person's slash command, only when it reads", () => {
    const ids = { reply_id: "msg_01JZ0000000000000000000001", thread_id: "msg_01JZ0000000000000000000000" };
    const wake = (slash: unknown) => farWakeCommand({ type: "reply", id: ids.reply_id, thread_id: ids.thread_id, body: "/grill-me the plan", slash }, ids, "u")!;
    const slash = { name: "grill-me", args: "the plan", body: "(They sent this from their linked computer `Mini`.)" };
    expect(wake({ ...slash, evil: "x" }).slash).toEqual(slash);
    for (const bad of [null, "grill-me", { ...slash, name: "grill me" }, { ...slash, name: "" }, { ...slash, args: 1 }, { ...slash, body: undefined }]) expect(wake(bad).slash).toBeUndefined();
  });

  // Catches: a long message that starts with a command never reaching the other computer, because the command said twice
  // made its wake too big to hold.
  test("a command too long to say twice goes to the other computer as words", async () => {
    const laptop = peer(LAPTOP, agentsAnswer([laptopAgent]));
    const { far, store, asked, held } = studio([laptop.link]);
    await far.rows(asked.thread_id, null, new Set());
    const tag = far.targets([{ session: FAR, machine: LAPTOP }], () => [])[0]!;
    const send = (key: string, words: string) => far.onPersonMessage(store.sendReply(asked.id, { idempotency_key: key, words, tags: [tag], pressed: true }).reply);
    send("k1", "/grill-me the plan");
    send("k2", `/grill-me ${"a long log ".repeat(14_000)}`);
    const [short, long] = held.filter((h) => h.route === FAR_WAKE_ROUTE).map((h) => h.body.command as InboxReplyCommand);
    expect(short!.slash).toEqual({ name: "grill-me", args: "the plan", body: "" });
    expect(long!.body.startsWith("/grill-me a long log")).toBe(true);
    expect(JSON.stringify(held.at(-1)!.body).length).toBeLessThan(OUTBOX_MAX_BODY_BYTES);
  });

  // Catches: a linked computer on an older Plannotator, or a command too long to go with its words, saying nothing: the
  // person reads "Delivered" and waits for a skill that never ran.
  test("the thread says a command did not run there", async () => {
    const laptop = peer(LAPTOP, agentsAnswer([laptopAgent]));
    const { far, store, asked } = studio([laptop.link]);
    await far.rows(asked.thread_id, null, new Set());
    const tag = far.targets([{ session: FAR, machine: LAPTOP }], () => [])[0]!;
    const after = (key: string, words: string, body: object) => {
      const { reply } = store.sendReply(asked.id, { idempotency_key: key, words, tags: [tag], pressed: true });
      far.onPersonMessage(reply);
      far.delivered(LAPTOP, { reply_id: reply.id, session: FAR, ...body });
      return store.message(reply.id)!.tags![0]!.delivery!.slash;
    };
    expect(after("k1", "/grill-me the plan", {})).toEqual({ name: "grill-me", ran: false });
    expect(after("k2", "/grill-me the plan", { commands: true })).toBeUndefined();
    expect(after("k3", `/grill-me ${"a long log ".repeat(14_000)}`, { commands: true })).toEqual({ name: "grill-me", ran: false });
    expect(after("k4", "The plan is fine.", {})).toBeUndefined();
  });

  // Catches: a computer linked again after the command ran told only that the reply was delivered.
  test("what became of the command is kept with the wake, for a computer that is linked again", () => {
    const dir = temp("laptop-slash-kept");
    const ids = { reply_id: "msg_01JZ0000000000000000000001", thread_id: "msg_01JZ0000000000000000000000" };
    const slash = { name: "grill-me", ran: true };
    const wakes = createInboxFarWakes({ dataDir: dir });
    wakes.receive(STUDIO, { ...ids, session: FAR, host: "claude-code", command: { type: "reply", id: ids.reply_id, thread_id: ids.thread_id, reply_to: null, subject: null, body: "/grill-me" } }, () => "u");
    expect(wakes.delivered(FAR, ids.reply_id)!.slash).toBeUndefined();
    expect(wakes.delivered(FAR, ids.reply_id, () => slash)!.slash).toEqual(slash);
    expect(createInboxFarWakes({ dataDir: dir }).takenOf(STUDIO).map((wake) => wake.slash)).toEqual([slash]);
  });

  test("the person's own words go with a Send now, and only there", () => {
    const ids = { reply_id: "msg_01JZ0000000000000000000001", thread_id: "msg_01JZ0000000000000000000000" };
    const raw = { type: "reply", id: ids.reply_id, thread_id: ids.thread_id, body: "B", own: "B" };
    expect(farWakeCommand({ ...raw, now: true }, ids, "u")?.own).toBe("B");
    expect(farWakeCommand(raw, ids, "u")?.own).toBeUndefined();
    expect(farWakeCommand({ ...raw, now: true, own: 1 }, ids, "u")?.own).toBeUndefined();
  });

  test("a restart keeps what waits", () => {
    const dir = temp("laptop-restart");
    const ids = { reply_id: "msg_01JZ0000000000000000000001", thread_id: "msg_01JZ0000000000000000000000" };
    const first = createInboxFarWakes({ dataDir: dir });
    first.receive(STUDIO, { ...ids, session: FAR, host: "claude-code", command: { type: "reply", ...{ id: ids.reply_id, thread_id: ids.thread_id }, reply_to: null, subject: null, body: "B" } }, () => "u");
    expect(createInboxFarWakes({ dataDir: dir }).pendingFor(FAR)).toHaveLength(1);
  });

  test("Not delivered, taken back, then its agent's after all: handed again, and a later stop nobody was told of does not keep it from that agent", () => {
    const ids = { reply_id: "msg_01JZ0000000000000000000001", thread_id: "msg_01JZ0000000000000000000000" };
    const wakes = createInboxFarWakes({ dataDir: temp("laptop-restored") });
    const send = (more: object) => wakes.receive(STUDIO, { ...ids, session: FAR, host: "claude-code", command: { type: "reply", id: ids.reply_id, thread_id: ids.thread_id, reply_to: null, subject: null, body: "B" }, ...more }, () => "u");
    const kept = () => wakes.waiting()[0]!;
    send({});
    wakes.recordStuck(kept());
    wakes.recordStuck(kept(), true);
    send({ withdrawn: true, ask: true });
    send({ replaces: true, restores: true });
    expect(wakes.pendingFor(FAR)).toHaveLength(1);
    // Unlinked before the thread's computer heard of it, its agent back: as `tellFarAbandoned` asks.
    wakes.recordStuck(kept());
    wakes.goesOn(kept(), !kept().stuck_told);
    expect(wakes.pendingFor(FAR)).toHaveLength(1);
  });
});

describe("the tagged agent's conversation was lost on its computer", () => {
  const NEW = "ses_in_its_place";
  const setup = async () => {
    const laptop = peer(LAPTOP, agentsAnswer([laptopAgent]));
    const there = studio([laptop.link]);
    await there.far.rows(there.asked.thread_id, null, new Set());
    const tag = there.far.targets([{ session: FAR, machine: LAPTOP }], () => [])[0]!;
    const dataDir = temp("laptop-lost");
    const store = InboxStore.open(dataDir);
    const project = store.ensureProject({ name: "web", root: "/work/web" });
    const id = "lch_01JZ0000000000000000000000";
    const root = store.startPersonThread({ project_id: project.id, body: "Keep the queue tidy.", to: { host: "claude-code", session: `launch:${id}` }, idempotency_key: "first", launch: { id, agent: "claude-code", session_ref: null, session: null, folder: "/work/web", scratch: false, started_at: new Date().toISOString() } }).message;
    store.settleLaunch(root.id, { to: { host: "claude-code", session: FAR }, session_ref: "old" });
    store.recordDelivery(root.id, { host: "claude-code", session: FAR });
    const doubt = new Map<string, "on_its_way" | "unsure">();
    const taken: { reply_id: string; session: string; asked_as?: string[] }[] = [];
    const open = () => createInboxFarWakes({ dataDir, onTaken: (wake) => void taken.push(wake), inPlaceOf: (session) => store.sessionInPlaceOf(session), mayHaveGone: (reply, session) => (session === FAR ? (doubt.get(reply) ?? null) : null) });
    const wakes = open();
    const carry = (record: InboxMessage) => {
      const from = there.held.length;
      there.far.onPersonMessage(record);
      for (const { body } of there.held.slice(from)) wakes.receive(STUDIO, body, () => "u");
    };
    const say = (words: string, over: object = { tags: [tag] }) => {
      const { reply } = there.store.sendReply(there.asked.id, { idempotency_key: words, words, ...over } as never);
      carry(reply);
      return reply;
    };
    const lose = () => store.settleLaunch(root.id, { to: { host: "claude-code", session: NEW }, session_ref: "new", lost: true });
    const waits = (session: string, of = wakes) => of.pendingFor(session).map((w) => w.reply_id);
    return { ...there, tag, taken, wakes, open, doubt, carry, say, lose, waits };
  };
  /** The delivery as inbox.ts tells it: each id the thread's computer asked for. */
  const told = (wake: { reply_id: string; session: string; command: { id: string }; asked_as?: string[] }) => (wake.asked_as ?? [wake.session]).map((session) => ({ reply_id: wake.reply_id, id: wake.command.id, session }));

  test("a waiting tag goes to the one in its place, a withdrawn one to nobody, a later one by the old id too, and each delivery is told once, under the old id", async () => {
    const { store, far, wakes, open, carry, say, lose, waits } = await setup();
    const moved = say("Check the order.");
    const withdrawn = say("Never mind.");
    lose();
    expect([waits(FAR), waits(NEW)]).toEqual([[], [moved.id, withdrawn.id]]);
    carry(store.takeBack(withdrawn.id));
    const later = say("And the retries.");
    expect([waits(FAR), waits(NEW), waits(NEW, open())]).toEqual([[], [moved.id, later.id], [moved.id, later.id]]);
    for (const reply of [moved, later]) {
      const said = told(wakes.delivered(NEW, reply.id)!);
      expect(said).toEqual([{ reply_id: reply.id, id: reply.id, session: FAR }]);
      expect(told(wakes.delivered(NEW, reply.id)!)).toEqual(said);
      far.delivered(LAPTOP, said[0]!);
      expect(store.message(reply.id)!.tags!.map((t) => [t.session, t.delivery?.state])).toEqual([[FAR, "delivered"]]);
    }
    expect([waits(NEW), waits(NEW, open()), waits(FAR, open())]).toEqual([[], [], []]);
  });

  test("a coordinator's words and Ship's note go to the one in its place, Ship's stop to nobody", async () => {
    const { deps, store, asked, carry, lose, waits } = await setup();
    const worded = deps.commandFor;
    deps.commandFor = (reply, session, now) => ({ ...worded(reply, session, now), moved: true, notice: "A notice." });
    const to = { host: "claude-code", session: FAR, machine: LAPTOP };
    const told = store.tellAsCoordinator(asked.thread_id, { body: "Take the docs.", to, coordinator_note: { coordinator: "coo_1", name: "Harbor desk", host: "codex", kind: "tell" } })!;
    const ships = (["watch", "stop"] as const).map((kind) => store.tellShip(asked.thread_id, { body: kind, to, ship_note: { ship: "shp_1", kind } })!);
    for (const note of [told, ...ships]) carry(note);
    lose();
    expect([waits(FAR), waits(NEW)]).toEqual([[ships[1]!.id], [told.id, ships[0]!.id]]);
  });

  test("one that may have gone to the lost agent is never handed again, and one still on its way holds those after it", async () => {
    const { doubt, say, lose, waits } = await setup();
    const [first, second] = [say("First."), say("Second.")];
    doubt.set(first.id, "on_its_way");
    lose();
    expect([waits(FAR), waits(NEW)]).toEqual([[first.id], []]);
    doubt.set(first.id, "unsure");
    expect([waits(FAR), waits(NEW)]).toEqual([[first.id], [second.id]]);
    doubt.delete(first.id);
    expect([waits(FAR), waits(NEW)]).toEqual([[], [first.id, second.id]]);
  });

  test("words that are no tag say that it has not seen the thread, until it took one there; asked of both, they go in once and are told for both", async () => {
    const { wakes, tag, say, lose } = await setup();
    const own = say("This is yours.", { to: { host: "claude-code", session: FAR, machine: LAPTOP } });
    lose();
    const flags = () => wakes.pendingFor(NEW).map((w) => w.command.continues_thread === true);
    expect(flags()).toEqual([true]);
    wakes.delivered(NEW, own.id);
    say("And this.", { to: { host: "claude-code", session: FAR, machine: LAPTOP } });
    expect(flags()).toEqual([false]);
    wakes.delivered(NEW, wakes.pendingFor(NEW)[0]!.reply_id);
    const both = say("Both of you.", { tags: [tag, { ...tag, session: NEW }] });
    expect(wakes.pendingFor(NEW).map((w) => w.reply_id)).toEqual([both.id]);
    expect(told(wakes.delivered(NEW, both.id)!).map((d) => d.session).sort()).toEqual([FAR, NEW].sort());
    expect(wakes.pendingFor(NEW)).toEqual([]);
  });

  test("the one in its place took a reply under its own id: the same reply asked of the lost one goes in no more, there late or before the loss, and is told under the old id", async () => {
    for (const late of [true, false]) {
      const { wakes, tag, taken, say, lose, held, waits } = await setup();
      if (late) lose();
      const both = say("Both of you.", { tags: [{ ...tag, session: NEW }] });
      wakes.delivered(NEW, both.id);
      const { body } = held.find((h) => h.body.reply_id === both.id)!;
      expect(wakes.receive(STUDIO, { ...body, session: FAR }, () => "u").kept).toBe(!late);
      if (!late) lose();
      expect([waits(NEW), waits(FAR)]).toEqual([[], []]);
      expect(waits(NEW)).toEqual([]);
      expect(taken.map((w) => [w.reply_id, w.asked_as])).toEqual([[both.id, [FAR]]]);
    }
  });
});

describe("the tagged agent's answer, written on the thread's computer", () => {
  test("a linked computer's `assistant` claim counts only from a paired cloud session of the assistant's kind (cloud.<hex>, host cloud-dot)", async () => {
    const { far, asked, sentAs } = studio([peer(LAPTOP, agentsAnswer([])).link]);
    const send = (session: string, host: string, key: string) => far.agentReply(LAPTOP, { session, host, assistant: { name: "Charlie's dot" }, args: { body: "Use Retry-After.", idempotency_key: key, reply_to: asked.thread_id } });
    await send("cloud.0123456789ab", "cloud-dot", "d1");
    expect(sentAs.at(-1)!.assistant).toEqual({ name: "Charlie's dot" });
    // Any other session or host saying so: an ordinary send.
    await send("ses_laptop_pi", "cloud-dot", "d2");
    expect(sentAs.at(-1)!.assistant).toBeUndefined();
    await send("cloud.0123456789ab", "cloud", "d3");
    expect(sentAs.at(-1)!.assistant).toBeUndefined();
  });

  test("an agent's message keeps the project it works in there, also before that computer's agents were read here", async () => {
    const laptop = peer(LAPTOP, agentsAnswer([laptopAgent]));
    const { far, asked, sentAs } = studio([laptop.link]);
    await far.agentReply(LAPTOP, { session: FAR, args: { body: "Seen it.", idempotency_key: "p1", reply_to: asked.id } });
    expect(sentAs.at(-1)).toMatchObject({ session: FAR, machine_project: "web" });
  });

  test("the messages of an agent its computer does not list ask that computer for its agents once per 5 s, not each time", async () => {
    let reads = 0;
    const laptop = peer(LAPTOP, () => {
      reads++;
      return Response.json({ sessions: [laptopAgent] });
    });
    const { far, asked } = studio([laptop.link]);
    const write = (key: string) => far.agentReply(LAPTOP, { session: "ses_unlisted", host: "pi", args: { body: key, idempotency_key: key, reply_to: asked.id } });
    for (const key of ["u1", "u2", "u3"]) await write(key);
    expect(reads).toBe(1);
    clock.at += 6_000;
    await write("u4");
    expect(reads).toBe(2);
  });

  test("any session of the sending computer writes, tagged or not; never as this computer's own or another computer's; a reply to it is sent there", async () => {
    const laptop = peer(LAPTOP, agentsAnswer([laptopAgent]));
    const { far, store, asked, held, sentAs } = studio([laptop.link]);
    await far.rows(asked.thread_id, null, new Set());
    const tag = far.targets([{ session: FAR, machine: LAPTOP }], () => [])[0]!;
    const reply = store.sendReply(asked.id, { idempotency_key: "k3", words: "Laptop agent: check.", tags: [tag] }).reply;
    const args = (more: Record<string, unknown>) => ({ body: "x", idempotency_key: "a", reply_to: reply.id, ...more });
    // Another computer cannot write as the Laptop's session; the Laptop cannot write as this computer's own.
    await expect(far.agentReply(OTHER, { session: FAR, args: args({}) })).rejects.toMatchObject({ code: "not_your_session" });
    await expect(far.agentReply(LAPTOP, { session: OWNER.session, args: args({}) })).rejects.toMatchObject({ code: "not_your_session" });
    await expect(far.agentReply(LAPTOP, { session: "ses_live_here", args: args({}) })).rejects.toMatchObject({ code: "not_your_session" });
    await expect(far.agentReply(LAPTOP, { session: FAR, args: args({ reply_to: MSG(99) }) })).rejects.toMatchObject({ code: "message_not_found" });
    // A Laptop session nobody tagged writes in the thread as a local agent may, its thread id as reply_to.
    const untagged = await far.agentReply(LAPTOP, { session: "ses_laptop_other", host: "pi", args: args({ reply_to: asked.thread_id, body: "Seen it.", idempotency_key: "u1" }) });
    expect(store.message(String(untagged.structured.message_id))!.author).toMatchObject({ session: "ses_laptop_other", machine: LAPTOP });
    // Every send_message field goes to the tool; the other computer's paths do not.
    const answer = await far.agentReply(LAPTOP, { session: FAR, name: "Claude Code", args: args({ body: "The order holds.", idempotency_key: "a1", steps: [{ title: "Ship" }], pulls: ["acme/api#4"], priority: true, thread: "Queue", attachments: ["upl_1"], branch: { name: "fix", head: "abc" }, project_path: "/laptop/web" }) });
    expect(sentAs.at(-1)).toMatchObject({ machine: LAPTOP, machine_name: "Laptop", session: FAR, host: "claude-code", name: "Claude Code" });
    expect(sentAs.at(-1)!.args).toEqual({ body: "The order holds.", idempotency_key: "a1", reply_to: reply.id, steps: [{ title: "Ship" }], pulls: ["acme/api#4"], priority: true, thread: "Queue", attachments: ["upl_1"], branch: { name: "fix", head: "abc" } });
    // Now the Laptop's session it is: another computer still cannot write as it.
    await expect(far.agentReply(OTHER, { session: "ses_laptop_other", args: args({}) })).rejects.toMatchObject({ code: "not_your_session" });
    const written = store.message(String(answer.structured.message_id))!;
    expect(written.author).toMatchObject({ kind: "agent", session: FAR, machine: LAPTOP, machine_name: "Laptop" });
    // The person answers the far agent's message: its wake goes to the Laptop.
    const later = store.sendReply(written.id, { idempotency_key: "k4", words: "Good, ship it." }).reply;
    far.onPersonMessage(later);
    expect(held.filter((h) => h.route === FAR_WAKE_ROUTE).map((h) => h.body.reply_id)).toContain(later.id);
    // Its delivery from there settles it here.
    far.delivered(LAPTOP, { reply_id: later.id, session: FAR });
    expect(store.pendingReplies(FAR, { tags: true }).map((m) => m.id)).not.toContain(later.id);
  });

  test("on the agent's computer: sent through the outbox, held while the thread's computer is away, other far threads untouched", async () => {
    const ids = { machine: STUDIO, thread_id: MSG(0) };
    const sent: Record<string, unknown>[] = [];
    const held: { name: string; sha: string }[][] = [];
    let state: OutboxEntry["state"] = "delivered";
    const folder = temp("laptop-work");
    await Bun.write(join(folder, "notes.md"), "# Notes\n");
    await Bun.write(join(folder, "shot.png"), new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    const deps = {
      placeOf: async (id: string) => (id === MSG(1) || id === MSG(0) ? ids : null),
      nameOf: () => "Studio",
      takes: () => true,
      heldWrite: () => null,
      dismissHeld: () => {},
      holdWrite: (_m: string, route: string, body: Record<string, unknown>, _thread: string | null, _wait: number, own: { files?: readonly { upload: string; name: string }[] } = {}) => {
        sent.push({ route, ...body, files: own.files ?? [] });
        return Promise.resolve({ state, answer: { text: "Sent to the Plannotator Inbox (thread X).", structured: { message_id: MSG(2), thread_id: ids.thread_id } } } as unknown as OutboxEntry);
      },
      readFiles: async (paths: string[], base: string | undefined) => paths.map((path) => ({ name: path.split("/").at(-1)!, sent_sha256: `sha-${path}`, base }) as never),
      holdFiles: async (files: readonly { attachment: { sent_sha256: string }; name: string }[]) => {
        held.push(files.map((file) => ({ name: file.name, sha: file.attachment.sent_sha256 })));
        return files.map((file, i) => ({ upload: `upl_${held.length}_${i}`, name: file.name }));
      },
    };
    const next = async () => "NEXT";
    // Any session here, tagged or not: that computer's own answer comes back as it is, with the computer.
    const done = await farAgentReply(deps, { body: "The order holds.", reply_to: MSG(1), agent_session: "ses_any", agent_host: "pi", project_path: "/laptop/web", steps: [{ title: "Ship" }] }, next, undefined);
    expect(sent[0]).toMatchObject({ route: FAR_AGENT_REPLY_ROUTE, session: "ses_any", host: "pi", args: { body: "The order holds.", reply_to: MSG(1), steps: [{ title: "Ship" }] } });
    expect((sent[0]!.args as Record<string, unknown>).project_path).toBeUndefined();
    expect(done).toEqual({ text: "Sent to the Plannotator Inbox (thread X).", structured: { message_id: MSG(2), thread_id: ids.thread_id, machine: { id: STUDIO, name: "Studio" } } });
    // Files and the pictures the body shows from this disk: read here, kept here with the answer under the names the
    // body gives them, never as this disk's paths in the words sent on.
    await farAgentReply(deps, { body: "See ![shot](shot.png).", reply_to: MSG(1), agent_session: FAR, attachments: ["notes.md"] }, next, folder);
    expect(held.at(-1)!.map((file) => file.name)).toEqual(["notes.md", "shot.png"]);
    expect(sent.at(-1)!.files).toEqual([
      { upload: "upl_1_0", name: "notes.md" },
      { upload: "upl_1_1", name: "shot.png" },
    ]);
    expect((sent.at(-1)!.args as Record<string, unknown>).attachments).toBeUndefined();
    // The thread's computer away: words wait for it, and so do words with files, with the same line.
    state = "queued";
    const waiting = await farAgentReply(deps, { body: "x", reply_to: MSG(1), agent_session: FAR }, next, undefined);
    expect(waiting!.structured).toMatchObject({ held: true });
    expect(waiting!.text).toStartWith("Waiting for Studio:");
    const withFiles = await farAgentReply(deps, { body: "x", reply_to: MSG(1), agent_session: FAR, attachments: ["notes.md"] }, next, folder);
    expect(withFiles!.structured).toMatchObject({ held: true });
    expect(withFiles!.text).toBe(waiting!.text);
    expect(sent.at(-1)!.files).toEqual([{ upload: "upl_2_0", name: "notes.md" }]);
    // Its refusal there is the agent's refusal here.
    state = "refused";
    deps.holdWrite = (_m, route, body) => (sent.push({ route, ...body }), Promise.resolve({ state, answer: { code: "steps_off", error: "Steps are off." } } as unknown as OutboxEntry));
    await expect(farAgentReply(deps, { body: "x", reply_to: MSG(1), agent_session: FAR }, next, undefined)).rejects.toMatchObject({ code: "steps_off", message: "Steps are off." });
    // Not a far thread: the send goes on here.
    expect(await farAgentReply(deps, { body: "x", reply_to: MSG(7), agent_session: FAR }, next, undefined)).toBeNull();
  });

  test("Take back and Send now on the thread's computer reach the wake on the agent's", async () => {
    const laptop = peer(LAPTOP, agentsAnswer([laptopAgent]));
    const { far, store, asked, held } = studio([laptop.link]);
    await far.rows(asked.thread_id, null, new Set());
    const tag = far.targets([{ session: FAR, machine: LAPTOP }], () => [])[0]!;
    const url = () => "u";
    const laptopWakes = createInboxFarWakes({ dataDir: temp("laptop-change") });
    // Send now: the wake there is replaced with one that goes into the running turn.
    const first = store.sendReply(asked.id, { idempotency_key: "n1", words: "Now please.", tags: [tag] }).reply;
    far.onPersonMessage(first);
    laptopWakes.receive(STUDIO, held.at(-1)!.body, url);
    const now = store.requestDeliverNow(first.id, FAR);
    far.onPersonMessage(now);
    expect(held.at(-1)!.body).toMatchObject({ reply_id: first.id, replaces: true });
    laptopWakes.receive(STUDIO, held.at(-1)!.body, url);
    expect(laptopWakes.pendingFor(FAR)).toHaveLength(1);
    // Take back before the agent took it: the wake there is not handed.
    const second = store.sendReply(asked.id, { idempotency_key: "t1", words: "Never mind.", tags: [tag] }).reply;
    far.onPersonMessage(second);
    laptopWakes.receive(STUDIO, held.at(-1)!.body, url);
    expect(laptopWakes.pendingFor(FAR).map((w) => w.reply_id)).toEqual([first.id, second.id]);
    far.onPersonMessage(store.takeBack(second.id));
    expect(held.at(-1)!.body).toMatchObject({ reply_id: second.id, withdrawn: true });
    laptopWakes.receive(STUDIO, held.at(-1)!.body, url);
    expect(laptopWakes.pendingFor(FAR).map((w) => w.reply_id)).toEqual([first.id]);
    // In the running turn there, not read yet: handed over here, no Take back, then delivered.
    far.delivered(LAPTOP, { message_id: first.id, session: FAR, handed: true });
    expect(store.handover.handedTo(FAR)).toEqual([first.id]);
    expect(() => store.takeBack(first.id)).toThrow("already has");
    far.delivered(LAPTOP, { reply_id: first.id, session: FAR });
    expect(store.message(first.id)!.tags![0]!.delivery?.state).toBe("delivered");
  });
});

test("what is in a linked agent's turn is kept for the next start: only what is still owed, and a broken file never stops the start", async () => {
  const { deps, far, store, asked } = studio([peer(LAPTOP, agentsAnswer([laptopAgent])).link]);
  await far.rows(asked.thread_id, null, new Set());
  const tags = far.targets([{ session: FAR, machine: LAPTOP }], () => []);
  const [open, read, back] = ["Now.", "Read.", "Back."].map((words) => store.sendReply(asked.id, { idempotency_key: words, words, tags }).reply!) as [InboxMessage, InboxMessage, InboxMessage];
  for (const reply of [open, read]) far.delivered(LAPTOP, { message_id: reply.id, session: FAR, handed: true });
  store.takeBack(back.id);
  far.delivered(LAPTOP, { reply_id: read.id, session: FAR });
  const file = join(store.dir, "far-in-turn.json");
  const entry = (reply: string) => ({ reply, session: FAR, host: "claude-code" });
  const startOn = (text: string) => {
    writeFileSync(file, text);
    const next = InboxStore.open(dirname(store.dir));
    return { next, far: createInboxFarTags({ ...deps, store: next }) };
  };
  const after = startOn(JSON.stringify([null, { reply: 4 }, entry(read.id), entry(back.id), entry("msg_gone"), entry(open.id)]));
  expect(after.next.handover.handedTo(FAR)).toEqual([open.id]);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([entry(open.id)]);
  for (const text of ["", '[{"reply":"ms', "null", "7", "{}"]) {
    const started = startOn(text);
    expect(started.next.handover.handedTo(FAR)).toEqual([]);
    started.far.delivered(LAPTOP, { message_id: open.id, session: FAR, handed: true });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([entry(open.id)]);
  }
});

test("a message taken back while its agent's computer was away, and taken there already: said once when that computer reports it", () => {
  const { store, project, far, arrived } = studio([]);
  const theirs = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: FAR, name: null, machine: LAPTOP, machine_name: "Laptop" }, body: "The PR is up.", wakes: true }).message;
  const tell = (body: string) => store.tellAsCoordinator(theirs.thread_id, { body, to: { host: "claude-code", session: FAR }, coordinator_note: { coordinator: "coo_1", name: "Desk", host: "pi", kind: "tell" } })!;
  const [kept, back] = [tell("Rename the flag."), tell("Bump the version.")];
  store.takeBackAsCoordinator(back.id, "coo_1");
  for (const message of [kept, back, back]) far.delivered(LAPTOP, { reply_id: message.id, id: message.id, session: FAR });
  expect(arrived).toEqual([back.id]);
});

test("a reply too big to send to the agent's computer stays owed when a later one is delivered there", async () => {
  const laptop = peer(LAPTOP, agentsAnswer([laptopAgent]));
  const { far, store, asked, held } = studio([laptop.link]);
  await far.rows(asked.thread_id, null, new Set());
  const [tag] = far.targets([{ session: FAR, machine: LAPTOP }], () => []);
  far.onPersonMessage(store.sendReply(asked.id, { idempotency_key: "tag", words: "Look here.", tags: [tag!] }).reply);
  const wrote = await far.agentReply(LAPTOP, { session: FAR, host: "claude-code", args: { reply_to: asked.id, body: "Which order?", idempotency_key: "far-1" } });
  const messageId = (wrote as { structured: { message_id: string } }).structured.message_id;
  const big = store.sendReply(messageId, { idempotency_key: "big", words: "x".repeat(300_000) }).reply;
  far.onPersonMessage(big);
  const small = store.sendReply(messageId, { idempotency_key: "small", words: "And this." }).reply;
  far.onPersonMessage(small);
  expect(held.map((h) => h.body.reply_id)).not.toContain(big.id);
  far.delivered(LAPTOP, { reply_id: small.id, id: small.id, session: FAR });
  expect(store.message(small.id)?.delivery).toBeTruthy();
  expect(store.pendingReplies(FAR).map((m) => m.id)).toContain(big.id);
});

test("a message its thread's computer has not taken yet shows to its sender in read_thread, also while that computer is away", async () => {
  const entry = (session: string, body: string) => ({ route: FAR_AGENT_REPLY_ROUTE, machine: STUDIO, state: "queued", thread: MSG(0), queued_at: "2026-12-24T20:28:44.000Z", body: { session, args: { body, reply_to: MSG(1) } } }) as unknown as OutboxEntry;
  const pending = [entry(FAR, "The order holds."), entry("ses_other", "Someone else's words.")];
  let away = true;
  const context = {
    store: { message: () => undefined },
    baseUrl: () => "http://laptop/",
    heldFarReplies: (ids: readonly string[], session: string) => heldFarReplies(pending, () => "Studio", ids, session),
    readOnMachine: async () => {
      if (away) throw new InboxError("machine_offline", "Studio is asleep or offline.");
      return { machine: STUDIO, name: "Studio", answer: { thread_id: MSG(0), full: { messages: [] } } };
    },
  } as unknown as Parameters<typeof farThreadRead>[0];
  const line = 'Waiting for Studio, not in the thread yet: your message "The order holds.". It is sent by itself; don\'t send it again.';
  await expect(farThreadRead(context, { message_id: MSG(1), agent_session: FAR })).rejects.toMatchObject({ code: "machine_offline", message: `Studio is asleep or offline.\n${line}` });
  away = false;
  const read = await farThreadRead(context, { thread_id: MSG(0), agent_session: FAR });
  expect(read!.content[0]!.text).toEndWith(`\n${line}`);
  expect(read!.structuredContent).toMatchObject({ waiting: [{ body: "The order holds." }] });
  // Given up: why, and how to send it again; also once that computer is no longer linked and nothing answers for it.
  Object.assign(pending[0]!, { state: "parked", left: true, errors: 5, asked: { key: "k1", body: "" } });
  const lost = 'Not delivered: your message "The order holds.". Studio answered with an error 5 times, so it is not sent any more. It may have arrived. To send it again, send it unchanged with idempotency_key k1. With that key it is never posted twice.';
  const parked = await farThreadRead(context, { thread_id: MSG(0), agent_session: FAR });
  expect(parked!.content[0]!.text).toEndWith(`\n${lost}`);
  expect(parked!.structuredContent).toMatchObject({ not_delivered: [{ body: "The order holds.", idempotency_key: "k1" }] });
  await expect(farThreadRead({ ...context, readOnMachine: async () => null }, { thread_id: MSG(0), agent_session: FAR })).rejects.toMatchObject({ code: "thread_not_found", message: expect.stringContaining(lost) });
  pending.length = 0;
  expect((await farThreadRead(context, { thread_id: MSG(0), agent_session: FAR }))!.content[0]!.text).not.toContain("Waiting for");
});
