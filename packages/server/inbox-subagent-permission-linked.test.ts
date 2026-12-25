/**
 * A background subagent's permission card (#6337), on two real Inboxes linked both ways: its session's own turn is over,
 * so the session reads idle while the subagent waits.
 *
 * What regresses: the card closes while the prompt still waits (nothing left on screen to answer), or it stays for ever
 * once the subagent ended and left its hook polling; or either is right on the session's own computer only.
 *
 * Starts Inboxes: CI runs it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH } from "@plannotator/shared/inbox/connection";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "./inbox";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });
const KEY = "k".repeat(64);

interface Machine {
  name: string;
  folder: string;
  server: InboxServer;
  id: string;
  launch: string;
  session: string;
  thread: string;
}
const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
const getJson = async (m: Machine, path: string): Promise<Json> => (await (await fetch(`${at(m)}${path}`)).json()) as Json;
const post = (m: Machine, path: string, body: object) =>
  fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${m.server.token}` }, body: JSON.stringify(body) });
const idle = (m: Machine) => post(m, INBOX_BRIDGE_POLL_PATH, { session: m.session, host: "claude-code", waitMs: 0, project_path: m.folder, started_at: 1, busy: false });
const subagent = (m: Machine, id: string, state: string) => post(m, INBOX_BRIDGE_EVENT_PATH, { session: m.session, host: "claude-code", type: "subagents", agents: [{ id, name: "Run the suite", state }] });
/** The card's state as `m` reads the thread at `path`. */
const cardOf = async (m: Machine, path: string, id: string): Promise<string | undefined> =>
  ((await getJson(m, path)).thread?.messages as Json[] | undefined)?.find((one) => one.id === id)?.questions?.[0]?.state;

const undo: (() => unknown)[] = [];
let studio: Machine;
let laptop: Machine;

beforeAll(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-subagent-permission-")));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  for (const [key, value] of [["PLANNOTATOR_TEST_SANDBOX", "1"], ["PLANNOTATOR_DATA_DIR", root]] as const) {
    const before = process.env[key];
    process.env[key] = value;
    undo.push(() => (before === undefined ? delete process.env[key] : (process.env[key] = before)));
  }
  writeFileSync(join(root, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const machines: Machine[] = [];
  for (const [n, name] of ["Studio", "Laptop"].entries()) {
    const folder = join(root, name, "ledger");
    const dataDir = join(root, name, "data");
    mkdirSync(folder, { recursive: true });
    const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, windowGraceMs: 200, tailscale });
    undo.push(() => server.stop());
    const launch = `lch_01J0000000000000000000000${n}`;
    const session = `0d6c2f1e-5b7a-4c8e-9f00-aaaaaaaaaaa${n}`;
    const settings = join(dataDir, "inbox", "launch", launch);
    mkdirSync(settings, { recursive: true });
    writeFileSync(join(settings, "settings.json"), JSON.stringify({ env: { PLANNOTATOR_LAUNCH: launch, PLANNOTATOR_LAUNCH_KEY: KEY } }));
    const project = server.store.ensureProject({ name: "ledger", root: folder });
    const thread = server.store.startPersonThread({
      project_id: project.id, body: "Run the suite in the background.", to: { host: "claude-code", session }, idempotency_key: `send-${name}`,
      launch: { id: launch, agent: "claude-code", session_ref: session.slice(0, 8), folder, scratch: false, started_at: new Date().toISOString() },
    }).message.thread_id;
    const m: Machine = { name, folder, server, id: "", launch, session, thread };
    m.id = (await getJson(m, "/api/inbox/health")).inbox_id as string;
    machines.push(m);
  }
  [studio, laptop] = machines as [Machine, Machine];
  const offered = (await (await post(laptop, "/api/inbox/machines/offer", {})).json()) as Json;
  expect((await post(studio, "/api/inbox/machines/link", { link: offered.link, address: at(laptop), back: at(studio) })).status).toBe(201);
  for (const [here, there] of [[studio, laptop], [laptop, studio]] as const) {
    await waitFor(`${here.name} has read ${there.name}'s list`, async () => ((await getJson(here, "/api/inbox/machines")).machines as Json[]).find((x) => x.id === there.id)?.state === "online");
  }
}, 120_000);

afterAll(async () => {
  for (const one of undo.splice(0).reverse()) await one();
});

test("it stays, here and on the linked computer, while its session is idle, and closes on both once the subagent ended", async () => {
  await Promise.all(([[studio, laptop], [laptop, studio]] as const).map(async ([here, there]) => {
    await idle(there);
    await subagent(there, "agent-a", "working");
    // The hook, calling again as Claude Code's does for as long as the Inbox says to wait.
    const said: string[] = [];
    let card = "";
    const hook = (async () => {
      for (;;) {
        const answer = (await (await post(there, `/api/inbox/launch/${there.launch}/permission`, {
          key: KEY, request_id: `req-${there.name}-0001`, ...(card ? { message_id: card } : {}),
          event: { session_id: there.session, cwd: there.folder, hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "bun test" }, agent_id: "agent-a" },
        })).json()) as Json;
        said.push(answer.status);
        if (answer.status !== "waiting") return answer;
        card = answer.message_id;
      }
    })();
    const asked = await waitFor(`${there.name}'s card`, async () => there.server.store.threadMessageIds(there.thread).find((id) => there.server.store.questionsOf(id).length > 0));
    const seen = () => Promise.all([cardOf(there, `/api/inbox/threads/${there.thread}`, asked), cardOf(here, `/api/inbox/m/${there.id}/threads/${there.thread}`, asked)]);
    for (let i = 0; i < 12; i++) {
      await idle(there);
      await Bun.sleep(1_000);
    }
    expect(await seen()).toEqual(["open", "open"]);
    expect(said).toEqual([]);
    await subagent(there, "agent-a", "stopped");
    await waitFor("the card closed on both", async () => (await seen()).every((state) => state === "superseded"));
    expect((await hook).status).toBe("withdrawn");
  }));
}, 90_000);
