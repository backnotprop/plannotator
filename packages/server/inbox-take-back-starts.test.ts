/**
 * Take back of a reply that started new agents (`starts`), on two linked Inboxes with the launch engine's fake host.
 * What regresses if this fails: a taken-back reply leaves its new agent running out of sight, or one that has the words
 * already loses its run line and Stop.
 */
import "../../tests/setup/sandbox-data-dir";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxMessageWire, InboxReplyDraft } from "@plannotator/core/inbox-types";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { removeOnceFree } from "../../tests/helpers/fake-program";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer, type InboxServer } from "./inbox";
realProcessTimeout();

type Json = Record<string, any>;
const noTailscale: TailscaleRunner = () => ({ status: 1, stdout: "", stderr: "tailscale: not here" });
const fake = fakeLaunchHost();
const servers: InboxServer[] = [];
let root = "";
let a: InboxServer;
let b: InboxServer;
let B = "";
let stopFails: ((ref: string) => boolean) | null = null;
Object.defineProperty(fake.faults, "stopFails", { get: () => (stopFails?.(fake.calls.at(-1)!.split(" ")[1]!) ? "It would not stop." : undefined) });

const url = (server: InboxServer, path: string) => `http://127.0.0.1:${server.port}${path}`;
const getJson = async (server: InboxServer, path: string) => (await (await fetch(url(server, path))).json()) as Json;
const post = async (server: InboxServer, path: string, body: Json, window = true) => {
  const res = await fetch(url(server, path), { method: "POST", headers: { "Content-Type": "application/json", ...(window ? { Origin: url(server, "") } : {}) }, body: JSON.stringify({ ...(window ? { serverSession: server.serverSession } : {}), ...body }) });
  return { status: res.status, ...((await res.json()) as Json) } as Json;
};
/** The thread's own computer (b), or the other one's window through its forward. */
const PLACES = ["own", "linked"] as const;
type Place = (typeof PLACES)[number];
const from = (place: Place) => (place === "own" ? { server: b, at: "/api/inbox" } : { server: a, at: `/api/inbox/m/${B}` });
const messages = async (thread: string) => (await getJson(b, `/api/inbox/threads/${thread}`)).thread.messages as InboxMessageWire[];

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-take-back-starts-")));
  mkdirSync(join(root, "harbor"));
  const start = async (name: string) => {
    const dataDir = join(root, name);
    await Bun.write(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
    const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: noTailscale, launchHosts: () => [fake.host] });
    servers.push(server);
    return server;
  };
  a = await start("a");
  b = await start("b");
  const offer = await post(b, "/api/inbox/machines/offer", {});
  expect((await post(a, "/api/inbox/machines/link", { link: offer.link, address: url(b, ""), back: url(a, "") })).status).toBe(201);
  B = offer.machine.id;
  await waitFor("b is online", async () => ((await getJson(a, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === B)?.state === "online", 30_000);
});
afterAll(async () => {
  for (const server of servers) server.stop();
  await removeOnceFree(root);
});

let n = 0;
/** A reply to an agent that is busy, which starts `count` agents; all have started (but for `wait` false) and none has the words. */
async function replied(place: Place, count: number, wait = true) {
  const key = `take-${++n}`;
  const project = b.store.ensureProject({ name: "harbor", root: join(root, "harbor") });
  const asked = b.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `ses-${key}`, name: "Claude Code" }, body: "Ship it?", wakes: true, idempotency_key: key }).message;
  const labels = ["New Fake Agent", "New Fake Agent 2"].slice(0, count);
  const words = `Yes. ${labels.map((l) => `@${l}`).join(" and ")} write the notes.`;
  const { server, at } = from(place);
  const sent = await post(server, `${at}/messages/${asked.id}/reply`, { words, idempotency_key: key, starts: labels.map((label, i) => ({ id: `new:${FAKE}:${i + 1}`, label, launch: { agent: FAKE, project_id: project.id } })), seen_through_seq: Number.MAX_SAFE_INTEGER });
  expect([place, sent.status, sent.error]).toEqual([place, 200, undefined]);
  const reply = sent.reply.id as string;
  const started = async () => (await messages(asked.thread_id)).filter((m) => m.started_with?.reply === reply);
  if (wait) await waitFor(`${place}: started`, async () => (await started()).filter((m) => m.launch?.session_ref).length === count, 30_000);
  const takeBack = (window = true) => post(server, `${at}/messages/${reply}/take-back`, { idempotency_key: crypto.randomUUID() }, window);
  return { thread: asked.thread_id, reply, words, started, takeBack, refs: (await started()).map((m) => m.launch?.session_ref ?? "") };
}
const ended = (ref: string) => fake.calls.filter((call) => call === `stop ${ref}` || call === `remove ${ref}`);

