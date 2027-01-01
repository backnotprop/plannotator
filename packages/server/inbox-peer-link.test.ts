/**
 * One link's line (inbox-peer-link.ts) against a stand-in for another
 * Inbox's door: a loopback server speaking the door's health, threads and
 * event stream, scripted per test to go silent, replay, refuse or answer
 * late. The real two-Inbox runs are in inbox-machines.test.ts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxOutbox } from "./inbox-outbox";
import { INBOX_AGENTS_LISTED_MAX } from "@plannotator/core/inbox-types";
import { FAR_READ_MAX_BYTES, PeerLink, readCapped, type PeerRecord } from "./inbox-peer-link";
import { openTransport } from "./inbox-transport";
import { checkTailnetAddress } from "./inbox-transport-tailnet";
import { readFarWall } from "./inbox-artifacts-merged";

const B = "ibx_01K00000000000000000000000";
const TOKEN = "tok_test";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

interface DoorScript {
  health?: () => Promise<Response> | Response;
  /** The run of its Inbox, in the hello. */
  session?: string;
  /** The event stream: hello's cursor, the records to replay, then what happens. */
  cursor?: number;
  records?: (since: number | null) => number[];
  /** Frames sent right after hello and the records. */
  frames?: string[];
  /** Keep the stream open with heartbeats (default), or go silent after hello. */
  silent?: boolean;
  /** The stream's answer never comes (the machine slept between health and events). */
  eventsHang?: boolean;
  threads?: () => Promise<Response> | Response;
  post?: (route: string, body: any) => Response;
  /** Status frames its windows would hear, sent after hello. */
  statuses?: unknown[];
  /** The kind each replayed record carries (default `message`). */
  recordKind?: string;
  /** Frames sent a moment after hello (a write there after the line is up). */
  later?: string[];
  /** Its Board (`GET cards`). */
  cards?: () => Response;
  /** Its archived threads (`GET threads/archived`). */
  archived?: (search: string) => Response;
  /** Its Artifacts wall (`GET artifacts`). */
  artifacts?: (search: string) => Response;
}

function door(script: DoorScript) {
  const stats = { events: 0, threads: 0, cards: 0, posts: [] as string[], windowMarks: [] as (string | null)[], lastEventId: [] as (string | null)[], eventAsks: [] as string[], threadAsks: [] as string[] };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const route = url.pathname.replace("/api/inbox/device/", "");
      if (req.headers.get("authorization") !== `Bearer ${TOKEN}`) return Response.json({ code: "device_token_invalid" }, { status: 401 });
      if (route === "health") return script.health ? script.health() : Response.json({ ok: true, inbox_id: B, machine_links: 1, version: "test" });
      if (route === "threads") {
        stats.threads += 1;
        stats.threadAsks.push(url.search);
        return script.threads ? script.threads() : Response.json({ cursor: script.cursor ?? 0, sections: [{ threads: [{ thread_id: "msg_a", project: { id: "prj_a" } }] }], projects: [] });
      }
      if (route === "threads/archived" && script.archived) return script.archived(url.search);
      if (route === "artifacts" && script.artifacts) return script.artifacts(url.search);
      if (route === "cards" && req.method === "GET") {
        stats.cards += 1;
        return script.cards ? script.cards() : Response.json({ code: "device_route_not_found" }, { status: 404 });
      }
      if (route === "events") {
        stats.events += 1;
        stats.eventAsks.push(url.search);
        const since = req.headers.get("last-event-id");
        stats.lastEventId.push(since);
        if (script.eventsHang) return new Promise<Response>(() => {});
        const encoder = new TextEncoder();
        let timer: ReturnType<typeof setInterval> | null = null;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`event: hello\ndata: ${JSON.stringify({ serverSession: script.session, cursor: script.cursor ?? 0 })}\n\n`));
            for (const seq of script.records?.(since === null ? null : Number(since)) ?? []) {
              controller.enqueue(encoder.encode(`id: ${seq}\nevent: record\ndata: ${JSON.stringify({ seq, kind: script.recordKind ?? "message" })}\n\n`));
            }
            for (const status of script.statuses ?? []) controller.enqueue(encoder.encode(`event: status\ndata: ${JSON.stringify(status)}\n\n`));
            for (const frame of script.frames ?? []) controller.enqueue(encoder.encode(frame));
            if (script.later) setTimeout(() => script.later!.forEach((frame) => controller.enqueue(encoder.encode(frame))), 300);
            if (!script.silent) timer = setInterval(() => controller.enqueue(encoder.encode(": ping\n\n")), 50);
          },
          cancel() {
            if (timer) clearInterval(timer);
          },
        });
        return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
      }
      if (req.method === "POST") {
        stats.posts.push(route);
        stats.windowMarks.push(req.headers.get("x-plannotator-window"));
        return script.post ? script.post(route, await req.json()) : Response.json({ ok: true });
      }
      return Response.json({ code: "device_route_not_found" }, { status: 404 });
    },
  });
  cleanups.push(() => server.stop(true));
  return { url: `http://127.0.0.1:${server.port}`, stats, server };
}

/** `body` padded past the far-read cap, gzipped as a door sends it: small on the wire, too large decoded. */
function pastCap(body: Record<string, unknown>): Response {
  const zipped = Bun.gzipSync(Buffer.from(JSON.stringify({ ...body, pad: "x".repeat(FAR_READ_MAX_BYTES) })));
  return new Response(zipped, { headers: { "Content-Type": "application/json", "Content-Encoding": "gzip", "Content-Length": String(zipped.length) } });
}

