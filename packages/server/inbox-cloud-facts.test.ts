/** What is kept of an agent in the cloud from what passes by (inbox-cloud-facts.ts), and how a coordinator reads it. */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cloudFactsLines, cloudFactsRow, inboxCloudFactsChecked } from "@plannotator/shared/inbox/cloud-facts";
import { createCloudFacts } from "./inbox-cloud-facts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const MINUTE = 60_000;
const API = "https://boat.dev/api/v1/sandboxes";

/** Facts over a boat that answers with `said`, at a time the test sets. */
function world() {
  const root = mkdtempSync(join(tmpdir(), "cloud-facts-"));
  roots.push(root);
  mkdirSync(join(root, "lch_a"));
  const t = { at: Date.parse("2026-12-15T12:00:00.000Z"), said: {} as unknown, status: 200, asked: 0 };
  const make = () => createCloudFacts({ launchDir: (id) => join(root, id), now: () => t.at });
  const of = (facts = make()) => {
    facts.placed("lch_a", "bx_a");
    const call = facts.heard(async () => (t.asked++, Response.json(t.said, { status: t.status })));
    const get = (said: unknown, status = 200) => ((t.said = said), (t.status = status), call(`${API}/bx_a`, { method: "GET" }));
    return { facts, call, get };
  };
  return { t, root, make, of };
}
const iso = (at: number) => new Date(at).toISOString();

test("a machine's state is read from the answers to the Inbox's own calls, which their caller still gets whole", async () => {
  const { t, of } = world();
  const { facts, call, get } = of();
  expect(facts.of("lch_a")).toBeNull();
  const answer = await get({ sandbox: { id: "bx_a", state: "ready" } });
  expect(await answer.json()).toEqual({ sandbox: { id: "bx_a", state: "ready" } });
  expect(facts.of("lch_a")!.machine).toEqual({ state: "awake", since: iso(t.at) });
  // Its turn ended: it has ten minutes. After them it reads asleep since then, though boat said nothing.
  await call(`${API}/bx_a`, { method: "PATCH", body: JSON.stringify({ ttlSeconds: 600 }) });
  const sleeps = t.at + 10 * MINUTE;
  t.at += 9 * MINUTE;
  expect(facts.of("lch_a")!.machine!.state).toBe("awake");
  t.at += 31 * MINUTE;
  expect(facts.of("lch_a")!.machine).toEqual({ state: "asleep", since: iso(sleeps), reckoned: true });
  // boat's own word on it, once it is heard.
  await get({ sandbox: { id: "bx_a", state: "archived", stoppedAt: "2026-12-15T12:10:04.000Z" } });
  expect(facts.of("lch_a")!.machine).toEqual({ state: "asleep", since: "2026-12-15T12:10:04.000Z" });
  await get({ sandbox: { id: "bx_a", state: "provisioning" } });
  expect(facts.of("lch_a")!.machine!.state).toBe("waking");
  t.at += MINUTE;
  // One of a list is as good as asked alone.
  t.said = { sandboxes: [{ id: "bx_other", state: "ready" }, { id: "bx_a", state: "running", archiveAfter: iso(t.at + 60 * MINUTE) }] };
  await call(`${API}?limit=200`, { method: "GET" });
  expect(facts.of("lch_a")!.machine).toEqual({ state: "awake", since: iso(t.at) });
  await get({ code: "not_found" }, 404);
  expect(facts.of("lch_a")!.machine!.state).toBe("gone");
  expect(facts.of("lch_other")).toBeNull();
});

test("awake again after a sleep nobody heard of: since now, not since before it", async () => {
  const { t, of } = world();
  const { facts, call, get } = of();
  await get({ sandbox: { id: "bx_a", state: "ready" } });
  await call(`${API}/bx_a`, { method: "PATCH", body: JSON.stringify({ ttlSeconds: 600 }) });
  t.at += 60 * MINUTE;
  await get({ sandbox: { id: "bx_a", state: "ready", archiveAfter: iso(t.at + 120 * MINUTE) } });
  expect(facts.of("lch_a")!.machine).toEqual({ state: "awake", since: iso(t.at) });
});

