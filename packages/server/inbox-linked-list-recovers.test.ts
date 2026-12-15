/**
 * What a linked computer, and another window of this one, shows after the one
 * thing that would have told it is lost or was never sent: the list answer
 * after a message fails once, a thread is deleted, or a session takes or
 * returns an item. Two real Inboxes on loopback, nothing else happening on either:
 * any later event would hide the fault.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_BRIDGE_POLL_PATH, INBOX_SESSION_LIVE_MS } from "@plannotator/shared/inbox/connection";
import { startInboxServer, type InboxServer } from "./inbox";
import { PeerLink } from "./inbox-peer-link";

type Json = Record<string, any>;

const cleanups: (() => void)[] = [];
const start = PeerLink.prototype.start;
afterEach(() => {
  PeerLink.prototype.start = start;
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const agent = { kind: "agent" as const, host: "claude-code", name: null, session: "ses_probe" };
const at = (server: InboxServer) => `http://127.0.0.1:${server.port}`;
const get = async (server: InboxServer, path: string): Promise<Json> => (await fetch(`${at(server)}/api/inbox/${path}`)).json() as Promise<Json>;
const post = async (server: InboxServer, path: string, body: object): Promise<Json> => {
  const response = await fetch(`${at(server)}/api/inbox/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: at(server), "Sec-Fetch-Site": "same-origin" },
    body: JSON.stringify({ serverSession: (await get(server, "health")).serverSession, ...body }),
  });
  if (!response.ok) throw new Error(await response.text());
  return (await response.json()) as Json;
};
/** The thread's messages as the merged list of `server` counts them; 0 when it has no such row. */
const count = async (server: InboxServer, thread: string): Promise<number> =>
  (await get(server, "threads?machines=1&archived=exclude")).sections.flatMap((section: Json) => section.threads).find((row: Json) => row.thread_id === thread)?.message_count ?? 0;

async function until(what: string, check: () => boolean | Promise<boolean>, ms = 8000) {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(20);
  }
}

async function open(root: string, name: string, sessionsNow?: () => number) {
  const server = await startInboxServer({
    dataDir: join(root, name),
    sessionsNow,
    binaryPath: null,
    phones: false,
    readProjectRepo: async () => null,
    launchHosts: () => [],
    tailscale: () => ({ status: 0, stdout: "{}", stderr: "" }),
    machineLinkTimings: { deliveriesMs: 20 },
  });
  cleanups.push(() => server.stop());
  const project = server.store.ensureProject({ name, root: join(root, name, "work") }).id;
  return { server, project, thread: server.store.sendMessage({ project_id: project, author: agent, body: "First", thread: name }).message.id };
}

