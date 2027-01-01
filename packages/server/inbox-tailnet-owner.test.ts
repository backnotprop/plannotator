/**
 * Single player over the tailnet: the owner's phone works like the computer
 * (approval "inbox-tailnet-owner"), and every other Tailscale account gets the
 * refusal and nothing else. The tables run each route as each caller against a
 * real Inbox with its real gate: the window's port, the tailnet listener as the
 * owner, and the tailnet listener as another account, one config.json
 * `inboxTailscaleAllow` names (ignored on a machine Tailscale names an owner
 * for; on a tagged machine, which has none, that login is the owner).
 *
 * What regresses: another account reaching anything (above all Settings →
 * Agents, which writes real agent files); the owner losing a route this
 * computer has; anything of the agent surface, the door or the exposure
 * switches opening; the login header counting anywhere but the tailnet
 * listener; a linked machine or a phone's door gaining a route; a failed
 * update taking the Inbox with it.
 *
 * Scripted `tailscale`, `gh`, agents and installer; the real ones never run.
 * Temp PLANNOTATOR_DATA_DIR and a temp agent home only.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { inboxId, inboxSentFromLine } from "@plannotator/core/inbox-types";
import { INBOX_BRIDGE_POLL_PATH, parseInboxBridgeCommands } from "@plannotator/shared/inbox/connection";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { createFakeAgents, type FakeAgents } from "../../tests/helpers/fake-agents";
import { savedBytes, savedConfig } from "../../tests/helpers/saved-config";
import { startInboxServer, type InboxServer } from "./inbox";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { doorRouteNames, doorRouteOf } from "./inbox-devices";
import { DOOR_WRITES, doorWriteKind } from "./inbox-outbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

const MAGIC = "macbook-pro.tail0000.ts.net";
const OWNER = "ramos@example.com";
/** Another Tailscale account: config.json `inboxTailscaleAllow` names it, which only a tagged machine heeds. */
const OTHER = "other@example.com";
const KEY = "sk-phone-0123456789abcd";
/** This computer's own tailnet address (`Self.TailscaleIPs`): serve's X-Forwarded-For for a browser here on the tailnet address. */
const SELF_IP = "100.64.0.7";

type Caller = "local" | "owner" | "other";

const roots: string[] = [];
const fakes: FakeAgents[] = [];
const servers: InboxServer[] = [];
const restoreEnv: (() => void)[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const fake of fakes.splice(0)) fake.remove();
  for (const restore of restoreEnv.splice(0).reverse()) restore();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setEnv(name: string, value: string | undefined): void {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  restoreEnv.push(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

function fakeTailscale(options: { tagged?: boolean } = {}) {
  const serve = new Map<number, string>();
  const calls: string[][] = [];
  const run: TailscaleRunner = (args) => {
    calls.push(args);
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[0] === "status") {
      const tagged = options.tagged === true;
      return ok(JSON.stringify({ Self: { DNSName: `${MAGIC}.`, UserID: 42, TailscaleIPs: [SELF_IP], ...(tagged ? { Tags: ["tag:server"] } : {}) }, User: { "42": { ID: 42, LoginName: tagged ? "tagged-devices" : OWNER } } }));
    }
    if (args[1] === "status") {
      if (serve.size === 0) return ok("{}");
      return ok(
        JSON.stringify({
          TCP: Object.fromEntries([...serve.keys()].map((p) => [String(p), { HTTPS: true }])),
          Web: Object.fromEntries([...serve].map(([p, proxy]) => [`${MAGIC}:${p}`, { Handlers: { "/": { Proxy: proxy } } }])),
        }),
      );
    }
    const httpsPort = Number(/--https=(\d+)/.exec(args.join(" "))![1]);
    if (args.includes("off")) serve.delete(httpsPort);
    else serve.set(httpsPort, args.at(-1)!);
    return ok(`Available within your tailnet:\n\nhttps://${MAGIC}:${httpsPort}/\n`);
  };
  return { run, serve, calls };
}

interface WorldOptions {
  config?: Json;
  phones?: boolean;
  tagged?: boolean;
  launchInstaller?: () => void;
  board?: boolean;
  /** An Inbox started again on this data dir (a restart): kept as it is, its config written again. */
  dataDir?: string;
}

/** A real Inbox with an update known, one agent on PATH, a card with a PR, and every outside process scripted. */
async function world(options: WorldOptions = {}) {
  const fake = createFakeAgents("plannotator-tailnet-owner-");
  fakes.push(fake);
  fake.install("codex");
  const root = options.dataDir ?? realpathSync(mkdtempSync(join(tmpdir(), "plannotator-tailnet-owner-data-")));
  if (!options.dataDir) roots.push(root);
  const dataDir = root;
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  for (const name of ["PLANNOTATOR_INBOX_TAILSCALE", "PLANNOTATOR_URL_HOST", "PLANNOTATOR_AUTO_UPDATE", "PLANNOTATOR_UPDATE_CHECK"]) setEnv(name, undefined);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxTailscale: true, inboxTailscaleAllow: [OTHER], updateCheck: false, ...options.config }));
  writeFileSync(join(dataDir, "update-state.json"), JSON.stringify({ latestRelease: { tag: "0.28.12", fetchedAt: Date.now() } }));
  const ts = fakeTailscale({ tagged: options.tagged });
  const launches: unknown[] = [];
  const opened: unknown[] = [];
  const forgeCalls: string[][] = [];
  const inbox = await startInboxServer({
    dataDir,
    binaryPath: null,
    version: "0.28.10",
    phones: options.phones ?? true,
    // Pair a phone's step 1 reads this computer through these; scripted, so no real probe runs.
    pairingProbes: { lanAddress: () => null, network: () => null, which: () => null, firewall: () => "unknown" },
    tailscale: ts.run,
    feedbackUrl: "http://127.0.0.1:9/feedback",
    ...(options.board === undefined ? {} : { board: options.board }),
    agentEnvironment: createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: fake.env }),
    // No agent runs in this world: a real one on this computer would hold a stopped session's restart back.
    processListing: async () => "",
    updates: {
      fetchRelease: async () => ({ ok: true, release: { tag: "v0.28.12" } }),
      fetchReleasePage: async () => ({ ok: true, release: { tag: "v0.28.12" } }),
      isManaged: () => true,
      listSessions: () => [],
      launchInstaller: (launch) => {
        options.launchInstaller?.();
        launches.push(launch);
      },
    },
    refRunner: async (cli, args) => {
      forgeCalls.push(args);
      if (args[0] === "auth") return { stdout: JSON.stringify({ hosts: { "github.com": [{ login: "me", active: true, state: "success" }] } }), stderr: "", exitCode: 0 };
      return { stdout: JSON.stringify({ data: { repository: { n12: { __typename: "PullRequest", state: "MERGED", isDraft: false, title: "vite 8" } } } }), stderr: "", exitCode: 0 };
    },
    openInLauncher: {
      platform: "mac",
      apps: () => [],
      reveal: async (path) => (opened.push(path), { ok: true }),
      openWithApp: async (_app, path) => (opened.push(path), { ok: true }),
      openWithSystemDefault: async (path) => (opened.push(path), { ok: true }),
    },
  });
  servers.push(inbox);
  const project = inbox.store.ensureProject({ name: "web", root: join(root, "web") });
  const card = inbox.store.createCard({ project_id: project.id, by: { kind: "agent", host: "codex", session: "s", name: "Codex" }, title: "vite 8", prs: ["acme/widgets#12"], refs: [] }).card;
  const config = () => savedConfig(dataDir) as Json;
  return { inbox, dataDir, fake, ts, launches, opened, forgeCalls, card, config };
}
type World = Awaited<ReturnType<typeof world>>;

interface Call {
  method?: string;
  path: string;
  body?: Json;
  headers?: Record<string, string>;
}

/** What a browser on the owner's or another account's phone sends through serve, or this computer's window sends its own port. */
function call(w: World, caller: Caller, request: Call, over: Record<string, string> = {}): Promise<Response> {
  const method = request.method ?? (request.body ? "POST" : "GET");
  const init = { method, redirect: "manual" as const, body: request.body ? JSON.stringify({ serverSession: w.inbox.serverSession, ...request.body }) : undefined };
  const json = request.body ? { "Content-Type": "application/json" } : {};
  if (caller === "local") {
    const origin = `http://127.0.0.1:${w.inbox.port}`;
    return fetch(`${origin}${request.path}`, { ...init, headers: { Origin: origin, ...json, ...request.headers, ...over } });
  }
  const listener = w.inbox.tailscale.listenerPort();
  if (listener === null) throw new Error("not published");
  return fetch(`http://127.0.0.1:${listener}${request.path}`, {
    ...init,
    headers: {
      Host: `${MAGIC}:${w.inbox.port}`,
      Origin: `https://${MAGIC}:${w.inbox.port}`,
      "Sec-Fetch-Site": "same-origin",
      "X-Forwarded-Proto": "https",
      "Tailscale-User-Login": caller === "owner" ? OWNER : OTHER,
      ...json,
      ...request.headers,
      ...over,
    },
  });
}

