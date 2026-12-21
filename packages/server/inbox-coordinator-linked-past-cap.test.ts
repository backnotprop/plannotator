/**
 * A coordinator's worker past the list's 40 (`INBOX_AGENTS_LISTED_MAX`), seen from a linked computer: two real Inboxes
 * linked both ways, the coordinator, its worker and 45 newer agents on Studio, the window on Laptop.
 *
 * What regresses if this fails: the Threads panel in the linked window loses what the worker does and runs in (Rex,
 * Herdr) that Studio's own window shows, or a window with the coordinator off gets agents past the cap.
 *
 * Starts Inboxes: CI runs it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_AGENTS_LISTED_MAX, type InboxAgentsGroup } from "@plannotator/core/inbox-types";
import { INBOX_BRIDGE_POLL_PATH, INBOX_PLACE_POLL_FIELD } from "@plannotator/shared/inbox/connection";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer, type InboxServer } from "./inbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });
const WORKER = "ses-worker";
const was = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, experimental: process.env.PLANNOTATOR_EXPERIMENTAL, data: process.env.PLANNOTATOR_DATA_DIR, relay: process.env.PLANNOTATOR_RELAY_URL };
let root = "";
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-linked-past-cap-")));
  process.env.PLANNOTATOR_TEST_SANDBOX = root;
  process.env.PLANNOTATOR_DATA_DIR = join(root, "config");
  process.env.PLANNOTATOR_RELAY_URL = "http://127.0.0.1:9";
  mkdirSync(process.env.PLANNOTATOR_DATA_DIR);
});
afterAll(() => {
  for (const [name, value] of [["PLANNOTATOR_TEST_SANDBOX", was.sandbox], ["PLANNOTATOR_EXPERIMENTAL", was.experimental], ["PLANNOTATOR_DATA_DIR", was.data], ["PLANNOTATOR_RELAY_URL", was.relay]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

const at = (server: InboxServer) => `http://127.0.0.1:${server.port}`;
const own = (server: InboxServer) => ({ Origin: at(server), "Sec-Fetch-Site": "same-origin" });
const post = async (server: InboxServer, path: string, body: Record<string, unknown>, headers: Record<string, string> = {}) => {
  const res = await fetch(`${at(server)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  expect(res.ok, `${path}: ${await res.clone().text()}`).toBe(true);
  return (await res.json()) as Record<string, any>;
};

test("a worker past the list's cap reads in a linked window as in its own computer's; with the coordinator off there, no agent past the cap", async () => {
  const clock = { ahead: 0 };
  const options = { binaryPath: null, phones: false as const, tailscale, readProjectRepo: async () => null, launchHosts: () => [], sessionsNow: () => Date.now() + clock.ahead };
  // Studio's switch is held on by its option; Laptop's follows the environment.
  const studio = await startInboxServer({ ...options, dataDir: join(root, "studio"), coordinator: true });
  const laptop = await startInboxServer({ ...options, dataDir: join(root, "laptop") });
  try {
    process.env.PLANNOTATOR_EXPERIMENTAL = "coordinator";
    const folder = join(root, "ledger");
    mkdirSync(folder);
    const poll = (session: string, place?: Record<string, unknown>) =>
      post(studio, INBOX_BRIDGE_POLL_PATH, { session, host: "claude-code", project_path: folder, waitMs: 0, tags: true, ...(place ? { [INBOX_PLACE_POLL_FIELD]: place } : {}) }, { Authorization: `Bearer ${studio.token}` });
    const project = studio.store.ensureProject({ name: "ledger", root: folder });
    await poll("ses-coordinator");
    await poll(WORKER, { kind: "herdr", pane: "w1:p1" });
    const start = (session: string) => studio.store.startPersonThread({ project_id: project.id, body: `For ${session}.`, to: { host: "claude-code", session }, idempotency_key: session }).message;
    const chat = start("ses-coordinator");
    const worker = start(WORKER);
    for (let i = 0; i < INBOX_AGENTS_LISTED_MAX + 5; i++) {
      clock.ahead += 10;
      await poll(`ses-other-${i}`);
    }
    await post(studio, "/api/inbox/coordinators", { serverSession: studio.serverSession, thread_id: chat.id, name: "Release week" }, own(studio));
    await post(studio, "/api/inbox/coordinator", { by: { host: "claude-code", session: "ses-coordinator" }, verb: "adopt", thread: worker.id });

    const offered = await post(laptop, "/api/inbox/machines/offer", {});
    await post(studio, "/api/inbox/machines/link", { link: offered.link, address: at(laptop), back: at(studio) });
    const studioId = ((await (await fetch(`${at(studio)}/api/inbox/health`)).json()) as { inbox_id: string }).inbox_id;
    const group = async (server: InboxServer) =>
      ((await (await fetch(`${at(server)}/api/inbox/threads?machines=1`, { headers: own(server) })).json()) as { agents: InboxAgentsGroup[] }).agents.find((one) => one.machine === studioId);
    const held = async (server: InboxServer) => (await group(server))?.past_cap?.find((agent) => agent.session === WORKER);

    await waitFor("Studio's worker in Laptop's window", async () => (await held(laptop)) !== undefined, 15_000);
    const there = (await held(studio))!;
    expect(there.runs_in).toEqual({ in: "herdr" });
    expect(await held(laptop)).toMatchObject({ state: there.state, runs_in: there.runs_in });
    expect((await group(laptop))!.agents).toHaveLength(INBOX_AGENTS_LISTED_MAX);

    process.env.PLANNOTATOR_EXPERIMENTAL = "";
    expect((await group(laptop))!.past_cap).toBeUndefined();
  } finally {
    studio.stop();
    laptop.stop();
  }
}, 60_000);