async function linkedPair(sessionsNow?: () => number) {
  const root = mkdtempSync(join(tmpdir(), "plannotator-list-recovers-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const peers: PeerLink[] = [];
  PeerLink.prototype.start = function () {
    peers.push(this);
    return start.call(this);
  };
  const desk = await open(root, "desk", sessionsNow);
  const laptop = await open(root, "laptop", sessionsNow);
  const offered = await post(laptop.server, "machines/offer", {});
  await post(desk.server, "machines/link", { link: offered.link, address: at(laptop.server), back: at(desk.server) });
  await until("both lists", async () => peers.length === 2 && (await count(desk.server, laptop.thread)) === 1 && (await count(laptop.server, desk.thread)) === 1);
  // What linking itself sets off has passed: each side is quiet.
  let reads = -1;
  await until("quiet", async () => {
    const now = peers.reduce((sum, peer) => sum + peer.listAsked, 0);
    if (now === reads) return true;
    reads = now;
    await Bun.sleep(1200);
    return false;
  });
  const toLaptop = peers.find((peer) => peer.id === offered.machine.id)!;
  return { desk, laptop, toLaptop, toDesk: peers.find((peer) => peer !== toLaptop)! };
}

test("a session returning between presence checks clears the other computer's ended badge both ways", async () => {
  let now = Date.now();
  const { desk, laptop, toLaptop, toDesk } = await linkedPair(() => now);
  const poll = async (server: InboxServer) => {
    const res = await fetch(at(server) + INBOX_BRIDGE_POLL_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
      body: JSON.stringify({ session: "ses_return", host: agent.host, waitMs: 0, tags: true }),
    });
    expect(res.ok).toBe(true);
    await res.text();
  };
  const states = () => [toLaptop, toDesk].map(peer => peer.list?.agents?.agents.find(a => a.session === "ses_return")?.state);
  await Promise.all([poll(desk.server), poll(laptop.server)]);
  await until("the first polls", () => states().every(state => state === "idle"));

  // Both peers see the brief expiry. The next timer check sees the same live sessions as the last one.
  now += INBOX_SESSION_LIVE_MS + 1;
  await Promise.all([toLaptop.refreshList(), toDesk.refreshList()]);
  expect(states()).toEqual(["ended", "ended"]);
  await Promise.all([poll(desk.server), poll(laptop.server)]);
  await until("both peers see the return without a manual refresh", () => states().every(state => state === "idle"));
}, 30_000);

test("the one list read after a linked computer's message fails: its row follows anyway, with nothing else happening there", async () => {
  const { desk, laptop, toLaptop } = await linkedPair();
  const transport = (toLaptop as unknown as { options: { transport: { request: (route: string, query: string, init: RequestInit) => Promise<Response> } } }).options.transport;
  const send = transport.request.bind(transport);
  let lost = 0;
  transport.request = async (route, query, init) => {
    const answer = await send(route, query, init);
    if (route !== "threads" || lost > 0) return answer;
    lost += 1;
    await answer.body?.cancel();
    return new Response("one failed read", { status: 503 });
  };
  laptop.server.store.sendMessage({ project_id: laptop.project, author: agent, body: "Second", reply_to: laptop.thread });
  await until("the failed read", () => lost === 1);
  await until("the second message", async () => (await count(desk.server, laptop.thread)) === 2);
  expect(toLaptop.state).toBe("online");
}, 30_000);

test("a deleted thread, and a deleted project's, leave the linked computer's list, and every window hears to read again", async () => {
  const { desk, laptop } = await linkedPair();
  const abort = new AbortController();
  cleanups.push(() => abort.abort());
  // Another window of the computer it is deleted on, and one of the linked computer.
  const heard: Record<string, number> = { own: 0, linked: 0 };
  const listen = async (who: string, server: InboxServer) => {
    const stream = await fetch(`${at(server)}/api/inbox/events?window=win_${who}0000000&machines=1`, { signal: abort.signal, headers: { "Sec-Fetch-Site": "same-origin" } });
    void (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of stream.body as unknown as AsyncIterable<Uint8Array>) heard[who]! += decoder.decode(chunk).split("event: pins\n").length - 1;
    })().catch(() => {});
  };
  await listen("own", desk.server);
  await listen("linked", laptop.server);
  await Bun.sleep(200);
  expect(heard).toEqual({ own: 0, linked: 0 });

  await post(desk.server, `threads/${desk.thread}/delete`, {});
  await until("the deleted thread to leave", async () => (await count(laptop.server, desk.thread)) === 0);
  await until("both windows to hear", () => heard.own! > 0 && heard.linked! > 0);

  const other = laptop.server.store.sendMessage({ project_id: laptop.project, author: agent, body: "Other", thread: "other" }).message.id;
  await until("the new thread", async () => (await count(desk.server, other)) === 1);
  await post(laptop.server, `projects/${laptop.project}/delete`, {});
  await until("the deleted project's threads to leave", async () => (await count(desk.server, other)) === 0 && (await count(desk.server, laptop.thread)) === 0);
}, 30_000);

test("handing a pending item to a session and giving it back update the other list without another message", async () => {
  const { desk, laptop } = await linkedPair();
  for (const [own, other] of [[desk, laptop], [laptop, desk]] as const) {
    const { store } = own.server;
    const { message } = store.startPersonThread({ project_id: own.project, body: "Check it", to: { host: agent.host, session: agent.session }, idempotency_key: "check" });
    const reason = async () => (await get(other.server, "threads?machines=1")).sections
      .flatMap((s: Json) => s.threads).find((r: Json) => r.thread_id === message.id)?.delivery?.reason;
    const before = store.listRow(message.id)!.delivery!.reason;
    expect(before).not.toBe("handed");
    await until("the pending item", async () => (await reason()) === before);
    expect(store.handover.hand(message, agent.session, "poll")).toBe(true);
    expect(store.listRow(message.id)!.delivery!.reason).toBe("handed");
    await until("the handoff", async () => (await reason()) === "handed");
    store.handover.giveBack(message.id, agent.session);
    await until("the return", async () => (await reason()) === before);
  }
}, 45_000);
