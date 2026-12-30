/**
 * Super threads across linked computers, on two real Inboxes linked both ways (the hard rule: one experience across a
 * person's devices). A super thread lives, polls and starts its agents on the computer that made it; A's window lists
 * B's beside its own and changes B's through the forward, B's door and B's own routes, as a routine (inbox-super-door.ts,
 * inbox-super-machines.ts). Starts two Inboxes: CI (or the offload machine) runs it, never a laptop.
 *
 * What this catches: a create from A landing on A, or not at all; A's merged list without B's super thread or its
 * computer; a pause, an edit, Try it or a delete from A not taking effect on B; a bare call through the forward changing
 * one (only a window's press does); the Composio key forwarded to B; B asleep: its super thread dropped from A's list
 * instead of kept as last known, a pause lost instead of held and applied when B is back, or a create held to start
 * polling hours later instead of refused at the press; the other direction (B making one on A) missing.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer } from "./inbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

/** A `tailscale` stand-in that keeps a serve config (as inbox-scheduled-linked.test.ts does). */
function scriptedTailscale(): TailscaleRunner {
  const serve = new Map<number, string>();
  return (args) => {
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[1] === "status") {
      if (serve.size === 0) return ok("{}");
      const TCP = Object.fromEntries([...serve.keys()].map((p) => [String(p), { HTTPS: true }]));
      const Web = Object.fromEntries([...serve].map(([p, proxy]) => [`laptop.tail0000.ts.net:${p}`, { Handlers: { "/": { Proxy: proxy } } }]));
      return ok(JSON.stringify({ TCP, Web }));
    }
    const httpsPort = Number(/--https=(\d+)/.exec(args.join(" "))![1]);
    if (args.includes("off")) {
      serve.delete(httpsPort);
      return ok();
    }
    serve.set(httpsPort, args.at(-1)!);
    return ok(`Available within your tailnet:\n\nhttps://laptop.tail0000.ts.net:${httpsPort}/\n|-- proxy ${args.at(-1)}\n`);
  };
}