const answerOf = async (response: Response): Promise<[number, string | undefined]> => {
  const text = await response.text();
  let code: string | undefined;
  try {
    // An error's code; a success may carry a field of that name (a link code's digits) that is no refusal.
    code = response.status >= 400 ? (JSON.parse(text) as Json).code : undefined;
  } catch {
    code = undefined;
  }
  return [response.status, code];
};

const CALLERS: readonly Caller[] = ["local", "owner"];
const REFUSED: [number, string] = [403, "local_only"];
const NOT_OWNER: [number, string] = [403, "tailnet_identity_refused"];

/** Every route the approval opened: what it answers each caller, and whether it did its work. */
const OPENED: { name: string; call: (w: World) => Call; ok?: number; did?: (w: World) => boolean; world?: WorldOptions }[] = [
  { name: "GET update: the facts", call: () => ({ path: "/api/inbox/update" }) },
  { name: "POST update: Update now", call: () => ({ path: "/api/inbox/update", body: {} }), did: (w) => w.launches.length === 1 },
  { name: "POST update/snooze", call: () => ({ path: "/api/inbox/update/snooze", body: {} }), did: (w) => JSON.parse(readFileSync(join(w.dataDir, "update-state.json"), "utf8")).snooze !== undefined },
  { name: "POST update/check: Check now", call: () => ({ path: "/api/inbox/update/check", body: {} }) },
  { name: "settings update_check", call: () => ({ path: "/api/inbox/settings", body: { update_check: true } }), did: (w) => w.config().updateCheck === true },
  { name: "settings auto_update", call: () => ({ path: "/api/inbox/settings", body: { auto_update: true } }), did: (w) => w.config().autoUpdate === true },
  { name: "GET agents", call: () => ({ path: "/api/inbox/agents" }) },
  { name: "POST agents: reach", call: () => ({ path: "/api/inbox/agents", body: { agent: "codex", reach: true } }), did: (w) => w.fake.calls().some((c) => c.args.join(" ").startsWith("mcp add")) },
  { name: "POST agents/notes: the note in a real file", call: () => ({ path: "/api/inbox/agents/notes", body: { add: ["codex"] } }), did: (w) => existsSync(join(w.fake.env.CODEX_HOME ?? join(w.fake.home, ".codex"), "AGENTS.md")) },
  { name: "POST agents/seen", call: () => ({ path: "/api/inbox/agents/seen", body: {} }) },
  { name: "settings board", call: () => ({ path: "/api/inbox/settings", body: { board: { on: true } } }), did: (w) => w.config().inboxBoard === true },
  { name: "settings steps", call: () => ({ path: "/api/inbox/settings", body: { steps: { on: true } } }), did: (w) => w.config().inboxSteps === true },
  { name: "settings prompts: the reminder", call: () => ({ path: "/api/inbox/settings", body: { prompts: { inbox: { reminder: "Mine." } } } }), did: (w) => w.config().prompts?.inbox?.reminder === "Mine." },
  { name: "POST cards/marks", call: (w) => ({ path: "/api/inbox/cards/marks", body: { cards: [w.card.id] } }), did: (w) => w.forgeCalls.some((args) => args[0] === "api"), world: { board: true } },
  { name: "POST voice/key", call: () => ({ path: "/api/inbox/voice/key", body: { key: KEY } }), did: (w) => existsSync(join(w.dataDir, "inbox", "voice-key")) },
  { name: "settings cookie_host", call: () => ({ path: "/api/inbox/settings", body: { cookie_host: true } }), did: (w) => w.config().urlHost === "plannotator.localhost" },
];

/** What the same three callers get on routes that stay closed over the tailnet. `local: null`: not asked (it would stop the Inbox, or open a listener). */
const BLOCKED: { name: string; call: (w: World) => Call; local: [number, string?] | null | "answers" }[] = [
  { name: "POST /mcp", call: () => ({ path: "/mcp", body: {} }), local: null },
  { name: "GET /mcp", call: () => ({ path: "/mcp" }), local: null },
  { name: "control/stop", call: (w) => ({ method: "POST", path: "/api/inbox/control/stop", headers: { Authorization: `Bearer ${w.inbox.token}` } }), local: null },
  { name: "control/tailscale", call: (w) => ({ method: "POST", path: "/api/inbox/control/tailscale", headers: { Authorization: `Bearer ${w.inbox.token}` } }), local: null },
  { name: "control/connect", call: (w) => ({ method: "POST", path: "/api/inbox/control/connect", headers: { Authorization: `Bearer ${w.inbox.token}` } }), local: null },
  { name: "control/machines", call: (w) => ({ path: "/api/inbox/control/machines", headers: { Authorization: `Bearer ${w.inbox.token}` } }), local: [403, "origin_not_allowed"] },
  { name: "bridge/poll", call: (w) => ({ method: "POST", path: "/api/inbox/bridge/poll", headers: { Authorization: `Bearer ${w.inbox.token}` } }), local: [403, "origin_not_allowed"] },
  { name: "bridge/event", call: (w) => ({ method: "POST", path: "/api/inbox/bridge/event", headers: { Authorization: `Bearer ${w.inbox.token}` } }), local: [403, "origin_not_allowed"] },
  { name: "the door: health", call: () => ({ path: "/api/inbox/device/health" }), local: [403, "origin_not_allowed"] },
  { name: "the door: pair", call: () => ({ path: "/api/inbox/device/pair", body: { code: "000000" } }), local: null },
  { name: "POST open-in: launching an app", call: () => ({ path: "/api/inbox/open-in", body: { attachment_id: "att_x", app_id: "vscode" } }), local: null },
  { name: "GET open-in/apps", call: () => ({ path: "/api/inbox/open-in/apps" }), local: "answers" },
];

