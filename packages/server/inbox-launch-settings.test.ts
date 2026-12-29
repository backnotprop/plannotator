/**
 * Settings → Agents' read of how a launch would start (GET /api/inbox/launch/settings),
 * on a real launch module over a temp data dir and a temp home. What each test guards:
 * another site's page is refused before the person's login shell is
 * started; concurrent reads share one shell read; the person's own bypass consent, read
 * from their Claude files, decides whether Full permissions can apply; and a person
 * whose Claude settings set a default mode is not shown (or started in) auto mode. And
 * Settings → Agents' "Start agents from New message" switch: absent in config.json is on,
 * an explicit false is off, and its POST writes config.json and turns launch on or off at
 * once (no restart), the read and the switch itself still answering while off.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createConductorApi } from "./inbox-conductor-api";
import { createInboxLaunch } from "./inbox-launch";
import { createInboxCompose } from "./inbox-compose";
import { createInboxLiveSessions } from "./inbox-sessions";
import { claudeBypassSetup, createAgentEnvironmentFor } from "./inbox-agents";

const restore: (() => void)[] = [];
/** The machine's owner over the tailnet (the only login the tailnet listener lets in). */
const OWNER = "owner@example.com";
afterEach(() => {
  for (const undo of restore.splice(0).reverse()) undo();
});