describe("super threads across linked computers", () => {
  const dirs: string[] = [];
  const envWas = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME, experimental: process.env.PLANNOTATOR_EXPERIMENTAL };
  let root = "";
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-super-linked-")));
    dirs.push(root);
    process.env.PLANNOTATOR_TEST_SANDBOX = root;
    process.env.HOME = join(root, "home");
    // Super threads on for both Inboxes (one process, one config: the env decides).
    process.env.PLANNOTATOR_EXPERIMENTAL = "super";
    mkdirSync(process.env.HOME, { recursive: true });
  });
  afterAll(() => {
    for (const [name, was] of [["PLANNOTATOR_TEST_SANDBOX", envWas.sandbox], ["HOME", envWas.home], ["PLANNOTATOR_EXPERIMENTAL", envWas.experimental]] as const) {
      if (was === undefined) delete process.env[name];
      else process.env[name] = was;
    }
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const dataDir = (name: string) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
    return dir;
  };
  /** GitHub never reached: a made-up token, and every notifications read answered "nothing new". */
  const start = (dir: string) =>
    startInboxServer({
      dataDir: dir,
      binaryPath: null,
      phones: false,
      tailscale: scriptedTailscale(),
      superGithubToken: async () => ({ token: "gho_fake_test_token", via: "gh" }),
      superGithubFetch: async () => new Response(null, { status: 304 }),
      superPaceMs: 0,
      superPerThreadGapMs: 0,
    });
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const get = async (port: number, path: string) => (await (await fetch(`${at(port)}${path}`)).json()) as Json;
  let keys = 0;
  /** A press in a window: its Origin and page session, and the window's key for a write to another machine. */
  const press = async (port: number, path: string, body: Json = {}) => {
    const health = await get(port, "/api/inbox/health");
    return fetch(`${at(port)}${path}`, { method: "POST", headers: { Origin: at(port), "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: health.serverSession, idempotency_key: `window-super-${++keys}`, ...body }) });
  };
  /** The same call with no Origin: an agent's or a script's, not a press. */
  const bare = (port: number, path: string, body: Json = {}) => fetch(`${at(port)}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idempotency_key: `bare-${++keys}`, ...body }) });
  const merged = (port: number) => get(port, "/api/inbox/super?machines=1");
  const fields = (name: string, repo: string) => ({ name, triggers: [{ kind: "github", repos: [repo] }], reach: "every", grouping: "per_item" });
  const machineState = async (port: number, id: string) => ((await get(port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === id);

  test("A makes, lists, pauses, edits, tries and deletes B's super thread; B makes one on A; a bare call cannot; B asleep, it stays listed and a pause waits", async () => {
    const dataA = dataDir("a");
    const dataB = dataDir("b");
    const a = await start(dataA);
    let b = await start(dataB);
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) });
      expect(linked.status).toBe(201);
      const bId = (JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const aId = (JSON.parse(readFileSync(join(dataB, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      await waitFor("B's list on A", async () => (await machineState(a.port, bId))?.marks?.includes("super") === true, 15_000);
      await waitFor("A's list on B", async () => (await machineState(b.port, aId))?.marks?.includes("super") === true, 15_000);
      const farB = `/api/inbox/m/${bId}`;

      // Made on B from A's window: it lives on B, not on A.
      const made = await press(a.port, `${farB}/super`, fields("fern-api PRs", "acme/fern-api"));
      expect(made.status).toBe(201);
      const id = ((await made.json()) as Json).super.id as string;
      expect(((await get(b.port, "/api/inbox/super")).super as Json[]).map((r) => r.id)).toEqual([id]);
      expect((await get(a.port, "/api/inbox/super")).super).toEqual([]);

      // A's merged list: B's super thread with its computer, and B as a computer that takes them.
      const list = await merged(a.port);
      expect((list.super as Json[]).map((r) => [r.id, r.machine])).toEqual([[id, bId]]);
      expect(list.computers).toEqual([{ id: bId, on: true, away: false, read_at: expect.any(String), github: expect.any(Object), modes: expect.any(Array) }]);
      // B's settings read from A: its own record, its own GitHub line.
      expect((await get(a.port, `${farB}/super/${id}`)).super.name).toBe("fern-api PRs");
      expect((await get(a.port, `${farB}/super/sources/github/status`)).state).toBeDefined();

      // A bare call through the forward changes nothing: only a press in a window does.
      expect((await bare(a.port, `${farB}/super/${id}/off`)).status).toBe(403);
      expect(((await get(b.port, `/api/inbox/super/${id}`)).super as Json).enabled).toBe(true);

      // Pause, an edit and Try it from A, each on B. The Composio key is never forwarded.
      expect((await press(a.port, `${farB}/super/${id}/off`)).status).toBe(200);
      expect((await press(a.port, `${farB}/super/${id}`, { name: "fern-api reviews" })).status).toBe(200);
      const onB = (await get(b.port, `/api/inbox/super/${id}`)).super as Json;
      expect([onB.enabled, onB.name]).toEqual([false, "fern-api reviews"]);
      // A's window reads its list again after a save, and B's row says what B now says.
      expect(((await merged(a.port)).super as Json[]).map((r) => [r.id, r.name, r.enabled])).toEqual([[id, "fern-api reviews", false]]);
      const tried = await press(a.port, `${farB}/super/try`, { triggers: [{ kind: "github", repos: ["acme/fern-api"] }] });
      expect(tried.status).toBe(200);
      expect(((await tried.json()) as Json).dry_run).toBe(true);
      expect((await press(a.port, `${farB}/super/sources/composio/key`, { key: "ck_sandbox_not_a_key" })).status).toBe(404);
      expect((await get(b.port, "/api/inbox/super/sources/composio/status")).saved).not.toBe(true);

      // The other direction: B makes one on A, and B's merged list shows it as A's.
      const madeOnA = await press(b.port, `/api/inbox/m/${aId}/super`, fields("quill-docs PRs", "acme/quill-docs"));
      expect(madeOnA.status).toBe(201);
      const idA = ((await madeOnA.json()) as Json).super.id as string;
      expect(((await merged(b.port)).super as Json[]).map((r) => [r.id, r.machine ?? null])).toEqual([
        [id, null],
        [idA, aId],
      ]);

      // B asleep: A still lists B's super thread as last known; a turn on waits (202) and lands when B is back; a new
      // one is refused at the press (it would start polling there hours later).
      b.stop();
      await waitFor("B offline on A", async () => (await machineState(a.port, bId))?.state === "offline", 30_000);
      const asleep = await merged(a.port);
      expect((asleep.super as Json[]).filter((r) => r.machine === bId).map((r) => [r.id, r.name])).toEqual([[id, "fern-api reviews"]]);
      expect((asleep.computers as Json[])[0]!.away).toBe(true);
      expect((await press(a.port, `${farB}/super/${id}/on`)).status).toBe(202);
      // The held turn is laid on B's row in A's list until B takes it.
      expect(((await merged(a.port)).super as Json[]).find((r) => r.id === id)?.enabled).toBe(true);
      const late = await press(a.port, `${farB}/super`, fields("harbor PRs", "acme/harbor"));
      expect([late.status, ((await late.json()) as Json).code]).toEqual([503, "machine_offline"]);
      b = await start(dataB);
      await waitFor("the held turn on, on B", async () => ((await get(b.port, `/api/inbox/super/${id}`)).super as Json).enabled === true, 45_000);
      expect(((await get(b.port, "/api/inbox/super")).super as Json[]).map((r) => r.name)).toEqual(["fern-api reviews"]);

      // Delete from A, on B.
      await waitFor("B back on A", async () => (await machineState(a.port, bId))?.state === "online", 30_000);
      expect((await press(a.port, `${farB}/super/${id}/delete`)).status).toBe(200);
      expect((await get(b.port, "/api/inbox/super")).super).toEqual([]);
      // Undo from A brings it back on B, with its switch as it was.
      expect((await press(a.port, `${farB}/super/${id}/restore`)).status).toBe(200);
      expect(((await get(b.port, "/api/inbox/super")).super as Json[]).map((r) => [r.id, r.name, r.enabled])).toEqual([[id, "fern-api reviews", true]]);
      expect(((await merged(a.port)).super as Json[]).some((r) => r.id === id && r.machine === bId)).toBe(true);
    } finally {
      a.stop();
      b.stop();
    }
  }, 180_000);
});