describe("another Tailscale account: one refusal, on every route class", () => {
  test("a page, an API read and write, the event stream and /mcp: 403, a readable page for the browser, JSON for the rest; nothing changes", async () => {
    const w = await world();
    const before = savedBytes(w.dataDir);
    const page = await call(w, "other", { path: "/" }, { Accept: "text/html" });
    expect(page.status).toBe(403);
    expect(page.headers.get("content-type")).toContain("text/html");
    const words = await page.text();
    expect(words).toContain("only for the Tailscale account that owns this computer");
    expect(words).toContain(OTHER);
    for (const request of [
      { path: "/api/inbox/threads" },
      { path: "/api/inbox/settings", body: { text_size: 15 } },
      { path: "/api/inbox/events?window=other-1" },
      { path: "/mcp", body: {} },
    ] as Call[]) {
      const answer = await call(w, "other", request);
      expect([request.path, answer.status, answer.headers.get("content-type")]).toEqual([request.path, 403, "application/json; charset=utf-8"]);
      expect([request.path, ((await answer.json()) as Json).code]).toEqual([request.path, "tailnet_identity_refused"]);
    }
    expect(savedBytes(w.dataDir)).toBe(before);
    // The owner over the tailnet and this computer: the same routes answer.
    for (const caller of CALLERS) {
      expect([caller, (await call(w, caller, { path: "/" }, { Accept: "text/html" })).status]).toEqual([caller, 200]);
      expect([caller, (await call(w, caller, { path: "/api/inbox/threads" })).status]).toEqual([caller, 200]);
    }
  });

  test("an allowlist naming another account is ignored on a machine with an owner, said once on stderr", async () => {
    const lines: string[] = [];
    const spy = spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    try {
      const w = await world();
      expect(w.inbox.tailscale.state()).toMatchObject({ owner: OWNER, allowed: [OWNER] });
      // Published again (Settings' switch off and on): the line is not said again.
      const local = (body: Json) => call(w, "local", { path: "/api/inbox/settings", body });
      expect((await local({ tailscale: { on: false } })).status).toBe(200);
      expect((await local({ tailscale: { on: true } })).status).toBe(200);
      const said = lines.filter((line) => line.includes("inboxTailscaleAllow in config.json is ignored"));
      expect(said).toEqual([`[plannotator] inboxTailscaleAllow in config.json is ignored: over Tailscale, Plannotator opens only for this computer's owner, ${OWNER}.\n`]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("what the approval opened, by caller", () => {
  for (const row of OPENED) {
    for (const caller of CALLERS) {
      test(`${row.name}: ${caller}`, async () => {
        const w = await world(row.world);
        expect(await answerOf(await call(w, caller, row.call(w)))).toEqual([row.ok ?? 200, undefined]);
        if (row.did) expect(row.did(w)).toBe(true);
      });
    }
    test(`${row.name}: another account is refused and nothing happens`, async () => {
      const w = await world(row.world);
      expect(await answerOf(await call(w, "other", row.call(w)))).toEqual(NOT_OWNER);
      expect(w.launches).toEqual([]);
      if (row.did) expect(row.did(w)).toBe(false);
    });
  }

  test("the settings model gives the owner over the tailnet what this computer gets: the name, Launch, the address switch, Ask AI", async () => {
    const w = await world({ config: { displayName: "Dana" } });
    const read = async (caller: Caller) => (await (await call(w, caller, { path: "/api/inbox/settings" })).json()) as Json;
    const local = await read("local");
    const owner = await read("owner");
    expect([local.via, owner.via]).toEqual(["local", "tailnet"]);
    expect(owner.display_name).toBe("Dana");
    expect(owner.launch).toEqual(local.launch);
    expect(owner.cookie_host).toEqual(local.cookie_host);
    expect(owner.ask_ai).toBe(true);
    expect(owner.updates).toEqual(local.updates);
    expect("guest" in owner).toBe(false);
  });

  test("the settings model has no name until one is set", async () => {
    const w = await world();
    expect(((await (await call(w, "local", { path: "/api/inbox/settings" })).json()) as Json).display_name).toBeNull();
  });

  test("auto_update set from the phone is the setting the computer reads", async () => {
    const w = await world();
    expect((await call(w, "owner", { path: "/api/inbox/settings", body: { auto_update: true } })).status).toBe(200);
    const local = (await (await call(w, "local", { path: "/api/inbox/settings" })).json()) as Json;
    expect(local.updates.auto_update.on).toBe(true);
    expect(w.config().autoUpdate).toBe(true);
  });

  test("a machine Tailscale names no owner for (a tagged device): its allowed login is the owner, and the page says so", async () => {
    const w = await world({ tagged: true });
    expect(w.inbox.tailscale.state().owner).toBeNull();
    const answer = await call(w, "other", { path: "/api/inbox/settings" });
    expect(answer.status).toBe(200);
    expect(((await answer.json()) as Json).via).toBe("tailnet");
    // A login it does not allow is still refused at the listener.
    expect(await answerOf(await call(w, "other", { path: "/api/inbox/settings" }, { "Tailscale-User-Login": "someone@example.com" }))).toEqual(NOT_OWNER);
  });
});

describe("starting an agent from the owner's phone", () => {
  /** Launch on, and the project's folder there: only the agent check (no `claude` in the sandbox) stands before a start. */
  async function launchWorld() {
    const w = await world({ config: { inboxLaunch: { enabled: true } } });
    const project = w.inbox.store.ensureProject({ name: "app", root: join(w.dataDir, "app") });
    mkdirSync(project.root, { recursive: true });
    return { ...w, project };
  }
  const launchSend = (projectId: string, key: string): Call => ({ path: "/api/inbox/messages", body: { idempotency_key: key, body: "Fix the build.", to: { launch: { agent: "claude-code", project_id: projectId } } } });

  test("New message with to.launch: the owner and this computer reach the agent check", async () => {
    const w = await launchWorld();
    // The owner, over the tailnet or here, gets past who they are: only the sandbox's missing `claude` stops the start.
    expect(await answerOf(await call(w, "owner", launchSend(w.project.id, "k-owner")))).toEqual([409, "agent_unavailable"]);
    expect(await answerOf(await call(w, "local", launchSend(w.project.id, "k-local")))).toEqual([409, "agent_unavailable"]);
  });

  test("Try again on a failed launch: the owner over the tailnet starts it again", async () => {
    const w = await launchWorld();
    const id = inboxId("lch");
    const started = w.inbox.store.startPersonThread({
      project_id: w.project.id,
      body: "Fix the build.",
      to: { host: "claude-code", session: `launch:${id}` },
      idempotency_key: "k-seed",
      launch: { id, agent: "claude-code", session_ref: null, folder: w.project.root, scratch: false, started_at: new Date().toISOString() },
    });
    w.inbox.store.settleLaunch(started.message.id, { error: { code: "failed", text: "It stopped.", at: new Date().toISOString() } });
    expect((await call(w, "owner", { path: `/api/inbox/launch/${id}/retry`, body: {} })).status).toBe(200);
  });
});

describe("stopping, deleting and waking a launched agent from the owner's phone", () => {
  /** A launched thread whose session started: Stop and Delete have a session to act on. */
  async function launchedWorld(dataDir?: string) {
    const w = await world({ config: { inboxLaunch: { enabled: true } }, ...(dataDir ? { dataDir } : {}) });
    const project = w.inbox.store.ensureProject({ name: "app", root: join(w.dataDir, "app") });
    mkdirSync(project.root, { recursive: true });
    const launched = (key: string, startedAt = new Date()) => {
      const id = inboxId("lch");
      const started = w.inbox.store.startPersonThread({
        project_id: project.id,
        body: "Fix the build.",
        to: { host: "claude-code", session: `launch:${id}` },
        idempotency_key: key,
        launch: { id, agent: "claude-code", session_ref: null, folder: project.root, scratch: false, started_at: startedAt.toISOString() },
      });
      w.inbox.store.settleLaunch(started.message.id, { to: { host: "claude-code", session: `sess-${key}` }, session_ref: `s${key}` });
      return { id, messageId: started.message.id, stopLog: join(w.inbox.store.dir, "launch", id, "start.log") };
    };
    /** Started past the start grace, read its first message (unless `read` is false), and not polling now: stopped. */
    const stopped = (key: string, options: { startedAt?: Date; read?: boolean } = {}) => {
      const a = launched(key, options.startedAt ?? new Date(Date.now() - 5 * 60_000));
      if (options.read !== false) w.inbox.store.recordDelivery(a.messageId, { host: "claude-code", session: `sess-${key}` });
      return a;
    };
    return { ...w, project, launched, stopped };
  }

  test("Stop and Delete: the owner over the tailnet and this computer each do it (owner ruling 2026-11-11)", async () => {
    const w = await launchedWorld();
    for (const caller of CALLERS) {
      const a = w.launched(`s-${caller}`);
      expect([caller, (await call(w, caller, { path: `/api/inbox/launch/${a.id}/stop`, body: {} })).status]).toEqual([caller, 200]);
      expect(readFileSync(a.stopLog, "utf8")).toContain(`stop ss-${caller}:`);
      const b = w.launched(`d-${caller}`);
      expect([caller, (await call(w, caller, { path: `/api/inbox/launch/${b.id}/delete`, body: {} })).status]).toEqual([caller, 200]);
      expect(w.inbox.store.message(b.messageId)!.launch!.deleted_at).toBeString();
    }
  });

  test("Open in Terminal over the tailnet is the owner's press in a window: another account, another site and a bare call are refused", async () => {
    const w = await launchedWorld();
    const a = w.launched("o");
    const open = { path: `/api/inbox/launch/${a.id}/open`, body: {} };
    expect(await answerOf(await call(w, "other", open))).toEqual(NOT_OWNER);
    expect(await answerOf(await call(w, "owner", open, { Origin: "https://elsewhere.example", "Sec-Fetch-Site": "cross-site" }))).toEqual([403, "cross_site"]);
    // What a program on another of the owner's computers sends: their account, and no page.
    const listener = w.inbox.tailscale.listenerPort();
    const bare = await fetch(`http://127.0.0.1:${listener}${open.path}`, {
      method: "POST",
      headers: { Host: `${MAGIC}:${w.inbox.port}`, "X-Forwarded-Proto": "https", "Tailscale-User-Login": OWNER, "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: w.inbox.serverSession }),
    });
    expect(await answerOf(bare)).toEqual([403, "window_only"]);
    // The owner's press is past all of that: only the session, which no Claude Code runs in this test, is missing.
    expect(await answerOf(await call(w, "owner", open))).toEqual([409, "open_unavailable"]);
  });

  type Launched = { id: string; messageId: string; stopLog: string };
  /** A respawn is logged in the launch's folder (the sandbox has no `claude`, so it is logged as tried). */
  const respawned = (launch: Launched) => existsSync(launch.stopLog) && readFileSync(launch.stopLog, "utf8").includes("respawn ");
  /** The respawn sweep runs every second: wait for `check`, up to `ms`. */
  async function waitFor(check: () => boolean, ms = 6000): Promise<boolean> {
    const end = Date.now() + ms;
    while (!check() && Date.now() < end) await Bun.sleep(25);
    return check();
  }
  const reply = (w: World, caller: Caller, messageId: string, key: string, extra: Json = {}) =>
    call(w, caller, { path: `/api/inbox/messages/${messageId}/reply`, body: { idempotency_key: key, words: "One more thing.", ...extra } });

  test("the owner's reply over the tailnet to a stopped session starts it again", async () => {
    const w = await launchedWorld();
    const b = w.stopped("b");
    expect((await reply(w, "owner", b.messageId, "r-owner")).status).toBe(200);
    expect(await waitFor(() => respawned(b))).toBe(true);
  });

  test("a reply to a deleted launch writes nothing in the launch's folder", async () => {
    const w = await launchedWorld();
    const a = w.stopped("a");
    expect((await call(w, "local", { path: `/api/inbox/launch/${a.id}/delete`, body: {} })).status).toBe(200);
    expect(existsSync(join(w.inbox.store.dir, "launch", a.id))).toBe(false);
    expect((await reply(w, "owner", a.messageId, "r-owner")).status).toBe(200);
    await Bun.sleep(1500);
    expect(existsSync(join(w.inbox.store.dir, "launch", a.id))).toBe(false);
  });

  test("a tagged machine (no owner): the login its allowlist names starts, stops and deletes like the owner", async () => {
    const w = await world({ tagged: true, config: { inboxLaunch: { enabled: true } } });
    const project = w.inbox.store.ensureProject({ name: "app", root: join(w.dataDir, "app") });
    mkdirSync(project.root, { recursive: true });
    const send: Call = { path: "/api/inbox/messages", body: { idempotency_key: "k-tagged", body: "Fix the build.", to: { launch: { agent: "claude-code", project_id: project.id } } } };
    // Past who they are: only the sandbox's missing `claude` stops the start.
    expect(await answerOf(await call(w, "other", send))).toEqual([409, "agent_unavailable"]);
    const id = inboxId("lch");
    const started = w.inbox.store.startPersonThread({
      project_id: project.id,
      body: "Fix the build.",
      to: { host: "claude-code", session: `launch:${id}` },
      idempotency_key: "k-seed",
      launch: { id, agent: "claude-code", session_ref: null, folder: project.root, scratch: false, started_at: new Date().toISOString() },
    });
    w.inbox.store.settleLaunch(started.message.id, { to: { host: "claude-code", session: "sess-t" }, session_ref: "st" });
    expect((await call(w, "other", { path: `/api/inbox/launch/${id}/stop`, body: {} })).status).toBe(200);
    expect((await call(w, "other", { path: `/api/inbox/launch/${id}/delete`, body: {} })).status).toBe(200);
    expect(w.inbox.store.message(started.message.id)!.launch!.deleted_at).toBeString();
  });
});

describe("launch settings are the owner's, on their phone too", () => {
  test("the full-permissions switch: the owner over the tailnet and this computer change it", async () => {
    const w = await world({ config: { inboxLaunch: { enabled: true } } });
    const set = (caller: Caller, on: boolean) => call(w, caller, { path: "/api/inbox/launch/settings", body: { full_permissions: on } });
    const fullPermissions = () => (w.config().inboxLaunch as Json).fullPermissions;
    expect(fullPermissions()).toBeUndefined();
    expect((await set("owner", true)).status).toBe(200);
    expect(fullPermissions()).toBe(true);
    expect((await set("local", false)).status).toBe(200);
    expect(fullPermissions()).toBe(false);
  });

  test("the scratch folder: the owner over the tailnet sets it", async () => {
    const w = await world({ config: { inboxLaunch: { enabled: true } } });
    const folder = join(w.dataDir, "scratch-here");
    const set = (caller: Caller) => call(w, caller, { path: "/api/inbox/launch/settings", body: { scratch_dir: folder } });
    const scratchDir = () => (w.config().inboxLaunch as Json).scratchDir;
    expect(scratchDir()).toBeUndefined();
    expect((await set("owner")).status).toBe(200);
    expect(scratchDir()).toBe(folder);
  });

  test("a tagged machine (no owner): the login its allowlist names changes it like the owner", async () => {
    const w = await world({ tagged: true, config: { inboxLaunch: { enabled: true } } });
    expect((await call(w, "other", { path: "/api/inbox/launch/settings", body: { full_permissions: true } })).status).toBe(200);
    expect((w.config().inboxLaunch as Json).fullPermissions).toBe(true);
  });
});

describe("a launched agent's permission prompt over the tailnet", () => {
  const PERM_SESSION = "0d6c2f1e-5b7a-4c8e-9f00-cccccccccccc";
  const PERM_CARD = [
    "```",
    "rm -rf build",
    "```",
    "",
    "in `~/app`",
    "",
    ":::question",
    "Claude Code wants to run a command",
    "",
    "- [ ] Allow once",
    "- [ ] Deny",
    "- [ ] Auto mode",
    "- [ ] Full permissions",
    ":::",
  ].join("\n");
  /** A permission question, written as the launch's permission route writes it. */
  const ask = (w: World, key: string) => {
    const project = w.inbox.store.ensureProject({ name: "app", root: join(w.dataDir, "app") });
    const author = { kind: "agent" as const, host: "claude-code", session: `perm:${PERM_SESSION}`, name: "Claude Code" };
    return w.inbox.store.sendMessage({ project_id: project.id, author, permission: true, body: PERM_CARD, idempotency_key: `perm-${key}` }).message.id;
  };
  const stateOf = (w: World, id: string) => w.inbox.store.questionsOf(id)[0]!.state;
  const answer = (selected: string) => (w: World, id: string) => {
    const q = w.inbox.store.questionsOf(id)[0]!;
    return { key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: [selected] } };
  };
  const picks = (w: World, caller: Caller, id: string, selected: string) =>
    call(w, caller, { path: `/api/inbox/messages/${id}/picks`, body: { questions: [answer(selected)(w, id)], unsent_only: true, ...(selected === "Full permissions" ? { confirm_full: true } : {}) } });
  const send = (w: World, caller: Caller, id: string, key: string, selected: string) =>
    call(w, caller, { path: `/api/inbox/messages/${id}/reply`, body: { idempotency_key: key, words: "", questions: [answer(selected)(w, id)] } });
  const repliesOf = (w: World, id: string) =>
    w.inbox.store
      .threadMessageIds(w.inbox.store.message(id)!.thread_id)
      .map((m) => w.inbox.store.message(m)!)
      .filter((m) => m.author.kind === "person" && m.reply_to === id);

  const ANSWERS_AS_THE_OWNER: { who: string; caller: Caller; tagged?: boolean }[] = [
    { who: "this computer's window", caller: "local" },
    { who: "the owner over the tailnet", caller: "owner" },
    { who: "a tagged machine's allowed login", caller: "other", tagged: true },
  ];
  for (const { who, caller, tagged } of ANSWERS_AS_THE_OWNER) {
    test(`${who} answers the card`, async () => {
      const w = await world({ tagged, config: { inboxLaunch: { enabled: true } } });
      const id = ask(w, "owner");
      expect((await picks(w, caller, id, "Full permissions")).status).toBe(200);
      expect((await send(w, caller, id, "00000000-0000-4000-8000-000000000301", "Full permissions")).status).toBe(200);
      expect(stateOf(w, id)).toBe("sent");
      expect(repliesOf(w, id)).toHaveLength(1);
    });
  }

  test("the owner's answer through the forward to a linked machine reaches the card there", async () => {
    setEnv("PLANNOTATOR_TEST_SANDBOX", process.env.PLANNOTATOR_TEST_SANDBOX ?? "1");
    const peer = await world({ phones: false, config: { inboxLaunch: { enabled: true } } });
    const w = await world({ phones: false });
    const bearer = (inbox: InboxServer) => ({ Authorization: `Bearer ${inbox.token}`, "Content-Type": "application/json" });
    const offer = (await (await fetch(`http://127.0.0.1:${peer.inbox.port}/api/inbox/control/machines/offer`, { method: "POST", headers: bearer(peer.inbox), body: "{}" })).json()) as Json;
    const linked = await fetch(`http://127.0.0.1:${w.inbox.port}/api/inbox/control/machines/link`, {
      method: "POST",
      headers: bearer(w.inbox),
      body: JSON.stringify({ link: offer.link, address: `http://127.0.0.1:${peer.inbox.port}`, one_way: true }),
    });
    expect(linked.status).toBe(201);
    const machine = ((await linked.json()) as Json).machine.id as string;
    await waitOnline(w, machine);
    const id = ask(peer, "far");
    const forwarded = (path: string, body: Json) => call(w, "owner", { path: `/api/inbox/m/${machine}/messages/${id}/${path}`, body: { seen_through_seq: Number.MAX_SAFE_INTEGER, ...body } });
    expect((await forwarded("picks", { idempotency_key: "00000000-0000-4000-8000-000000000306", questions: [answer("Allow once")(peer, id)], unsent_only: true })).status).toBe(200);
    expect((await forwarded("reply", { idempotency_key: "00000000-0000-4000-8000-000000000305", words: "", questions: [answer("Allow once")(peer, id)] })).status).toBe(200);
    expect(stateOf(peer, id)).toBe("sent");
  });
});

describe("where the person wrote it reaches the agent (inbox-sent-from.ts)", () => {
  const SESSION = "ses-where";
  const WORDS = "send me the link to the preview you built";
  const projectOf = (w: World) => {
    const root = join(w.dataDir, "shop");
    mkdirSync(root, { recursive: true });
    return { root, project: w.inbox.store.ensureProject({ name: "shop", root }) };
  };
  const ask = (w: World, key: string) =>
    w.inbox.store.sendMessage({ project_id: projectOf(w).project.id, author: { kind: "agent", host: "claude-code", session: SESSION, name: "Claude Code" }, body: "The preview is up.", idempotency_key: key }).message.id;
  const poll = async (w: World) => {
    const response = await fetch(`http://127.0.0.1:${w.inbox.port}${INBOX_BRIDGE_POLL_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${w.inbox.token}` },
      body: JSON.stringify({ session: SESSION, host: "claude-code", waitMs: 0, project_path: projectOf(w).root, started_at: Date.now(), busy: false, tags: true }),
    });
    expect(response.status).toBe(200);
    return parseInboxBridgeCommands(await response.text());
  };

  test("this computer's window records here and adds nothing; the owner over the tailnet gets the line in the delivered turn", async () => {
    const w = await world();
    await poll(w);
    const TAILNET = inboxSentFromLine({ sent_from: { kind: "tailnet" } });
    for (const [caller, key, expected] of [
      ["local", "00000000-0000-4000-8000-000000000401", { kind: "here" }],
      ["owner", "00000000-0000-4000-8000-000000000402", { kind: "tailnet" }],
    ] as const) {
      const id = ask(w, `where-${caller}`);
      const response = await call(w, caller, { path: `/api/inbox/messages/${id}/reply`, body: { idempotency_key: key, words: WORDS, questions: [] } });
      expect(response.status).toBe(200);
      const { reply } = (await response.json()) as Json;
      expect(w.inbox.store.message(reply.id)!.sent_from).toEqual(expected);
      const command = (await poll(w)).find((c) => c.id === reply.id);
      expect(command?.body).toBe(caller === "local" ? WORDS : `${WORDS}\n\n${TAILNET}`);
    }
  });

  test("the owner's own browser at this computer's own tailnet address is this computer: here, and nothing is said", async () => {
    const w = await world();
    await poll(w);
    const id = ask(w, "where-own-node");
    const response = await call(w, "owner", { path: `/api/inbox/messages/${id}/reply`, body: { idempotency_key: "00000000-0000-4000-8000-000000000405", words: WORDS, questions: [] } }, { "X-Forwarded-For": SELF_IP });
    expect(response.status).toBe(200);
    const { reply } = (await response.json()) as Json;
    expect(w.inbox.store.message(reply.id)!.sent_from).toEqual({ kind: "here" });
    expect((await poll(w)).find((c) => c.id === reply.id)?.body).toBe(WORDS);
  });

  test("a New message in a thread over the tailnet carries the line to the agent", async () => {
    const w = await world();
    await poll(w);
    const threadId = w.inbox.store.message(ask(w, "where-new-message"))!.thread_id;
    const response = await call(w, "owner", { path: `/api/inbox/threads/${threadId}/message`, body: { idempotency_key: "00000000-0000-4000-8000-000000000406", session: SESSION, body: WORDS } });
    expect(response.status).toBe(200);
    const { message } = (await response.json()) as Json;
    expect(w.inbox.store.message(message.id)!.sent_from).toEqual({ kind: "tailnet" });
    const command = (await poll(w)).find((c) => c.id === message.id);
    expect(command?.body).toBe(`${WORDS}\n\n${inboxSentFromLine({ sent_from: { kind: "tailnet" } })}`);
  });

  test("a reply forwarded by a linked computer says that computer, and where the person was when not at its window", async () => {
    setEnv("PLANNOTATOR_TEST_SANDBOX", process.env.PLANNOTATOR_TEST_SANDBOX ?? "1");
    const peer = await world({ phones: false });
    const w = await world({ phones: false });
    const bearer = (inbox: InboxServer) => ({ Authorization: `Bearer ${inbox.token}`, "Content-Type": "application/json" });
    const offer = (await (await fetch(`http://127.0.0.1:${peer.inbox.port}/api/inbox/control/machines/offer`, { method: "POST", headers: bearer(peer.inbox), body: "{}" })).json()) as Json;
    const linked = await fetch(`http://127.0.0.1:${w.inbox.port}/api/inbox/control/machines/link`, {
      method: "POST",
      headers: bearer(w.inbox),
      body: JSON.stringify({ link: offer.link, address: `http://127.0.0.1:${peer.inbox.port}`, one_way: true }),
    });
    expect(linked.status).toBe(201);
    const machine = ((await linked.json()) as Json).machine.id as string;
    await waitOnline(w, machine);
    for (const [caller, key] of [
      ["local", "00000000-0000-4000-8000-000000000403"],
      ["owner", "00000000-0000-4000-8000-000000000404"],
    ] as const) {
      const id = ask(peer, `far-${caller}`);
      const response = await call(w, caller, { path: `/api/inbox/m/${machine}/messages/${id}/reply`, body: { seen_through_seq: Number.MAX_SAFE_INTEGER, idempotency_key: key, words: WORDS, questions: [] } });
      expect(response.status).toBe(200);
      const { reply } = (await response.json()) as Json;
      const from = peer.inbox.store.message(reply.id)!.sent_from as Json;
      expect(from.kind).toBe("machine");
      expect(typeof from.name === "string" && from.name.length > 0).toBe(true);
      expect(from.via).toBe(caller === "owner" ? "tailnet" : undefined);
      expect(inboxSentFromLine({ sent_from: from })).toContain(from.name);
    }
  });
});

describe("where the person wrote it, read by an agent on the linked computer (inbox-sent-from-reader.ts)", () => {
  const SESSION = "ses-far-reader";
  test("the computer that forwarded it is the reader's own: no line; the thread's own window names that computer", async () => {
    setEnv("PLANNOTATOR_TEST_SANDBOX", process.env.PLANNOTATOR_TEST_SANDBOX ?? "1");
    // Two names, so a line naming the wrong computer cannot pass for the right one. Each Inbox takes its name when it first offers or links.
    setEnv("PLANNOTATOR_MACHINE_NAME", "MacBook");
    const peer = await world({ phones: false });
    const bearer = (inbox: InboxServer) => ({ Authorization: `Bearer ${inbox.token}`, "Content-Type": "application/json" });
    const offer = (await (await fetch(`http://127.0.0.1:${peer.inbox.port}/api/inbox/control/machines/offer`, { method: "POST", headers: bearer(peer.inbox), body: "{}" })).json()) as Json;
    setEnv("PLANNOTATOR_MACHINE_NAME", "Studio");
    const w = await world({ phones: false });
    const linked = await fetch(`http://127.0.0.1:${w.inbox.port}/api/inbox/control/machines/link`, {
      method: "POST",
      headers: bearer(w.inbox),
      body: JSON.stringify({ link: offer.link, address: `http://127.0.0.1:${peer.inbox.port}`, one_way: true }),
    });
    expect(linked.status).toBe(201);
    const machine = ((await linked.json()) as Json).machine.id as string;
    await waitOnline(w, machine);
    const root = join(peer.dataDir, "shop");
    mkdirSync(root, { recursive: true });
    const project = peer.inbox.store.ensureProject({ name: "shop", root });
    const id = peer.inbox.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: SESSION, name: "Claude Code" }, body: "Which size?", idempotency_key: "far-reader" }).message.id;
    // In this computer's window, and over its tailnet: forwarded to the thread's computer, which records where.
    const replies: Record<string, string> = {};
    for (const [caller, key] of [
      ["local", "00000000-0000-4000-8000-000000000407"],
      ["owner", "00000000-0000-4000-8000-000000000408"],
    ] as const) {
      const response = await call(w, caller, { path: `/api/inbox/m/${machine}/messages/${id}/reply`, body: { seen_through_seq: Number.MAX_SAFE_INTEGER, idempotency_key: key, words: `Large (${caller}).`, questions: [] } });
      expect(response.status).toBe(200);
      replies[caller] = ((await response.json()) as Json).reply.id as string;
    }
    // In the thread's computer's own window.
    const there = await call(peer, "local", { path: `/api/inbox/messages/${id}/reply`, body: { idempotency_key: "00000000-0000-4000-8000-000000000409", words: "Large (there).", questions: [] } });
    expect(there.status).toBe(200);
    replies.there = ((await there.json()) as Json).reply.id as string;
    expect(peer.inbox.store.message(replies.local)!.sent_from).toEqual({ kind: "machine", name: "Studio" });
    expect(peer.inbox.store.message(replies.there)!.sent_from).toEqual({ kind: "here" });
    // Written as the person with no record (a program's call to the store, as the Inbox's own notes are): no line anywhere.
    replies.program = peer.inbox.store.sendReply(id, { words: "Large (program).", idempotency_key: "far-reader-program" }).reply.id;
    // Re-ask all pressed over this computer's tailnet, forwarded there: each note says where.
    const block = [":::question", "Which colour?", "", "- [ ] Red", "- [ ] Green", ":::"].join("\n");
    const colour = peer.inbox.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: SESSION, name: "Claude Code" }, body: block, idempotency_key: "far-reader-colour" }).message;
    const reaskAll = await call(peer, "owner", { path: `/api/inbox/threads/${colour.thread_id}/reask`, body: { batch_id: "far-reader-batch" } });
    expect(reaskAll.status).toBe(200);
    const note = ((await reaskAll.json()) as Json).asked[0].reply_id as string;
    expect(peer.inbox.store.message(note)!.sent_from).toEqual({ kind: "tailnet" });

    const client = new Client({ name: "inbox-far-reader-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${w.inbox.port}/mcp`)));
    try {
      const read = (await client.callTool({ name: "read_thread", arguments: { thread_id: id } })) as { isError?: boolean; content: { text: string }[]; structuredContent: Json };
      expect(read.isError).toBeFalsy();
      const shownAs = read.structuredContent.machine.name as string;
      expect(shownAs).toBe("MacBook");
      const lines = Object.fromEntries((read.structuredContent.thread.messages as Json[]).map((m) => [m.id, m.sent_from ?? null]));
      expect(lines[replies.local]).toBeNull();
      expect(lines[replies.owner]).toBe(inboxSentFromLine({ sent_from: { kind: "tailnet" } }));
      expect(lines[replies.there]).toBe(inboxSentFromLine({ sent_from: { kind: "machine", name: shownAs } }));
      expect(lines[replies.program]).toBeNull();
      expect(read.content[0]!.text).not.toContain(inboxSentFromLine({ sent_from: { kind: "machine", name: "Studio" } }));
    } finally {
      await client.close().catch(() => {});
    }
  });
});

