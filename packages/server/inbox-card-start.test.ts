/**
 * One card, one agent, where a new session is part of it. What regresses: an agent that works on a card the Board says
 * nobody has (it was stopped under it, or its chat's real session was not known), and two agents on one card (a slow
 * start that lands after the card went to another, a session called off that still gets the message).
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_ORCA_CHAT_POLL_FIELD } from "@plannotator/shared/inbox/connection";
import { InboxAgentConnection, InboxWake } from "@plannotator/shared/inbox/agent-link";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { FAKE_ORCA_SESSION, makeFakeOrca } from "../../tests/helpers/fake-orca";
import { t3LaunchSetup, until } from "../../tests/helpers/t3-launch";
import { startInboxServer, type InboxServer } from "./inbox";
import { createInboxOrcaWake, ORCA_RING_GAP_MS } from "./inbox-orca-chat-wake";
import { createInboxLiveSessions } from "./inbox-sessions";

type J = Record<string, any>;
const PERSON = { kind: "person" } as const;
const cleanup: (() => void | Promise<void>)[] = [];
const before = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, data: process.env.PLANNOTATOR_DATA_DIR };
const restore = (name: string, value: string | undefined) => (value === undefined ? delete process.env[name] : (process.env[name] = value));
beforeAll(() => void (process.env.PLANNOTATOR_TEST_SANDBOX = "1"));
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});
afterAll(() => {
  restore("PLANNOTATOR_TEST_SANDBOX", before.sandbox);
  restore("PLANNOTATOR_DATA_DIR", before.data);
});
const scratch = (name: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `plannotator-card-start-${name}-`)));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const post = async (s: InboxServer, path: string, body: J) => {
  const origin = `http://127.0.0.1:${s.port}`;
  const answer = await fetch(`${origin}/api/inbox/${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify({ serverSession: s.serverSession, ...body }) });
  return { status: answer.status, body: (await answer.json()) as J };
};

async function world(fake = fakeLaunchHost()) {
  const dataDir = scratch("data");
  const folder = join(scratch("project"), "ledger");
  mkdirSync(folder);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  const s = await startInboxServer({ dataDir, binaryPath: null, phones: false, board: true, launchHosts: () => [fake.host] } as any);
  cleanup.push(() => s.stop());
  const project = s.store.ensureProject({ name: "ledger", root: folder });
  const id = s.store.createCard({ project_id: project.id, by: PERSON, title: "Cap the retries", column: "todo" }).card.id;
  const card = () => s.store.card(id)!;
  const started = { launch: { agent: FAKE, name: "Fake Agent", project: { id: project.id, name: "ledger", root: folder } } };
  const route = (to: J) => post(s, `cards/${id}`, { op: "route", route: { to, ...(card().sent ? { sent: card().sent!.at } : {}), ...(card().route ? { instead: card().route!.key } : {}) } });
  const giveNew = async () => {
    const { key } = (await route(started)).body.card.route;
    return post(s, "messages", { to: { launch: { agent: FAKE, project_id: project.id } }, body: "Please start on this card.", idempotency_key: `card-start:${key}`, card: { id, key } });
  };
  const session = (root: string) => until("the session", () => s.store.message(root)?.launch?.session) as Promise<string>;
  return { dataDir, folder, s, id, card, route, giveNew, session, fake };
}

test("a new agent that starts in Orca keeps its card when its real session is known", async () => {
  const root = scratch("orca");
  const orca = makeFakeOrca(root, { running: true, repos: [] });
  const linked: J = {};
  const t = t3LaunchSetup(cleanup, { startIn: "orca", t3: false, pathFirst: orca.binDir, orcaSessionsOf: (chat: string) => linked.wake?.sessionsOf(chat) ?? [] } as any);
  const wake = (linked.wake = createInboxOrcaWake({ store: t.store, environment: t.environment, polls: () => true, now: () => Date.now() + ORCA_RING_GAP_MS } as any));
  cleanup.push(() => wake.stop());
  const live = createInboxLiveSessions({ store: t.store, serverSession: "srv", resolveRoot: async (p: string) => p, onOrcaChat: (session: string, chat: string) => (wake.noteChat(session, chat), t.launch.orcaChat(session, chat)) } as any);
  const REAL = "5b0c7d1e-2f3a-4b5c-8d9e-0f1a2b3c4d5e";
  const { id: root_id } = await t.send("Please start on Checkout", "claude-code", "Checkout");
  const { project_id } = t.store.message(root_id)!;
  const { id } = t.store.createCard({ project_id, by: PERSON, title: "Checkout", column: "todo" }).card;
  const { key } = t.store.setCardRoute(id, { to: { launch: { agent: "claude-code", name: "Claude Code", project: { id: project_id, name: "p", root } } } }, PERSON).route!;
  t.store.cardGiven({ id, key }, t.store.message(root_id)!);
  await until("the chat", () => t.store.message(root_id)!.launch?.session_ref);
  (await live.pollStarted(REAL, "claude-code", { [INBOX_ORCA_CHAT_POLL_FIELD]: FAKE_ORCA_SESSION } as any))();
  await until("the real session", () => t.store.message(root_id)!.to!.session === REAL);
  t.store.recordDelivery(root_id, { host: "claude-code", session: REAL });
  expect(t.store.returnUnsentCards((message) => t.launch.notStarted(message))).toBe(0);
  expect(t.store.card(id)).toMatchObject({ column: "in_progress", agent: { session: REAL }, sent: { to: { session: REAL } } });
}, 60_000);

test("Take back while the new agent already holds the words: refused, and nothing is stopped", async () => {
  const w = await world();
  const root = (await w.giveNew()).body.thread_id;
  const session = await w.session(root);
  let holds = false;
  let finish = () => {};
  const deliver = async () => {
    holds = true;
    await new Promise<void>((done) => (finish = done));
  };
  const wake = new InboxWake(new InboxAgentConnection({ dataDir: w.dataDir, host: FAKE, agentName: "Fake", tools: [] } as any), session, { isBusy: async () => holds, deliver, notify: () => {}, projectPath: () => w.folder } as any, 5);
  cleanup.push(() => (finish(), wake.dispose()));
  wake.start();
  await until("the agent has the words", () => holds);
  expect(w.s.store.message(root)!.delivery ?? null).toBeNull();
  const answer = await post(w.s, `cards/${w.id}`, { op: "unsend", sent: w.card().sent!.at });
  expect([answer.status, answer.body.code]).toEqual([409, "agent_has_it"]);
  expect(w.fake.calls.filter((call: string) => /^(stop|remove)/.test(call))).toEqual([]);
  expect(w.card()).toMatchObject({ column: "in_progress", sent: { thread_id: root } });
}, 60_000);

test("a session taken back gets nothing, however long it takes to end", async () => {
  const w = await world();
  const root = (await w.giveNew()).body.thread_id;
  const session = await w.session(root);
  const host = w.fake.host as any;
  const stop = host.stop;
  let end = () => {};
  host.stop = async (...args: unknown[]) => {
    await new Promise<void>((done) => (end = done));
    return stop(...args);
  };
  expect(w.s.store.pendingReplies(session)).toHaveLength(1);
  const answer = post(w.s, `cards/${w.id}`, { op: "unsend", sent: w.card().sent!.at });
  await until("the card is back", () => !w.card().sent);
  expect(w.s.store.pendingReplies(session)).toEqual([]);
  expect(w.s.store.handover.hand(w.s.store.message(root)!, session, "poll")).toBe(false);
  end();
  expect((await answer).body.card).toMatchObject({ column: "todo", sent: null });
}, 60_000);

test("a slow start whose card went to another meanwhile starts nobody and writes nothing", async () => {
  const fake = fakeLaunchHost();
  const host = fake.host as any;
  const available = host.available;
  let slow: Promise<void> | null = null;
  let go = () => {};
  let asked = false;
  host.available = async (...args: unknown[]) => {
    if (slow) asked = true;
    await slow;
    return available(...args);
  };
  const w = await world(fake);
  slow = new Promise((done) => (go = done));
  const first = w.giveNew();
  await until("the start waits", () => asked);
  const { key } = (await w.route({ session: "ses_b", host: "claude-code", name: null })).body.card.route;
  go();
  const refused = await first;
  expect([refused.status, refused.body.code]).toEqual([409, "card_sent"]);
  expect(w.card().route!.key).toBe(key);
  expect(fake.calls.filter((call: string) => call.startsWith("start"))).toEqual([]);
  expect(w.s.store.listRows()).toEqual([]);
}, 60_000);

test("a card given again in its launched thread, to an agent that ended first, can still go to another", async () => {
  const w = await world();
  const root = (await w.giveNew()).body.thread_id;
  const session = await w.session(root);
  const { store } = w.s;
  store.recordDelivery(root, { host: FAKE, session });
  const { key } = store.setCardRoute(w.id, { to: { session, host: FAKE, name: null }, sent: w.card().sent!.at }, PERSON).route!;
  const again = store.sendNewMessage(root, { body: "Please start again.", idempotency_key: `card-start:${key}`, to: { host: FAKE, session } }).message;
  store.cardGiven({ id: w.id, key }, again);
  store.takeBack(again.id, { at: new Date().toISOString(), to: { session, host: FAKE, name: null }, thread_id: root, why: null });
  expect(w.card()).toMatchObject({ sent: null, unsent: { thread_id: root } });
  expect((await w.route({ session: "ses_b", host: "claude-code", name: null })).status).toBe(200);
}, 60_000);
