/**
 * Claude cloud on a linked computer, on two real Inboxes in process (A's window, B's sessions), linked on loopback.
 * `claude` is a stub: no session starts. What regresses if one fails: a pairing (it opens B's Inbox) minted for a phone
 * or an agent, or left in a file; a start from A's window that never runs on B, or whose Try again does nothing.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { stubClaude } from "../../tests/helpers/inbox-cloud-environment-world";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer, type InboxServer } from "./inbox";
import { doorRouteOf } from "./inbox-devices";
import { doorWriteKind } from "./inbox-outbox";
realProcessTimeout();

type Json = Record<string, any>;
const cleanup: (() => void)[] = [];
const relayWas = process.env.PLANNOTATOR_RELAY_URL;
beforeEach(() => {
  process.env.PLANNOTATOR_RELAY_URL = "http://127.0.0.1:9";
});
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
  if (relayWas === undefined) delete process.env.PLANNOTATOR_RELAY_URL;
  else process.env.PLANNOTATOR_RELAY_URL = relayWas;
});
const noTailscale: TailscaleRunner = () => ({ status: 1, stdout: "", stderr: "tailscale: not here" });
const scratch = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-cloud-linked-")));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const inbox = async (dataDir: string, claude = stubClaude()) => {
  const server = await startInboxServer({ dataDir, binaryPath: null, phones: true, tailscale: noTailscale, cloudWake: { gapMs: 50, retryMs: 60_000, log: () => {}, sessionWakers: { "claude-code": claude.waker } } });
  cleanup.push(() => server.stop());
  return server;
};
const url = (server: InboxServer, path: string) => `http://127.0.0.1:${server.port}${path}`;
const get = async (server: InboxServer, path: string) => (await (await fetch(url(server, path))).json()) as Json;
const bare = (server: InboxServer, path: string, body: Json) => fetch(url(server, path), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const press = (server: InboxServer, path: string, body: Json) =>
  fetch(url(server, path), { method: "POST", headers: { "Content-Type": "application/json", Origin: url(server, "") }, body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: crypto.randomUUID(), ...body }) });

test("the door gives the pairing to a linked computer alone, and nothing queues it", () => {
  expect(doorRouteOf("POST", "cloud-agents", false)).toBeNull();
  expect(doorRouteOf("GET", "cloud-agents", true)).toBeNull();
  expect(doorRouteOf("POST", "cloud-agents", true)?.entry.live).toBe(true);
  expect(doorWriteKind("cloud-agents")).toBe("now");
});

test("from A's window: set up on B, start there in B's project, see it fail, Try again; the pairing is in no file of A's and no log of B's", async () => {
  const claude = stubClaude();
  const [dataA, dataB] = [scratch(), scratch()];
  const a = await inbox(dataA);
  const b = await inbox(dataB, claude);
  const offer = (await (await bare(b, "/api/inbox/machines/offer", {})).json()) as Json;
  const B = offer.machine.id as string;

  expect((await press(a, `/api/inbox/m/${B}/cloud-agents`, { preset: "claude-environment" })).status).toBe(404);
  expect((await bare(a, "/api/inbox/machines/link", { link: offer.link, address: url(b, ""), back: url(a, "") })).status).toBe(201);
  await waitFor("A sees B online", async () => ((await get(a, "/api/inbox/machines")).machines as Json[]).some((m) => m.id === B && m.state === "online"));

  // An agent's or a script's bare call, and any other kind.
  expect((await bare(a, `/api/inbox/m/${B}/cloud-agents`, { preset: "claude-environment" })).status).toBe(403);
  expect((await press(a, `/api/inbox/m/${B}/cloud-agents`, { preset: "other" })).status).toBe(422);
  expect((await get(b, "/api/inbox/cloud-agents")).agents).toEqual([]);

  const paired = await press(a, `/api/inbox/m/${B}/cloud-agents`, { preset: "claude-environment" });
  expect(paired.status).toBe(200);
  expect(paired.headers.get("cache-control")).toContain("no-store");
  const made = (await paired.json()) as Json;
  expect(Object.keys(made).sort()).toEqual(["agent", "pairing", "setup"]);
  expect(((await get(b, "/api/inbox/cloud-agents")).agents as Json[]).map((agent) => agent.session)).toEqual([made.agent.session]);
  expect(made.pairing).toStartWith("plannotator-pairing-");
  // Read while both run: a file written over meanwhile is gone.
  const files = [dataA, dataB].flatMap((dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)));
  expect(files.filter((path) => existsSync(path) && readFileSync(path, "latin1").includes(made.pairing))).toEqual([]);

  const root = scratch();
  mkdirSync(join(root, ".git"));
  const project = b.store.ensureProject({ name: "ledger", root });
  claude.answers.push({ kind: "exited", code: 1, stdout: "Error: no route to host\r\n" }, { kind: "exited", code: 0, stdout: "Created cloud session: Fix it\r\nView: https://claude.ai/code/session_01Linked000001\r\n" });
  const sent = await press(a, `/api/inbox/m/${B}/messages`, { to: { launch: { agent: "claude-code", project_id: project.id, start_in: "claude-cloud", pairing: made.agent.session } }, body: "Fix it.", idempotency_key: "far-1" });
  const answer = (await sent.json()) as Json;
  expect([sent.status, answer.error]).toEqual([200, undefined]);
  expect(answer.cloud_session).toStartWith("cloud.");
  const wake = async () => (await get(a, `/api/inbox/m/${B}/threads/${answer.thread_id}`)).thread.messages[0].cloud_wake as Json | undefined;
  await waitFor("the failed start shows on A", async () => (await wake())?.state === "retrying");
  expect((await press(a, `/api/inbox/m/${B}/messages/${answer.thread_id}/cloud-retry`, {})).status).toBe(200);
  await waitFor("the start shows on A", async () => (await wake())?.state === "started");
  expect(claude.runs.map((run) => run.cwd)).toEqual([root, root]);
}, 60_000);