describe("a tagged machine: the login its allowlist names has every route the owner has", () => {
  for (const row of OPENED) {
    test(row.name, async () => {
      const w = await world({ ...row.world, tagged: true });
      expect(await answerOf(await call(w, "other", row.call(w)))).toEqual([row.ok ?? 200, undefined]);
      if (row.did) expect(row.did(w)).toBe(true);
    });
  }
});

/**
 * Parity (owner ruling 2026-11-11: "I want to use it the same way on my phone as I can on my computers"): every
 * route the audit found treated the owner over the tailnet differently from this computer answers the owner exactly
 * as it answers this computer. Each caller gets a world of its own, so a write by one never changes what the next one
 * is answered. A row that fails here is a limit coming back.
 */
const projectOf = (w: World) => w.inbox.store.ensureProject({ name: "web", root: join(w.dataDir, "web") }).id;
const UNKNOWN_MACHINE = `ibx_01K${"0".repeat(22)}N`;
const PARITY: { name: string; call: (w: World) => Call; world?: WorldOptions; shows?: true }[] = [
  { name: "Pair a phone: GET pairing", call: () => ({ path: "/api/inbox/pairing" }) },
  { name: "Pair a phone: POST pairing (the code)", call: () => ({ path: "/api/inbox/pairing", body: {} }) },
  { name: "Pair a phone: GET pairing/checks (step 1)", call: () => ({ path: "/api/inbox/pairing/checks" }) },
  { name: "the phone's Tailscale way: POST tailnet", call: () => ({ path: "/api/inbox/tailnet", body: { on: false } }) },
  { name: "the phone's Wi-Fi way: POST lan", call: () => ({ path: "/api/inbox/lan", body: { on: false } }) },
  { name: "Over your tailnet: Keep it on at every start", call: () => ({ path: "/api/inbox/settings", body: { tailscale: { on: true } } }) },
  { name: "Link a machine: POST machines/offer (the code)", call: () => ({ path: "/api/inbox/machines/offer", body: {} }) },
  { name: "Link a machine: POST machines/link", call: () => ({ path: "/api/inbox/machines/link", body: { link: "plannotator://link" } }) },
  { name: "Unlink: POST machines/:id/unlink", call: () => ({ path: `/api/inbox/machines/${UNKNOWN_MACHINE}/unlink`, body: {} }) },
  { name: "the sound dialog's claim", call: () => ({ path: "/api/inbox/sound/dialog", body: {} }), world: { config: { inboxSound: { dialogDueFor: "0.28.10" } } }, shows: true },
  { name: "the list options dialog's claim", call: () => ({ path: "/api/inbox/list-intro", body: {} }) },
  { name: "the agent note's claim", call: () => ({ path: "/api/inbox/reveal", body: { id: "agent_note", agents: ["codex"] } }), shows: true },
  { name: "What's new", call: () => ({ path: "/api/inbox/whats-new?version=0.28.12" }) },
  { name: "What's new: the releases panel", call: () => ({ path: "/api/inbox/whats-new/releases" }) },
  { name: "a project's picture: GET", call: (w) => ({ path: `/api/inbox/projects/${projectOf(w)}/picture?logo=1` }) },
  { name: "a project's picture: Set picture… (take it away)", call: (w) => ({ path: `/api/inbox/projects/${projectOf(w)}/picture`, body: { picture: null } }) },
  { name: "settings float_drafts", call: () => ({ path: "/api/inbox/settings", body: { float_drafts: { on: true } } }) },
  { name: "settings mark_read_warning", call: () => ({ path: "/api/inbox/settings", body: { mark_read_warning: { on: false } } }) },
  { name: "settings split_view", call: () => ({ path: "/api/inbox/settings", body: { split_view: { on: true } } }) },
];

