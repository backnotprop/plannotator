/**
 * The narrow moments where a kept or shared list could go wrong, found by a reader of #5229 who did not write it: a
 * session's grace runs out in the middle of a read, the one answer after a checklist's last step is lost, the clock is
 * set back, a whole list fits its size limit only without its version. And two that must stay right: a claim file
 * written outside the Inbox, and a window, a phone and a project's list read at the same moment.
 *
 * The same kinds of moments run at random in inbox-list-random.test.ts and inbox-list-random-linked.test.ts.
 */
import { FAR_READ_MAX_BYTES } from "./inbox-peer-link";
import { inboxRowInDone } from "@plannotator/core/inbox-types";
import { InboxOutbox } from "./inbox-outbox";
import { createInboxListVersions } from "./inbox-list-delta";
import { createInboxLiveSessions, INBOX_ASKER_GRACE_MS, INBOX_ASKER_RESTART_GRACE_MS } from "./inbox-sessions";
import { test, expect } from "bun:test";
import { join } from "node:path";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { startInboxServer, type InboxServer } from "./inbox";
import { PeerLink } from "./inbox-peer-link";
const agent = { kind: "agent" as const, host: "claude-code", name: null, session: "ses_probe" };
const scratch = () => mkdtempSync(join(tmpdir(), "review-list-"));

const at = (s: InboxServer) => "http://127.0.0.1:" + s.port;
const get = async (s: InboxServer, path: string) => (await (await fetch(at(s) + "/api/inbox/" + path)).json()) as any;
const post = async (s: InboxServer, path: string, body: object) => {
  const res = await fetch(at(s) + "/api/inbox/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: at(s), "Sec-Fetch-Site": "same-origin" },
    body: JSON.stringify({ serverSession: (await get(s, "health")).serverSession, ...body }),
  });
  if (!res.ok) throw Error(await res.text());
  return (await res.json()) as any;
};

const open = (dir: string) =>
  startInboxServer({
    dataDir: dir,
    binaryPath: null,
    phones: true,
    readProjectRepo: async () => null,
    launchHosts: () => [],
    tailscale: () => ({ status: 0, stdout: "{}", stderr: "" }),
  });
const count = async (s: InboxServer, id: string) =>
  (await get(s, "threads?machines=1&archived=exclude")).sections
    .flatMap((sec: any) => sec.threads)
    .find((r: any) => r.thread_id === id)?.message_count ?? 0;
const until = async (check: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 250; i++) {
    if (await check()) return;
    await Bun.sleep(20);
  }
  throw Error("timed out");
};

