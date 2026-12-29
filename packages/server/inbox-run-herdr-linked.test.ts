/**
 * Open in terminal for an agent that runs in Herdr, on two real Inboxes linked both ways: pressed in either one's
 * window, for an agent on the other computer. Herdr is a stand-in socket on each, and neither has a terminal app.
 * What regresses: no button for such an agent, or the tab opening on the computer that pressed.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_BRIDGE_POLL_PATH, INBOX_PLACE_POLL_FIELD } from "@plannotator/shared/inbox/connection";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "./inbox";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });
const COMMAND = "npm login";
const BODY = [":::run", "Sign in", "", "```sh", COMMAND, "```", ":::"].join("\n");

interface Machine { name: string; id: string; folder: string; server: InboxServer; herdr: Server; socket: string; opened: Json[] }
const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
const post = async (m: Machine, path: string, body: Json, headers: Record<string, string> = {}) => {
  const res = await fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Json };
};

const machines: Machine[] = [];
const dirs: string[] = [];
const saved = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, relay: process.env.PLANNOTATOR_RELAY_URL };

beforeAll(async () => {
  process.env.PLANNOTATOR_TEST_SANDBOX = "1";
  process.env.PLANNOTATOR_RELAY_URL = "http://127.0.0.1:9";
  for (const name of ["Studio", "Laptop"]) {
    const root = realpathSync(mkdtempSync(join(process.platform === "darwin" ? "/tmp" : tmpdir(), "run-herdr-")));
    dirs.push(root);
    const m = { name, folder: join(root, "ledger"), socket: join(root, "hc.sock"), opened: [] } as unknown as Machine;
    mkdirSync(m.folder);
    m.herdr = createServer((socket) => {
      socket.on("data", (chunk) => {
        const { id, method, params } = JSON.parse(String(chunk)) as Json;
        if (method === "terminal.run") m.opened.push(params);
        socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, result: method === "terminal.get" ? { labels: { "herdr.space": "s1" } } : { address: "t9" } })}\n`);
      });
      socket.on("error", () => {});
    }).listen(m.socket);
    m.server = await startInboxServer({
      dataDir: join(root, "data"), binaryPath: null, phones: false, tailscale, readProjectRepo: async () => null, launchHosts: () => [],
      openInLauncher: { platform: "linux", apps: () => [], open: async () => ({ ok: false, error: "no app" }) } as never,
    });
    m.id = ((await (await fetch(`${at(m)}/api/inbox/health`)).json()) as Json).inbox_id;
    machines.push(m);
  }
  const [studio, laptop] = machines as [Machine, Machine];
  const offered = (await post(laptop, "/api/inbox/machines/offer", {})).json;
  expect((await post(studio, "/api/inbox/machines/link", { link: offered.link, address: at(laptop), back: at(studio) })).status).toBe(201);
}, 120_000);

afterAll(() => {
  for (const m of machines) (m.server.stop(), m.herdr.close());
  for (const [name, value] of [["PLANNOTATOR_TEST_SANDBOX", saved.sandbox], ["PLANNOTATOR_RELAY_URL", saved.relay]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

test("the tab opens in Herdr on the agent's computer, whichever window pressed; an agent elsewhere gets no button", async () => {
  const [studio, laptop] = machines as [Machine, Machine];
  for (const [here, there] of [[studio, laptop], [laptop, studio]] as const) {
    const project = there.server.store.ensureProject({ name: "ledger", root: there.folder });
    const say = (session: string) => there.server.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session, name: "Claude Code" }, body: BODY }).message.id;
    const poll = (session: string, place: Json) => post(there, INBOX_BRIDGE_POLL_PATH, { session, host: "claude-code", project_path: there.folder, waitMs: 0, [INBOX_PLACE_POLL_FIELD]: place }, { Authorization: `Bearer ${there.server.token}` });
    await poll("ses-herdr", { kind: "terminal", app: "ghostty", hc: { terminal: "t7", socket: there.socket } });
    await poll("ses-plain", { kind: "terminal", app: "ghostty" });
    const id = say("ses-herdr");
    const read = async (message: string) => {
      const res = await fetch(`${at(here)}/api/inbox/m/${there.id}/messages/${message}/run`);
      return res.ok ? ((await res.json()) as Json) : null;
    };
    await waitFor(`${here.name} reads ${there.name}'s card`, async () => (await read(id)) !== null, 30_000);
    const state = (await read(id))!;
    expect(state.terminal).toBe(true);
    expect((await read(say("ses-plain")))!.terminal).toBe(false);

    const pressed = await post(here, `/api/inbox/m/${there.id}/messages/${id}/run`, { key: Object.keys(state.blocks)[0], op: "terminal", command: COMMAND, serverSession: here.server.serverSession, idempotency_key: `k-${here.name}` }, { Origin: at(here), "Sec-Fetch-Site": "same-origin" });
    expect(pressed).toMatchObject({ status: 200, json: { terminal: "a Herdr tab" } });
    expect(there.opened).toEqual([{ cwd: there.folder, keep: true, labels: { "herdr.space": "s1" } }]);
    expect(here.opened).toHaveLength(here === studio ? 0 : 1);
  }
});
