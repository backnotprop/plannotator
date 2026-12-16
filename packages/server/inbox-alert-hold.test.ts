/**
 * The alert of a question its agent could settle itself waits a moment (shared/inbox/do-it.ts, inbox-alert-hold.ts), on
 * a running Inbox: what its windows hear on the event stream, its list, its count and the decision queue.
 *
 * What regresses if this fails: a question withdrawn a moment later rings or is counted; one that stays never rings, or
 * rings twice; one that stops the agent, or that only the person can answer, waits; an Inbox that restarts loses one.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_BRIDGE_EVENT_PATH } from "@plannotator/shared/inbox/connection";
import { coordinatorEventsSince } from "@plannotator/shared/inbox/coordinator-watch";
import { inboxAlertHoldMs } from "./inbox-alert-hold";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];
const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
});

const MINUTE = 60_000;
const COULD = ":::question\nArchive the old customers?\n\n- [ ] Keep them\n- [ ] Archive them\n\nRecommended: Archive them\n:::";
const THEIRS = ":::question\nWhat should the fee be?\n\n- [ ] 10\n- [ ] 20\n:::";

async function inbox(dataDir?: string) {
  if (!dataDir) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-alert-hold-")));
    roots.push(root);
    dataDir = join(root, "data");
    mkdirSync(dataDir, { recursive: true });
  }
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  const server = await startInboxServer({ dataDir, phones: false });
  servers.push(server);
  const { store } = server;
  const base = `http://127.0.0.1:${server.port}`;
  const project = store.ensureProject({ name: "shop", root: "/work/shop" });
  const send = (body: string, more: { session?: string; reply_to?: string; supersedes?: string[]; hold?: number } = {}) =>
    store.sendMessage({
      project_id: project.id,
      author: { kind: "agent", host: "claude-code", session: more.session ?? "ses_a", name: null },
      body,
      reply_to: more.reply_to,
      supersedes: more.supersedes,
      alert_hold_ms: more.hold ?? MINUTE,
    }).message;
  /** What a window that was open all along would ring for: first messages and open questions, as the stream's catch-up tells them. */
  const heard = async (cursor: number) => {
    const text = await (await fetch(`${base}/api/inbox/events?once=1&cursor=${cursor}`)).text();
    const records = [...text.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]!) as Record<string, any>);
    return [
      ...records.filter((r) => r.kind === "message" && r.first).map((r) => r.message.id as string),
      ...records.filter((r) => r.kind === "question" && r.question.state === "open").map((r) => `${r.question.message_id}/${r.question.key}`),
    ];
  };
  const decisions = async () => (await (await fetch(`${base}/api/inbox/decisions`)).json()).decisions.length as number;
  const row = (threadId: string) => {
    const { unseen, section, questions } = store.listRow(threadId)!;
    return { unseen, section, open: questions.open };
  };
  const turnEnds = (session: string) =>
    fetch(`${base}${INBOX_BRIDGE_EVENT_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
      body: JSON.stringify({ session, host: "claude-code", type: "state", busy: false }),
    });
  return { server, store, dataDir, send, heard, decisions, row, turnEnds };
}
const settled = () => Bun.sleep(5);

test("a question taken back by the agent's next message is saved at once, and never rings or counts", async () => {
  const { store, send, heard, decisions, row } = await inbox();
  const report = send("The import is done.", { hold: 0 });
  store.markThreadSeen?.(report.id);
  const before = store.cursor();
  const asked = send(COULD, { reply_to: report.id });
  expect(store.questionsOf(asked.id)[0]!.state).toBe("open");
  expect(await heard(before)).toEqual([]);
  expect(await decisions()).toBe(0);
  expect(row(report.id).open).toBe(0);
  const done = send("I archived them.", { reply_to: report.id, supersedes: [`${asked.id}/${store.questionsOf(asked.id)[0]!.key}`] });
  await settled();
  expect((await heard(before)).filter((id) => id.includes("/"))).toEqual([]);
  expect(await heard(before)).toContain(done.id);
  expect(await decisions()).toBe(0);
  expect(store.heldAlerts()).toEqual([]);
});

for (const [name, next] of [
  ["its agent writes something else", async (w: Awaited<ReturnType<typeof inbox>>) => void w.send("Another thread.", { hold: 0 })],
  ["its agent's turn ends", async (w: Awaited<ReturnType<typeof inbox>>) => void (await w.turnEnds("ses_a"))],
] as const) {
  test(`one that stays rings once, with its count, when ${name}; another agent's message changes nothing`, async () => {
    const w = await inbox();
    const before = w.store.cursor();
    const asked = w.send(COULD);
    const key = `${asked.id}/${w.store.questionsOf(asked.id)[0]!.key}`;
    w.send("From somebody else.", { session: "ses_b", hold: 0 });
    await settled();
    expect(await w.heard(before)).not.toContain(key);
    expect(w.row(asked.id)).toEqual({ unseen: 0, section: "quiet", open: 0 });
    await next(w);
    await settled();
    const all = await w.heard(before);
    expect(all.filter((id) => id === key)).toHaveLength(1);
    expect(all).toContain(asked.id);
    expect(w.row(asked.id)).toEqual({ unseen: 1, section: "waiting", open: 1 });
    expect(await w.decisions()).toBe(1);
    // A later line of the message (a look) is not news again.
    const after = w.store.cursor();
    await w.turnEnds("ses_a");
    expect(await w.heard(after)).toEqual([]);
  });
}