test("session that comes back just after grace expires during a read loses its ended badge", () => {
  const dir = mkdtempSync(join(tmpdir(), "list-presence-"));
  try {
    let t = Date.parse("2026-12-01T09:00:00Z");
    let tick = false;
    const store = InboxStore.open(dir, { now: () => new Date(t) });
    const live = createInboxLiveSessions({ store, serverSession: "test", resolveRoot: async (p) => p, now: () => (tick ? t++ : t) });
    store.setDeliveryPresence({ connection: live.deliveryConnectionOf, askerLive: live.askerLive });
    t += INBOX_ASKER_RESTART_GRACE_MS + 1;
    const project_id = store.ensureProject({ name: "shop", root: join(dir, "shop") }).id;
    const author = { kind: "agent" as const, host: "claude-code", session: "ses_probe", name: null };
    live.seenOverMcp(author.session);
    const { message } = store.sendMessage({ project_id, author, wakes: true, body: "Review?", thread: "review" });
    expect(store.listRows()[0]!.session_ended).toBeUndefined();
    // A script update has no session. Replies still go to the original agent.
    t += INBOX_ASKER_GRACE_MS;
    store.sendMessage({
      project_id,
      author: { kind: "agent", host: null, session: null, name: null },
      body: "Build is green",
      reply_to: message.id,
    });
    tick = true; // presence queries straddle the last millisecond of grace
    const during = store.listRows()[0]!;
    tick = false;
    expect(during.message_count).toBe(2);
    t += 100;
    live.seenOverMcp(author.session);
    expect(live.askerLive(author.session)).toBe(true);
    expect(store.listRow(message.id)?.session_ended).toBeUndefined();
    for (let i = 0; i < 5; ++i) store.listRows();
    expect(store.listRows()[0]!.session_ended).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("completed checklist survives a single failed list refresh for a later message", async () => {
  const dir = scratch(),
    servers: InboxServer[] = [],
    peers: PeerLink[] = [];
  const original = PeerLink.prototype.start;
  const open = async (name: string) => {
    const s = await startInboxServer({
      dataDir: join(dir, name),
      binaryPath: null,
      phones: false,
      readProjectRepo: async () => null,
      launchHosts: () => [],
      tailscale: () => ({ status: 0, stdout: "{}", stderr: "" }),
      machineLinkTimings: { deliveriesMs: 20 } as any,
    });
    servers.push(s);
    const project_id = s.store.ensureProject({ name, root: join(dir, name, "work") }).id;
    const id = s.store.sendMessage({ project_id, author: agent, body: "First", thread: name }).message.id;
    return { s, id, project_id };
  };
  try {
    PeerLink.prototype.start = function () {
      peers.push(this);
      return original.call(this);
    };
    const a = await open("desk"),
      b = await open("laptop");
    const offered = await post(b.s, "machines/offer", {});
    await post(a.s, "machines/link", { link: offered.link, address: at(b.s), back: at(a.s) });
    await until(async () => peers.length === 2 && (await count(a.s, b.id)) === 1 && (await count(b.s, a.id)) === 1);
    await Bun.sleep(2200); // let any initial presence events settle
    const remote = peers.find((p) => p.id === offered.machine.id)!;
    b.s.store.markRead(b.id, true);
    await until(() => remote.list?.cursor === b.s.store.cursor());
    const done = async (s: InboxServer) =>
      inboxRowInDone(
        (await get(s, "threads?machines=1")).sections.flatMap((sec: any) => sec.threads).find((r: any) => r.thread_id === b.id),
      );
    const transport = (remote as any).options.transport;
    const send = transport.request.bind(transport);
    let fail = false,
      lost = 0;
    const t = performance.now();
    const elapsed = () => Math.round(performance.now() - t);
    transport.request = async (route: string, query: string, init: any) => {
      const r = await send(route, query, init);
      if (route === "threads") {
        if (fail) {
          fail = false;
          lost++;
          await r.body?.cancel();
          return new Response("one failed read", { status: 503 });
        }
      }
      return r;
    };
    b.s.store.changeThreadPulls({ thread_id: b.id, add: [{ key: "github.com/acme/shop#1", url: "https://github.com/acme/shop/pull/1" } as any], by: { kind: "person" } });
    b.s.store.setThreadPullState(b.id, b.s.store.threadPulls(b.id)[0]!.pull, { state: "merged", title: null, base: null, head: null });
    b.s.store.setThreadSteps({ thread_id: b.id, agent, steps: [{ step: "Verify", status: "doing" }] });
    while (remote.list?.cursor !== b.s.store.cursor() && elapsed() < 5000) await Bun.sleep(1);
    expect(remote.list?.cursor).toBe(b.s.store.cursor());
    b.s.store.setThreadSteps({ thread_id: b.id, agent, steps: [{ step: "Verify", status: "done" }] });
    await Bun.sleep(32);
    fail = true;
    b.s.store.sendMessage({ project_id: b.project_id, author: agent, body: "Something else", thread: "other" });
    await until(() => lost === 1);
    await Bun.sleep(1500);
    const actual = await done(a.s);
    expect(await done(b.s)).toBe(true);
    expect(remote.state).toBe("online");
    await remote.refreshList();
    expect(await done(a.s)).toBe(true);
    expect(actual).toBe(true);
  } finally {
    PeerLink.prototype.start = original;
    for (const s of servers) s.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}, 40000);
test("a corrected clock and an unrelated agent message agree with a freshly computed delivery", () => {
  const dir = scratch();
  try {
    const start = Date.parse("2026-12-01T09:00:00Z");
    let elapsed = 0;
    const store = InboxStore.open(dir, { now: () => new Date(start + elapsed) });
    const project_id = store.ensureProject({ name: "shop", root: join(dir, "shop") }).id;
    const { message } = store.sendMessage({ project_id, author: agent, body: "Ready?", wakes: true });
    store.sendReply(message.id, { words: "Yes", idempotency_key: "yes" });
    store.setDeliveryPresence({
      connection: () => ({ busy: false, send_now: true }),
      askerLive: () => true,
      waitOf: () => ({ since: new Date(start).toISOString(), autoSince: null, sendingSince: null }),
    });
    const state = () => store.listRows().find((r) => r.thread_id === message.id)?.delivery?.state;
    expect(state()).toBe("sending");
    elapsed = 61_000;
    expect(state()).toBe("queued");
    elapsed = 45_000; // only the injected store clock changes
    store.sendMessage({ project_id, author: agent, body: "Separate news", thread: "news" });
    expect(store.listRow(message.id)?.delivery?.state).toBe("sending");
    expect(state()).toBe("sending");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a backwards clock step during presence validation does not freeze a queued delivery", () => {
  const dir = scratch();
  try {
    const start = Date.parse("2026-12-01T09:00:00Z");
    let elapsed = 0;
    let adjust = false;
    const store = InboxStore.open(dir, { now: () => new Date(start + elapsed) });
    const project_id = store.ensureProject({ name: "shop", root: join(dir, "shop") }).id;
    const { message } = store.sendMessage({ project_id, author: agent, body: "Ready?", wakes: true });
    store.sendReply(message.id, { words: "Yes", idempotency_key: "yes" });
    store.setDeliveryPresence({
      connection: () => {
        if (adjust) {
          elapsed = 45_000;
          adjust = false;
        }
        return { busy: false, send_now: true };
      },
      askerLive: () => true,
      waitOf: () => ({ since: new Date(start).toISOString(), autoSince: null, sendingSince: null }),
    });
    const state = () => store.listRows().find((r) => r.thread_id === message.id)?.delivery?.state;
    expect(state()).toBe("sending");
    elapsed = 61_000;
    expect(state()).toBe("queued");
    store.sendMessage({ project_id, author: agent, body: "Other news", thread: "other" });
    adjust = true;
    expect(state()).toBe("sending");
    expect(elapsed).toBe(45_000);
    elapsed += 1_000;
    store.sendMessage({ project_id, author: agent, body: "Another update", thread: "other" });
    expect(store.listRow(message.id)?.delivery?.state).toBe("sending");
    const kept = [state()];
    elapsed = 59_999;
    kept.push(state());
    expect(store.listRow(message.id)?.delivery?.state).toBe("sending");
    elapsed = 60_000;
    kept.push(state());
    expect(kept).toEqual(["sending", "sending", "queued"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a full peer list just inside the size limit still loads", async () => {
  const dir = mkdtempSync(join(tmpdir(), "list-size-"));
  try {
    const store = InboxStore.open(dir);
    const project_id = store.ensureProject({ name: "shop", root: join(dir, "shop") }).id;
    const { message } = store.sendMessage({
      project_id,
      author: { kind: "agent", session: "ses_probe", host: "claude-code", name: null },
      body: "A normal update",
    });
    const sample = { ...store.listRow(message.id)!, latest_preview: "" };
    const threads: (typeof sample)[] = [];
    const full = { cursor: 1, sections: [{ id: "new", label: "New", threads }] };
    const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
    const target = FAR_READ_MAX_BYTES - 8;
    const rowCost = size(sample) + 1;
    const rows = Math.floor((target - size(full) + 1) / rowCost);
    for (let i = 0; i < rows; i++) threads.push({ ...sample, thread_id: "msg_" + String(i).padStart(26, "0") });
    let tail = target - size(full);
    for (let i = 0; tail > 0; i++) {
      const n = Math.min(50, tail);
      threads[i]!.latest_preview = "a".repeat(n);
      tail -= n;
    }
    expect(size(full)).toBe(target);
    const versions = createInboxListVersions();
    const url = "http://127.0.0.1:9";
    const peer = new PeerLink({
      link: {
        id: "ibx_01K00000000000000000000000",
        name: "Other",
        token: "test",
        transport: { kind: "tailnet", url },
        device_id: null,
        linked_at: "2026-10-30T00:00:00Z",
      },
      outbox: InboxOutbox.open(join(dir, "outbox")),
      onChange: () => {},
      onRecord: () => {},
      onRevoked: () => {},
      transport: {
        request: async (_route: string, query: string) => {
          const since = new URLSearchParams(query).get("since");
          const result = since === null ? full : versions.answer("peer", full as any, since || null, { same: true });
          return Response.json(result);
        },
      } as any,
    });
    try {
      if (!(await peer.refreshList())) await peer.refreshList();
      expect(peer.list?.rows.length).toBe(rows);
    } finally {
      peer.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 20000);

test("a claim file changed outside the Inbox is seen after an unrelated message", () => {
  const dir = scratch();
  try {
    const store = InboxStore.open(dir);
    const project_id = store.ensureProject({ name: "shop", root: join(dir, "shop") }).id;
    const live = createInboxLiveSessions({ store, serverSession: "test", resolveRoot: async (p) => p });
    store.setDeliveryPresence({ connection: live.deliveryConnectionOf, askerLive: live.askerLive, stuck: live.stuck });
    const { message } = store.sendMessage({ project_id, author: agent, body: "Ship?", wakes: true });
    const reply = store.sendReply(message.id, { words: "Yes", idempotency_key: "reply" }).reply!;
    const claim = join(store.dir, "..", "claude-code-mod", agent.session, "inbox", "claims", reply.id);
    mkdirSync(claim, { recursive: true });
    const reason = () => store.listRows().find((r) => r.thread_id === message.id)?.delivery?.reason;
    expect(reason()).not.toBe("stuck");
    writeFileSync(join(claim, "reported"), "1");
    store.sendMessage({ project_id, author: agent, body: "Elsewhere", thread: "other" });
    expect(reason()).toBe("stuck");
    writeFileSync(join(claim, "delivered"), "1");
    expect(reason()).not.toBe("stuck");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("simultaneous window, phone and project reads keep their own fields and filters", async () => {
  const dir = scratch(),
    server = await open(dir);
  try {
    const plainPost = async (path: string, body: object) =>
      (await (
        await fetch(at(server) + "/api/inbox/" + path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      ).json()) as any;
    const { offer } = await plainPost("pairing", {});
    const { token } = await plainPost("device/pair", { code: offer.code, name: "Phone", platform: "ios" });
    expect(typeof token).toBe("string");
    const make = (name: string) => {
      const project_id = server.store.ensureProject({ name, root: join(dir, name) }).id;
      const id = server.store.sendMessage({ project_id, author: agent, body: name }).message.id;
      return { project_id, id };
    };
    const a = make("first"),
      b = make("second"),
      c = make("archived"),
      d = make("snooze");
    server.store.resolveThread(c.id, true, "person");
    server.store.setSnooze(d.id, new Date(Date.now() + 86400000).toISOString());
    const read = async (params: string, phone = false) => {
      const r = await fetch(at(server) + "/api/inbox/" + (phone ? "device/" : "") + "threads?" + params, {
        headers: phone ? { Authorization: "Bearer " + token } : { "Sec-Fetch-Site": "same-origin" },
      });
      expect(r.status).toBe(200);
      return (await r.json()) as any;
    };
    const ids = (m: any) => m.sections.flatMap((section: any) => section.threads.map((r: any) => r.thread_id)).sort();
    for (let i = 0; i < 10; i++) {
      const [win, phone, plain, projA, projB, recent] = await Promise.all([
        read("since=&same=1"),
        read("since=&same=1", true),
        read("", true),
        read("since=&same=1&project=" + a.project_id),
        read("since=&same=1&project=" + b.project_id),
        read("since=&same=1&archived=exclude&snoozed=exclude"),
      ]);
      expect(win.tag_colours).toBeDefined();
      expect(phone.tag_colours).toBeUndefined();
      expect(phone.rules).toBeUndefined();
      expect(plain.list_version).toBeUndefined();
      expect(ids(plain)).toEqual([a.id, b.id, c.id, d.id].sort());
      expect(ids(phone)).toEqual(ids(win));
      expect(ids(projA)).toEqual([a.id]);
      expect(ids(projB)).toEqual([b.id]);
      expect(ids(recent)).toEqual([a.id, b.id].sort());
      expect(recent.snoozed[0].thread_id).toBe(d.id);
    }
  } finally {
    server.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