describe("the owner over the tailnet gets what this computer gets", () => {
  for (const row of PARITY) {
    test(row.name, async () => {
      const answers: Partial<Record<Caller, [number, string | undefined]>> = {};
      const shown: Partial<Record<Caller, unknown>> = {};
      for (const caller of CALLERS) {
        const w = await world(row.world);
        const response = await call(w, caller, row.call(w));
        shown[caller] = row.shows ? ((await response.clone().json()) as Json).show : undefined;
        answers[caller] = await answerOf(response);
      }
      expect(answers.local![0]).toBeLessThan(500);
      expect(answers.owner).toEqual(answers.local);
      // A one-time dialog's claim: this computer's page and the owner's other devices get it.
      if (row.shows) expect(shown).toEqual({ local: true, owner: true });
    });
  }

  test("a paired phone's door reads What's new and a project's picture as the window does", async () => {
    const w = await world();
    const base = `http://127.0.0.1:${w.inbox.port}`;
    const post = (path: string, body: Json = {}) => fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("/api/inbox/tailnet", { on: true })).status).toBe(200);
    const offer = (await (await post("/api/inbox/pairing")).json()) as Json;
    const token = ((await (await post("/api/inbox/device/pair", { code: offer.offer.code, name: "iPhone", platform: "ios" })).json()) as Json).token as string;
    const doorPort = (JSON.parse(readFileSync(join(w.dataDir, "inbox", "inbox.json"), "utf8")) as Json).tailnet.door_port as number;
    const door = (route: string) => fetch(`http://127.0.0.1:${doorPort}/api/inbox/device/${route}`, { headers: { Authorization: `Bearer ${token}`, Host: `${MAGIC}:8443`, "X-Forwarded-Proto": "https" } });
    for (const route of ["whats-new?version=0.28.12", "whats-new/releases", `projects/${projectOf(w)}/picture?logo=1`]) {
      const window = await answerOf(await fetch(`${base}/api/inbox/${route}`));
      expect([route, ...(await answerOf(await door(route)))]).toEqual([route, ...window]);
    }
  });

  test("the settings model: the owner's page reads what this computer's reads, but where it is", async () => {
    const w = await world();
    const read = async (caller: Caller) => (await (await call(w, caller, { path: "/api/inbox/settings" })).json()) as Json;
    const local = await read("local");
    const owner = await read("owner");
    expect(owner.via).toBe("tailnet");
    // The voice line names the computer for a page that is not on it, and the line's timer counts down between the
    // two reads; nothing else differs.
    const strip = (model: Json) => ({ ...model, via: null, voice: { ...model.voice, computer: null }, reveal: { ...model.reveal, again_in: null } });
    expect(strip(owner)).toEqual(strip(local));
  });
});