for (const place of PLACES) for (const by of ["window", "command"] as const)
  test(`${place}, ${by}: taken back while no new agent has the words, both are ended, nothing of it is left, and the box names them again`, async () => {
    const { thread, words, takeBack, refs } = await replied(place, 2);
    const back = await takeBack(by === "window");
    expect([back.status, back.error]).toEqual([200, undefined]);
    for (const ref of refs) expect(ended(ref)).toEqual([`stop ${ref}`, `remove ${ref}`]);
    expect((await messages(thread)).map((m) => m.body)).toEqual(["Ship it?"]);
    expect(b.store.agentThread(thread)!.messages.map((m) => m.body)).toEqual(["Ship it?"]);
    const draft = back.draft as InboxReplyDraft;
    expect([draft.body, draft.tags]).toEqual([words, [{ session: `new:${FAKE}:1`, label: "New Fake Agent" }, { session: `new:${FAKE}:2`, label: "New Fake Agent 2" }]]);
  }, 60_000);

test("once one new agent has the words the reply stays, and no agent is ended", async () => {
  for (const place of PLACES) {
    const { thread, reply, started, takeBack, refs } = await replied(place, 2);
    const first = (await started())[0]!;
    b.store.recordDelivery(first.id, { host: first.to!.host, session: first.to!.session });
    expect(await takeBack()).toMatchObject({ status: 409, code: "agent_has_it" });
    expect(refs.flatMap(ended)).toEqual([]);
    expect((await messages(thread)).map((m) => m.id)).toContain(reply);
    expect((await started()).length).toBe(2);
  }
}, 60_000);

test("one of two won't stop: the reply and both lines stay, the one ended says so, and a second press takes it back", async () => {
  for (const place of PLACES) {
    const { thread, reply, started, takeBack, refs } = await replied(place, 2);
    stopFails = (ref) => ref === refs[1];
    const refused = await takeBack();
    expect([place, refused.status, refused.code]).toEqual([place, 422, "cannot_take_back"]);
    expect((await messages(thread)).map((m) => m.id)).toContain(reply);
    const lines = await started();
    expect(lines.map((m) => [m.launch!.deleted_at ?? null, !!m.start_run])).toEqual([[null, true], [null, true]]);
    expect(lines[0]!.start_run!.state).toBe("failed");
    expect(b.store.pendingReplies(lines[1]!.to!.session).map((m) => m.id)).toEqual([lines[1]!.id]);
    stopFails = null;
    expect((await takeBack()).status).toBe(200);
    expect((await messages(thread)).length).toBe(1);
  }
}, 60_000);