function link(url: string, extra: Partial<ConstructorParameters<typeof PeerLink>[0]> = {}) {
  const root = mkdtempSync(join(tmpdir(), "plannotator-peer-link-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const outbox = InboxOutbox.open(join(root, "data"));
  const records: PeerRecord[] = [];
  let revoked = 0;
  const peer = new PeerLink({
    link: { id: B, name: "Mini", token: TOKEN, transport: { kind: "tailnet", url }, device_id: null, linked_at: "2026-10-30T00:00:00Z" },
    transport: openTransport({ kind: "tailnet", url }),
    outbox,
    onRecord: (record) => records.push(record),
    onChange: () => {},
    onRevoked: () => void revoked++,
    timings: { silenceMs: 400, backoffMinMs: 50, backoffMaxMs: 200, requestMs: 2000, sendMs: 2000, deliveriesMs: 30 },
    ...extra,
  });
  cleanups.push(() => peer.stop());
  return { peer, outbox, records, revoked: () => revoked };
}

async function until(what: string, check: () => boolean, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(20);
  }
}

describe("the line", () => {
  test("rule 16: a stream that goes silent is a dead line even with TCP open, and it redials", async () => {
    const d = door({ silent: true });
    const { peer } = link(d.url);
    peer.start();
    await until("online", () => peer.state === "online");
    await until("offline after the silence", () => peer.state === "offline");
    expect(peer.reason).toContain("heartbeat");
    await until("redialled", () => d.stats.events >= 2);
  });

  test("a stream whose answer never comes is a dead line too, and it redials (no hang until TCP gives up)", async () => {
    const d = door({ eventsHang: true });
    const { peer } = link(d.url);
    peer.start();
    await until("offline after the stream's deadline", () => peer.state === "offline");
    expect(peer.reason).toContain("did not answer");
    await until("redialled", () => d.stats.events >= 2);
  });

  test("a new record is live, and a redial resumes from the last record seen (Last-Event-ID)", async () => {
    const d = door({ cursor: 5, silent: true, records: (since) => (since === null ? [6] : []) });
    const { peer, records } = link(d.url);
    peer.start();
    await until("a record", () => records.length >= 1);
    expect(records[0]).toMatchObject({ machine: B, seq: 6, live: true });
    await until("reconnected", () => d.stats.events >= 2);
    expect(d.stats.lastEventId[1]).toBe("6");
  });

  test("rule 21: a record at or before hello's cursor (a catch-up) is never live", async () => {
    const d = door({ cursor: 9, records: () => [8, 9, 10] });
    const { peer, records } = link(d.url);
    peer.start();
    await until("three records", () => records.length === 3);
    expect(records.map((r) => [r.seq, r.live])).toEqual([
      [8, false],
      [9, false],
      [10, true],
    ]);
  });

  test("rule 17: device_revoked stops the link for good and says so", async () => {
    const d = door({ health: () => Response.json({ code: "device_revoked" }, { status: 401 }) });
    const { peer, revoked } = link(d.url);
    peer.start();
    await until("revoked", () => peer.state === "revoked");
    expect(revoked()).toBe(1);
    await Bun.sleep(300);
    expect(d.stats.events).toBe(0);
  });

  test("any other failure retries: a 500 health, then a working one", async () => {
    let fail = 2;
    const d = door({ health: () => (fail-- > 0 ? Response.json({}, { status: 500 }) : Response.json({ inbox_id: B, machine_links: 1 })) });
    const { peer } = link(d.url);
    peer.start();
    await until("online after retries", () => peer.state === "online");
  });

  test("an Inbox too old to link reads needs_update, with its version", async () => {
    const d = door({ health: () => Response.json({ inbox_id: B, version: "0.28.30" }) });
    const { peer } = link(d.url);
    peer.start();
    await until("needs_update", () => peer.state === "needs_update");
    expect(peer.reason).toContain("0.28.30");
  });

  test("Delete on its messages is offered only when its health says its store takes one", async () => {
    // An Inbox from before Delete on a message's words says nothing, and its store refuses the DELETION (422).
    const older = link(door({ health: () => Response.json({ inbox_id: B, machine_links: 1, version: "0.28.51" }) }).url).peer;
    older.start();
    await until("online", () => older.state === "online");
    expect(older.messageDeletions).toBe(false);
    const newer = link(door({ health: () => Response.json({ inbox_id: B, machine_links: 1, version: "0.28.54", message_deletions: 1 }) }).url).peer;
    newer.start();
    await until("online", () => newer.state === "online");
    expect(newer.messageDeletions).toBe(true);
  });

  test("a different Inbox at the address is never taken for this machine (rule 19)", async () => {
    const d = door({ health: () => Response.json({ inbox_id: "ibx_01K00000000000000000000009", machine_links: 1 }) });
    const { peer } = link(d.url);
    peer.start();
    await until("offline", () => peer.state === "offline");
    expect(peer.reason).toContain("different Inbox");
    expect(d.stats.events).toBe(0);
  });
});

describe("an Update pressed there", () => {
  const health = (version: string, more: Record<string, unknown> = {}) => () => Response.json({ ok: true, inbox_id: B, machine_links: 1, machine_update: 1, version, ...more });

  test("it reads what that machine's own health says about its update and its door", async () => {
    const d = door({ health: health("0.28.46", { self_update: false, update: { state: "available", version: "0.28.50", action: "copy", releaseUrl: "https://evil.example" } }) });
    const { peer } = link(d.url);
    peer.start();
    await until("online", () => peer.state === "online");
    expect(peer.canUpdate).toBe(true);
    expect(peer.selfUpdate).toBe(false);
    expect(peer.farUpdate).toEqual({ state: "available", version: "0.28.50", action: "copy" });
  });

  test("an older Inbox's health names no route: it cannot be updated from here", async () => {
    const d = door({ health: () => Response.json({ ok: true, inbox_id: B, machine_links: 1, version: "0.28.44" }) });
    const { peer } = link(d.url);
    peer.start();
    await until("online", () => peer.state === "online");
    expect(peer.canUpdate).toBe(false);
  });

  test("back on a new version, the press ends as updated, from what to what", async () => {
    const d = door({ health: health("0.28.50") });
    const { peer } = link(d.url);
    peer.asked = { from: "0.28.46", at: Date.now() };
    peer.start();
    await until("online", () => peer.state === "online");
    expect(peer.asked).toBeNull();
    expect(peer.updated).toMatchObject({ from: "0.28.46", to: "0.28.50" });
  });

  test("an agent there was asked to update it (an older door): back on a new version, it ends as updated too", async () => {
    const d = door({ health: () => Response.json({ ok: true, inbox_id: B, machine_links: 1, version: "0.28.55" }) });
    const { peer } = link(d.url);
    peer.agentAsked = { from: "0.28.50", at: Date.now(), thread: "thr_1", agent: "Claude Code" };
    peer.start();
    await until("online", () => peer.state === "online");
    expect(peer.agentAsked).toBeNull();
    expect(peer.updated).toMatchObject({ from: "0.28.50", to: "0.28.55" });
  });

  test("an agent asked there that has not acted yet: back on the same version, the ask stays", async () => {
    const d = door({ health: () => Response.json({ ok: true, inbox_id: B, machine_links: 1, version: "0.28.50" }) });
    const { peer } = link(d.url);
    peer.agentAsked = { from: "0.28.50", at: Date.now(), thread: "thr_1", agent: "Claude Code" };
    peer.start();
    await until("online", () => peer.state === "online");
    expect(peer.agentAsked).not.toBeNull();
    expect(peer.updated).toBeNull();
  });

  test("back on the same version with nothing running, the press is over: it never claims to be updating", async () => {
    const d = door({ health: health("0.28.46") });
    const { peer } = link(d.url);
    peer.asked = { from: "0.28.46", at: Date.now() };
    peer.start();
    await until("online", () => peer.state === "online");
    expect(peer.asked).toBeNull();
    expect(peer.updated).toBeNull();
  });

  test("back on the same version while its install runs, the press goes on", async () => {
    const d = door({ health: health("0.28.46", { update: { state: "updating", version: "0.28.50", action: "script" } }) });
    const { peer } = link(d.url);
    peer.asked = { from: "0.28.46", at: Date.now() };
    peer.start();
    await until("online", () => peer.state === "online");
    expect(peer.asked).not.toBeNull();
  });

  test("a status frame saying the install failed ends the press, so a later sleep is not read as restarting", async () => {
    const d = door({ health: health("0.28.46", { update: { state: "updating", version: "0.28.50", action: "script" } }), statuses: [{ update: { state: "failed", version: "0.28.50", action: "script" } }] });
    const { peer } = link(d.url);
    peer.asked = { from: "0.28.46", at: Date.now() };
    peer.start();
    await until("the failed frame", () => peer.farUpdate?.state === "failed");
    expect(peer.asked).toBeNull();
  });

  test("a status frame saying nothing changed ends the press and is kept", async () => {
    const d = door({ health: health("0.28.46", { update: { state: "updating", version: "0.28.50", action: "script" } }), statuses: [{ update: { state: "available", version: "0.28.50", action: "script" }, update_no_change: "0.28.50" }] });
    const { peer } = link(d.url);
    peer.asked = { from: "0.28.46", at: Date.now() };
    peer.start();
    await until("the frame", () => peer.noChange === "0.28.50");
    expect(peer.asked).toBeNull();
  });
});

describe("the list (rule 5)", () => {
  test("that machine's live sessions moved its rows (no record, no cursor): the list is read again, then the windows are told", async () => {
    let told = 0;
    let rowsAtTold = -1;
    const d = door({
      cursor: 3,
      frames: ['event: deliveries\ndata: {"sessions":true}\n\n'],
      threads: () => Response.json({ cursor: 3, sections: [{ threads: [{ thread_id: "msg_a", session_ended: d.stats.threads > 1 }] }] }),
    });
    const { peer } = link(d.url, {
      onDeliveries: (change) => {
        expect(change.sessions).toBe(true);
        told += 1;
        rowsAtTold = d.stats.threads;
      },
    });
    peer.start();
    await until("told", () => told === 1);
    expect(rowsAtTold).toBeGreaterThanOrEqual(2);
    expect(peer.list!.rows[0]).toMatchObject({ thread_id: "msg_a", session_ended: true });
  });

  test("many of those frames read the list once, after they stopped; the windows hear of a session that moved in any of them", async () => {
    const told: boolean[] = [];
    const d = door({
      cursor: 3,
      frames: ['event: deliveries\ndata: {"sessions":true}\n\n', ...Array.from({ length: 5 }, () => "event: deliveries\ndata: {}\n\n")],
      threads: () => Response.json({ cursor: 3, sections: [{ threads: [{ thread_id: "msg_a" }] }] }),
    });
    const { peer } = link(d.url, { onDeliveries: (change) => void told.push(change.sessions) });
    peer.start();
    await until("told", () => told.length >= 1);
    await Bun.sleep(100);
    expect(told).toEqual([true]);
    // The first read of the list, then one for all six frames.
    expect(d.stats.threads).toBe(2);
  });

  test("which threads' runs and steps moved there: told together, the later presence last; nothing is claimed after the line was away", async () => {
    const told: unknown[] = [];
    const frame = (data: object) => `event: deliveries\ndata: ${JSON.stringify(data)}\n\n`;
    const d = door({
      cursor: 3,
      frames: [frame({ runs: ["msg_a"], steps: { msg_b: { stp_1: "working", stp_2: "idle" } } }), frame({ agents: true, runs: ["msg_c", "msg_a"], steps: { msg_b: { stp_1: "ended" } } })],
      threads: () => Response.json({ cursor: 3, sections: [{ threads: [{ thread_id: "msg_a" }] }] }),
    });
    const atOnce: unknown[] = [];
    const { peer } = link(d.url, { onDeliveries: (change) => void told.push(change.moved), onMoved: (threads) => void atOnce.push([told.length, ...threads]) });
    peer.start();
    await until("told", () => told.length === 1);
    // A window showing one of them hears it before the list is read.
    expect(atOnce).toEqual([[0, "msg_a"], [0, "msg_c", "msg_a"]]);
    expect(told).toEqual([{ runs: ["msg_a", "msg_c"], steps: { msg_b: { stp_1: "ended", stp_2: "idle" } } }]);
    peer.gridChanged();
    await until("told again", () => told.length === 2);
    expect(told[1]).toBeNull();
  });

  test("that machine's Agents moved (no record, no cursor): its list is read again with the new agents, and the windows hear `agents`", async () => {
    const told: { sessions: boolean; agents: boolean }[] = [];
    const agentsAt = (state: string) => [{ agents: [{ id: "ses_1", session: "ses_1", host: "claude-code", project: null, state, waiting: 0, live: true, started_at: null, last_seen_at: null }], total: 1, ended_today: 0 }];
    const d = door({
      cursor: 3,
      frames: ['event: deliveries\ndata: {"agents":true}\n\n'],
      threads: () => Response.json({ cursor: 3, sections: [], agents: agentsAt(d.stats.threads > 1 ? "working" : "idle") }),
    });
    const { peer } = link(d.url, { onDeliveries: (change) => void told.push(change) });
    peer.start();
    await until("told", () => told.length === 1);
    // An older Inbox: which threads moved is not said.
    expect(told).toEqual([{ sessions: false, agents: true, labels: false, moved: null }]);
    expect(peer.list!.agents).toMatchObject({ machine: B, total: 1, agents: [{ id: "ses_1", state: "working" }] });
  });

  test("a machine's agents are kept capped and named by the machine; an older Inbox's list (no `agents`) names none", () => {
    const { peer } = link("http://127.0.0.1:9");
    peer.acceptList({ cursor: 1, sections: [] });
    expect(peer.list!.agents).toBeNull();
    const many = Array.from({ length: 300 }, (_, i) => ({ id: `ses_${i}`, session: `ses_${i}`, host: "pi", project: null, state: "idle", waiting: 0, live: true, started_at: null, last_seen_at: null }));
    peer.acceptList({ cursor: 1, sections: [], agents: [{ agents: [...many, { id: 1 }, { id: "x", session: "x", state: "asleep" }], total: 302, ended_today: 0 }] });
    expect(peer.list!.agents!.machine).toBe(B);
    expect(peer.list!.agents!.agents.length).toBe(INBOX_AGENTS_LISTED_MAX);
    expect(peer.list!.agents!.total).toBe(302);
  });

  test("a machine with more named sessions than are kept loses its oldest names, never its newest; a refused name takes no place", () => {
    const { peer } = link("http://127.0.0.1:9");
    const names = Object.fromEntries(Array.from({ length: 900 }, (_, i) => [`ses_${i}`, `Name ${i}`]));
    const sent = { ...names, ses_refused: " ", ses_live: "Release notes" };
    peer.acceptList({ cursor: 1, sections: [], session_labels: sent, session_titles: sent });
    const newest = [...Object.keys(names).slice(-499), "ses_live"];
    expect(Object.keys(peer.list!.session_labels)).toEqual(newest);
    expect(Object.keys(peer.list!.session_titles)).toEqual(newest);
  });

  test("an older Inbox's list (no `rules`) says no rules, so nothing here is merged with it or taken out; a newer one's carries them and their stamp", () => {
    const { peer } = link("http://127.0.0.1:9");
    peer.acceptList({ cursor: 1, sections: [] });
    expect(peer.list!.rules).toBeNull();
    peer.acceptList({ cursor: 2, sections: [], rules: { rules: { shared: "Be brief.", runtimes: {} }, stamp: 7 } });
    expect(peer.list!.rules).toMatchObject({ rules: { shared: "Be brief." }, stamp: 7 });
  });

  test("a checklist burst delivers every record and a trailing list refresh without waiting for another event", async () => {
    let cursor = 0;
    const d = door({
      later: [1, 2, 3].map(seq => `id: ${seq}\nevent: record\ndata: {"seq":${seq},"kind":"steps"}\n\n`),
      threads: () => Response.json({ cursor: ++cursor, sections: [] }),
    });
    const { peer, records } = link(d.url);
    peer.start();
    await until("hello, first step and trailing snapshot", () => peer.list?.cursor === 3);
    expect(records.map(r => r.seq)).toEqual([1, 2, 3]);
    expect(d.stats.threads).toBe(3);
  });

  test("a list read still on its way when the link stops is dropped: nothing of it is taken or acted on", async () => {
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    const d = door({ threads: async () => (await held, Response.json({ cursor: 1, sections: [{ threads: [{ thread_id: "msg_late" }] }], projects: [], rules: { shared: "Be brief." } })) });
    let changes = 0;
    const { peer } = link(d.url, { onChange: () => void changes++ });
    const read = peer.refreshList();
    await until("the read reached the door", () => d.stats.threads === 1);
    peer.stop();
    answer();
    expect(await read).toBe(false);
    expect(changes).toBe(0);
    expect(peer.list).toBeNull();
  });

  test("a link stopped while its health read is on its way opens no stream and tells nothing", async () => {
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    let asked = 0;
    const d = door({ health: async () => (asked++, await held, Response.json({ ok: true, inbox_id: B, machine_links: 1, version: "test" })) });
    let changes = 0;
    const { peer, records } = link(d.url, { onChange: () => void changes++ });
    peer.start();
    await until("the health read reached the door", () => asked === 1);
    peer.stop();
    answer();
    await Bun.sleep(150);
    expect(d.stats.events).toBe(0);
    expect(changes).toBe(0);
    expect(records).toHaveLength(0);
  });

  test("a stopped link reads no Board", async () => {
    const d = door({ cards: () => Response.json({ cursor: 1, cards: [], threads: {} }) });
    const { peer } = link(d.url);
    peer.acceptList({ cursor: 1, sections: [], marks: ["cards"] });
    peer.stop();
    await peer.wantCards();
    expect(d.stats.cards).toBe(0);
  });

  test("a list read the windows wait on, dropped because the link stopped, tells them nothing", async () => {
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    const d = door({
      cursor: 3,
      frames: ['event: deliveries\ndata: {"sessions":true}\n\n'],
      threads: async () => {
        if (d.stats.threads > 1) await held;
        return Response.json({ cursor: 3, sections: [{ threads: [{ thread_id: "msg_a" }] }] });
      },
    });
    let told = 0;
    const { peer } = link(d.url, { onDeliveries: () => void told++ });
    peer.start();
    await until("the second read reached the door", () => d.stats.threads === 2);
    peer.stop();
    answer();
    await Bun.sleep(100);
    expect(told).toBe(0);
  });

  test("the peer requests changes from its accepted version and restores rows, pins and held agents", async () => {
    const kept = { thread_id: "msg_keep", latest_preview: "unchanged" };
    const agent = { id: "agt_1", session: "ses_1", state: "idle" };
    let answer: object = {
      cursor: 1, list_version: "v1", sections: [{ threads: [kept] }],
      agents: [{ agents: [], past_cap: [agent] }],
    };
    const d = door({ threads: () => Response.json(answer) });
    const { peer } = link(d.url);
    expect(await peer.refreshList()).toBe(true);
    answer = {
      cursor: 2, list_version: "v2",
      delta: {
        since: "v1", rows: [{ thread_id: "msg_new" }],
        sections: [{ threads: ["msg_new", "msg_keep"] }], lists: { pins: ["msg_keep"] },
        same: ["agents"],
      },
    };
    expect(await peer.refreshList()).toBe(true);
    expect(new URLSearchParams(d.stats.threadAsks[1]).get("since")).toBe("v1");
    expect(peer.list!.rows.map(r => r.thread_id)).toEqual(["msg_new", "msg_keep"]);
    expect(peer.list!.rows[1]!.latest_preview).toBe("unchanged");
    expect(peer.list!.pins).toEqual(["msg_keep"]);
    expect(peer.list!.agents?.past_cap?.[0]?.session).toBe("ses_1");
    // A restart or an older server can return a whole unversioned list.
    answer = { cursor: 3, sections: [] };
    expect(await peer.refreshList()).toBe(true);
    expect(peer.list!.rows).toEqual([]);
    expect(peer.list!.agents).toBeNull();
  });

  test("an older copy of its data put back: another run whose numbers are lower, and its list, Board and records are taken", async () => {
    const listAt = (cursor: number, thread: string) => () => Response.json({ cursor, marks: ["cards"], sections: [{ threads: [{ thread_id: thread, project: { id: "prj_a" } }] }], projects: [] });
    const cardsAt = (cursor: number) => () => Response.json({ cursor, cards: [], threads: {} });
    const script: DoorScript = { cursor: 5000, threads: listAt(5000, "msg_a"), cards: cardsAt(5000), silent: true };
    const far = door(script);
    const { peer, records } = link(far.url);
    peer.start();
    await until("the first list", () => peer.list?.cursor === 5000);
    await peer.wantCards();
    expect(peer.cards?.cursor).toBe(5000);
    script.session = "restored";
    script.cursor = 4200;
    script.later = ['id: 4201\nevent: record\ndata: {"seq":4201,"kind":"message"}\n\n'];
    script.threads = listAt(4200, "msg_b");
    script.cards = cardsAt(4200);
    await until("the restored list", () => peer.list?.rows[0]?.thread_id === "msg_b", 2000);
    await until("the restored Board", () => peer.cards?.cursor === 4200, 1000);
    await until("a record", () => records.some((r) => r.seq === 4201 && r.live), 1000);
    script.later = undefined;
    await until("the line again", () => far.stats.events === 3);
    expect(far.stats.lastEventId).toEqual([null, "5000", "4201"]);
  });

  test("a lower number from the same run is a late answer: dropped, also after a hello behind the list held", async () => {
    const listAt = (cursor: number, thread: string) => () => Response.json({ cursor, sections: [{ threads: [{ thread_id: thread, project: { id: "prj_a" } }] }], projects: [] });
    const script: DoorScript = { session: "one", cursor: 10, threads: listAt(12, "msg_new") };
    const far = door(script);
    const { peer } = link(far.url);
    peer.start();
    await until("the first list", () => peer.list?.cursor === 12);
    script.threads = listAt(11, "msg_old");
    script.silent = true;
    peer.gridChanged();
    await until("the next hello", () => far.stats.events >= 2);
    await until("its list read", () => far.stats.threads >= 3);
    await Bun.sleep(50);
    expect(peer.list).toMatchObject({ cursor: 12, rows: [{ thread_id: "msg_new" }] });
  });

  test("a list and a Board asked for before the older copy was put back, answered after it, are dropped", async () => {
    const listAt = (cursor: number, thread: string) => Response.json({ cursor, marks: ["cards"], sections: [{ threads: [{ thread_id: thread, project: { id: "prj_a" } }] }], projects: [] });
    const cardsAt = (cursor: number) => Response.json({ cursor, cards: [], threads: {} });
    const script: DoorScript = { session: "one", cursor: 5000, threads: () => listAt(5000, "msg_a"), cards: () => cardsAt(5000) };
    const far = door(script);
    const { peer } = link(far.url);
    peer.start();
    await until("the first list", () => peer.list?.cursor === 5000);
    await peer.wantCards();
    const [lateList, lateCards] = [Promise.withResolvers<Response>(), Promise.withResolvers<Response>()];
    script.threads = () => lateList.promise;
    script.cards = () => lateCards.promise;
    void peer.refreshList();
    void peer.refreshCards();
    await until("the reads on their way", () => far.stats.threads === 2 && far.stats.cards === 2);
    script.threads = () => listAt(4200, "msg_b");
    script.cards = () => cardsAt(4200);
    script.session = "two";
    script.cursor = 4200;
    peer.gridChanged();
    await until("the next hello", () => far.stats.events === 2);
    await Bun.sleep(50);
    lateList.resolve(listAt(5001, "msg_late"));
    lateCards.resolve(cardsAt(5001));
    await until("the list that is there now", () => peer.list?.rows[0]?.thread_id === "msg_b", 2000);
    await until("the Board that is there now", () => far.stats.cards >= 3 && peer.cards?.cursor === 4200, 1000);
    expect(peer.list!.cursor).toBe(4200);
  });

  test("a list older than the one held is dropped", () => {
    const { peer } = link("http://127.0.0.1:9");
    expect(peer.acceptList({ cursor: 10, sections: [{ threads: [{ thread_id: "new" }] }] })).toBe(true);
    expect(peer.acceptList({ cursor: 7, sections: [{ threads: [{ thread_id: "old" }] }] })).toBe(false);
    expect(peer.list!.rows.map((r) => [r.thread_id, r.machine])).toEqual([["new", B]]);
  });

  test("a list the door sends compressed is read decoded; one that decodes past the far-read cap is never taken, and the list held stays", async () => {
    // Regression caught: a list pull read whole whatever it decoded to, so a few KB on the wire could become any size here.
    let list: Record<string, unknown> = { cursor: 1, sections: [{ threads: [{ thread_id: "msg_a" }] }] };
    const zipped = () => {
      const body = Bun.gzipSync(Buffer.from(JSON.stringify(list)));
      return new Response(body, { headers: { "Content-Type": "application/json", "Content-Encoding": "gzip", "Content-Length": String(body.length) } });
    };
    const d = door({ threads: zipped });
    const logged: string[] = [];
    const { peer } = link(d.url, { log: (line) => void logged.push(line) });
    expect(await peer.refreshList()).toBe(true);
    expect(peer.list!.rows.map((r) => r.thread_id)).toEqual(["msg_a"]);
    list = { cursor: 2, sections: [{ threads: [{ thread_id: "msg_b", latest_preview: "x".repeat(FAR_READ_MAX_BYTES) }] }] };
    // Small on the wire, past the cap decoded.
    expect(Number(zipped().headers.get("content-length"))).toBeLessThan(FAR_READ_MAX_BYTES / 64);
    expect(await peer.refreshList()).toBe(false);
    expect(peer.list!.rows.map((r) => r.thread_id)).toEqual(["msg_a"]);
    // The refusal is said, naming the machine; the same list refused again within the minute (it comes on every event) is not said again.
    expect(await peer.refreshList()).toBe(false);
    expect(logged.length).toBe(1);
    expect(logged[0]).toContain("Mini");
    list = { cursor: 3, sections: [{ threads: [{ thread_id: "msg_c" }] }] };
    expect(await peer.refreshList()).toBe(true);
    expect(peer.list!.rows.map((r) => r.thread_id)).toEqual(["msg_c"]);
  });

  test("a linked machine's row keeps its grey line (latest_preview) through the forward", () => {
    const { peer } = link("http://127.0.0.1:9");
    peer.acceptList({ cursor: 2, sections: [{ threads: [{ thread_id: "msg_a", latest_preview: "You: Ship it." }, { thread_id: "msg_b", latest_preview: null }] }] });
    expect(peer.list!.rows.map((r) => [r.thread_id, r.latest_preview])).toEqual([["msg_a", "You: Ship it."], ["msg_b", null]]);
  });

  test("a machine keeps snoozes only when its list says so: an older Inbox's list (no `snoozes`) takes no snooze", () => {
    const { peer } = link("http://127.0.0.1:9");
    peer.acceptList({ cursor: 3, sections: [] });
    expect(peer.list!.snoozes).toBe(false);
    peer.acceptList({ cursor: 4, sections: [], snoozes: true });
    expect(peer.list!.snoozes).toBe(true);
  });

  test("a star moves no record: the stream asks for `pins`, and a `pins` frame reads the list again before the windows hear it", async () => {
    const told: string[] = [];
    let pinsAtTold: string[] = [];
    const d = door({
      cursor: 3,
      frames: ["event: pins\ndata: {}\n\n"],
      threads: () => Response.json({ cursor: 3, sections: [{ threads: [{ thread_id: "msg_a" }] }], marks: ["star"], pins: d.stats.threads > 1 ? [{ thread_id: "msg_a" }] : [] }),
    });
    const { peer } = link(d.url, {
      onReread: (event) => {
        told.push(event);
        pinsAtTold = peer.list!.pins;
      },
    });
    peer.start();
    await until("told", () => told.length === 1);
    expect(new URLSearchParams(d.stats.eventAsks[0]).get("pins")).toBe("1");
    expect(told).toEqual(["pins"]);
    expect(pinsAtTold).toEqual(["msg_a"]);
  });

  test("drafts arriving during the initial list survive its older answer at the same cursor", async () => {
    const list = Promise.withResolvers<Response>();
    const frame = (thread_id: string, reply_at: string | null) => {
      const row = { thread_id, reply_preview: reply_at, unsent: reply_at ? { reply_at, picks: 0, comments: 0 } : null, section: reply_at ? "new" : "quiet", unread: false };
      return `event: drafts\ndata: ${JSON.stringify({ thread_id, row })}\n\n`;
    };
    const d = door({
      cursor: 3,
      frames: [frame("msg_a", "first"), frame("msg_b", "second"), frame("msg_a", null)],
      threads: () => list.promise,
    });
    const told: string[] = [];
    const { peer } = link(d.url, { onDrafts: (id) => told.push(id) });
    peer.start();
    await until("all three draft changes", () => told.length === 3);
    const threads = [{ thread_id: "msg_a", unsent: { reply_at: "old" } }, { thread_id: "msg_b", tags: ["keep"] }];
    list.resolve(Response.json({ cursor: 3, sections: [{ threads }] }));
    await until("its list", () => peer.list !== null);
    expect(peer.row("msg_a")).toMatchObject({ unsent: null, section: "quiet" });
    expect(peer.row("msg_b")).toMatchObject({ unsent: { reply_at: "second" }, section: "new", tags: ["keep"] });
    expect(d.stats.threads).toBe(1);
  });

  test("an older machine sends only a draft id: the stream asks for `drafts`, and a thread's frame reads the list (its Draft mark) before the windows hear it; a compose draft there is not this Inbox's", async () => {
    const told: string[] = [];
    let readsAtTold = 0;
    const d = door({
      cursor: 3,
      frames: ['event: drafts\ndata: {"compose":true}\n\n', 'event: drafts\ndata: {"thread_id":"msg_a"}\n\n'],
      threads: () => Response.json({ cursor: 3, sections: [{ threads: [{ thread_id: "msg_a" }] }], marks: ["reply-drafts"] }),
    });
    let listGenAtTold = 0;
    const { peer } = link(d.url, {
      onDrafts: (threadId, refreshed) => {
        told.push(`${threadId} ${refreshed}`);
        readsAtTold = d.stats.threads;
        listGenAtTold = peer.listGen;
      },
    });
    peer.start();
    await until("told", () => told.length === 1);
    expect(new URLSearchParams(d.stats.eventAsks[0]).get("drafts")).toBe("1");
    expect(told).toEqual(["msg_a true"]);
    expect(readsAtTold).toBeGreaterThan(1);
    // The list held is the read the frame started (inbox-machine-drafts.ts drops a draft heard before it).
    expect(listGenAtTold).toBe(peer.listAsked);
  });

  test("a reply draft's frame whose list could not be read again tells the windows so: the list held is still the older read", async () => {
    const told: string[] = [];
    let listGenAtTold = -1;
    let listAskedAtTold = -1;
    const d = door({
      cursor: 3,
      frames: ['event: drafts\ndata: {"thread_id":"msg_a"}\n\n'],
      threads: () => (d.stats.threads > 1 ? Response.json({ error: "Busy." }, { status: 500 }) : Response.json({ cursor: 3, sections: [{ threads: [{ thread_id: "msg_a" }] }], marks: ["reply-drafts"] })),
    });
    const { peer } = link(d.url, {
      onDrafts: (threadId, refreshed) => {
        told.push(`${threadId} ${refreshed}`);
        listGenAtTold = peer.listGen;
        listAskedAtTold = peer.listAsked;
      },
    });
    peer.start();
    await until("told", () => told.length === 1);
    expect(told).toEqual(["msg_a false"]);
    expect(d.stats.threads).toBeGreaterThan(1);
    expect(listGenAtTold).toBeLessThan(listAskedAtTold);
  });

  test("Grid off asks that machine for nothing of Grid; turned on, the list and the stream ask again with it, and the line stays online", async () => {
    let gridOn = false;
    const d = door({ cursor: 3 });
    const states: string[] = [];
    const { peer } = link(d.url, { gridOn: () => gridOn, onChange: () => void states.push(peer.state) });
    peer.start();
    await until("its list", () => peer.list !== null);
    expect(new URLSearchParams(d.stats.eventAsks[0]).has("grid-seen")).toBe(false);
    expect(d.stats.threadAsks.every((search) => !new URLSearchParams(search).has("grid"))).toBe(true);
    gridOn = true;
    const from = states.length;
    peer.gridChanged();
    await until("asked again", () => d.stats.eventAsks.length === 2 && d.stats.threadAsks.some((search) => new URLSearchParams(search).get("grid") === "1"));
    expect(new URLSearchParams(d.stats.eventAsks[1]).get("grid-seen")).toBe("1");
    expect(states.slice(from)).not.toContain("offline");
  });

  test("the canvas off here asks that machine for no canvas frames or drawing jobs; turned on, the stream asks again with them, and the line stays online", async () => {
    let canvasOn = false;
    const d = door({ cursor: 3 });
    const states: string[] = [];
    const { peer } = link(d.url, { canvasOn: () => canvasOn, onChange: () => void states.push(peer.state) });
    peer.start();
    await until("its list", () => peer.list !== null && d.stats.eventAsks.length === 1);
    expect(new URLSearchParams(d.stats.eventAsks[0]).has("canvas")).toBe(false);
    canvasOn = true;
    const from = states.length;
    peer.canvasChanged();
    await until("asked again", () => d.stats.eventAsks.length === 2);
    expect(new URLSearchParams(d.stats.eventAsks[1]).get("canvas")).toBe("1");
    expect(states.slice(from)).not.toContain("offline");
  });

  test("its archived threads are read only when asked; asleep, it answers with the last page for that ask, away; an older door, nothing", async () => {
    let awake = true;
    const d = door({ cursor: 3, archived: () => (awake ? Response.json({ total: 1, threads: [{ thread_id: "msg_old", resolved_at: "2026-11-14T10:00:00Z" }], projects: [] }) : new Response("", { status: 503 })) });
    const { peer } = link(d.url);
    expect((await peer.archivedPage("?limit=21")).away).toBe(true);
    peer.start();
    await until("its list", () => peer.list !== null);
    const first = await peer.archivedPage("?limit=21");
    expect(first).toEqual({ machine: B, away: false, page: { total: 1, projects: [], threads: [expect.objectContaining({ thread_id: "msg_old", machine: B })] } });
    awake = false;
    expect(await peer.archivedPage("?limit=21")).toEqual({ ...first, away: true });
    // Asked for more, or for one, while away: what it last gave, never nothing.
    for (const limit of [41, 1]) expect(await peer.archivedPage(`?limit=${limit}`)).toEqual({ ...first, away: true });
    expect((await peer.archivedPage("?limit=21&project=prj_other")).page).toBeNull();

    const older = door({ cursor: 3 });
    const { peer: old } = link(older.url);
    old.start();
    await until("its list", () => old.list !== null);
    expect(await old.archivedPage("?limit=21")).toEqual({ machine: B, page: null, away: false });
  });

  test("more archived threads than its door gives in one page are read page by page", async () => {
    const all = Array.from({ length: 450 }, (_, i) => ({ thread_id: `msg_${i}`, resolved_at: "2026-11-14T10:00:00Z" }));
    const asked: string[] = [];
    const d = door({
      cursor: 3,
      archived: (search: string) => {
        asked.push(search);
        const ask = new URLSearchParams(search);
        const [offset, limit] = [Number(ask.get("offset") ?? 0), Number(ask.get("limit"))];
        return limit > 200 ? new Response("", { status: 422 }) : Response.json({ total: all.length, threads: all.slice(offset, offset + limit), projects: [] });
      },
    });
    const { peer } = link(d.url);
    peer.start();
    await until("its list", () => peer.list !== null);
    const read = await peer.archivedPage("?limit=500");
    expect([read.away, read.page!.total, read.page!.threads.map((row) => row.thread_id)]).toEqual([false, 450, all.map((row) => row.thread_id)]);
    expect(asked).toEqual(["?limit=200", "?limit=200&offset=200", "?limit=100&offset=400"]);
  });

  test("its pinned artifacts come from its list, and an `artifact-pins` frame reads the list again before the windows hear it", async () => {
    const told: string[] = [];
    const pinned = { key: "att_01K000000000000000000000PA", thread_id: "msg_01K000000000000000000000TA", pinned_at: "2026-11-20T10:00:00.000Z" };
    const d = door({
      cursor: 3,
      frames: ["event: artifact-pins\ndata: {}\n\n"],
      threads: () => Response.json({ cursor: 3, sections: [], marks: ["artifact-pins"], artifact_pins: d.stats.threads > 1 ? [pinned] : [] }),
    });
    const { peer } = link(d.url, { onReread: (event) => void told.push(`${event}:${peer.list!.artifact_pins.map((pin) => pin.key).join(",")}`) });
    peer.start();
    await until("told", () => told.length === 1);
    expect(new URLSearchParams(d.stats.eventAsks[0]).get("artifact-pins")).toBe("1");
    expect(told).toEqual([`artifact-pins:${pinned.key}`]);
    // An older Inbox's list carries none, and no mark.
    peer.acceptList({ cursor: 4, sections: [] });
    expect(peer.list!.artifact_pins).toEqual([]);
    expect(peer.list!.marks).toEqual([]);
  });

  test("its Artifacts wall is read through its door; asleep, the last page for that ask, away; an older door, nothing", async () => {
    let awake = true;
    const asked: string[] = [];
    const row = { key: "att_01K000000000000000000000PA", thread_id: "msg_01K000000000000000000000TA", message_id: "msg_01K000000000000000000000TA", at: "2026-11-20T10:00:00.000Z" };
    const d = door({
      cursor: 3,
      artifacts: (search) => {
        asked.push(search);
        return awake ? Response.json({ artifacts: [row], next_cursor: null, total: 1, counts: { all: 1, pinned: 0, types: { images: 1 } } }) : new Response("", { status: 503 });
      },
    });
    const { peer } = link(d.url);
    peer.start();
    await until("its list", () => peer.list !== null);
    const first = await readFarWall(peer, "?limit=60");
    expect(asked).toEqual(["?limit=60"]);
    expect(first.away).toBe(false);
    expect(first.page!.artifacts).toEqual([{ ...row, machine: B }]);
    awake = false;
    expect(await readFarWall(peer, "?limit=60")).toEqual({ ...first, away: true });
    expect((await readFarWall(peer, "?limit=60&pinned=1")).page).toBeNull();

    const older = door({ cursor: 3 });
    const { peer: old } = link(older.url);
    old.start();
    await until("its list", () => old.list !== null);
    expect(await readFarWall(old, "?limit=60")).toEqual({ machine: B, page: null, away: false });
  });

  test("an archived page or a Wall page that decodes past the far-read cap is read as a failed read: the page held, away", async () => {
    // Regression caught: these read a far answer whole whatever it decoded to.
    let big = false;
    const archived = { total: 1, threads: [{ thread_id: "msg_old", resolved_at: "2026-11-14T10:00:00Z" }], projects: [] };
    const wall = { artifacts: [{ key: "att_01K000000000000000000000PA", thread_id: "msg_01K000000000000000000000TA", message_id: "msg_01K000000000000000000000TA", at: "2026-11-20T10:00:00.000Z" }], next_cursor: null, total: 1, counts: { all: 1, pinned: 0, types: { images: 1 } } };
    const d = door({ cursor: 3, archived: () => (big ? pastCap(archived) : Response.json(archived)), artifacts: () => (big ? pastCap(wall) : Response.json(wall)) });
    const { peer } = link(d.url);
    peer.start();
    await until("its list", () => peer.list !== null);
    const firstArchived = await peer.archivedPage("?limit=21");
    const firstWall = await readFarWall(peer, "?limit=60");
    expect([firstArchived.away, firstWall.away, firstWall.page === null]).toEqual([false, false, false]);
    big = true;
    expect(await peer.archivedPage("?limit=21")).toEqual({ ...firstArchived, away: true });
    expect(await readFarWall(peer, "?limit=60")).toEqual({ ...firstWall, away: true });
  });

  test("its Show archived comes from its list, and a `show-archived` frame reads the list again before the windows hear it", async () => {
    const told: string[] = [];
    const d = door({
      cursor: 3,
      frames: ["event: show-archived\ndata: {}\n\n"],
      threads: () => Response.json({ cursor: 3, sections: [], show_archived: d.stats.threads > 1 ? { on: true, rev: 4, by: B } : { on: false, rev: 3, by: B } }),
    });
    const { peer } = link(d.url, { onReread: (event) => void told.push(`${event}:${peer.list!.show_archived?.rev}`) });
    peer.start();
    await until("told", () => told.length === 1);
    expect(new URLSearchParams(d.stats.eventAsks[0]).get("show-archived")).toBe("1");
    expect(told).toEqual(["show-archived:4"]);
    // An older Inbox's list says nothing about it.
    peer.acceptList({ cursor: 4, sections: [] });
    expect(peer.list!.show_archived).toBeNull();
  });

  test("its saved reaction emoji (skills too) come from its list, and a `reactions` frame reads the list again", async () => {
    const told: string[] = [];
    const d = door({
      cursor: 3,
      frames: ['event: reactions\ndata: {"reactions":[],"rev":5}\n\n'],
      threads: () =>
        Response.json({ cursor: 3, sections: [], reactions: d.stats.threads > 1 ? { reactions: [{ emoji: "🧪", label: "Test it", skill: "test-it" }], rev: 5 } : { reactions: [], rev: 4 } }),
    });
    const { peer } = link(d.url, { onReread: (event) => void told.push(`${event}:${peer.list!.reactions?.rev}`) });
    peer.start();
    await until("told", () => told.length === 1);
    expect(new URLSearchParams(d.stats.eventAsks[0]).get("reactions")).toBe("1");
    expect(told).toEqual(["reactions:5"]);
    expect(peer.list!.reactions).toEqual({ reactions: [{ emoji: "🧪", label: "Test it", skill: "test-it" }], rev: 5 });
    // An older Inbox's list says nothing about them; an unreadable one is none.
    peer.acceptList({ cursor: 4, sections: [] });
    expect(peer.list!.reactions).toBeNull();
    peer.acceptList({ cursor: 5, sections: [], reactions: { reactions: "🧪", rev: 6 } });
    expect(peer.list!.reactions).toBeNull();
  });

  test("the computers it is linked to come from its list, and a `links` frame reads the list again", async () => {
    const told: string[] = [];
    const MINI = `ibx_${"0".repeat(25)}M`;
    const d = door({
      cursor: 3,
      frames: ["event: links\ndata: {}\n\n"],
      threads: () => Response.json({ cursor: 3, sections: [], marks: ["link-through"], link_through: { links: d.stats.threads > 1 ? [{ id: MINI, name: "Mini", through: true, away: false }] : [], pending: [] } }),
    });
    const { peer } = link(d.url, { onReread: (event) => void told.push(`${event}:${peer.list!.link_through?.links.length}`) });
    peer.start();
    await until("told", () => told.length === 1);
    expect(new URLSearchParams(d.stats.eventAsks[0]).get("links")).toBe("1");
    expect(told).toEqual(["links:1"]);
    // An older Inbox's list names none.
    peer.acceptList({ cursor: 4, sections: [] });
    expect(peer.list!.link_through).toBeNull();
  });

  test("a machine's stars and the marks it takes come from its list; an older Inbox's list says no marks", () => {
    const { peer } = link("http://127.0.0.1:9");
    peer.acceptList({ cursor: 3, sections: [], pins: [{ thread_id: "msg_a" }] });
    expect(peer.list!.marks).toEqual([]);
    peer.acceptList({ cursor: 4, sections: [], marks: ["star", 7], pins: [{ thread_id: "msg_b" }, { title: "no id" }] });
    expect(peer.list!.marks).toEqual(["star"]);
    expect(peer.list!.pins).toEqual(["msg_b"]);
  });

  test("an agent's face moves no record: the stream asks for `agent-faces`, and the frame reads the list again before the windows hear it", async () => {
    const told: string[] = [];
    let facesAtTold: unknown = null;
    const d = door({
      cursor: 3,
      frames: ["event: agent-faces\ndata: {\"faces\":{},\"rev\":2}\n\n"],
      threads: () =>
        Response.json({
          cursor: 3,
          sections: [],
          marks: ["star", "agent-face", "agent-name"],
          agents: [{ agents: [], total: 0, ended_today: 0, faces: d.stats.threads > 1 ? { ses_b: { face: "glass-red", sessions: [], name: "Retry worker" } } : {}, faces_rev: d.stats.threads }],
        }),
    });
    const { peer } = link(d.url, {
      onReread: (event) => {
        told.push(event);
        facesAtTold = peer.list!.agents!.faces;
      },
    });
    peer.start();
    await until("told", () => told.length === 1);
    expect(new URLSearchParams(d.stats.eventAsks[0]).get("agent-faces")).toBe("1");
    expect(told).toEqual(["agent-faces"]);
    expect(facesAtTold).toEqual({ ses_b: { face: "glass-red", sessions: [], name: "Retry worker" } });
  });

  test("a thread's tag moves no record: the stream asks for `tags`, and the frame reads the list, its tags too, before the windows hear it", async () => {
    const told: string[] = [];
    let tagsAtTold: unknown = null;
    const release = { id: "ini_01K0000000000000000000000R", name: "Release", created_at: "2026-11-12T09:00:00.000Z", created_by: { kind: "person" }, updated_at: "2026-11-12T09:00:00.000Z", deleted_at: null };
    const d = door({
      cursor: 3,
      frames: ["event: tags\ndata: {}\n\n"],
      threads: () =>
        Response.json({
          cursor: 3,
          sections: [{ threads: [{ thread_id: "msg_a", ...(d.stats.threads > 1 ? { tags: [release.id] } : {}) }] }],
          marks: ["star", "tags"],
          tags: d.stats.threads > 1 ? [release] : [],
        }),
    });
    const { peer } = link(d.url, {
      onReread: (event) => {
        told.push(event);
        tagsAtTold = { tags: peer.list!.tags.map((t) => t.name), row: peer.list!.rows[0]!.tags };
      },
    });
    peer.start();
    await until("told", () => told.length === 1);
    expect(new URLSearchParams(d.stats.eventAsks[0]).get("tags")).toBe("1");
    expect(told).toEqual(["tags"]);
    expect(tagsAtTold).toEqual({ tags: ["Release"], row: [release.id] });
  });

  test("a machine's tags are its list's live ones that parse; an older Inbox's list has none", () => {
    const { peer } = link("http://127.0.0.1:9");
    peer.acceptList({ cursor: 3, sections: [] });
    expect(peer.list!.tags).toEqual([]);
    const live = { id: "ini_01K0000000000000000000000R", name: "Release", created_at: "2026-11-12T09:00:00.000Z", created_by: { kind: "person" as const }, updated_at: "2026-11-12T09:00:00.000Z", deleted_at: null };
    peer.acceptList({ cursor: 4, sections: [], tags: [live, { ...live, id: "ini_01K0000000000000000000000D", deleted_at: "2026-11-12T10:00:00.000Z" }, { id: "not an id", name: "x" }, "Release"] });
    expect(peer.list!.tags).toEqual([live]);
  });

  test("a machine's tag colours: a colour that parses is kept on its tag, one that does not is dropped; the switch, or null from an older Inbox", () => {
    const { peer } = link("http://127.0.0.1:9");
    const live = { id: "ini_01K0000000000000000000000R", name: "Release", created_at: "2026-11-12T09:00:00.000Z", created_by: { kind: "person" as const }, updated_at: "2026-11-12T09:00:00.000Z", deleted_at: null };
    const look = { colour: "#ff6a00", by: "person", at: "2026-11-13T10:00:00.000Z" };
    peer.acceptList({ cursor: 3, sections: [], tags: [{ ...live, look }, { ...live, id: "ini_01K0000000000000000000000W", look: { colour: "purple", by: "person", at: "x" } }] });
    expect(peer.list!.tags).toEqual([{ ...live, look } as typeof live, { ...live, id: "ini_01K0000000000000000000000W" }]);
    expect(peer.list!.tag_colours).toBeNull();
    peer.acceptList({ cursor: 4, sections: [], tag_colours: { show: false, show_at: "2026-11-13T10:00:00.000Z", recent: [] } });
    expect(peer.list!.tag_colours).toEqual({ show: false, show_at: "2026-11-13T10:00:00.000Z", recent: [] });
  });

  const BOARD_CARD = { id: "crd_01K0000000000000000000000A", project_id: "prj_01K0000000000000000000000A", title: "Ship it", column: "todo" };
  const board = (cursor: number, extra: Record<string, unknown> = {}) =>
    Response.json({ cursor, cards: [BOARD_CARD], threads: { msg_01K0000000000000000000000A: { thread_id: "msg_01K0000000000000000000000A" }, junk: {} }, initiatives: [], seen_seq: 2, ...extra });

  test("a machine's Board is read only once asked, and only from one that takes `cards`: an older Inbox's is never asked", async () => {
    const older = door({ cursor: 3, cards: () => board(3) });
    const { peer: old } = link(older.url);
    old.start();
    await until("its list", () => old.list !== null);
    await old.wantCards();
    expect(older.stats.cards).toBe(0);
    expect(old.cards).toBeNull();

    let told = 0;
    const d = door({ cursor: 3, threads: () => Response.json({ cursor: 3, sections: [], marks: ["cards"] }), cards: () => board(3) });
    const { peer } = link(d.url, { onCards: () => void told++ });
    peer.start();
    await until("its list", () => peer.list !== null);
    expect(d.stats.cards).toBe(0);
    await peer.wantCards();
    expect(d.stats.cards).toBe(1);
    expect(told).toBe(1);
    expect(peer.cards!.cards.map((c) => c.id)).toEqual([BOARD_CARD.id]);
    expect(peer.cards!.seen_seq).toBe(2);
    // Its threads are named as its own; an id that is not a thread's is dropped.
    expect(Object.keys(peer.cards!.threads)).toEqual(["msg_01K0000000000000000000000A"]);
    expect(peer.cards!.threads.msg_01K0000000000000000000000A!.machine).toBe(B);
  });

  test("a second Board request retries the linked machine after its first read fails", async () => {
    const d = door({
      cursor: 3,
      threads: () => Response.json({ cursor: 3, sections: [], marks: ["cards"] }),
      cards: () => d.stats.cards === 1 ? new Response(null, { status: 503 }) : board(3),
    });
    const { peer } = link(d.url);
    peer.start();
    await until("the machine's list", () => peer.list !== null);
    await peer.wantCards();
    expect(peer.cards).toBeNull();

    await peer.wantCards();
    expect(peer.cards?.cards.map((card) => card.id)).toEqual([BOARD_CARD.id]);
    expect(d.stats.cards).toBe(2);
  });

  test("a Board that decodes past the far-read cap is read as a failed read: the Board held stays, the windows are not told", async () => {
    // Regression caught: the Board read took a far answer whole whatever it decoded to.
    let told = 0;
    const d = door({ cursor: 3, threads: () => Response.json({ cursor: 3, sections: [], marks: ["cards"] }), cards: () => (d.stats.cards === 1 ? board(3) : pastCap({ cursor: 9, cards: [], threads: {}, initiatives: [], seen_seq: 9 })) });
    const { peer } = link(d.url, { onCards: () => void told++ });
    peer.start();
    await until("its list", () => peer.list !== null);
    await peer.wantCards();
    expect([told, peer.cards!.cursor]).toEqual([1, 3]);
    await peer.refreshCards();
    expect(d.stats.cards).toBe(2);
    expect([told, peer.cards!.cursor, peer.cards!.cards.map((c) => c.id)]).toEqual([1, 3, [BOARD_CARD.id]]);
  });

  test("a card record on its stream reads its Board again, and the windows hear it after the read", async () => {
    const cursors: number[] = [];
    const d = door({
      cursor: 3,
      later: [`id: 4\nevent: record\ndata: ${JSON.stringify({ seq: 4, kind: "card" })}\n\n`],
      threads: () => Response.json({ cursor: 3, sections: [], marks: ["cards"] }),
      cards: () => board(3 + d.stats.cards),
    });
    const { peer } = link(d.url, { onCards: () => cursors.push(peer.cards!.cursor) });
    peer.start();
    await until("its list", () => peer.list !== null);
    await peer.wantCards();
    await until("read again", () => cursors.length >= 2);
    expect(d.stats.cards).toBe(2);
    expect(cursors).toEqual([4, 5]);
    // An older answer than the one held is dropped.
    expect(peer.acceptCards({ cursor: 1, cards: [] })).toBe(false);
    expect(peer.cards!.cursor).toBe(5);
  });

  test("a machine's agent faces come from its agents group, only what parses; an older Inbox's group has none", () => {
    const { peer } = link("http://127.0.0.1:9");
    peer.acceptList({ cursor: 3, sections: [], agents: [{ agents: [], total: 0, ended_today: 0 }] });
    expect(peer.list!.agents!.faces).toBeUndefined();
    peer.acceptList({ cursor: 4, sections: [], agents: [{ agents: [], total: 0, ended_today: 0, faces: { ses_a: { face: "yellow", sessions: ["ses_0"] }, ses_x: { face: "not-a-face" }, "": { face: "yellow" } }, faces_rev: 5 }] });
    expect(peer.list!.agents!.faces).toEqual({ ses_a: { face: "yellow", sessions: ["ses_0"] } });
    expect(peer.list!.agents!.faces_rev).toBe(5);
  });

  test("a list read that fails while the line is up is tried again by itself, and the windows hear the change once it is in", async () => {
    let calls = 0;
    const d = door({
      cursor: 1,
      later: ["event: pins\ndata: {}\n\n"],
      // The hello's read is good; the pin's fails twice; then the pin is there. The cursor never moves.
      threads: () => {
        calls += 1;
        if (calls === 2 || calls === 3) return new Response("no", { status: 503 });
        return Response.json({ cursor: 1, sections: [], pins: calls > 3 ? [{ thread_id: "msg_a" }] : [] });
      },
    });
    const heard: string[][] = [];
    const { peer } = link(d.url, { onReread: () => heard.push(peer.list?.pins ?? []) });
    peer.start();
    await until("the pin", () => peer.list?.pins[0] === "msg_a");
    await until("the windows told with the pin", () => heard.at(-1)?.[0] === "msg_a");
    expect(calls).toBe(4);
    // Told once more for the read that came good, not again for later reads.
    const told = heard.length;
    await peer.refreshList();
    await Bun.sleep(300);
    expect(heard.length).toBe(told);
    expect(calls).toBe(5);
  });

  test("a list that keeps failing is asked for at a slower and slower pace; unlinked, never again", async () => {
    let good = true;
    const d = door({ cursor: 1, threads: () => (good ? Response.json({ cursor: 1, sections: [] }) : new Response("no", { status: 503 })) });
    const { peer } = link(d.url);
    peer.start();
    await until("the first list", () => peer.list !== null);
    good = false;
    const before = d.stats.threads;
    void peer.refreshList();
    await Bun.sleep(1000);
    // 50, 100, 200, 200... ms (this link's backoff): a handful in a second, and never none.
    const tries = d.stats.threads - before;
    expect(tries).toBeGreaterThan(2);
    expect(tries).toBeLessThan(9);
    peer.stop();
    await Bun.sleep(50);
    const stopped = d.stats.threads;
    await Bun.sleep(500);
    expect(d.stats.threads).toBe(stopped);
  });

  test("one fetch in flight at a time: refreshes during it make one more, never several at once (F5)", async () => {
    let inFlight = 0;
    let most = 0;
    const d = door({
      threads: async () => {
        inFlight += 1;
        most = Math.max(most, inFlight);
        await Bun.sleep(60);
        inFlight -= 1;
        return Response.json({ cursor: 1, sections: [] });
      },
    });
    const { peer } = link(d.url);
    (peer as unknown as { running: boolean }).running = true;
    const first = peer.refreshList();
    for (let i = 0; i < 5; i++) void peer.refreshList();
    await first;
    expect(most).toBe(1);
    expect(d.stats.threads).toBe(2);
  });
});

describe("the outbox goes when the machine is there (rule 15)", () => {
  test("a write held while offline is sent on hello, once", async () => {
    const d = door({});
    const { peer, outbox } = link(d.url);
    outbox.submit(B, "messages/msg_x/reply", { idempotency_key: "k1", words: "yes", seen_through_seq: 1 });
    peer.start();
    await until("delivered", () => outbox.get("k1")!.state === "delivered");
    expect(d.stats.posts).toEqual(["messages/msg_x/reply"]);
  });

  test("a write the person pressed in a window says so to the other machine; any other write does not (remote launch)", async () => {
    const d = door({});
    const { peer, outbox } = link(d.url);
    outbox.submit(B, "messages", { idempotency_key: "k-window", body: "Start it", to: { launch: { agent: "claude-code", project_id: "prj_a" } } }, null, true);
    outbox.submit(B, "messages/msg_x/reply", { idempotency_key: "k-script", words: "yes", seen_through_seq: 1 });
    peer.start();
    await until("both delivered", () => outbox.get("k-script")!.state === "delivered");
    expect(d.stats.posts).toEqual(["messages", "messages/msg_x/reply"]);
    expect(d.stats.windowMarks).toEqual(["1", null]);
  });

  test("a write whose request reached nobody is not one that may have gone; one whose connection broke off after it was made is", async () => {
    for (const [reached, kind] of [[false, "not_delivered"], [true, "may_have_been_delivered"]] as const) {
      const d = door({});
      const broken = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data: (socket) => void socket.end() } });
      cleanups.push(() => broken.stop(true));
      const port = broken.port;
      if (!reached) broken.stop(true);
      const real = openTransport({ kind: "tailnet", url: d.url });
      let tried = 0;
      const { peer, outbox } = link(d.url, {
        transport: {
          spec: real.spec,
          describe: () => real.describe(),
          events: (...args) => real.events(...args),
          request: (route, search, init) => (route === "messages/msg_x/reply" ? (tried++, fetch(`http://127.0.0.1:${port}/`, init as RequestInit)) : real.request(route, search, init)),
        },
      });
      outbox.submit(B, "messages/msg_x/reply", { idempotency_key: "k1", words: "yes", seen_through_seq: 1 });
      peer.start();
      await until("tried", () => tried > 0);
      await Bun.sleep(100);
      peer.stop();
      expect(outbox.get("k1")!.left).toBe(reached);
      outbox.dropMachine(B);
      expect(outbox.get("k1")!.notice!.kind).toBe(kind);
    }
  });

  test("a 401 device_revoked while sending drops the queue with notices", async () => {
    const d = door({ post: () => Response.json({ code: "device_revoked" }, { status: 401 }) });
    const { peer, outbox } = link(d.url);
    outbox.submit(B, "messages/msg_x/reply", { idempotency_key: "k1", words: "yes", seen_through_seq: 1 });
    outbox.submit(B, "messages/msg_x/reply", { idempotency_key: "k2", words: "and", seen_through_seq: 1 });
    peer.start();
    await until("dropped", () => outbox.get("k2")!.state === "dropped");
    expect(outbox.get("k1")!.notice!.kind).toBe("may_have_been_delivered");
    expect(outbox.get("k2")!.notice!.kind).toBe("not_delivered");
  });
});

