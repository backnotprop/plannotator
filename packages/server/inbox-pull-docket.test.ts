/**
 * The docket on the machine whose window changed it (inbox-pull-docket.ts). What regresses: the docket lost across a
 * restart or readable by others, a file from before refused or written over, a merged or closed PR staying in it, an
 * open one leaving because a read failed or was cut short (it did not list it), the docket growing without end, and the
 * route's guards and wire shape.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxPull } from "@plannotator/core/inbox-types";
import { createInboxPullDocket, createInboxPullDocketRoute, INBOX_PULL_DOCKET_FILE, PULL_DOCKET_KEPT, pullDocketBodyOf } from "./inbox-pull-docket";

// Each test's own folder under the system's temp folder; left in place.
const scratch = () => mkdtempSync(join(tmpdir(), "plannotator-pull-docket-"));

const KEY = "github.com/harbor/api#7";
const at = (iso: string) => new Date(iso);
const pull = (number: number, state: InboxPull["state"]) => ({ key: `github.com/harbor/api#${number}`, state });

describe("the docket a machine keeps", () => {
  test("put in, kept 0600 across a restart; put in again keeps its first time; taken out is gone", () => {
    const dataDir = scratch();
    const docket = createInboxPullDocket(dataDir);
    expect(docket.change({ keys: [KEY], on: true }, at("2026-12-02T10:00:00Z"))).toEqual({ [KEY]: { at: "2026-12-02T10:00:00.000Z" } });
    const file = join(dataDir, "inbox", INBOX_PULL_DOCKET_FILE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(createInboxPullDocket(dataDir).all()).toEqual({ [KEY]: { at: "2026-12-02T10:00:00.000Z" } });

    docket.change({ keys: [KEY], on: true }, at("2026-12-02T11:00:00Z"));
    expect(createInboxPullDocket(dataDir).all()).toEqual({ [KEY]: { at: "2026-12-02T10:00:00.000Z" } });

    docket.change({ keys: [KEY], on: false }, at("2026-12-02T12:00:00Z"));
    expect(createInboxPullDocket(dataDir).all()).toEqual({});
  });

  test("no file, a file with no `docket`, and an entry that is not one load as what they hold", () => {
    const dataDir = scratch();
    expect(createInboxPullDocket(dataDir).all()).toEqual({});
    mkdirSync(join(dataDir, "inbox"), { recursive: true });
    const file = join(dataDir, "inbox", INBOX_PULL_DOCKET_FILE);
    writeFileSync(file, JSON.stringify({ v: 1 }));
    expect(createInboxPullDocket(dataDir).all()).toEqual({});
    expect(existsSync(file)).toBe(true);

    writeFileSync(file, JSON.stringify({ v: 1, docket: { [KEY]: { at: "2026-12-01T09:00:00Z" }, "github.com/harbor/api#8": { at: "not a time" }, "github.com/harbor/api#9": true } }));
    expect(createInboxPullDocket(dataDir).all()).toEqual({ [KEY]: { at: "2026-12-01T09:00:00Z" } });
  });

  test("a file that is not one is moved aside, never written over", () => {
    const dataDir = scratch();
    mkdirSync(join(dataDir, "inbox"), { recursive: true });
    const file = join(dataDir, "inbox", INBOX_PULL_DOCKET_FILE);
    writeFileSync(file, "{ not json");
    const docket = createInboxPullDocket(dataDir);
    expect(docket.all()).toEqual({});
    expect(existsSync(file)).toBe(false);
    docket.change({ keys: [KEY], on: true }, at("2026-12-02T10:00:00Z"));
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ v: 1, docket: { [KEY]: { at: "2026-12-02T10:00:00.000Z" } } });
  });

  test("a read that sees a PR merged or closed takes it out; a failed or cut-short read (it is not listed) and an open one keep it", () => {
    const dataDir = scratch();
    const docket = createInboxPullDocket(dataDir);
    const keys = [7, 8, 9, 10].map((n) => `github.com/harbor/api#${n}`);
    docket.change({ keys, on: true }, at("2026-12-02T10:00:00Z"));
    // A host that failed lists nothing: nothing leaves.
    expect(docket.settle([])).toBe(false);
    // A list cut short names only some of them, open: nothing leaves.
    expect(docket.settle([pull(9, "open"), pull(10, "draft")])).toBe(false);
    expect(Object.keys(createInboxPullDocket(dataDir).all()).sort()).toEqual([...keys].sort());
    expect(docket.settle([pull(7, "merged"), pull(8, "closed"), pull(9, "open")])).toBe(true);
    expect(Object.keys(createInboxPullDocket(dataDir).all()).sort()).toEqual([keys[2]!, keys[3]!].sort());
  });

  test("a thread's stored PR record settles only when it was read after the PR went in (a reopened PR stays)", () => {
    const dataDir = scratch();
    const docket = createInboxPullDocket(dataDir);
    docket.change({ keys: [KEY], on: true }, at("2026-12-02T10:00:00Z"));
    // Read closed before the PR was reopened and put in: the record is old news, the PR stays, read after read.
    expect(docket.settle([{ key: KEY, state: "closed", seen_at: "2026-12-01T08:00:00Z" }])).toBe(false);
    expect(docket.settle([{ key: KEY, state: "closed", seen_at: "2026-12-02T10:00:00Z" }])).toBe(false);
    // Never read: nothing known.
    expect(docket.settle([{ key: KEY, state: "closed", seen_at: null }])).toBe(false);
    expect(Object.keys(createInboxPullDocket(dataDir).all())).toEqual([KEY]);
    // Read after it went in, merged or closed: it leaves.
    expect(docket.settle([{ key: KEY, state: "merged", seen_at: "2026-12-02T11:00:00Z" }])).toBe(true);
    expect(createInboxPullDocket(dataDir).all()).toEqual({});
  });

  test("past the limit the oldest go", () => {
    const docket = createInboxPullDocket(scratch());
    const base = Date.parse("2026-12-01T00:00:00Z");
    for (let i = 0; i <= PULL_DOCKET_KEPT; i++) docket.change({ keys: [`github.com/harbor/api#${i}`], on: true }, new Date(base + i * 1000));
    const all = docket.all();
    expect(Object.keys(all)).toHaveLength(PULL_DOCKET_KEPT);
    expect(all["github.com/harbor/api#0"]).toBeUndefined();
    expect(all[`github.com/harbor/api#${PULL_DOCKET_KEPT}`]).toBeDefined();
  });
});

describe("a write's body", () => {
  test("keys (1 to 200, each once) and on are needed", () => {
    expect(pullDocketBodyOf({ keys: [KEY, KEY], on: true })).toEqual({ keys: [KEY], on: true });
    for (const bad of [{ on: true }, { keys: [], on: true }, { keys: [KEY] }, { keys: [KEY], on: "yes" }, { keys: [""], on: true }, { keys: Array.from({ length: 201 }, (_, i) => `k${i}`), on: true }]) {
      expect(() => pullDocketBodyOf(bad as Record<string, unknown>)).toThrow();
    }
  });
});

describe("the route", () => {
  const SESSION = "sess_test";
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const routeFor = (dataDir: string, on = true) =>
    createInboxPullDocketRoute({ docket: createInboxPullDocket(dataDir), serverSession: SESSION, codeReviewOn: () => on, readBody: async (req) => (await req.json()) as Record<string, unknown>, json }).route;
  const call = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    new Request("http://127.0.0.1:4100/api/inbox/pulls/docket", { method: "POST", headers: { "Content-Type": "application/json", Host: "127.0.0.1:4100", ...headers }, body: JSON.stringify({ serverSession: SESSION, ...body }) });
  const url = new URL("http://127.0.0.1:4100/api/inbox/pulls/docket");

  test("puts PRs in and takes them out, answering the whole docket", async () => {
    const dataDir = scratch();
    const route = routeFor(dataDir);
    const other = "github.com/harbor/web#3";
    const res = (await route(call({ keys: [KEY, other], on: true }), url))!;
    expect(res.status).toBe(200);
    const body = (await res.json()) as { serverSession: string; docket: Record<string, { at: string }> };
    expect(body.serverSession).toBe(SESSION);
    expect(Object.keys(body.docket).sort()).toEqual([KEY, other].sort());
    expect(typeof body.docket[KEY]!.at).toBe("string");

    const out = (await (await route(call({ keys: [KEY], on: false }), url))!.json()) as { docket: Record<string, unknown> };
    expect(Object.keys(out.docket)).toEqual([other]);
    expect(Object.keys(createInboxPullDocket(dataDir).all())).toEqual([other]);
  });

  test("refused while Code review is off, from another site, with another session, by another method; another path is not its", async () => {
    const dataDir = scratch();
    expect((await routeFor(dataDir, false)(call({ keys: [KEY], on: true }), url))!.status).toBe(409);
    expect((await routeFor(dataDir)(call({ keys: [KEY], on: true }, { Origin: "http://evil.example" }), url))!.status).toBe(403);
    expect((await routeFor(dataDir)(call({ keys: [KEY], on: true, serverSession: "sess_old" }), url))!.status).toBe(409);
    expect((await routeFor(dataDir)(new Request(url, { method: "GET" }), url))!.status).toBe(405);
    expect(await routeFor(dataDir)(call({ keys: [KEY], on: true }), new URL("http://127.0.0.1:4100/api/inbox/pulls/reviewed"))).toBeNull();
    expect(createInboxPullDocket(dataDir).all()).toEqual({});
  });
});