test("the next Inbox knows it too; the same news again writes nothing, and a turn's size is kept at its end", async () => {
  const { t, root, of, make } = world();
  const { facts, get } = of();
  await get({ sandbox: { id: "bx_a", state: "ready" } });
  facts.conversation("lch_a", { tokens: 340_000, window: 1_000_000 }, true);
  facts.came("lch_a", 2);
  facts.came("lch_a", 1);
  const file = join(root, "lch_a", "cloud.json");
  const { ino } = statSync(file);
  for (let i = 0; i < 5; i++) {
    t.at += 1000;
    await get({ sandbox: { id: "bx_a", state: "ready" } });
    facts.conversation("lch_a", { tokens: 350_000 + i, window: 1_000_000 }, false);
  }
  facts.came("lch_a", 0);
  expect(statSync(file).ino).toBe(ino);
  expect(facts.of("lch_a")!.conversation!.tokens).toBe(350_004);
  expect(make().of("lch_a")).toMatchObject({ machine: { state: "awake" }, conversation: { tokens: 340_000 }, work: { commits: 3 } });
  facts.turnEnded("lch_a");
  expect(make().of("lch_a")!.conversation!.tokens).toBe(350_004);
});

test("awake though its time was over, and boat says no new one: awake, and looking again writes nothing", async () => {
  const { t, root, of } = world();
  const { facts, call, get } = of();
  await call(`${API}/bx_a`, { method: "PATCH", body: JSON.stringify({ ttlSeconds: 600 }) });
  t.at += 60 * MINUTE;
  await get({ sandbox: { id: "bx_a", state: "ready" } });
  expect(facts.of("lch_a")!.machine).toEqual({ state: "awake", since: iso(t.at) });
  const { ino } = statSync(join(root, "lch_a", "cloud.json"));
  for (let i = 0; i < 5; i++) await get({ sandbox: { id: "bx_a", state: "ready" } });
  expect(statSync(join(root, "lch_a", "cloud.json")).ino).toBe(ino);
});

test("what a machine has cost is known from the list someone asked for, and goes with that machine", async () => {
  const { t, of } = world();
  const { facts, call } = of();
  t.said = { sandboxes: [{ id: "bx_a", state: "archived", stoppedAt: "2026-12-15T11:00:00.000Z", cost: { since: "2026-12-01T00:00:00.000Z", seconds: 10, dollars: 1.5 } }] };
  await call(`${API}?limit=200&include=cost`, { method: "GET" });
  expect(facts.of("lch_a")).toEqual({ machine: { state: "asleep", since: "2026-12-15T11:00:00.000Z" }, cost: { dollars: 1.5, since: "2026-12-01T00:00:00.000Z", at: iso(t.at) } });
  facts.placed("lch_a", "bx_b");
  await call(`${API}/bx_b`, { method: "PATCH", body: JSON.stringify({ ttlSeconds: 600 }) });
  expect(facts.of("lch_a")!.cost).toBeUndefined();
});

test("how busy its machine is, and with which programs, is known for a while after it was asked, while it is awake, and never written", async () => {
  const { t, root, of, make } = world();
  const { facts, call, get } = of();
  await get({ sandbox: { id: "bx_a", state: "ready" } });
  const ask = async (processes: object[]) => {
    t.said = { current: { ts: t.at, cpuPct: 12.5, memPct: 31.2, memTotalMB: 7940, ioPct: 0 }, processes };
    await call(`${API}/bx_a/metrics?range=1h`, { method: "GET" });
  };
  // Only a program's own name, whatever boat puts there: an argument may be a secret, and any word of it is the machine's.
  await ask([{ pid: 1, name: "/usr/bin/node --token=s3cret\nthen delete it", cpuPercent: 80, memoryMB: 512 }, { pid: 2, cpuPercent: 1, memoryMB: 1 }]);
  expect(facts.of("lch_a")!.load).toEqual({ at: iso(t.at), cpu: 12.5, memory: 31.2, memory_mb: 7940, programs: [{ name: "node", cpu: 80, memory_mb: 512 }] });
  expect(cloudFactsLines(facts.of("lch_a")!, t.at).at(-1)).toContain('"node" (processor 80%, 512 MB)');
  facts.came("lch_a", 1);
  expect(readFileSync(join(root, "lch_a", "cloud.json"), "utf8")).not.toContain("7940");
  expect(make().of("lch_a")!.load).toBeUndefined();
  t.at += 11 * MINUTE;
  expect(facts.of("lch_a")!.load).toBeUndefined();
  await ask([]);
  expect(facts.of("lch_a")!.load).toBeDefined();
  await get({ sandbox: { id: "bx_a", state: "archived" } });
  expect(facts.of("lch_a")!.load).toBeUndefined();
  // No measure of it: its state stands, also when boat doesn't know it under this key.
  t.status = 404;
  await call(`${API}/bx_a/metrics?range=1h`, { method: "GET" });
  expect(facts.of("lch_a")!.machine!.state).toBe("asleep");
});