describe("the tailnet transport's address", () => {
  test("only a MagicDNS name over https: a code, --address or link-back can never send a secret or token off the tailnet", () => {
    const released = {};
    expect(checkTailnetAddress("mini.tail1234.ts.net:8443", "elsewhere", released)).toBe("https://mini.tail1234.ts.net:8443");
    expect(checkTailnetAddress("https://mini.tail1234.ts.net:8443/", "elsewhere", released)).toBe("https://mini.tail1234.ts.net:8443");
    for (const elsewhere of [
      "https://evil.example:8443",
      "https://mini.tail1234.ts.net.evil.example",
      "https://ts.net",
      "https://100.101.102.103:8443",
      "https://localhost:8443",
      "https://[::1]:8443",
      "http://mini.tail1234.ts.net:8443",
      "http://127.0.0.1:4100",
      "https://user:pw@mini.tail1234.ts.net",
      "https://mini.tail1234.ts.net/api",
      "",
    ]) {
      expect(checkTailnetAddress(elsewhere, "elsewhere", released)).toBeNull();
    }
    // Two Inboxes on one computer stand in for two machines from anywhere only inside a test sandbox.
    expect(checkTailnetAddress("http://127.0.0.1:4100", "elsewhere", { PLANNOTATOR_TEST_SANDBOX: "/tmp/x" })).toBe("http://127.0.0.1:4100");
    expect(checkTailnetAddress("http://192.168.1.4:4100", "elsewhere", { PLANNOTATOR_TEST_SANDBOX: "/tmp/x" })).toBeNull();
  });
});

