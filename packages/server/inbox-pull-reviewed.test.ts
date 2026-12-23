/**
 * The Reviewed mark on the machine whose window made it (inbox-pull-reviewed.ts). What regresses: a mark lost across a
 * restart or readable by others, a file from before (no `reviewed`, a mark with no head) refused or moved aside, a
 * merged or closed PR keeping its mark (or an open one losing it because a read did not list it), the marks growing
 * without end, the route stamping a newer head its list picked up over the commit the window showed (the row would then
 * say "Reviewed" for a commit the person never saw), and the wire shape the window reads.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxPull } from "@plannotator/core/inbox-types";
import { reviewedLook } from "../inbox/pulls/reviewedMarks";
import { createInboxPullReviewed, createInboxPullReviewedRoute, INBOX_PULL_REVIEWED_FILE, PULL_REVIEWED_KEPT, pullReviewedBodyOf } from "./inbox-pull-reviewed";

// Each test's own folder under the system's temp folder; left in place.
const scratch = () => mkdtempSync(join(tmpdir(), "plannotator-pull-reviewed-"));

const KEY = "github.com/northwind/api#7";
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const at = (iso: string) => new Date(iso);
const pull = (number: number, state: InboxPull["state"]) => ({ key: `github.com/northwind/api#${number}`, state });

describe("the marks a machine keeps", () => {
  test("a mark is kept 0600 with its head across a restart; marking again takes the new head; taking it off forgets it", () => {
    const dataDir = scratch();
    const marks = createInboxPullReviewed(dataDir);
    expect(marks.change({ keys: [KEY], on: true, headOf: () => SHA_A }, at("2026-12-02T10:00:00Z"))).toEqual({ [KEY]: { at: "2026-12-02T10:00:00.000Z", sha: SHA_A } });
    const file = join(dataDir, "inbox", INBOX_PULL_REVIEWED_FILE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(createInboxPullReviewed(dataDir).all()).toEqual({ [KEY]: { at: "2026-12-02T10:00:00.000Z", sha: SHA_A } });

    marks.change({ keys: [KEY], on: true, headOf: () => SHA_B.toUpperCase() }, at("2026-12-02T11:00:00Z"));
    expect(createInboxPullReviewed(dataDir).all()).toEqual({ [KEY]: { at: "2026-12-02T11:00:00.000Z", sha: SHA_B } });

    marks.change({ keys: [KEY], on: false, headOf: () => null }, at("2026-12-02T12:00:00Z"));
    expect(createInboxPullReviewed(dataDir).all()).toEqual({});
  });

  test("a file from before loads: no `reviewed` at all, and a mark with no head (or a head that is no commit)", () => {
    const dataDir = scratch();
    mkdirSync(join(dataDir, "inbox"), { recursive: true });
    const file = join(dataDir, "inbox", INBOX_PULL_REVIEWED_FILE);
    writeFileSync(file, JSON.stringify({ v: 1 }));
    expect(createInboxPullReviewed(dataDir).all()).toEqual({});
    expect(existsSync(file)).toBe(true);

    writeFileSync(file, JSON.stringify({ v: 1, reviewed: { [KEY]: { at: "2026-12-01T09:00:00Z" }, "github.com/northwind/api#8": { at: "2026-12-01T09:00:00Z", sha: "not-a-commit" }, "github.com/northwind/api#9": { sha: SHA_A } } }));
    expect(createInboxPullReviewed(dataDir).all()).toEqual({ [KEY]: { at: "2026-12-01T09:00:00Z", sha: null }, "github.com/northwind/api#8": { at: "2026-12-01T09:00:00Z", sha: null } });
  });

  test("a file that is not one is moved aside, never written over", () => {
    const dataDir = scratch();
    mkdirSync(join(dataDir, "inbox"), { recursive: true });
    const file = join(dataDir, "inbox", INBOX_PULL_REVIEWED_FILE);
    writeFileSync(file, "{ not json");
    const marks = createInboxPullReviewed(dataDir);
    expect(marks.all()).toEqual({});
    expect(existsSync(file)).toBe(false);
    marks.change({ keys: [KEY], on: true, headOf: () => SHA_A }, at("2026-12-02T10:00:00Z"));
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ v: 1, reviewed: { [KEY]: { at: "2026-12-02T10:00:00.000Z", sha: SHA_A } } });
  });

  test("a read that sees a marked PR merged or closed forgets it; one it does not list, or sees open, is kept", () => {
    const dataDir = scratch();
    const marks = createInboxPullReviewed(dataDir);
    const keys = [7, 8, 9, 10].map((n) => `github.com/northwind/api#${n}`);
    marks.change({ keys, on: true, headOf: () => SHA_A }, at("2026-12-02T10:00:00Z"));
    expect(marks.settle([pull(7, "merged"), pull(8, "closed"), pull(9, "open")])).toBe(true);
    expect(Object.keys(createInboxPullReviewed(dataDir).all()).sort()).toEqual([keys[2]!, keys[3]!].sort());
    expect(marks.settle([pull(9, "draft")])).toBe(false);
  });

  test("past the limit the oldest marks go", () => {
    const marks = createInboxPullReviewed(scratch());
    const base = Date.parse("2026-12-01T00:00:00Z");
    for (let i = 0; i <= PULL_REVIEWED_KEPT; i++) marks.change({ keys: [`github.com/northwind/api#${i}`], on: true, headOf: () => null }, new Date(base + i * 1000));
    const all = marks.all();
    expect(Object.keys(all)).toHaveLength(PULL_REVIEWED_KEPT);
    expect(all["github.com/northwind/api#0"]).toBeUndefined();
    expect(all[`github.com/northwind/api#${PULL_REVIEWED_KEPT}`]).toBeDefined();
  });
});

describe("a write's body", () => {
  test("keys (1 to 200) and on are needed; heads are kept only for those keys and only as commits", () => {
    expect(pullReviewedBodyOf({ keys: [KEY, KEY], on: true, heads: { [KEY]: SHA_A.toUpperCase(), "github.com/x/y#1": SHA_B } })).toEqual({ keys: [KEY], on: true, heads: new Map([[KEY, SHA_A]]) });
    expect(pullReviewedBodyOf({ keys: [KEY], on: false, heads: { [KEY]: "nope" } }).heads.size).toBe(0);
    for (const bad of [{ on: true }, { keys: [], on: true }, { keys: [KEY] }, { keys: [KEY], on: "yes" }, { keys: [""], on: true }, { keys: Array.from({ length: 201 }, (_, i) => `k${i}`), on: true }, { keys: [KEY], on: true, heads: [SHA_A] }]) {
      expect(() => pullReviewedBodyOf(bad as Record<string, unknown>)).toThrow();
    }
  });
});

describe("the route", () => {
  const SESSION = "sess_test";
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const routeFor = (dataDir: string, options: { on?: boolean; listed?: Record<string, string> } = {}) =>
    createInboxPullReviewedRoute({
      reviewed: createInboxPullReviewed(dataDir),
      serverSession: SESSION,
      codeReviewOn: () => options.on ?? true,
      headOf: (key) => options.listed?.[key] ?? null,
      readBody: async (req) => (await req.json()) as Record<string, unknown>,
      json,
    }).route;
  const call = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    new Request("http://127.0.0.1:4100/api/inbox/pulls/reviewed", { method: "POST", headers: { "Content-Type": "application/json", Host: "127.0.0.1:4100", ...headers }, body: JSON.stringify({ serverSession: SESSION, ...body }) });
  const url = new URL("http://127.0.0.1:4100/api/inbox/pulls/reviewed");

  test("marks the commit the window showed, not a newer head its list picked up since, so the row reads New commits", async () => {
    // The person read the PR at A; the author pushed B; the server's list has B before the window polled.
    const dataDir = scratch();
    const route = routeFor(dataDir, { listed: { [KEY]: SHA_B } });
    const res = (await route(call({ keys: [KEY], on: true, heads: { [KEY]: SHA_A } }), url))!;
    expect(res.status).toBe(200);
    const body = (await res.json()) as { marked_reviewed: Record<string, { at: string; sha: string | null }> };
    expect(body.marked_reviewed[KEY]!.sha).toBe(SHA_A);
    expect(createInboxPullReviewed(dataDir).all()[KEY]!.sha).toBe(SHA_A);
    // The window's next poll brings B: the row says New commits, not Reviewed.
    expect(reviewedLook(body.marked_reviewed[KEY], SHA_B)).toBe("new_commits");
    expect(reviewedLook(body.marked_reviewed[KEY], SHA_A)).toBe("reviewed");
  });

  test("the server's head only when the window sent none; a PR it does not list takes the window's head; answers every mark", async () => {
    const dataDir = scratch();
    const route = routeFor(dataDir, { listed: { [KEY]: SHA_A } });
    const other = "github.com/northwind/web#3";
    const res = (await route(call({ keys: [KEY, other], on: true, heads: { [other]: SHA_B } }), url))!;
    expect(res.status).toBe(200);
    const body = (await res.json()) as { serverSession: string; marked_reviewed: Record<string, { at: string; sha: string | null }> };
    expect(body.serverSession).toBe(SESSION);
    expect(Object.fromEntries(Object.entries(body.marked_reviewed).map(([key, mark]) => [key, mark.sha]))).toEqual({ [KEY]: SHA_A, [other]: SHA_B });
    expect(typeof body.marked_reviewed[KEY]!.at).toBe("string");

    const off = (await (await route(call({ keys: [KEY], on: false }), url))!.json()) as { marked_reviewed: Record<string, unknown> };
    expect(Object.keys(off.marked_reviewed)).toEqual([other]);
    expect(Object.keys(createInboxPullReviewed(dataDir).all())).toEqual([other]);
  });

  test("refused while Code review is off, from another site, with another session, by another method; another path is not its", async () => {
    const dataDir = scratch();
    expect((await routeFor(dataDir, { on: false })(call({ keys: [KEY], on: true }), url))!.status).toBe(409);
    expect((await routeFor(dataDir)(call({ keys: [KEY], on: true }, { Origin: "http://evil.example" }), url))!.status).toBe(403);
    expect((await routeFor(dataDir)(call({ keys: [KEY], on: true, serverSession: "sess_old" }), url))!.status).toBe(409);
    expect((await routeFor(dataDir)(new Request(url, { method: "GET" }), url))!.status).toBe(405);
    expect(await routeFor(dataDir)(call({ keys: [KEY], on: true }), new URL("http://127.0.0.1:4100/api/inbox/pulls/hidden"))).toBeNull();
    expect(createInboxPullReviewed(dataDir).all()).toEqual({});
  });
});