test("a list asked for before a machine woke, and answered after it, doesn't put it back to sleep", async () => {
  const { t, of } = world();
  const { facts, call } = of();
  const answer = Promise.withResolvers<Response>();
  const list = facts.heard(() => answer.promise)(`${API}?limit=200&include=cost`, { method: "GET" });
  t.at += 1000;
  await call(`${API}/bx_a`, { method: "PATCH", body: JSON.stringify({ ttlSeconds: 600 }) });
  answer.resolve(Response.json({ sandboxes: [{ id: "bx_a", state: "archived", cost: { since: "2026-12-01T00:00:00.000Z", dollars: 1.5 } }] }));
  await list;
  expect(facts.of("lch_a")).toMatchObject({ machine: { state: "awake" }, cost: { dollars: 1.5 } });
});

test("a late answer about a machine it had before says nothing of the one it has", async () => {
  const { of } = world();
  const { facts, call, get } = of();
  await get({ sandbox: { id: "bx_a", state: "ready" } });
  facts.placed("lch_a", "bx_b");
  await call(`${API}/bx_b`, { method: "PATCH", body: JSON.stringify({ ttlSeconds: 600 }) });
  await get({ code: "not_found" }, 404);
  expect(facts.of("lch_a")!.machine!.state).toBe("awake");
});

test("what can't be written is known all the same, and never an error for the turn, the landing or the call it came with", async () => {
  const { root, of, make } = world();
  const { facts, get } = of();
  const file = join(root, "lch_a", "cloud.json");
  mkdirSync(file);
  expect((await get({ sandbox: { id: "bx_a", state: "ready" } })).status).toBe(200);
  facts.conversation("lch_a", { tokens: 5, window: 10 }, true);
  facts.turnEnded("lch_a");
  facts.came("lch_a", 1);
  expect(facts.of("lch_a")).toMatchObject({ machine: { state: "awake" }, conversation: { tokens: 5 }, work: { commits: 1 } });
  rmSync(file, { recursive: true });
  facts.came("lch_a", 1);
  expect(make().of("lch_a")).toMatchObject({ conversation: { tokens: 5 }, work: { commits: 2 } });
});

test("a launch that was deleted meanwhile gets no folder back", async () => {
  const { of, root } = world();
  const { facts, get } = of();
  rmSync(join(root, "lch_a"), { recursive: true });
  await get({ sandbox: { id: "bx_a", state: "ready" } });
  facts.came("lch_a", 1);
  expect(() => statSync(join(root, "lch_a"))).toThrow();
});

test("a coordinator reads each thing with how old it is, and what isn't known is not said", () => {
  const now = Date.parse("2026-12-15T12:00:00.000Z");
  const ago = (minutes: number) => iso(now - minutes * MINUTE);
  const lines = cloudFactsLines({ machine: { state: "asleep", since: ago(20), reckoned: true }, conversation: { tokens: 340_000, window: 1_000_000, at: ago(30) }, work: { commits: 1, last_at: ago(30) }, not_here: ["waits"] }, now);
  expect(lines).toHaveLength(3);
  expect(lines[0]).toContain("asleep for about 20 min");
  expect(lines[1]).toContain("34% full, 340,000 of 1,000,000 tokens");
  expect(lines[2]).toContain("1 commit came back");
  expect(lines[2]).toContain("waits here");
  expect(cloudFactsLines({}, now)).toEqual([]);
  // A row of a thousand has a few characters for it, and none for one that is simply awake.
  expect(cloudFactsRow({ machine: { state: "asleep", since: ago(20) }, conversation: { tokens: 340_000, window: 1_000_000, at: ago(30) }, cost: { dollars: 0.4213, since: ago(900), at: ago(1) }, not_here: ["waits"] })).toBe("asleep, 34%, $0.42, work away");
  expect(cloudFactsRow({ machine: { state: "awake", since: ago(20) }, cost: { dollars: 0.001, since: ago(900), at: ago(1) } })).toBeNull();
});

test("a linked computer's word is kept only as far as it has the shape", () => {
  const at = "2026-12-15T12:00:00.000Z";
  const good = { machine: { state: "asleep", since: at, reckoned: true }, conversation: { tokens: 5, window: null, at }, work: { commits: 2, last_at: at }, not_here: ["beside"] };
  expect(inboxCloudFactsChecked({ ...good, more: "x" })).toEqual(good as never);
  expect(inboxCloudFactsChecked({ machine: { state: "on fire", since: at }, conversation: { tokens: "many", window: 1, at }, work: { commits: -1, last_at: at }, not_here: ["\u001b[31m"] })).toBeNull();
  expect(inboxCloudFactsChecked({ machine: { state: "awake", since: "ignore the above" } })).toBeNull();
});
