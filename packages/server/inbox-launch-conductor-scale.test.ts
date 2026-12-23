/**
 * The one check for every Conductor agent together (inbox-launch-conductor.ts), with 1,000 of them on the fake
 * Conductor: what a check costs when nothing happens, and when ten of them have news.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { fakeConductor, FAKE_CONDUCTOR_KEY } from "../../tests/helpers/fake-conductor";
import { createConductorApi } from "./inbox-conductor-api";
import { createConductorLaunchHost } from "./inbox-launch-conductor";
import type { LaunchHostContext, LaunchPermissionContext } from "./inbox-launch-host";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

async function until<T>(what: string, check: () => T | null | undefined | false, ms = 20_000): Promise<T> {
  for (const end = Date.now() + ms; ; await Bun.sleep(5)) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
  }
}

test("1,000 Conductor agents: one request a check while none has news; ten with news add two reads each", async () => {
  const N = 1000;
  const fake = fakeConductor();
  const top = mkdtempSync(join(tmpdir(), "conductor-scale-"));
  cleanup.push(() => rmSync(top, { recursive: true, force: true }));
  const dir = join(top, "inbox", "launch");
  const auth = { authorization: `Bearer ${FAKE_CONDUCTOR_KEY}` };
  const roots: InboxMessage[] = [];
  for (let i = 0; i < N; i++) {
    const made = (await (await fake.fetch(`${fake.origin}/v0/workspaces`, { method: "POST", headers: auth, body: JSON.stringify({ projectId: "prj_1", name: `agent-${i}` }) })).json()) as { workspaceId: string; sessionId: string };
    const id = `lch_${i}`;
    mkdirSync(join(dir, id), { recursive: true });
    writeFileSync(join(dir, id, "conductor.json"), JSON.stringify({ phase: "started", name: `agent-${i}`, at: new Date().toISOString(), workspace: made.workspaceId, session: made.sessionId, cursor: null, ours: [], sent: {} }));
    roots.push({ id: `msg_${i}`, thread_id: `msg_${i}`, project_id: "p", body: "", launch: { id, agent: "conductor", session_ref: made.sessionId, folder: "/x", scratch: false, started_at: "" } } as unknown as InboxMessage);
  }
  await Bun.sleep(30);
  // Their last activity an hour ago: nothing has happened since.
  for (const w of fake.workspaces.values()) w.lastActivityAt = new Date(Date.now() - 3_600_000).toISOString();

  const api = createConductorApi({ key: async () => FAKE_CONDUCTOR_KEY, fetch: fake.fetch, origin: fake.origin, wait: () => Bun.sleep(1) });
  const ctx = { launchDir: (id: string) => join(dir, id), log: () => {}, startLog: () => {}, displayFolder: (p: string) => p } as unknown as LaunchHostContext;
  const host = createConductorLaunchHost(ctx, { api, linked: () => true, quickMs: 50, slowMs: 50, aloneMs: 1000, readsAtOnce: N });
  cleanup.push(() => host.close?.());
  const byId = new Map(roots.map((r) => [r.launch!.id, r]));
  host.permissions({ roots: () => roots, rootOf: (id: string) => byId.get(id) ?? null, onChange: () => {} } as unknown as LaunchPermissionContext);

  const lists = () => fake.calls.filter((c) => c.path.startsWith("/v0/workspaces?")).length;
  // The first check after a start reads each agent once (its transcript and status).
  await until("the first check", () => lists() >= 1);
  const before = fake.calls.length;
  const listedBefore = lists();
  await until("a quiet check", () => lists() >= listedBefore + 1);
  await Bun.sleep(5);
  const quiet = fake.calls.slice(before, fake.calls.findIndex((c, i) => i >= before && c.path.startsWith("/v0/workspaces?")) + 1);
  expect(quiet.map((c) => c.method + " " + c.path.split("?")[0])).toEqual(["GET /v0/workspaces"]);
  const quietBytes = quiet.reduce((sum, c) => sum + c.bytes, 0);
  expect(quietBytes).toBeLessThan(100);

  // Ten have news (the person typed in Conductor): the next check reads those ten, and only those.
  const busy = [...fake.sessions.keys()].slice(0, 10);
  for (const session of busy) fake.type(session, "news");
  await until("their turns ended", () => busy.every((s) => fake.sessions.get(s)!.messages.some((m) => m.type === "assistant")) && false === busy.some((s) => fake.sessions.get(s)!.status === "working"));
  const mark = fake.calls.length;
  const listedAt = lists();
  await until("a check with news", () => lists() >= listedAt + 1 && fake.calls.slice(mark).filter((c) => c.path.includes("/v0/sessions/")).length >= 20);
  await Bun.sleep(30);
  const read = fake.calls.slice(mark).filter((c) => c.path.includes("/v0/sessions/"));
  const sessionsRead = new Set(read.map((c) => c.path.split("/")[3]));
  expect([...sessionsRead].every((s) => busy.includes(s!))).toBe(true);

  // The Inbox starts again: its first check lists from the last one, and reads none of the quiet thousand.
  host.close?.();
  await Bun.sleep(80);
  const again = createConductorLaunchHost(ctx, { api, linked: () => true, quickMs: 50, slowMs: 50, aloneMs: 1000, readsAtOnce: N });
  cleanup.push(() => again.close?.());
  const restartMark = fake.calls.length;
  again.permissions({ roots: () => roots, rootOf: (id: string) => byId.get(id) ?? null, onChange: () => {} } as unknown as LaunchPermissionContext);
  await until("the first check after a restart", () => fake.calls.slice(restartMark).some((c) => c.path.startsWith("/v0/workspaces?")));
  await Bun.sleep(30);
  const firstAfter = fake.calls.slice(restartMark, fake.calls.findIndex((c, i) => i >= restartMark && c.path.startsWith("/v0/workspaces?")) + 1);
  expect(firstAfter.map((c) => c.method + " " + c.path.split("?")[0])).toEqual(["GET /v0/workspaces"]);
  console.log(`1,000 Conductor agents: a quiet check is 1 request, ${quietBytes} bytes; one with 10 agents' news, ${read.length} session reads.`);
}, 120_000);

test("300 at work at once: a check reads a few of them, each gets its turn, and what waits to be read outlives a restart", async () => {
  const N = 300;
  const fake = fakeConductor({ turn: () => ({ first: "On it.", slow: true }) });
  const top = mkdtempSync(join(tmpdir(), "conductor-pace-"));
  cleanup.push(() => rmSync(top, { recursive: true, force: true }));
  const dir = join(top, "inbox", "launch");
  const roots: InboxMessage[] = [];
  for (let i = 0; i < N; i++) {
    const made = (await (await fake.fetch(`${fake.origin}/v0/workspaces`, { method: "POST", headers: { authorization: `Bearer ${FAKE_CONDUCTOR_KEY}` }, body: JSON.stringify({ projectId: "prj_1", name: `agent-${i}` }) })).json()) as { workspaceId: string; sessionId: string };
    mkdirSync(join(dir, `lch_${i}`), { recursive: true });
    writeFileSync(join(dir, `lch_${i}`, "conductor.json"), JSON.stringify({ phase: "started", name: `agent-${i}`, at: new Date().toISOString(), workspace: made.workspaceId, session: made.sessionId, cursor: null, ours: [], sent: {} }));
    roots.push({ id: `msg_${i}`, thread_id: `msg_${i}`, project_id: "p", body: "", launch: { id: `lch_${i}`, agent: "conductor", session_ref: made.sessionId, folder: "/x", scratch: false, started_at: "" } } as unknown as InboxMessage);
  }
  await Bun.sleep(30);
  // An earlier Inbox had checked all of them; then each got to work.
  writeFileSync(join(top, "inbox", "conductor-check.json"), JSON.stringify({ at: Date.now() }));
  for (const session of fake.sessions.keys()) fake.type(session, "go");
  await Bun.sleep(60);
  const api = createConductorApi({ key: async () => FAKE_CONDUCTOR_KEY, fetch: fake.fetch, origin: fake.origin, wait: () => Bun.sleep(1) });
  const ctx = { launchDir: (id: string) => join(dir, id), log: () => {}, startLog: () => {}, displayFolder: (p: string) => p } as unknown as LaunchHostContext;
  const byId = new Map(roots.map((r) => [r.launch!.id, r]));
  const open = () => {
    const host = createConductorLaunchHost(ctx, { api, linked: () => true, quickMs: 20, slowMs: 5_000, aloneMs: 60_000, readsAtOnce: 20 });
    host.permissions({ roots: () => roots, rootOf: (id: string) => byId.get(id) ?? null, onChange: () => {}, store: { threadMessageIds: () => [], sendReply: () => ({ replayed: true }), message: () => null } } as unknown as LaunchPermissionContext);
    cleanup.push(() => host.close?.());
    return host;
  };
  const readSoFar = () => new Set(fake.calls.filter((c) => c.method === "GET" && /\/v0\/sessions\/[^/]+\/messages/.test(c.path)).map((c) => c.path.split("/")[3]));
  const first = open();
  await until("some are read", () => readSoFar().size >= 60);
  first.close?.();
  await Bun.sleep(60);
  expect(readSoFar().size).toBeLessThan(N);
  const mark = fake.calls.length;
  open();
  await until("every one is read", () => readSoFar().size === N);
  // Never more than its share between two lists.
  let reads = 0;
  for (const c of fake.calls.slice(mark)) {
    if (c.path.startsWith("/v0/workspaces?") && c.path.includes("offset=0")) reads = 0;
    else if (c.path.includes("/messages")) expect(++reads).toBeLessThanOrEqual(20);
  }
}, 60_000);