test("pressed while an agent is still starting: it is ended once it started, and one that won't stop then keeps the reply and its line", async () => {
  for (const place of PLACES) for (const fails of [true, false]) {
    let release = () => {};
    fake.faults.startGate = new Promise((done) => (release = done));
    const { thread, reply, started, takeBack } = await replied(place, 1, false);
    const pressed = takeBack();
    await waitFor(`${place}: called off`, async () => !!(await started())[0]?.launch?.ending_at, 5_000);
    expect((await started())[0]!.launch!.deleted_at ?? null).toBeNull();
    if (fails) stopFails = () => true;
    release();
    fake.faults.startGate = null;
    const answer = await pressed;
    stopFails = null;
    if (!fails) {
      expect([place, answer.status, (await messages(thread)).length]).toEqual([place, 200, 1]);
      const ref = fake.calls.findLast((call) => call.startsWith("stop "))!.split(" ")[1]!;
      expect(ended(ref)).toEqual([`stop ${ref}`, `remove ${ref}`]);
      continue;
    }
    expect([place, answer.status, answer.code]).toEqual([place, 422, "cannot_take_back"]);
    expect((await messages(thread)).map((m) => m.id)).toContain(reply);
    const line = (await started())[0]!;
    expect([line.launch!.deleted_at ?? null, !!line.launch!.session_ref, line.launch!.error ?? null, line.launch!.stop_failed ?? null, !!line.start_run]).toEqual([null, true, null, true, true]);
    expect((await post(b, `/api/inbox/launch/${line.launch!.id}/stop`, {})).status).toBe(200);
    expect((await takeBack()).status).toBe(200);
  }
}, 60_000);

for (const place of PLACES)
  test(`${place}: tagged from another thread while Take back ends it, an agent that connects gets nothing; the tag goes in only if the stop fails, else it reads as an ended agent's`, async () => {
    for (const fails of [true, false]) {
      const tagger = place === "own" ? b : a;
      const { started, takeBack } = await replied("own", 1);
      const session = (await started())[0]!.to!.session;
      const bridge = async (route: string, body: Json) =>
        (await (await fetch(url(b, `/api/inbox/bridge/${route}`), { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${b.token}` }, body: JSON.stringify({ session, host: FAKE, project_path: join(root, "harbor"), wake_id: "w1", ...body }) })).json()) as Json;
      const handed = async () => ((await bridge("poll", { waitMs: 0, tags: true })).commands as Json[]).map((c) => c.id as string);
      const other = `tagger-${place}-${fails}`;
      const project = tagger.store.ensureProject({ name: "harbor", root: join(root, "harbor") });
      const asked = tagger.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `ses-${other}`, name: "Claude Code" }, body: "Who checks it?", wakes: true, idempotency_key: other }).message;

      let release = () => {};
      fake.faults.gate = new Promise((done) => (release = done));
      if (fails) stopFails = () => true;
      const pressed = takeBack();
      await waitFor("being stopped", async () => !!(await started())[0]?.launch?.ending_at, 5_000);
      expect(await handed()).toEqual([]);
      await waitFor("it can be tagged", async () => ((await getJson(tagger, `/api/inbox/threads/${asked.thread_id}/taggable`)).sessions as Json[]).some((s) => s.session === session), 20_000);
      const sent = await post(tagger, `/api/inbox/messages/${asked.id}/reply`, { words: "@Fake Agent checks it.", idempotency_key: `${other}-reply`, tags: [{ session, host: FAKE, label: "Fake Agent" }], seen_through_seq: Number.MAX_SAFE_INTEGER });
      expect([sent.status, sent.error]).toEqual([200, undefined]);
      const tagged = sent.reply.id as string;
      const farWakes = join(root, "b", "inbox", "far-wakes.jsonl");
      if (place === "linked") await waitFor("its computer has the tag", () => existsSync(farWakes) && readFileSync(farWakes, "utf8").includes(tagged), 20_000);
      expect(await handed()).toEqual([]);

      release();
      fake.faults.gate = null;
      const answer = await pressed;
      stopFails = null;
      expect(answer.status).toBe(fails ? 422 : 200);
      if (fails) {
        expect(await handed()).toContain(tagged);
        await bridge("event", { type: "given_back" });
        expect((await takeBack()).status).toBe(200);
      }
      const tag = () => tagger.store.message(tagged)!.tags!.find((t) => t.session === session)!;
      await waitFor("its line says it ended", async () => (await getJson(tagger, `/api/inbox/threads/${asked.thread_id}/sessions?recipients=${session}`)).recipients[session] === null, 90_000);
      expect(tag().delivery ?? null).toBeNull();
    }
  }, 240_000);