test("the moment runs out by itself, and a coordinator's wait that looked meanwhile still gets the question", async () => {
  const { store, send, row } = await inbox();
  const asked = send(COULD, { hold: 60 });
  const read = () => ({ entry: { thread_id: asked.id, added_at: asked.created_at }, thread: store.windowThread(asked.id), row: store.listRow(asked.id), owner: null, agent: null, agentHere: false, steps: null }) as never;
  const asks = (since: number) => coordinatorEventsSince(read(), null, since, Date.now()).filter((hit) => hit.event === "asked");
  expect(asks(0)).toEqual([]);
  const looked = Date.now();
  await Bun.sleep(150);
  expect(row(asked.id).section).toBe("waiting");
  expect(asks(looked)).toHaveLength(1);
});

test("a question that stops the agent, or beside one that is the person's, alerts at once", async () => {
  const { store, send, heard } = await inbox();
  for (const body of [COULD.replace("\n\nRecommended", "\n\nStopped: the import waits\nRecommended"), `${COULD}\n\n${THEIRS}`, THEIRS]) {
    const before = store.cursor();
    const asked = send(body);
    expect(await heard(before)).toEqual([asked.id, ...store.questionsOf(asked.id).map((q) => `${asked.id}/${q.key}`)]);
  }
});

test("an Inbox that stopped while a question waited rings for it when it starts again", async () => {
  const first = await inbox();
  const before = first.store.cursor();
  const asked = first.send(COULD, { hold: 30 });
  first.server.stop();
  servers.length = 0;
  await Bun.sleep(50);
  const again = await inbox(first.dataDir);
  await Bun.sleep(50);
  expect(await again.heard(before)).toEqual([asked.id, `${asked.id}/${again.store.questionsOf(asked.id)[0]!.key}`]);
});

test("the environment can only shorten the minute", () => {
  expect([undefined, "0", "500", "999999999", "soon"].map((value) => inboxAlertHoldMs({ PLANNOTATOR_INBOX_ALERT_HOLD_MS: value }))).toEqual([MINUTE, 0, 500, MINUTE, MINUTE]);
});

// What regresses: tests that start their Inbox with their own environment wait a minute for a row; or a real Inbox with a
// relay of its own on this computer loses the hold.
test("an Inbox on the tests' closed relay holds nothing unless told to; any other holds the minute, a relay on this computer included", () => {
  const hold = (PLANNOTATOR_RELAY_URL?: string, PLANNOTATOR_INBOX_ALERT_HOLD_MS?: string) => inboxAlertHoldMs({ PLANNOTATOR_RELAY_URL, PLANNOTATOR_INBOX_ALERT_HOLD_MS });
  expect([hold("http://127.0.0.1:9"), hold("http://127.0.0.1:9", "500")]).toEqual([0, 500]);
  expect([hold(), hold("https://relay.plannotator.ai"), hold("http://127.0.0.1:8787"), hold("http://localhost:9000")]).toEqual([MINUTE, MINUTE, MINUTE, MINUTE]);
});
