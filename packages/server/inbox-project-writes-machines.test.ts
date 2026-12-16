/**
 * A linked computer's project, on two real Inboxes linked both ways (the owner's rule: every Inbox feature works the
 * same on a project of any of the person's linked computers). Rename…, Combine and its Undo, the picture and Delete go
 * through the forward to the machine whose project it is, and the other machine's merged projects show the result.
 * Starts two Inboxes: CI runs it.
 *
 * What this catches: any of the four writes answered 404 by the forward (not on its write table) or by the far door;
 * one landing in the wrong store; a write made while that machine is asleep lost instead of held and applied when it
 * is back; either direction working without the other; `GET /api/inbox/projects?machines=1` leaving out a linked
 * machine's projects or the machine that keeps them.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { startInboxServer } from "./inbox";
import { waitFor } from "../../tests/helpers/inbox-world";

type Json = Record<string, any>;

/** A `tailscale` stand-in that keeps a serve config (as inbox-artifact-pins-machines.test.ts does). */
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

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** A project with a thread in it, as an agent there would make it. */
function project(store: InboxStore, label: string): string {
  const made = store.ensureProject({ name: label, root: `/work/${label}` });
  store.sendMessage({ project_id: made.id, author: { kind: "agent", host: "claude-code", session: `ses_${label}`, name: "Claude Code" }, thread: label, subject: label, body: "Hello" });
  return made.id;
}

describe("a linked computer's project: rename, combine, picture, delete", () => {
  const dirs: string[] = [];
  const sandboxWas = process.env.PLANNOTATOR_TEST_SANDBOX;
  beforeAll(() => {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
  });
  afterAll(() => {
    if (sandboxWas === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
    else process.env.PLANNOTATOR_TEST_SANDBOX = sandboxWas;
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const scratch = (prefix: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    dirs.push(dir);
    return dir;
  };
  const start = (dataDir: string) => startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: scriptedTailscale() });
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const get = async (port: number, path: string) => (await (await fetch(`${at(port)}${path}`)).json()) as Json;
  let keys = 0;
  /** A press in this Inbox's window on another machine's project: through the forward, keyed as the window keys it. */
  const there = async (port: number, machine: string, projectId: string, action: string, body: Json) => {
    const health = await get(port, "/api/inbox/health");
    return fetch(`${at(port)}/api/inbox/m/${machine}/projects/${projectId}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: health.serverSession, idempotency_key: `window-project-${++keys}`, ...body }),
    });
  };
  /** The merged projects one Inbox reads: each id with its name and the machine that keeps it. */
  const merged = async (port: number) => new Map(((await get(port, "/api/inbox/projects?machines=1")).projects as Json[]).map((p) => [p.id as string, { name: p.name as string, machine: p.machine as string }]));
  const pictureThere = async (port: number, machine: string, projectId: string) => (await fetch(`${at(port)}/api/inbox/m/${machine}/projects/${projectId}/picture`)).status;

  test("each write from either machine lands on the project's own machine; asleep, it is held and lands when that machine is back", async () => {
    const dataA = scratch("plannotator-project-writes-a-");
    const dataB = scratch("plannotator-project-writes-b-");
    const a = await start(dataA);
    let b = await start(dataB);
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) });
      expect(linked.status).toBe(201);
      const bId = (JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const aId = (JSON.parse(readFileSync(join(dataB, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;

      const onA = { web: project(a.store, "a-web"), api: project(a.store, "a-api"), old: project(a.store, "a-old") };
      const onB = { web: project(b.store, "b-web"), api: project(b.store, "b-api"), old: project(b.store, "b-old") };
      await waitFor("B's projects on A", async () => (await merged(a.port)).get(onB.old)?.machine === bId, 15_000);
      await waitFor("A's projects on B", async () => (await merged(b.port)).get(onA.old)?.machine === aId, 15_000);
      expect((await merged(a.port)).get(onA.web)?.machine).toBe((await get(a.port, "/api/inbox/projects?machines=1")).self);

      // Both directions, the far machine online: each write lands in the project's own store, and the other side sees it.
      for (const [here, far, farId, ids, label] of [[a, b, bId, onB, "b"], [b, a, aId, onA, "a"]] as const) {
        expect((await there(here.port, farId, ids.web, "name", { name: `${label} renamed` })).status).toBe(200);
        expect(far.store.project(ids.web)?.display_name).toBe(`${label} renamed`);
        expect((await merged(here.port)).get(ids.web)).toEqual({ name: `${label} renamed`, machine: farId });

        expect((await there(here.port, farId, ids.api, "combine", { into: ids.web })).status).toBe(200);
        expect(far.store.canonicalProjectId(ids.api)).toBe(ids.web);
        expect((await merged(here.port)).has(ids.api)).toBe(false);
        // Undo.
        expect((await there(here.port, farId, ids.api, "combine", { into: null })).status).toBe(200);
        expect(far.store.canonicalProjectId(ids.api)).toBe(ids.api);

        expect(await pictureThere(here.port, farId, ids.web)).toBe(204);
        expect((await there(here.port, farId, ids.web, "picture", { picture: PNG })).status).toBe(200);
        expect(await pictureThere(here.port, farId, ids.web)).toBe(200);

        expect((await there(here.port, farId, ids.old, "delete", {})).status).toBe(200);
        expect(far.store.project(ids.old)).toBeNull();
      }

      // B asleep: each write from A is held (202), then lands when B is back.
      b.stop();
      await waitFor("B offline on A", async () => ((await get(a.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === bId)?.state === "offline", 30_000);
      expect((await there(a.port, bId, onB.web, "name", { name: null })).status).toBe(202);
      expect((await there(a.port, bId, onB.api, "combine", { into: onB.web })).status).toBe(202);
      expect((await there(a.port, bId, onB.web, "picture", { picture: null })).status).toBe(202);
      b = await start(dataB);
      await waitFor("the held Reset name on B", () => b.store.project(onB.web)?.display_name === undefined, 45_000);
      await waitFor("the held combine on B", () => b.store.canonicalProjectId(onB.api) === onB.web, 45_000);
      await waitFor("the held picture removal on B", async () => (await pictureThere(a.port, bId, onB.web)) === 204, 45_000);
      await waitFor("the rename on A's merged projects", async () => (await merged(a.port)).get(onB.web)?.name === "b-web", 15_000);

      // And a held delete.
      const doomed = project(b.store, "b-doomed");
      await waitFor("B's new project on A", async () => (await merged(a.port)).has(doomed), 15_000);
      b.stop();
      await waitFor("B offline on A again", async () => ((await get(a.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === bId)?.state === "offline", 30_000);
      expect((await there(a.port, bId, doomed, "delete", {})).status).toBe(202);
      b = await start(dataB);
      await waitFor("the held delete on B", () => b.store.project(doomed) === null, 45_000);
    } finally {
      a.stop();
      b.stop();
    }
  }, 240_000);
});