// The near side's own count: a body with no socket under it, so what its stream gives is what the reader takes.
// Over a socket the far side can write more than this, into buffers the reader never drains (inbox-accounts.test.ts).
describe("readCapped", () => {
  const CHUNK = 64 * 1024;
  const CAP = 16 * CHUNK;
  /** A body that never ends, and how much of it was drawn. */
  const endless = () => {
    const seen = { drawn: 0, cancelled: false };
    const chunk = new Uint8Array(CHUNK).fill(32);
    const response = new Response(
      new ReadableStream({
        pull(controller) {
          seen.drawn += CHUNK;
          controller.enqueue(chunk);
        },
        cancel() {
          seen.cancelled = true;
        },
      }),
    );
    return { response, seen };
  };

  test("reads an answer up to the cap whole, and one byte past it not at all", async () => {
    expect(await readCapped(new Response("x".repeat(CAP)), CAP)).toBe("x".repeat(CAP));
    expect(await readCapped(new Response("x".repeat(CAP + 1)), CAP)).toBeNull();
    expect(await readCapped(new Response(null), CAP)).toBe("");
  });

  test("draws no more than the cap and the read that crossed it from a body that never ends, and stops it", async () => {
    const { response, seen } = endless();
    expect(await readCapped(response, CAP)).toBeNull();
    expect(seen.drawn).toBeLessThanOrEqual(CAP + 2 * CHUNK);
    await Bun.sleep(20);
    expect(seen.cancelled).toBe(true);
  });

  test("a 401's look at its code through a clone stops at its own cap, and the answer's read at its cap, as the link reads a refusal", async () => {
    const { response, seen } = endless();
    expect(await readCapped(response.clone(), CHUNK)).toBeNull();
    expect(await readCapped(response, CAP)).toBeNull();
    // The tee under a clone draws one more ahead for the other branch: a fixed few chunks, never the flood.
    expect(seen.drawn).toBeLessThanOrEqual(CAP + 4 * CHUNK);
    await Bun.sleep(20);
    expect(seen.cancelled).toBe(true);
  });
});
