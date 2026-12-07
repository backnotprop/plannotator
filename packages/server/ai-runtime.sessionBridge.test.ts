import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { FAKE_CODEX_MODEL, fakeAgentClis } from "../../tests/test-fixtures/fake-agent-clis.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("createAIRuntime (Bun) with a session bridge", () => {
  // Runs in a child whose PATH holds fake `codex` and `claude` CLIs (see
  // fakeAgentClis), so without a bridge Claude and Codex would both be offered
  // for Ask AI.
  function fakeCodex(dir: string): string {
    return fakeAgentClis(dir).codexMarker;
  }

  test("offers the bridge first and the SDK providers beside it, routes each session to its pick, and detaches the bridge before teardown", async () => {
    if (process.platform === "win32") return;
    const dir = mkdtempSync(join(tmpdir(), "plannotator-bridge-runtime-"));
    tempDirs.push(dir);
    const marker = fakeCodex(dir);
    const runner = join(dir, "runner.ts");
    const runtimeUrl = pathToFileURL(join(import.meta.dir, "ai-runtime.ts")).href;
    writeFileSync(runner, `
      import { createAIRuntime } from ${JSON.stringify(runtimeUrl)};
      const asks = [];
      const bridge = {
        host: "opencode",
        modes: { turn: true, transient: false },
        status: () => "ready",
        ask: (req, sink, signal) => asks.push({ req, sink, signal }),
      };
      const runtime = await createAIRuntime({ cwd: ${JSON.stringify(dir)}, sessionBridge: bridge, getServerPort: () => 4321 });
      const caps = await (await runtime.endpoints["/api/ai/capabilities"](
        new Request("http://localhost/api/ai/capabilities"),
      )).json();
      const { existsSync } = await import("node:fs");
      const codexRanOnProbe = existsSync(${JSON.stringify(marker)});
      // A separate provider picked instead of the session: its session is made
      // on that provider (no question is sent: that would run its CLI).
      const fresh = await runtime.endpoints["/api/ai/session"](new Request("http://localhost/api/ai/session", {
        method: "POST",
        headers: { host: "localhost:4321" },
        body: JSON.stringify({ providerId: "claude-agent-sdk", context: { mode: "code-review", review: { patch: "" } } }),
      }));
      const freshStatus = fresh.status;
      const freshId = (await fresh.json()).sessionId;
      const freshSession = typeof freshId === "string";
      // A separate provider runs with the owner's credentials: only a request
      // the session itself would answer may start or use one. Anything else
      // gets what a bridged server answered before they were offered there.
      const separateWith = (headers) => runtime.endpoints["/api/ai/session"](new Request("http://localhost/api/ai/session", {
        method: "POST",
        headers,
        body: JSON.stringify({ providerId: "claude-agent-sdk", context: { mode: "code-review", review: { patch: "" } } }),
      }));
      const separateStatus = {};
      for (const [name, headers] of [
        ["127.0.0.1", { host: "127.0.0.1:4321" }],
        ["evil.example", { host: "evil.example:4321" }],
        ["no port", { host: "localhost" }],
        ["through tailscale", { host: "localhost:4321", "x-forwarded-for": "100.101.102.103" }],
      ]) {
        const res = await separateWith(headers);
        separateStatus[name] = res.status === 503 ? "503 " + (await res.json()).error : res.status;
      }
      const separateQueryStatus = (await runtime.endpoints["/api/ai/query"](new Request("http://localhost/api/ai/query", {
        method: "POST",
        headers: { host: "evil.example:4321" },
        body: JSON.stringify({ sessionId: freshId, prompt: "q" }),
      }))).status;
      const separateAbortStatus = (await runtime.endpoints["/api/ai/abort"](new Request("http://localhost/api/ai/abort", {
        method: "POST",
        headers: { host: "evil.example:4321" },
        body: JSON.stringify({ sessionId: freshId }),
      }))).status;
      const permissionWith = async (host) => (await runtime.endpoints["/api/ai/permission"](new Request("http://localhost/api/ai/permission", {
        method: "POST",
        headers: { host },
        body: JSON.stringify({ sessionId: freshId, requestId: "perm-1", allow: true }),
      }))).status;
      const separatePermissionStatus = { local: await permissionWith("localhost:4321"), rebound: await permissionWith("evil.example:4321") };
      const listedFor = async (host) => (await (await runtime.endpoints["/api/ai/sessions"](new Request("http://localhost/api/ai/sessions", { headers: { host } }))).json())
        .some((s) => s.sessionId === freshId);
      const separateListed = { local: await listedFor("localhost:4321"), rebound: await listedFor("evil.example:4321") };
      const createWithHost = (host) => runtime.endpoints["/api/ai/session"](new Request("http://localhost/api/ai/session", {
        method: "POST",
        headers: { host },
        body: JSON.stringify({ providerId: "session-bridge", context: { mode: "code-review", review: { patch: "" } } }),
      }));
      const hostStatus = {};
      for (const host of ["localhost:4321", "127.0.0.1:4321", "127.9.8.7:4321", "[::1]:4321", "evil.example:4321", "localhost:9999", "localhost", "127.0.0.1.evil.example:4321", "plannotator.localhost:4321"]) {
        hostStatus[host] = (await createWithHost(host)).status;
      }
      // No provider named: the default, which is the bridge (the query below
      // reaches the host).
      const created = await (await runtime.endpoints["/api/ai/session"](new Request("http://localhost/api/ai/session", {
        method: "POST",
        headers: { host: "localhost:4321" },
        body: JSON.stringify({ context: { mode: "code-review", review: { patch: "" } } }),
      }))).json();
      const rebound = await runtime.endpoints["/api/ai/query"](new Request("http://localhost/api/ai/query", {
        method: "POST",
        headers: { host: "evil.example:4321" },
        body: JSON.stringify({ sessionId: created.sessionId, prompt: "q" }),
      }));
      const reboundStatus = rebound.status;
      const query = runtime.endpoints["/api/ai/query"](new Request("http://localhost/api/ai/query", {
        method: "POST",
        headers: { host: "localhost:4321" },
        body: JSON.stringify({ sessionId: created.sessionId, prompt: "q" }),
      }));
      const response = await query;
      const reader = response.body.getReader();
      void reader.read();
      while (asks.length === 0) await new Promise((r) => setTimeout(r, 2));
      runtime.dispose();
      await new Promise((r) => setTimeout(r, 10));
      // A session advertised at a localhost subdomain (#2184) accepts that one name too.
      const named = await createAIRuntime({ cwd: ${JSON.stringify(dir)}, sessionBridge: bridge, getServerPort: () => 4321, localHostname: "plannotator.localhost" });
      const namedStatus = {};
      for (const host of ["plannotator.localhost:4321", "other.localhost:4321", "localhost:4321"]) {
        namedStatus[host] = (await named.endpoints["/api/ai/session"](new Request("http://localhost/api/ai/session", {
          method: "POST",
          headers: { host },
          body: JSON.stringify({ providerId: "session-bridge", context: { mode: "code-review", review: { patch: "" } } }),
        }))).status;
      }
      named.dispose();
      const bridgeEntry = caps.providers.find((p) => p.id === "session-bridge");
      console.log(JSON.stringify({
        providerIds: caps.providers.map((p) => p.id),
        defaultProvider: caps.defaultProvider,
        freshStatus,
        freshSession,
        separateStatus,
        separateQueryStatus,
        separateAbortStatus,
        separatePermissionStatus,
        separateListed,
        codexRanOnProbe,
        label: bridgeEntry.label,
        status: bridgeEntry.sessionBridge.status,
        hostSignalAborted: asks[0].signal.aborted,
        hostStatus,
        reboundStatus,
        asksFromRebound: asks.length,
        namedStatus,
      }));
    `);
    const proc = Bun.spawn([process.execPath, runner], {
      cwd: import.meta.dir,
      // No url host: without one, no localhost subdomain counts (#2184).
      env: { ...process.env, PATH: `${dir}:/usr/bin:/bin`, PLANNOTATOR_URL_HOST: "" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(JSON.parse(stdout.trim().split("\n").at(-1)!)).toEqual({
      // With a host session attached, Ask AI asks it by default, and the SDK
      // providers are offered beside it (#4693): a session for one is made on
      // that provider. A plain probe still activates nothing.
      providerIds: ["session-bridge", "claude-agent-sdk", "codex-sdk"],
      defaultProvider: "session-bridge",
      freshStatus: 200,
      freshSession: true,
      separateStatus: {
        "127.0.0.1": 200,
        "evil.example": '503 Provider "claude-agent-sdk" not found',
        "no port": '503 Provider "claude-agent-sdk" not found',
        "through tailscale": '503 Provider "claude-agent-sdk" not found',
      },
      separateQueryStatus: 404,
      separateAbortStatus: 404,
      // A permission answer for a separate provider's session: only from
      // where the session itself is; elsewhere the session does not exist.
      separatePermissionStatus: { local: 200, rebound: 404 },
      separateListed: { local: true, rebound: false },
      codexRanOnProbe: false,
      label: "Ask this session · OpenCode",
      status: "ready",
      // Teardown (a decision or exit) must not stop a turn the session runs for us.
      hostSignalAborted: false,
      // DNS-rebinding guard: only a loopback name with the server's own port.
      hostStatus: {
        "localhost:4321": 200,
        "127.0.0.1:4321": 200,
        "127.9.8.7:4321": 200,
        "[::1]:4321": 200,
        "evil.example:4321": 403,
        "localhost:9999": 403,
        localhost: 403,
        "127.0.0.1.evil.example:4321": 403,
        "plannotator.localhost:4321": 403,
      },
      reboundStatus: 403,
      asksFromRebound: 1,
      namedStatus: { "plannotator.localhost:4321": 200, "other.localhost:4321": 403, "localhost:4321": 200 },
    });
  }, 15_000);

  // The agent-job launchers (Review Agents, Guided Review) and the Ask AI
  // picker read their Claude / Codex model lists from ?activate=<id>. With a
  // bridge, the SDK providers are listed beside it, so the discovered lists
  // arrive under `providers` while the bridge stays the default.
  test("with a bridge, ?activate= serves the discovered catalogs beside the bridge", async () => {
    if (process.platform === "win32") return;
    const dir = mkdtempSync(join(tmpdir(), "plannotator-bridge-catalog-"));
    tempDirs.push(dir);
    fakeAgentClis(dir);
    const runner = join(dir, "runner.ts");
    const runtimeUrl = pathToFileURL(join(import.meta.dir, "ai-runtime.ts")).href;
    writeFileSync(runner, `
      import { createAIRuntime } from ${JSON.stringify(runtimeUrl)};
      const bridge = { host: "claude-code", modes: { turn: true, transient: false }, status: () => "ready", ask: () => {} };
      const runtime = await createAIRuntime({ cwd: ${JSON.stringify(dir)}, sessionBridge: bridge, getServerPort: () => 4321 });
      const caps = async (query) => (await runtime.endpoints["/api/ai/capabilities"](
        new Request("http://localhost/api/ai/capabilities" + query),
      )).json();
      const summary = (data, id) => {
        const p = data.providers.find((entry) => entry.id === id);
        return {
          defaultProvider: data.defaultProvider,
          catalogProviders: data.catalogProviders ?? null,
          modelIds: p.models.map((m) => m.id),
          modelsSource: p.modelsSource ?? null,
          toolVersion: p.toolVersion ?? null,
        };
      };
      const codex = summary(await caps("?activate=codex-sdk"), "codex-sdk");
      const claude = summary(await caps("?activate=claude-agent-sdk"), "claude-agent-sdk");
      runtime.dispose();
      console.log(JSON.stringify({ codex, claude: { defaultProvider: claude.defaultProvider, toolVersion: claude.toolVersion } }));
    `);
    const proc = Bun.spawn([process.execPath, runner], {
      cwd: import.meta.dir,
      env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(JSON.parse(stdout.trim().split("\n").at(-1)!)).toEqual({
      // Codex: the list the installed CLI reported (model/list), not the
      // static fallback, with the version the "From your installed" hint shows.
      codex: {
        defaultProvider: "session-bridge",
        catalogProviders: null,
        modelIds: [FAKE_CODEX_MODEL],
        modelsSource: "discovered",
        toolVersion: "0.999.0",
      },
      // Claude: the request reaches the installed CLI (its version is read).
      claude: { defaultProvider: "session-bridge", toolVersion: "2.1.999" },
    });
  }, 30_000);

  test("without a bridge the SDK providers are registered as before", async () => {
    if (process.platform === "win32") return;
    const dir = mkdtempSync(join(tmpdir(), "plannotator-nobridge-runtime-"));
    tempDirs.push(dir);
    fakeCodex(dir);
    const runner = join(dir, "runner.ts");
    const runtimeUrl = pathToFileURL(join(import.meta.dir, "ai-runtime.ts")).href;
    writeFileSync(runner, `
      import { createAIRuntime } from ${JSON.stringify(runtimeUrl)};
      const runtime = await createAIRuntime({ cwd: ${JSON.stringify(dir)}, pullSessionBridge: null, getServerPort: () => 4321 });
      const caps = await (await runtime.endpoints["/api/ai/capabilities"](new Request("http://localhost/api/ai/capabilities"))).json();
      runtime.dispose();
      console.log(JSON.stringify({ providerIds: caps.providers.map((p) => p.id), defaultProvider: caps.defaultProvider }));
    `);
    const proc = Bun.spawn([process.execPath, runner], {
      cwd: import.meta.dir,
      env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(JSON.parse(stdout.trim().split("\n").at(-1)!)).toEqual({
      providerIds: ["claude-agent-sdk", "codex-sdk"],
      defaultProvider: "claude-agent-sdk",
    });
  }, 15_000);

  // A host that launched this server as a separate process (OpenCode plugin,
  // Claude Code mod) hands it a bridge token through the environment.
  async function runPullRunner(extraEnv: Record<string, string>, options: { discardFirst?: boolean } = {}) {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-pull-runtime-"));
    tempDirs.push(dir);
    const runner = join(dir, "runner.ts");
    const runtimeUrl = pathToFileURL(join(import.meta.dir, "ai-runtime.ts")).href;
    writeFileSync(runner, `
      import { createAIRuntime, discardEnvPullSessionBridgeConfig } from ${JSON.stringify(runtimeUrl)};
      ${options.discardFirst ? "discardEnvPullSessionBridgeConfig();" : ""}
      const runtime = await createAIRuntime({ cwd: ${JSON.stringify(dir)}, getServerPort: () => 4321 });
      const caps = await (await runtime.endpoints["/api/ai/capabilities"](new Request("http://localhost/api/ai/capabilities"))).json();
      const poll = (headers) => runtime.endpoints["/api/ai/bridge/poll"](new Request("http://localhost/api/ai/bridge/poll", {
        method: "POST",
        headers,
        body: JSON.stringify({ status: "busy", waitMs: 0 }),
      }));
      const token = ${JSON.stringify("k".repeat(43))};
      const statuses = {
        ok: (await poll({ host: "127.0.0.1:4321", authorization: "Bearer " + token })).status,
        rebinding: (await poll({ host: "evil.example:4321", authorization: "Bearer " + token })).status,
        badToken: (await poll({ host: "127.0.0.1:4321", authorization: "Bearer " + "x".repeat(43) })).status,
      };
      const after = await (await runtime.endpoints["/api/ai/capabilities"](new Request("http://localhost/api/ai/capabilities"))).json();
      runtime.dispose();
      const bridge = caps.providers.find((p) => p.id === "session-bridge");
      console.log(JSON.stringify({
        providerIds: caps.providers.map((p) => p.id),
        bridge: bridge ? { label: bridge.label, status: bridge.sessionBridge.status } : null,
        statusAfterPoll: after.providers.find((p) => p.id === "session-bridge")?.sessionBridge.status ?? null,
        statuses,
        tokenLeftInEnv: process.env.PLANNOTATOR_SESSION_BRIDGE_TOKEN ?? null,
      }));
    `);
    const proc = Bun.spawn([process.execPath, runner], {
      cwd: import.meta.dir,
      env: {
        ...process.env,
        PATH: `${dir}:/usr/bin:/bin`,
        PLANNOTATOR_REMOTE: "0",
        PLANNOTATOR_SESSION_BRIDGE_TOKEN: "k".repeat(43),
        PLANNOTATOR_SESSION_BRIDGE_HOST: "opencode",
        PLANNOTATOR_SESSION_BRIDGE_MODES: "turn,transient",
        ...extraEnv,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(exitCode, stderr).toBe(0);
    return JSON.parse(stdout.trim().split("\n").at(-1)!);
  }

  test("takes a pull bridge from the host's environment, scrubs the token, and guards the endpoints", async () => {
    if (process.platform === "win32") return;
    expect(await runPullRunner({})).toEqual({
      // The bridge first (the default); the Claude SDK registers even with no
      // `claude` on PATH, so it is offered beside it.
      providerIds: ["session-bridge", "claude-agent-sdk"],
      bridge: { label: "Ask this session · OpenCode", status: "ready" },
      statusAfterPoll: "busy",
      statuses: { ok: 200, rebinding: 403, badToken: 401 },
      tokenLeftInEnv: null,
    });
  }, 15_000);

  test("stays off in remote mode, and still scrubs the token", async () => {
    if (process.platform === "win32") return;
    const result = await runPullRunner({ PLANNOTATOR_REMOTE: "1" });
    expect(result.bridge).toBeNull();
    // No bridge, so Ask AI keeps its usual providers.
    expect(result.providerIds).toContain("claude-agent-sdk");
    expect(result.statuses.ok).toBe(404);
    expect(result.tokenLeftInEnv).toBeNull();
  }, 15_000);

  // Remote mode only SSH turned on (PLANNOTATOR_REMOTE unset): the bridge is
  // kept, and answered only for a request whose TCP peer is loopback (the
  // person's own tunnel); any other address gets what remote mode gives.
  test("SSH: its own tunnel gets Ask this session, another address gets the SDK providers and no bridge", async () => {
    if (process.platform === "win32") return;
    const dir = mkdtempSync(join(tmpdir(), "plannotator-ssh-runtime-"));
    tempDirs.push(dir);
    const runner = join(dir, "runner.ts");
    const runtimeUrl = pathToFileURL(join(import.meta.dir, "ai-runtime.ts")).href;
    const thisMachineUrl = pathToFileURL(join(import.meta.dir, "this-machine.ts")).href;
    writeFileSync(runner, `
      import { createAIRuntime } from ${JSON.stringify(runtimeUrl)};
      import { notePeer } from ${JSON.stringify(thisMachineUrl)};
      const runtime = await createAIRuntime({ cwd: ${JSON.stringify(dir)}, getServerPort: () => 4321 });
      const from = (address, url, init) => {
        const req = new Request(url, init);
        notePeer(req, { requestIP: () => ({ address }) });
        return req;
      };
      const caps = async (address) => (await (await runtime.endpoints["/api/ai/capabilities"](from(address, "http://localhost/api/ai/capabilities", { headers: { host: "127.0.0.1:4321" } }))).json()).providers.map((p) => p.id);
      const poll = async (address) => (await runtime.endpoints["/api/ai/bridge/poll"](from(address, "http://localhost/api/ai/bridge/poll", {
        method: "POST",
        headers: { host: "127.0.0.1:4321", authorization: "Bearer " + ${JSON.stringify("k".repeat(43))} },
        body: JSON.stringify({ status: "ready", waitMs: 0 }),
      }))).status;
      const result = { tunnel: await caps("127.0.0.1"), lan: await caps("192.168.1.20"), pollTunnel: await poll("::ffff:127.0.0.1"), pollLan: await poll("192.168.1.20") };
      runtime.dispose();
      console.log(JSON.stringify(result));
    `);
    const env: Record<string, string | undefined> = {
      ...process.env,
      PATH: `${dir}:/usr/bin:/bin`,
      SSH_CONNECTION: "10.0.0.2 51000 10.0.0.1 22",
      PLANNOTATOR_SESSION_BRIDGE_TOKEN: "k".repeat(43),
      PLANNOTATOR_SESSION_BRIDGE_HOST: "opencode",
      PLANNOTATOR_SESSION_BRIDGE_MODES: "turn,transient",
    };
    delete env.PLANNOTATOR_REMOTE;
    const proc = Bun.spawn([process.execPath, runner], { cwd: import.meta.dir, env: env as Record<string, string>, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    expect(exitCode, stderr).toBe(0);
    const result = JSON.parse(stdout.trim().split("\n").at(-1)!);
    expect(result.tunnel).toEqual(["session-bridge", "claude-agent-sdk"]);
    expect(result.lan).not.toContain("session-bridge");
    expect(result.lan).toContain("claude-agent-sdk");
    expect(result.pollTunnel).toBe(200);
    expect(result.pollLan).toBe(404);
  }, 15_000);

  // A tailnet-published session: a separate provider is reachable exactly
  // where the session is (this machine's tabs, the owner's tab through serve),
  // while tailnet peers keep their own SDK-only endpoints, as before.
  test("tailnet: separate providers follow the session's own guard; peers keep theirs", async () => {
    if (process.platform === "win32") return;
    const dir = mkdtempSync(join(tmpdir(), "plannotator-tailnet-runtime-"));
    tempDirs.push(dir);
    fakeCodex(dir);
    const runner = join(dir, "runner.ts");
    const runtimeUrl = pathToFileURL(join(import.meta.dir, "ai-runtime.ts")).href;
    writeFileSync(runner, `
      import { createAIRuntime } from ${JSON.stringify(runtimeUrl)};
      const bridge = { host: "opencode", modes: { turn: true, transient: false }, status: () => "ready", ask: () => {} };
      // Stand-in gate: who sent the request is named by a test header.
      const tailnet = {
        audience: (req) => req.headers.get("x-test-audience") ?? "local",
        askAllowed: (req, localAllowed) => {
          const who = req.headers.get("x-test-audience") ?? "local";
          return who === "owner" ? true : who === "local" ? localAllowed(req) : false;
        },
      };
      const runtime = await createAIRuntime({ cwd: ${JSON.stringify(dir)}, sessionBridge: bridge, getServerPort: () => 4321, tailnet });
      const create = async (providerId, headers) => (await runtime.endpoints["/api/ai/session"](new Request("http://localhost/api/ai/session", {
        method: "POST",
        headers,
        body: JSON.stringify({ providerId, context: { mode: "code-review", review: { patch: "" } } }),
      }))).status;
      const result = {
        local: await create("claude-agent-sdk", { host: "localhost:4321" }),
        localRebound: await create("claude-agent-sdk", { host: "evil.example:4321" }),
        owner: await create("claude-agent-sdk", { host: "studio.example.ts.net", "x-test-audience": "owner" }),
        peer: await create("claude-agent-sdk", { host: "studio.example.ts.net", "x-test-audience": "peer" }),
        peerBridge: await create("session-bridge", { host: "studio.example.ts.net", "x-test-audience": "peer" }),
        ownerBridge: await create("session-bridge", { host: "studio.example.ts.net", "x-test-audience": "owner" }),
        localReboundBridge: await create("session-bridge", { host: "evil.example:4321" }),
      };
      runtime.dispose();
      console.log(JSON.stringify(result));
    `);
    const proc = Bun.spawn([process.execPath, runner], {
      cwd: import.meta.dir,
      env: { ...process.env, PATH: `${dir}:/usr/bin:/bin`, PLANNOTATOR_URL_HOST: "" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    expect(exitCode, stderr).toBe(0);
    expect(JSON.parse(stdout.trim().split("\n").at(-1)!)).toEqual({
      local: 200,
      localRebound: 503,
      owner: 200,
      // A peer's own endpoints: the SDK providers, never the bridge.
      peer: 200,
      peerBridge: 503,
      ownerBridge: 200,
      localReboundBridge: 403,
    });
  }, 15_000);

  // The CLI's --tailscale path: the session is reachable from the tailnet, so
  // the host's config is thrown away for the process (not merely cached).
  test("a discarded env config is never served later in the process", async () => {
    if (process.platform === "win32") return;
    const result = await runPullRunner({}, { discardFirst: true });
    expect(result.bridge).toBeNull();
    expect(result.statuses.ok).toBe(404);
    expect(result.tokenLeftInEnv).toBeNull();
  }, 15_000);
});
