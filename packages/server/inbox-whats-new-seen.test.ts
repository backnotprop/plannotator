/**
 * The What's new "seen" stamp (inbox-whats-new-seen.ts): kept by the Inbox so looking once clears the Help menu's dot in
 * every window of it, only ever moving forward, and written only by a person's window (an agent's call is refused).
 * In-process: the route with a temp data dir, no Inbox started.
 */
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { markWhatsNewSeen, readWhatsNewSeen, whatsNewSeenRoute, type WhatsNewSeenRouteDeps } from "./inbox-whats-new-seen";

const SESSION = "session-for-this-run";
const HOST = "127.0.0.1:41234";
const freshDir = () => mkdtempSync(join(tmpdir(), "whats-new-seen-"));

type Door = ReturnType<WhatsNewSeenRouteDeps["door"]>;

function world(dataDir = freshDir()) {
  let changes = 0;
  const doors = new WeakMap<Request, NonNullable<Door>>();
  const deps: WhatsNewSeenRouteDeps = {
    dataDir,
    serverSession: SESSION,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    door: (req) => doors.get(req),
    changed: () => void (changes += 1),
  };
  /** A request as the Inbox window sends it: its Origin on this Host, and this run's serverSession. */
  const fromWindow = (version: unknown, serverSession = SESSION) =>
    new Request(`http://${HOST}/api/inbox/whats-new/seen`, { method: "POST", headers: { origin: `http://${HOST}`, host: HOST, "content-type": "application/json" }, body: JSON.stringify({ serverSession, version }) });
  /** An agent's bare call (curl, an MCP client, the agent door's internal request): no Origin. */
  const fromAgent = (version: unknown, serverSession: string | undefined = SESSION) =>
    new Request(`http://${HOST}/api/inbox/whats-new/seen`, { method: "POST", headers: { host: HOST, "content-type": "application/json" }, body: JSON.stringify({ serverSession, version }) });
  const throughDoor = (req: Request, door: NonNullable<Door>) => {
    doors.set(req, door);
    return req;
  };
  const send = async (req: Request) => {
    const answer = (await whatsNewSeenRoute(req, "/api/inbox/whats-new/seen", deps))!;
    return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
  };
  return { dataDir, deps, fromWindow, fromAgent, throughDoor, send, changes: () => changes };
}

test("a window's look stamps the release, kept in update-state.json, and every window is told", async () => {
  const w = world();
  expect(readWhatsNewSeen(w.dataDir)).toBeNull();
  expect(await w.send(w.fromWindow("0.29.8"))).toEqual({ status: 200, body: { whats_new_seen: "0.29.8" } });
  expect(readWhatsNewSeen(w.dataDir)).toBe("0.29.8");
  expect(JSON.parse(readFileSync(join(w.dataDir, "update-state.json"), "utf-8")).whatsNewSeen).toBe("0.29.8");
  expect(w.changes()).toBe(1);
  // The same release again: nothing moves, nobody is told again.
  expect(await w.send(w.fromWindow("0.29.8"))).toEqual({ status: 200, body: { whats_new_seen: "0.29.8" } });
  expect(w.changes()).toBe(1);
});

test("it only moves forward: an older release's notes never bring a dot back, a newer release's look moves it on", () => {
  const dir = freshDir();
  expect(markWhatsNewSeen(dir, "0.29.8")).toBe(true);
  expect(markWhatsNewSeen(dir, "0.29.7")).toBe(false);
  expect(readWhatsNewSeen(dir)).toBe("0.29.8");
  // 0.29.10 is newer than 0.29.9 (numbers, not letters).
  expect(markWhatsNewSeen(dir, "0.29.10")).toBe(true);
  expect(markWhatsNewSeen(dir, "0.29.9")).toBe(false);
  expect(readWhatsNewSeen(dir)).toBe("0.29.10");
});

test("an agent cannot set it: a bare call, a linked computer's own call and a stale page are refused, nothing is written", async () => {
  const w = world();
  expect(await w.send(w.fromAgent("0.29.8"))).toEqual({ status: 403, body: expect.objectContaining({ code: "window_only" }) });
  expect(await w.send(w.fromAgent("0.29.8", undefined))).toEqual({ status: 403, body: expect.objectContaining({ code: "window_only" }) });
  // A linked computer's call that no window there made (an agent's on that computer).
  expect((await w.send(w.throughDoor(w.fromAgent("0.29.8"), { platform: "machine", window: false }))).status).toBe(403);
  // A page from an earlier run of this Inbox.
  expect((await w.send(w.fromWindow("0.29.8", "an-older-session"))).status).toBe(409);
  expect(readWhatsNewSeen(w.dataDir)).toBeNull();
  expect(w.changes()).toBe(0);
});

test("the phone through its door and a press in a linked computer's window may mark it", async () => {
  const w = world();
  expect((await w.send(w.throughDoor(w.fromAgent("0.29.8"), { platform: "ios", window: false }))).status).toBe(200);
  expect((await w.send(w.throughDoor(w.fromAgent("0.29.9"), { platform: "machine", window: true }))).status).toBe(200);
  expect(readWhatsNewSeen(w.dataDir)).toBe("0.29.9");
});

test("only a release: a development or made-up version is refused and changes nothing", async () => {
  const w = world();
  for (const version of ["dev", "0.29", "latest", 7, null]) expect((await w.send(w.fromWindow(version))).status).toBe(400);
  expect(readWhatsNewSeen(w.dataDir)).toBeNull();
  expect(await whatsNewSeenRoute(w.fromWindow("0.29.8"), "/api/inbox/whats-new", w.deps)).toBeNull();
});
