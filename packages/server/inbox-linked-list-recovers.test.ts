/**
 * What a linked computer, and another window of this one, shows after the one
 * thing that would have told it is lost or was never sent: the list answer
 * after a message fails once, a thread is deleted, or a session takes or
 * returns an item. Two real Inboxes on loopback, nothing else happening on either:
 * any later event would hide the fault.
 */
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_SESSION_LIVE_MS } from "@plannotator/shared/inbox/connection";
import { listQuery } from "../inbox/earlyList";
import { startInboxServer, type InboxServer, type InboxServerOptions } from "./inbox";
import { createFakeAgents } from "../../tests/helpers/fake-agents";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { PeerLink } from "./inbox-peer-link";
import { INBOX_ASKER_GRACE_MS } from "./inbox-sessions";
import { backupData, restoreData } from "../../apps/hook/server/update-channel-data";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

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

async function reason(server: InboxServer, id: string) {
  return (await get(server, "threads?machines=1")).sections
    .flatMap((s: Json) => s.threads)
    .find((r: Json) => r.thread_id === id)?.delivery?.reason;
}

async function until(what: string, check: () => boolean | Promise<boolean>, ms = 8000) {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(20);
  }
}

async function open(root: string, name: string, sessionsNow?: () => number, options: Pick<InboxServerOptions, "agentEnvironment" | "codexWake"> = {}) {
  const server = await startInboxServer({
    dataDir: join(root, name),
    sessionsNow,
    ...options,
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

async function linkedPair(sessionsNow?: () => number, laptopOptions?: Pick<InboxServerOptions, "agentEnvironment" | "codexWake">) {
  const root = mkdtempSync(join(tmpdir(), "plannotator-list-recovers-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const peers: PeerLink[] = [];
  PeerLink.prototype.start = function () {
    peers.push(this);
    return start.call(this);
  };
  const desk = await open(root, "desk", sessionsNow);
  const laptop = await open(root, "laptop", sessionsNow, laptopOptions);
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
  const transport = toLaptop["options"].transport;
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
    const current = () => reason(other.server, message.id);
    const before = store.listRow(message.id)!.delivery!.reason;
    expect(before).not.toBe("handed");
    await until("the pending item", async () => (await current()) === before);
    expect(store.handover.hand(message, agent.session, "poll")).toBe(true);
    expect(store.listRow(message.id)!.delivery!.reason).toBe("handed");
    await until("the handoff", async () => (await current()) === "handed");
    store.handover.giveBack(message.id, agent.session);
    await until("the return", async () => (await current()) === before);
  }
}, 45_000);

test("the linked list follows a handoff through a queue timeout", async () => {
  const session = "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a5b";
  const fake = createFakeAgents("linked-queue-");
  cleanups.push(() => fake.remove());
  fake.install("codex");
  const env = createAgentEnvironmentFor({
    platform: "linux",
    homeDir: fake.home,
    env: { ...fake.env, FAKE_CODEX_QUEUE_DELAY_MS: "20000" },
  });
  const { desk, laptop, toLaptop } = await linkedPair(undefined, {
    agentEnvironment: env,
    codexWake: { extraClis: [], queueTimeoutMs: 2500 },
  });
  const home = laptop.server;
  const other = desk.server;
  const project = join(fake.root, "work");
  mkdirSync(project);
  const client = new Client({ name: "codex-mcp-client", version: "0.160.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(at(home) + "/mcp")));
  try {
    const sent = await client.callTool({
      name: "send_message",
      arguments: {
        body: "Ready?",
        project_path: project,
        agent_session: session,
        agent_host: "codex",
        agent_name: "Codex",
      },
      _meta: {
        threadId: session,
        sessionId: session,
        "x-codex-turn-metadata": {
          thread_id: session,
          turn_started_at_unix_ms: Date.now(),
          turn_trigger: "user",
          codex_version: "0.160.0",
        },
      },
    });
    const id = (sent.structuredContent as Json).message_id;
    await until("linked", async () => (await count(other, id)) === 1);
    const { reply } = await post(home, "messages/" + id + "/reply", { words: "Yes", idempotency_key: "ok" });
    const sweeping = home.codexWake.sweep();
    await until("handed", async () => (await reason(other, id)) === "handed");
    await sweeping;
    await until("timeout", () => home.codexWake.uncertain(session, reply.id));
    expect(await reason(home, id)).toBe("reads");
    await until("the linked list no longer promises delivery", async () => (await reason(other, id)) === "reads");
    expect(toLaptop.state).toBe("online");
  } finally {
    await client.close();
  }
}, 30_000);

test("a claim abandoned outside the store updates a quiet peer", async () => {
  const { desk, laptop } = await linkedPair();
  const store = desk.server.store;
  const { message } = store.sendMessage({
    project_id: desk.project,
    author: agent,
    wakes: true,
    body: "Ok?",
    thread: "claim",
  });
  const reply = store.sendReply(message.id, { words: "yes", idempotency_key: "ok" }).reply!;
  const claim = join(store.dir, "..", "claude-code-mod", agent.session, "inbox", "claims", reply.id);
  mkdirSync(claim, { recursive: true });
  await until("shown", async () => (await reason(laptop.server, message.id)) === "away");
  // Let the reply and session notifications pass before the external write.
  await Bun.sleep(2200);
  writeFileSync(join(claim, "reported"), "1");
  expect(await reason(desk.server, message.id)).toBe("stuck");
  await until("the linked list shows the abandoned claim", async () => (await reason(laptop.server, message.id)) === "stuck");
}, 30_000);

test("after a missed deletion, notify an open window once the slow reconnect list is current", async () => {
  const { desk, laptop, toLaptop } = await linkedPair();
  const abort = new AbortController();
  cleanups.push(() => abort.abort());
  const stream = await fetch(at(desk.server) + "/api/inbox/events?window=win_test0000000&machines=1", {
    signal: abort.signal,
    headers: { "Sec-Fetch-Site": "same-origin" },
  });
  let events = "";
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of stream.body as unknown as AsyncIterable<Uint8Array>) events += decoder.decode(chunk, { stream: true });
  })().catch(() => {});
  await until("window connected", () => events.includes("event: machines\n"));
  const transport = toLaptop["options"].transport;
  const send = transport.request.bind(transport);
  const gate = Promise.withResolvers<void>();
  cleanups.push(gate.resolve);
  let waiting = false;
  transport.request = async (route, q, init) => {
    if (route === "threads") {
      waiting = true;
      await gate.promise;
    }
    return send(route, q, init);
  };
  const before = toLaptop.list!.cursor;
  toLaptop["stream"]!.abort();
  await until("link down", () => toLaptop.state === "offline");
  await post(laptop.server, "threads/" + laptop.thread + "/delete", {});
  expect(laptop.server.store.cursor()).toBe(before);
  await until("reconnect", () => waiting && toLaptop.state === "online");
  await Bun.sleep(400);
  expect(await count(desk.server, laptop.thread)).toBe(1);
  events = "";
  gate.resolve();
  await until("peer corrected", async () => (await count(desk.server, laptop.thread)) === 0);
  await until("the open window hears to read the corrected list", () => events.includes("event: pins\n"));
}, 30_000);

test("a single out-of-order full answer after a record is retried on a quiet link", async () => {
  const { desk, laptop, toLaptop } = await linkedPair();
  const old = await get(laptop.server, "threads");
  const update = () =>
    laptop.server.store.sendMessage({
      project_id: laptop.project,
      author: agent,
      body: "next",
      reply_to: laptop.thread,
    });
  update();
  await until("second message", async () => (await count(desk.server, laptop.thread)) === 2);
  const transport = toLaptop["options"].transport;
  const send = transport.request.bind(transport);
  let sent = false;
  transport.request = async (route, q, init) => {
    if (route === "threads" && !sent) {
      sent = true;
      return Response.json(old);
    }
    return send(route, q, init);
  };
  update();
  await until("one stale response", () => sent);
  await until("the third message without another event", async () => (await count(desk.server, laptop.thread)) === 3);
  expect(toLaptop.state).toBe("online");
}, 30_000);

test("a session that expires and comes back takes one reply sent from the other computer, both ways", async () => {
  let now = Date.now();
  const { desk, laptop, toLaptop, toDesk } = await linkedPair(() => now);
  const poll = async (server: InboxServer) => {
    const res = await fetch(at(server) + INBOX_BRIDGE_POLL_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
      body: JSON.stringify({ session: "ses_back", host: agent.host, waitMs: 0, tags: true }),
    });
    expect(res.ok).toBe(true);
    await res.text();
  };
  for (const [owner, other, machine] of [[desk, laptop, toDesk.id], [laptop, desk, toLaptop.id]] as const) {
    await poll(owner.server);
    const asked = owner.server.store.sendMessage({ project_id: owner.project, author: { ...agent, session: "ses_back" }, body: "Which one?", reply_to: owner.thread }).message.id;
    // What the other computer's window reads (`/m/<machine>/…`), as the thread pane and a Send's read again do.
    const asker = async () => (await get(other.server, `m/${machine}/threads/${owner.thread}/sessions?asker=ses_back`)).asker;
    expect(await asker()).toMatchObject({ session: "ses_back", live: true });
    now += INBOX_ASKER_GRACE_MS + INBOX_SESSION_LIVE_MS + 1;
    expect(await asker()).toMatchObject({ session: "ses_back", live: false });
    // It polls again: the read says live, and one reply from the other computer lands on the owner.
    await poll(owner.server);
    expect(await asker()).toMatchObject({ session: "ses_back", live: true });
    const before = owner.server.store.thread(owner.thread)!.messages.length;
    await post(other.server, `m/${machine}/messages/${asked}/reply`, { idempotency_key: `back-${machine}`, words: "The first one.", questions: [], seen_through_seq: (await get(other.server, `m/${machine}/threads/${owner.thread}`)).cursor });
    await until("the reply on the owner", () => owner.server.store.thread(owner.thread)!.messages.length === before + 1);
    expect(owner.server.store.thread(owner.thread)!.messages.at(-1)).toMatchObject({ author: { kind: "person" }, reply_to: asked });
  }
}, 40_000);

for (const how of ["an older copy of its folder put back by hand", "plannotator update --restore"]) {
  test(`${how} on a linked computer: this one shows what is there now, and what comes after`, async () => {
    const { desk, laptop, toLaptop } = await linkedPair();
    const data = join(laptop.server.store.dir, "..");
    const copy = join(data, "..", "laptop-copy");
    const say = (server: InboxServer, body: string) => server.store.sendMessage({ project_id: laptop.project, author: agent, body, reply_to: laptop.thread });
    if (how.startsWith("an older copy")) cpSync(data, copy, { recursive: true });
    const backup = backupData(data, "0.0.1", Date.now()).name;
    for (let i = 0; i < 20; i += 1) say(laptop.server, `Lost ${i}`);
    await until("what the copy lacks", async () => (await count(desk.server, laptop.thread)) === 21);
    const high = laptop.server.store.cursor();
    laptop.server.stop();
    await until("away", () => toLaptop.state !== "online");
    if (how.startsWith("an older copy")) {
      rmSync(data, { recursive: true });
      cpSync(copy, data, { recursive: true });
    } else restoreData(data, backup, "0.0.2", Date.now() + 1000);
    const server = await startInboxServer({ dataDir: data, binaryPath: null, phones: false, readProjectRepo: async () => null, launchHosts: () => [], tailscale: () => ({ status: 0, stdout: "{}", stderr: "" }), machineLinkTimings: { deliveriesMs: 20 } });
    cleanups.push(() => server.stop());
    expect(server.store.cursor() < high).toBe(how.startsWith("an older copy"));
    await until("back", () => toLaptop.state === "online", 20_000);
    await until("what is there now", async () => (await count(desk.server, laptop.thread)) === 1);
    say(server, "After");
    await until("the next message", async () => (await count(desk.server, laptop.thread)) === 2);
  }, 60_000);
}

test("a turn on the linked computer: a window here hears which thread's steps moved and takes the list with it; a window there and this computer's link hear no echo", async () => {
  const { desk, laptop } = await linkedPair();
  const bridge = async (path: string, body: object) =>
    void (await (await fetch(at(laptop.server) + path, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${laptop.server.token}` }, body: JSON.stringify({ host: agent.host, ...body }) })).text());
  const turn = (session: string, busy: boolean) => bridge(INBOX_BRIDGE_EVENT_PATH, { session, type: "state", busy });
  const abort = new AbortController();
  cleanups.push(() => abort.abort());
  const frames: Json[] = [];
  const listen = async (server: InboxServer, query: string, into: Json[], event = "deliveries") => {
    const stream = await fetch(`${at(server)}/api/inbox/events?${query}`, { signal: abort.signal, headers: { "Sec-Fetch-Site": "same-origin" } });
    void (async () => {
      let text = "";
      const decoder = new TextDecoder();
      for await (const chunk of stream.body as unknown as AsyncIterable<Uint8Array>) {
        text += decoder.decode(chunk, { stream: true });
        for (let cut = text.indexOf("\n\n"); cut >= 0; cut = text.indexOf("\n\n")) {
          const [head, data] = text.slice(0, cut).split("\ndata: ");
          if (head === `event: ${event}` && data) into.push(JSON.parse(data));
          text = text.slice(cut + 2);
        }
      }
    })().catch(() => {});
  };
  await bridge(INBOX_BRIDGE_POLL_PATH, { session: agent.session, waitMs: 0, busy: true });
  await bridge(INBOX_BRIDGE_POLL_PATH, { session: "ses_other", waitMs: 0, busy: true });
  laptop.server.store.setThreadSteps({ thread_id: laptop.thread, agent, steps: [{ step: "Fix it", status: "doing" }] });
  const [machine] = (await get(desk.server, "threads?machines=1&archived=exclude")).sections.flatMap((section: Json) => section.threads).filter((row: Json) => row.thread_id === laptop.thread).map((row: Json) => row.machine);
  const steps = async () => (await (await fetch(`${at(desk.server)}/api/inbox/m/${machine}/threads/${laptop.thread}/steps`, { headers: { "Sec-Fetch-Site": "same-origin" } })).json()) as Json;
  await until("the steps through the link", async () => (await steps()).steps?.[0]?.presence === "working");
  const list = (await steps()).steps[0].id;
  await listen(desk.server, `window=win_desk00000000&machines=1&list_agents=1&list=${encodeURIComponent(listQuery(false))}`, frames);
  const echo: Json[] = [];
  await listen(desk.server, "deliveries=1&moved=1", echo);
  await Bun.sleep(1_500);
  frames.length = echo.length = 0;

  await turn(agent.session, false);
  await until("the turn's end", () => frames.some((frame) => frame.steps?.[laptop.thread]?.[list] === "idle"));
  expect(frames.at(-1)!.list.asked).toBe(listQuery(false));

  await Bun.sleep(1_200);
  frames.length = 0;
  await turn("ses_other", false);
  await until("another agent's turn", () => frames.length > 0);
  await Bun.sleep(300);
  // Named, and not this thread: a window showing it reads nothing.
  for (const frame of frames) expect(frame).toMatchObject({ runs: [], steps: {} });
  expect(echo).toEqual([]);

  // Its messages bring the merged list the same way.
  const news: Json[] = [];
  await listen(desk.server, `window=win_news00000000&machines=1&list=${encodeURIComponent(listQuery(false))}`, news, "machines");
  await until("the snapshot", () => news.length === 1);
  expect(news[0]!.list).toBeUndefined();
  laptop.server.store.sendMessage({ project_id: laptop.project, author: agent, body: "News from there", reply_to: laptop.thread });
  await until("the list with it", () => news.some((frame) => frame.list?.delta?.rows.some((row: Json) => row.thread_id === laptop.thread && row.message_count === 2)));
}, 40_000);