describe("what stays refused for everyone over the tailnet", () => {
  for (const row of BLOCKED) {
    test(row.name, async () => {
      const w = await world();
      const mappings = [...w.ts.serve];
      expect(await answerOf(await call(w, "owner", row.call(w)))).toEqual(REFUSED);
      expect(w.opened).toEqual([]);
      expect([...w.ts.serve]).toEqual(mappings);
      // The Inbox is still running: no stop, no restart.
      expect((await fetch(`http://127.0.0.1:${w.inbox.port}/api/inbox/health`)).status).toBe(200);
      if (row.local === "answers") expect((await call(w, "local", row.call(w))).status).toBeLessThan(300);
      else if (row.local) expect(await answerOf(await call(w, "local", row.call(w)))).toEqual(row.local as [number, string]);
    });
  }
});

describe("another site never rides the owner's login", () => {
  const WRITES = OPENED.map((row) => row.call).filter((make) => make({ card: { id: "crd_x" } } as World).body !== undefined);
  const forged: [string, Record<string, string>, [number, string]][] = [
    ["another site's Origin", { Origin: "https://evil.example", "Sec-Fetch-Site": "" }, [403, "cross_origin"]],
    ["Origin: null (a sandboxed frame)", { Origin: "null", "Sec-Fetch-Site": "" }, [403, "cross_origin"]],
    ["Sec-Fetch-Site: cross-site, whatever Origin says", { "Sec-Fetch-Site": "cross-site" }, [403, "cross_site"]],
    ["Sec-Fetch-Site: same-site (another machine of the tailnet)", { "Sec-Fetch-Site": "same-site" }, [403, "cross_site"]],
  ];

  test("every opened POST, each forged four ways: refused, and nothing happened", async () => {
    const w = await world();
    const before = savedBytes(w.dataDir);
    for (const make of WRITES) {
      const request = make(w);
      for (const [name, headers, refused] of forged) {
        expect([request.path, name, ...(await answerOf(await call(w, "owner", request, headers)))]).toEqual([request.path, name, ...refused]);
      }
    }
    expect(w.launches).toEqual([]);
    expect(savedBytes(w.dataDir)).toBe(before);
    expect(existsSync(join(w.dataDir, "inbox", "voice-key"))).toBe(false);
    expect(w.forgeCalls).toEqual([]);
  });

  test("a read of the agents from another site is refused before the route", async () => {
    const w = await world();
    expect(await answerOf(await call(w, "owner", { path: "/api/inbox/agents" }, { "Sec-Fetch-Site": "cross-site" }))).toEqual([403, "cross_site"]);
    expect(await answerOf(await call(w, "owner", { path: "/api/inbox/update" }, { "Sec-Fetch-Site": "same-site" }))).toEqual([403, "cross_site"]);
  });

  test("a stale tab is 409 before anything happens, on every opened POST", async () => {
    const w = await world();
    for (const make of WRITES) {
      const request = make(w);
      const stale = { ...request, body: { ...request.body, serverSession: "0".repeat(32) } };
      const listener = w.inbox.tailscale.listenerPort()!;
      const response = await fetch(`http://127.0.0.1:${listener}${stale.path}`, {
        method: "POST",
        headers: { Host: `${MAGIC}:${w.inbox.port}`, Origin: `https://${MAGIC}:${w.inbox.port}`, "X-Forwarded-Proto": "https", "Tailscale-User-Login": OWNER, "Content-Type": "application/json" },
        body: JSON.stringify(stale.body),
      });
      expect([stale.path, response.status]).toEqual([stale.path, 409]);
    }
    expect(w.launches).toEqual([]);
  });

  test("no Origin and no Sec-Fetch-Site (a program, no browser): the login still decides, as the door the listener is", async () => {
    const w = await world();
    const listener = w.inbox.tailscale.listenerPort()!;
    const bare = (login: string | null, path = "/api/inbox/settings") =>
      fetch(`http://127.0.0.1:${listener}${path}`, {
        method: "POST",
        headers: { Host: `${MAGIC}:${w.inbox.port}`, "Content-Type": "application/json", ...(login ? { "Tailscale-User-Login": login } : {}) },
        body: JSON.stringify({ auto_update: true }),
      });
    // A tagged device (no login), then other accounts (one the ignored allowlist names): the listener refuses them all.
    expect(await answerOf(await bare(null))).toEqual([403, "tailnet_identity_required"]);
    expect(await answerOf(await bare("stranger@example.com"))).toEqual(NOT_OWNER);
    expect(await answerOf(await bare(OTHER))).toEqual(NOT_OWNER);
    expect(w.config().autoUpdate).toBeUndefined();
    // The owner's own program: no browser to protect, Tailscale says who it is.
    expect((await bare(OWNER)).status).toBe(200);
    expect(w.config().autoUpdate).toBe(true);
  });
});