function setEnv(name: string, value: string) {
  const before = process.env[name];
  process.env[name] = value;
  restore.push(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}

function setup(options: { shellSkips?: boolean; claude?: Record<string, unknown>; claudeLocal?: Record<string, unknown>; claudeJson?: Record<string, unknown>; fullPermissions?: boolean; enabled?: boolean | null; platform?: NodeJS.Platform; conductor?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "plannotator-launch-settings-"));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", "1");
  // `enabled: null`: no `enabled` key at all (the 0.29 default).
  const enabled = options.enabled === null ? {} : { enabled: options.enabled ?? true };
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { ...enabled, ...(options.fullPermissions === undefined ? {} : { fullPermissions: options.fullPermissions }) } }));
  if (options.claude) writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify(options.claude));
  if (options.claudeLocal) writeFileSync(join(home, ".claude", "settings.local.json"), JSON.stringify(options.claudeLocal));
  if (options.claudeJson) writeFileSync(join(home, ".claude.json"), JSON.stringify(options.claudeJson));
  const store = InboxStore.open(dataDir);
  const reads = { count: 0 };
  const launch = createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: options.platform ?? "darwin",
    loginEnv: async () => {
      reads.count++;
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { HOME: home, PATH: "", ...(options.shellSkips ? { CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS: "1" } : {}) };
    },
    ownEnv: () => ({ HOME: home }),
    installDirs: [],
    displayFolder: (path) => path,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    selfCommand: ["plannotator"],
    ...(options.conductor === undefined ? {} : { conductor: { api: createConductorApi({ key: async () => null, fetch: async () => new Response(null, { status: 500 }) }), linked: () => options.conductor! } }),
  });
  restore.push(() => launch.stop());
  const get = async (headers: Record<string, string> = {}, via = "local", query = "") => {
    const response = await launch.route(new Request(`http://127.0.0.1:4000/api/inbox/launch/settings${query}`, { headers: { host: "127.0.0.1:4000", ...headers } }), "/api/inbox/launch/settings", via);
    return { status: response!.status, body: (await response!.json()) as { launch?: Record<string, unknown>; code?: string } };
  };
  const call = async (path: string, init: { method?: string; body?: Record<string, unknown>; headers?: Record<string, string> } = {}, via = "local") => {
    const request = new Request(`http://127.0.0.1:4000${path}`, {
      method: init.method ?? (init.body ? "POST" : "GET"),
      headers: { host: "127.0.0.1:4000", ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
    const response = await launch.route(request, new URL(request.url).pathname, via);
    return { status: response!.status, body: (await response!.json()) as { launch?: Record<string, unknown>; code?: string } };
  };
  const post = (body: Record<string, unknown>, headers: Record<string, string> = {}, via = "local") => call("/api/inbox/launch/settings", { body, headers }, via);
  const saved = () => (JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8")) as { inboxLaunch: Record<string, unknown> }).inboxLaunch;
  return { get, post, call, saved, reads, launch, home, store };
}

describe("Start agents from New message (config.json `inboxLaunch.enabled`)", () => {
  test("no `enabled` key is on; an explicit false is off, where only the settings route answers and no shell is read", async () => {
    const absent = setup({ enabled: null });
    expect(absent.launch.enabled()).toBe(true);
    expect((await absent.get()).body.launch).toMatchObject({ enabled: true });
    expect(await absent.launch.composeBlock()).toBeDefined();

    const off = setup({ enabled: false, fullPermissions: true });
    expect(off.launch.enabled()).toBe(false);
    expect(await off.launch.composeBlock()).toBeUndefined();
    // Settings → Agents still reads the switch: off, and nothing about the hidden rows.
    expect(await off.get()).toEqual({ status: 200, body: { launch: { enabled: false, full_permissions: false } } });
    expect(off.reads.count).toBe(0);
    // Every other launch route, and the hidden rows' own settings, stay off.
    expect(await off.call("/api/inbox/launch/folders?path=~")).toMatchObject({ status: 404, body: { code: "launch_off" } });
    expect(await off.post({ full_permissions: false })).toMatchObject({ status: 404, body: { code: "launch_off" } });
    expect(await off.post({ scratch_dir: null })).toMatchObject({ status: 404, body: { code: "launch_off" } });
    expect(off.saved()).toEqual({ enabled: false, fullPermissions: true });
  });

  test("the switch writes config.json, keeps the other launch settings, and launch follows at once both ways", async () => {
    const world = setup({ enabled: null, fullPermissions: false });
    const off = await world.post({ enabled: false });
    expect(off).toEqual({ status: 200, body: { launch: { enabled: false, full_permissions: false } } });
    expect(world.saved()).toEqual({ fullPermissions: false, enabled: false });
    expect(world.launch.enabled()).toBe(false);
    expect(await world.launch.composeBlock()).toBeUndefined();

    const on = await world.post({ enabled: true });
    expect(on.status).toBe(200);
    expect(on.body.launch).toMatchObject({ enabled: true, full_permissions: false });
    expect(world.saved()).toEqual({ fullPermissions: false, enabled: true });
    expect(world.launch.enabled()).toBe(true);
    expect(await world.launch.composeBlock()).toBeDefined();
    expect((await world.post({ full_permissions: true, serverSession: "srv" }, { origin: "http://127.0.0.1:4000" })).status).toBe(200);
  });

  test("full permissions are the person's press in a window: an agent's bare call changes nothing", async () => {
    const world = setup({ enabled: null, fullPermissions: false });
    const origin = { origin: "http://127.0.0.1:4000" };
    for (const [body, headers] of [[{}, {}], [{ serverSession: "srv" }, {}], [{}, origin]] as const) {
      expect(await world.post({ full_permissions: true, ...body }, headers)).toMatchObject({ status: 403, body: { code: "window_only" } });
    }
    expect(world.saved().fullPermissions).toBe(false);
  });

  test("off, it refuses only new starts: an agent already started keeps Stop, Delete, Try again, Trust, Open and its permission hook", async () => {
    const off = setup({ enabled: false });
    const id = `lch_${"0".repeat(26)}`;
    for (const action of ["stop", "delete", "retry", "trust", "open"]) {
      // Past the switch: the route looks the launch up (none by this id here), never `launch_off`.
      const answered = await off.call(`/api/inbox/launch/${id}/${action}`, { body: {} }).then(
        (r) => r.body.code,
        (e: { code?: string }) => e.code,
      );
      expect(answered).not.toBe("launch_off");
    }
    const hook = await off.launch
      .permissionRoute(new Request(`http://127.0.0.1:4000/api/inbox/launch/${id}/permission`, { method: "POST", body: "{}" }), `/api/inbox/launch/${id}/permission`)
      .then(
        async (r) => ((await r!.json()) as { code?: string }).code,
        (e: { code?: string }) => e.code,
      );
    expect(hook).not.toBe("launch_off");
  });

  test("a Send that starts an agent while off is refused in words that say whose switch it is", async () => {
    const off = setup({ enabled: false });
    const live = createInboxLiveSessions({ store: off.store, serverSession: "srv", resolveRoot: async (path) => path });
    const compose = createInboxCompose({
      store: off.store,
      serverSession: "srv",
      live,
      resolveProject: async () => {
        throw new Error("never reached");
      },
      readBody: async (req) => (await req.json()) as Record<string, unknown>,
      json: (body, status = 200) => Response.json(body, { status }),
      launch: off.launch,
    });
    const send = (key: string, door: Parameters<typeof compose.route>[3]) => {
      const url = new URL("http://127.0.0.1:4000/api/inbox/messages");
      const body = { idempotency_key: key, body: "Fix the retries.", to: { launch: { agent: "claude-code", project_id: "prj_x" } } };
      const req = new Request(url, { method: "POST", headers: { host: "127.0.0.1:4000", "content-type": "application/json" }, body: JSON.stringify(body) });
      return compose.route(req, url, true, door).then(
        () => null,
        (e: { code?: string; message?: string }) => ({ code: e.code, message: e.message }),
      );
    };
    expect(await send("k-here", null)).toEqual({ code: "launch_off", message: "Starting agents from the Inbox is off. Turn it on in Settings → Agents." });
    // From a linked machine (remote launch): its window shows these words, about this computer's switch.
    expect(await send("k-there", { machine: true, window: true, from: { machine: "mch_a", name: "MacBook" } })).toEqual({
      code: "launch_off",
      message: "Starting agents is off on that computer. Turn it on in its Settings → Agents.",
    });
    // New agents beside a running one start code here too: another computer sends them from its window only.
    const url = new URL("http://127.0.0.1:4000/api/inbox/messages");
    const body = { idempotency_key: "k-bare", body: "Fix the retries.", to: { host: "claude-code", session: "ses_1" }, starts: [{ label: "New Codex", launch: { agent: "codex", project_id: "prj_x" } }] };
    const refused = await compose.route(new Request(url, { method: "POST", body: JSON.stringify(body) }), url, true, { machine: true, window: false, from: { machine: "mch_a", name: "MacBook" } });
    expect([refused?.status, ((await refused?.json()) as { code?: string }).code]).toEqual([403, "window_only"]);
  });

  test("Windows: the same agents as macOS, Conductor included once it is linked, and the switch works", async () => {
    const agents = ["claude-code", "codex", "opencode", "pi", "oh-my-pi", "mistral-vibe", "antigravity", "muse", "grok", "kiro", "copilot", "devin", "droid", "conductor"];
    const offered = (platform: NodeJS.Platform, conductor: boolean) => {
      const { launch } = setup({ enabled: null, platform, conductor });
      return agents.filter((agent) => launch.offers(agent));
    };
    expect(offered("win32", true)).toEqual(agents);
    expect(offered("win32", true)).toEqual(offered("darwin", true));
    expect(offered("win32", false)).toEqual(agents.slice(0, -1));

    const windows = setup({ enabled: null, platform: "win32" });
    await windows.post({ enabled: false });
    expect(windows.launch.enabled()).toBe(false);
    await windows.post({ enabled: true });
    expect(windows.launch.enabled()).toBe(true);
  });

  test("only a boolean; the owner's phone over the tailnet changes it too", async () => {
    const world = setup({ enabled: null });
    await expect(world.post({ enabled: "false" })).rejects.toMatchObject({ code: "validation_error" });
    expect(world.saved()).toEqual({});
    // The owner over the tailnet (their phone), as the other launch settings.
    expect((await world.post({ enabled: false }, { "tailscale-user-login": OWNER }, "tailnet")).status).toBe(200);
    expect(world.launch.enabled()).toBe(false);
  });
});

describe("GET /api/inbox/launch/settings", () => {
  test("another site's page is refused, and never starts the login shell; the owner reads it on their phone too", async () => {
    const { get, reads } = setup();
    expect(await get({ origin: "https://evil.example" })).toMatchObject({ status: 403, body: { code: "cross_origin" } });
    expect(await get({ "sec-fetch-site": "cross-site" })).toMatchObject({ status: 403, body: { code: "cross_origin" } });
    expect(reads.count).toBe(0);
    // The window's own page reads.
    expect((await get({ origin: "http://127.0.0.1:4000", "sec-fetch-site": "same-origin" })).status).toBe(200);
    expect(reads.count).toBe(1);
    // The owner over the tailnet, as main's other settings.
    expect((await get({ "tailscale-user-login": OWNER }, "tailnet")).status).toBe(200);
  });

  test("concurrent reads share one login-shell read, and a fresh read is reused", async () => {
    const { get, reads } = setup();
    const all = await Promise.all(Array.from({ length: 20 }, () => get()));
    expect(all.every((r) => r.status === 200)).toBe(true);
    expect(reads.count).toBe(1);
    await get();
    expect(reads.count).toBe(1);
    // The composer's read ahead ("Start Claude Code" picked) reads again, fresh or not; concurrent ones still share it.
    await Promise.all([get({}, "local", "?ahead=1"), get({}, "local", "?ahead=1")]);
    expect(reads.count).toBe(2);
  });

  test("the switch set: no shell read at all", async () => {
    const { get, reads } = setup({ fullPermissions: false, shellSkips: true });
    expect((await get()).body.launch).toMatchObject({ full_permissions: false, follows: null });
    expect(reads.count).toBe(0);
  });

  test("the shell's export wants full permissions; only the person's own consent makes it apply", async () => {
    const without = setup({ shellSkips: true });
    expect((await without.get()).body.launch).toMatchObject({ full_permissions: true, follows: "shell", needs_consent: true });
    // Consent in the person's Claude settings, or accepted in ~/.claude.json.
    for (const consent of [{ claude: { skipDangerousModePermissionPrompt: true } }, { claudeJson: { bypassPermissionsModeAccepted: true } }]) {
      const withConsent = setup({ shellSkips: true, ...consent });
      expect((await withConsent.get()).body.launch).toMatchObject({ full_permissions: true, follows: "shell", needs_consent: false });
    }
  });

  test("consent and a bypass disable count from Claude's own sources only, and Settings names which stops full permissions", async () => {
    // Consent only in ~/.claude/settings.local.json (Claude never reads it for a session elsewhere): not accepted.
    const localOnly = setup({ fullPermissions: true, claudeLocal: { skipDangerousModePermissionPrompt: true } });
    expect((await localOnly.get()).body.launch).toMatchObject({ full_permissions: true, needs_consent: true, bypass_off: false });
    // Turned off in the user's settings: said as such, never as a notice to accept (consent or not).
    const disabled = setup({ fullPermissions: true, claude: { skipDangerousModePermissionPrompt: true, permissions: { disableBypassPermissionsMode: "disable" } } });
    expect((await disabled.get()).body.launch).toMatchObject({ full_permissions: true, needs_consent: false, bypass_off: true });
    const disabledNoConsent = setup({ fullPermissions: true, claude: { permissions: { disableBypassPermissionsMode: "disable" } } });
    expect((await disabledNoConsent.get()).body.launch).toMatchObject({ needs_consent: false, bypass_off: true });
    // What Claude ignores does not count: ~/.claude/settings.local.json, and any value but "disable".
    const ignoredLocal = setup({ fullPermissions: true, claude: { skipDangerousModePermissionPrompt: true }, claudeLocal: { permissions: { disableBypassPermissionsMode: "disable" } } });
    expect((await ignoredLocal.get()).body.launch).toMatchObject({ full_permissions: true, needs_consent: false, bypass_off: false });
    const ignoredTrue = setup({ fullPermissions: true, claude: { skipDangerousModePermissionPrompt: true, permissions: { disableBypassPermissionsMode: true } } });
    expect((await ignoredTrue.get()).body.launch).toMatchObject({ needs_consent: false, bypass_off: false });
  });

  test("a launch folder's own settings: its disable turns bypass off; its default mode counts, but never its bypass", () => {
    const root = mkdtempSync(join(tmpdir(), "plannotator-launch-folder-"));
    restore.push(() => rmSync(root, { recursive: true, force: true }));
    setEnv("PLANNOTATOR_TEST_SANDBOX", "1");
    const home = join(root, "home");
    const folder = join(root, "project");
    mkdirSync(join(home, ".claude"), { recursive: true });
    mkdirSync(join(folder, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ skipDangerousModePermissionPrompt: true, permissions: { defaultMode: "acceptEdits" } }));
    const e = createAgentEnvironmentFor({ platform: "darwin", homeDir: home, env: {} });
    expect(claudeBypassSetup(e, folder)).toEqual({ consent: true, disabled: false, defaultMode: "acceptEdits" });
    // A repo cannot grant bypass, nor consent to it.
    writeFileSync(join(folder, ".claude", "settings.json"), JSON.stringify({ skipDangerousModePermissionPrompt: true, permissions: { defaultMode: "bypassPermissions" } }));
    expect(claudeBypassSetup(e, folder)).toEqual({ consent: true, disabled: false, defaultMode: "acceptEdits" });
    writeFileSync(join(folder, ".claude", "settings.local.json"), JSON.stringify({ permissions: { defaultMode: "plan", disableBypassPermissionsMode: "disable" } }));
    expect(claudeBypassSetup(e, folder)).toEqual({ consent: true, disabled: true, defaultMode: "plan" });
    // Settings → Agents (no folder): the person's own files only.
    expect(claudeBypassSetup(e)).toEqual({ consent: true, disabled: false, defaultMode: "acceptEdits" });
  });

  test("the login shell is read the first time New message asks, never at start, and once; off, or on Windows, never", async () => {
    const tick = () => new Promise((resolve) => setTimeout(resolve, 150));
    const off = setup({ enabled: false });
    await off.launch.composeBlock();
    await tick();
    expect(off.reads.count).toBe(0);
    // Created (the Inbox started): nothing read until New message opens.
    const on = setup();
    await tick();
    expect(on.reads.count).toBe(0);
    await Promise.all([on.launch.composeBlock(), on.launch.composeBlock()]);
    await tick();
    expect(on.reads.count).toBe(1);
    await on.launch.composeBlock();
    expect((await on.get()).status).toBe(200);
    expect(on.reads.count).toBe(1);
    // Windows: no login shell to run, ever (an explicit true there included).
    const windows = setup({ platform: "win32" });
    await windows.launch.composeBlock();
    expect((await windows.get({}, "local", "?ahead=1")).status).toBe(200);
    await tick();
    expect(windows.reads.count).toBe(0);
  });

  test("a person whose Claude settings set a default mode is not put in auto mode, the switch off included; theirs comes before the shell's export", async () => {
    const off = setup({ fullPermissions: false, claude: { permissions: { defaultMode: "default" } } });
    expect((await off.get()).body.launch).toMatchObject({ full_permissions: false, own_mode: true });
    const own = setup({ shellSkips: true, claude: { permissions: { defaultMode: "acceptEdits" } } });
    expect((await own.get()).body.launch).toMatchObject({ full_permissions: false, own_mode: true, follows: null });
    const bypass = setup({ claude: { skipDangerousModePermissionPrompt: true, permissions: { defaultMode: "bypassPermissions" } } });
    expect((await bypass.get()).body.launch).toMatchObject({ full_permissions: true, follows: "claude", own_mode: false, needs_consent: false });
  });
});