describe("the login header counts only on the tailnet listener", () => {
  test("forged on the window's own port: refused on every opened route, and nothing happened", async () => {
    const w = await world();
    const before = savedBytes(w.dataDir);
    for (const row of OPENED) {
      const answer = await call(w, "local", row.call(w), { "Tailscale-User-Login": OWNER });
      expect([row.name, ...(await answerOf(answer))]).toEqual([row.name, ...REFUSED]);
    }
    expect(w.launches).toEqual([]);
    expect(savedBytes(w.dataDir)).toBe(before);
    expect(existsSync(join(w.dataDir, "inbox", "voice-key"))).toBe(false);
  });

  test("forged at a phone's door: nothing of the list is a door route, the door listener serves nothing else, and the header never reaches the window", async () => {
    const w = await world();
    const base = `http://127.0.0.1:${w.inbox.port}`;
    const post = (path: string, body: Json = {}) => fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("/api/inbox/tailnet", { on: true })).status).toBe(200);
    const offer = (await (await post("/api/inbox/pairing")).json()) as Json;
    const paired = await post("/api/inbox/device/pair", { code: offer.offer.code, name: "iPhone", platform: "ios" });
    expect(paired.status).toBe(201);
    const token = ((await paired.json()) as Json).token as string;
    const doorPort = (JSON.parse(readFileSync(join(w.dataDir, "inbox", "inbox.json"), "utf8")) as Json).tailnet.door_port as number;
    const door = (path: string, method = "GET", body?: Json) =>
      fetch(`http://127.0.0.1:${doorPort}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Tailscale-User-Login": OWNER, Host: `${MAGIC}:8443`, "X-Forwarded-Proto": "https", ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    // A door route answers, so the header was not sent on: the window's port would have refused it.
    expect((await door("/api/inbox/device/threads")).status).toBe(200);
    for (const route of ["update", "update/check", "update/snooze", "agents", "agents/notes", "agents/seen", "settings", "cards/marks", "voice/key"]) {
      expect([route, ...(await answerOf(await door(`/api/inbox/device/${route}`)))]).toEqual([route, 404, "device_route_not_found"]);
      const posted = await door(`/api/inbox/device/${route}`, "POST", { idempotency_key: `k-${route}`, key: KEY, auto_update: true });
      expect([route, ...(await answerOf(posted))]).toEqual([route, 404, "device_route_not_found"]);
    }
    // The window's paths on the door's listener: not a door route, whoever it claims to be.
    for (const path of ["/api/inbox/update", "/api/inbox/agents", "/api/inbox/settings", "/api/inbox/voice/key"]) {
      expect([path, ...(await answerOf(await door(path)))]).toEqual([path, 404, "device_route_not_found"]);
      expect([path, ...(await answerOf(await door(path, "POST", {})))]).toEqual([path, 404, "device_route_not_found"]);
    }
    expect(w.launches).toEqual([]);
    expect(existsSync(join(w.dataDir, "inbox", "voice-key"))).toBe(false);
  });
});

describe("a linked machine gains none of it", () => {
  test("no opened route is a door route or a forwardable write; this computer's gh runs for a linked machine on the PR board's routes only", () => {
    const all = doorRouteNames();
    const names = all.join("\n");
    for (const word of ["settings", "voice"]) expect(names).not.toContain(` ${word}`);
    // Only which Inboxes an agent is in, for a linked machine's token and never a phone's.
    expect(all.filter((name) => name.includes(" agents"))).toEqual(["POST agents/inboxes"]);
    expect(doorRouteOf("POST", "agents/inboxes", false)).toBeNull();
    // The Board's cards are door routes (mark `cards`, its own machine's store); their marks run this computer's gh and are not.
    expect(names).not.toContain("cards/marks");
    // A linked machine may run PR actions with this computer's GitHub sign-in (mark `pulls`, inbox-machines.md "The PR
    // board"). These are every door route that runs this computer's gh / glab: the board's reads, a thread's PRs (read
    // and stored here; gh only reads their state), and the three writes. A new PR route or `forge` write fails here until it is named.
    // "Changed since you looked" (`POST pulls/looked`) is a record kept here, a `set`: it runs no gh.
    expect(doorWriteKind("pulls/looked")).toBe("set");
    // Start review thread's tie (`POST pulls/owner`) is a record kept here; gh only reads the list to find its PRs. Its
    // kind is `forge` for the sending: never held, the window's mark only.
    expect(doorWriteKind("pulls/owner")).toBe("forge");
    expect(all.filter((name) => name.includes("pulls") && name !== "POST pulls/looked")).toEqual([
      "GET pulls",
      // `pull`: one PR read for a page open on it after it left the board, as its diff is (a read, never a write).
      "GET pulls/(risk|pull|details|diff|file|repo-files|repo-file|avatar|media|media/sizes)",
      "POST pulls/(close|reopen|merge|owner)",
      "GET threads/:id/pulls",
      "POST threads/:id/pulls",
    ]);
    // The door routes that write with gh / glab: exactly these, each a `forge` write (never held, a window's press only).
    expect(Object.entries(DOOR_WRITES).filter(([, kind]) => kind === "forge").map(([name]) => name).sort()).toEqual(["POST pulls/close", "POST pulls/merge", "POST pulls/owner", "POST pulls/reopen"]);
    for (const verb of ["close", "merge", "reopen"]) expect(doorWriteKind(`pulls/${verb}`)).toBe("forge");
    expect(doorWriteKind("threads/msg_1/pulls")).toBe("set");
    // A linked machine's `update` (read it, start it) is the one exception, and it is not on the allowlist: the forward refuses it (below), and only a machine's token reaches it.
    expect(names.split("\n").filter((name) => name.includes("update"))).toEqual(["GET update", "POST update"]);
    for (const route of ["update/check", "update/snooze", "agents", "agents/notes", "agents/seen", "settings", "cards/marks", "voice/key"]) {
      expect([route, doorWriteKind(route)]).toEqual([route, null]);
    }
  });

  test("the owner over the tailnet, through the forward to a linked machine: refused there, nothing runs there", async () => {
    setEnv("PLANNOTATOR_TEST_SANDBOX", process.env.PLANNOTATOR_TEST_SANDBOX ?? "1");
    const peer = await world({ phones: false });
    const peerConfig = savedBytes(peer.dataDir);
    const w = await world({ phones: false });
    const bearer = (inbox: InboxServer) => ({ Authorization: `Bearer ${inbox.token}`, "Content-Type": "application/json" });
    const offer = (await (
      await fetch(`http://127.0.0.1:${peer.inbox.port}/api/inbox/control/machines/offer`, { method: "POST", headers: bearer(peer.inbox), body: "{}" })
    ).json()) as Json;
    const linked = await fetch(`http://127.0.0.1:${w.inbox.port}/api/inbox/control/machines/link`, {
      method: "POST",
      headers: bearer(w.inbox),
      body: JSON.stringify({ link: offer.link, address: `http://127.0.0.1:${peer.inbox.port}`, one_way: true }),
    });
    expect(linked.status).toBe(201);
    const machine = ((await linked.json()) as Json).machine.id as string;
    await waitOnline(w, machine);

    // `update` has a window route of its own, so the forward itself refuses it, read and write.
    const update = `/api/inbox/m/${machine}/update`;
    expect(await answerOf(await call(w, "owner", { path: update }))).toEqual([404, "not_found"]);
    expect(await answerOf(await call(w, "owner", { path: update, body: { auto_update: true } }))).toEqual([404, "not_found"]);
    for (const route of ["update/check", "update/snooze", "agents", "agents/notes", "settings", "cards/marks", "voice/key"]) {
      const path = `/api/inbox/m/${machine}/${route}`;
      expect([route, ...(await answerOf(await call(w, "owner", { path })))]).toEqual([route, 404, "device_route_not_found"]);
      expect([route, ...(await answerOf(await call(w, "owner", { path, body: { key: KEY, auto_update: true, reach: true, agent: "codex" } })))]).toEqual([route, 404, "not_found"]);
    }
    expect(peer.launches).toEqual([]);
    expect(peer.fake.calls().filter((c) => c.args[0] === "mcp")).toEqual([]);
    expect(existsSync(join(peer.dataDir, "inbox", "voice-key"))).toBe(false);
    expect(savedBytes(peer.dataDir)).toBe(peerConfig);
  });
});

async function waitOnline(w: World, machine: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const machines = ((await (await fetch(`http://127.0.0.1:${w.inbox.port}/api/inbox/machines`)).json()) as Json).machines as Json[];
    if (machines.find((m) => m.id === machine)?.state === "online") return;
    await Bun.sleep(25);
  }
  throw new Error("the linked machine did not come online");
}

describe("updating from the phone", () => {
  test("the install script fails: the old Inbox keeps running, the phone reads why and can try again", async () => {
    const w = await world();
    expect((await call(w, "owner", { path: "/api/inbox/update", body: {} })).status).toBe(200);
    expect(w.launches).toHaveLength(1);

    // The installer's wrapper exited non-zero: what it leaves on disk, and the lock gone.
    writeFileSync(join(w.dataDir, "update-result.json"), JSON.stringify({ version: "v0.28.12", exitCode: 1 }));
    rmSync(join(w.dataDir, "update.lock"), { force: true });

    const details = async () => (await (await call(w, "owner", { path: "/api/inbox/update/check", body: {} })).json()) as Json;
    let seen = await details();
    for (let i = 0; i < 100 && seen.update?.state !== "failed"; i++) {
      await Bun.sleep(25);
      seen = await details();
    }
    expect(seen.update).toMatchObject({ state: "failed", version: "0.28.12", current: "0.28.10" });
    expect(seen.failure).toMatchObject({ exit_code: 1 });
    expect(seen.log).toContain("update.log");
    expect(seen.command).toContain("install");

    // Still this Inbox, on the old version, over the tailnet, and it offers Try Again.
    const health = (await (await call(w, "owner", { path: "/api/inbox/health" })).json()) as Json;
    expect([health.version, health.serverSession]).toEqual(["0.28.10", w.inbox.serverSession]);
    expect((await call(w, "owner", { path: "/api/inbox/update", body: {} })).status).toBe(200);
    expect(w.launches).toHaveLength(2);
  });

  test("the install script cannot start: a plain refusal, and the Inbox runs on", async () => {
    const w = await world({
      launchInstaller: () => {
        throw new Error("spawn failed");
      },
    });
    const answer = await call(w, "owner", { path: "/api/inbox/update", body: {} });
    const body = (await answer.json()) as Json;
    expect([answer.status, body.code]).toEqual([409, "update_launch_failed"]);
    expect(body.error).toContain("could not be started");
    expect((await call(w, "owner", { path: "/api/inbox/health" })).status).toBe(200);
  });

  test("a second press while the first runs: refused, one install", async () => {
    const w = await world();
    expect((await call(w, "owner", { path: "/api/inbox/update", body: {} })).status).toBe(200);
    expect(await answerOf(await call(w, "local", { path: "/api/inbox/update", body: {} }))).toEqual([409, "update_locked"]);
    expect(w.launches).toHaveLength(1);
  });
});
