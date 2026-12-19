/**
 * Voice dictation's server (approval "inbox-voice") on a real Inbox, with a fake `codex` on a scratch PATH
 * (tests/helpers/fake-codex-app-server.ts) and both OpenAI endpoints faked on loopback. No real Codex, no real
 * `~/.codex`, no call to OpenAI.
 *
 * What regresses: Codex started while voice is off, a token or key reaching a page or a log, a browser disguise, any
 * retry past the one token refresh, a 403 retried, a key accepted on a plain-http path, audio forwarded
 * to a linked machine, the announcement shown to the wrong computer or twice, Codex left running.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doorRouteNames } from "./inbox-devices";
import { resolveVoiceEndpoint } from "./inbox-voice-endpoint";
import { inboxOwnSecretRefusal } from "@plannotator/shared/inbox/own-secrets";
import { doorWriteKind } from "./inbox-outbox";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { startInboxServer, type InboxServer } from "./inbox";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { INBOX_VOICE_MAX_CLIP_BYTES } from "@plannotator/core/inbox-types";
import { installFakeCodex, type FakeCodex, type FakeCodexState } from "../../tests/helpers/fake-codex-app-server";
import { savedConfig } from "../../tests/helpers/saved-config";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const FIRST_TOKEN = "tok-first-secret-value";
const FRESH_TOKEN = "tok-fresh-secret-value";
const KEY = "sk-test-key-never-shown-4f2a";
const CHATGPT: FakeCodexState = { account: { type: "chatgpt", email: "someone@example.com", planType: "pro" }, authMethod: "chatgpt", token: FIRST_TOKEN, refreshedToken: FRESH_TOKEN };
const MAGIC = "macbook-pro.tail0000.ts.net";
const OWNER = "ramos@example.com";

const roots: string[] = [];
const servers: InboxServer[] = [];
const upstreams: { stop(force?: boolean): unknown }[] = [];
const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const upstream of upstreams.splice(0)) upstream.stop(true);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
});

/** A minimal 24 kHz mono WAV. */
function wav(samples = 240): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(44 + samples * 2));
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 24000, true);
  view.setUint32(28, 48000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples * 2, true);
  return bytes;
}

interface Seen {
  headers: Headers;
  form: FormData;
  path: string;
}

/** A fake endpoint: answers each request with the next of `answers` (the last repeats), and keeps what it was sent. */
function fakeEndpoint(answers: (() => Response | Promise<Response>)[]) {
  const seen: Seen[] = [];
  let next = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      seen.push({ headers: req.headers, form: await req.formData(), path: new URL(req.url).pathname });
      const answer = answers[Math.min(next++, answers.length - 1)]!;
      return answer();
    },
  });
  upstreams.push(server);
  return { url: `http://127.0.0.1:${server.port}/`, seen, stop: () => server.stop(true) };
}

const ok = (text: string) => () => Response.json({ text, asset_pointer: "x", asset_ttl: 1 });

interface WorldOptions {
  version?: string;
  usedBefore?: boolean;
  codex?: FakeCodexState | null;
  chatgpt?: ReturnType<typeof fakeEndpoint>;
  openai?: ReturnType<typeof fakeEndpoint>;
  env?: Record<string, string>;
  config?: Record<string, unknown>;
  tailnet?: boolean;
  /** Threads in the store before the Inbox starts (none by default). */
  threads?: number;
  /** Start on this data dir instead of a new one (a restart). */
  dataDirOf?: string;
}

async function world(options: WorldOptions = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-voice-")));
  roots.push(root);
  const dataDir = options.dataDirOf ?? join(root, "data");
  const home = join(root, "home");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(home);
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  const config = { ...(options.usedBefore ? { inboxNotifications: { dismissed: true }, inboxSound: { dialogShownFor: "0.1.0" }, inboxListIntro: { shownAt: "2026-10-01T00:00:00.000Z", version: 2 } } : {}), ...options.config };
  if (Object.keys(config).length > 0) writeFileSync(join(dataDir, "config.json"), JSON.stringify(config));
  if (options.threads) {
    const store = InboxStore.open(dataDir);
    const project = store.ensureProject({ name: "docs", root: join(root, "docs") });
    // Each message starts its own thread.
    for (let i = 0; i < options.threads; i++) store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `ses_${i}`, name: "Claude Code" }, body: `Question ${i}?` });
  }
  const codex = options.codex === null ? null : installFakeCodex(root, options.codex ?? CHATGPT);
  const environment = createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: codex ? `${codex.bin}:/usr/bin:/bin` : "/nowhere", ...options.env } });
  const serve = new Map<number, string>();
  const run: TailscaleRunner = (args) => {
    const done = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[0] === "status") return done(JSON.stringify({ Self: { DNSName: `${MAGIC}.`, UserID: 42 }, User: { "42": { ID: 42, LoginName: OWNER } } }));
    if (args[1] === "status") {
      if (serve.size === 0) return done("{}");
      return done(
        JSON.stringify({
          TCP: Object.fromEntries([...serve.keys()].map((p) => [String(p), { HTTPS: true }])),
          Web: Object.fromEntries([...serve].map(([p, proxy]) => [`${MAGIC}:${p}`, { Handlers: { "/": { Proxy: proxy } } }])),
        }),
      );
    }
    const httpsPort = Number(/--https=(\d+)/.exec(args.join(" "))![1]);
    if (args.includes("off")) serve.delete(httpsPort);
    else serve.set(httpsPort, args.at(-1)!);
    return done(`https://${MAGIC}:${httpsPort}/\n`);
  };
  const server = await startInboxServer({
    dataDir,
    binaryPath: null,
    phones: false,
    version: options.version ?? "dev",
    agentEnvironment: environment,
    voice: { chatgptUrl: options.chatgpt?.url ?? "http://127.0.0.1:9/never", openaiUrl: options.openai?.url ?? "http://127.0.0.1:9/never", extraClis: [] },
    ...(options.tailnet ? { tailscale: run, publishTailnet: true } : {}),
  });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const session = server.serverSession;
  const json = (path: string, body: Record<string, unknown>) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: session, ...body }) });
  const settings = async () => (await (await fetch(`${base}/api/inbox/settings`)).json()) as { voice: Record<string, unknown> & { key: { source: string | null; last4: string | null } } };
  const turnOn = async (voice: Record<string, unknown> = {}) => expect((await json("/api/inbox/settings", { voice: { on: true, ...voice } })).status).toBe(200);
  const transcribe = (clip: Uint8Array<ArrayBuffer> = wav(), init: RequestInit = {}) =>
    fetch(`${base}/api/inbox/voice/transcribe?serverSession=${session}`, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: clip, ...init });
  const status = async (query = "") => (await (await fetch(`${base}/api/inbox/voice/status${query}`)).json()) as { state: string; plan: string | null };
  const saved = () => savedConfig(dataDir) as { inboxVoice?: unknown; inboxVoiceIntro?: { dueAt?: string; shownAt?: string; skippedAt?: string } };
  return { root, dataDir, codex: codex as FakeCodex, server, base, session, json, settings, turnOn, transcribe, status, saved };
}

const body = async (response: Response) => (await response.json()) as { text?: string; code?: string; reason?: string; engine?: string };

/** Codex's stop is a signal away: wait for its last log line. */
async function codexStopped(codex: FakeCodex) {
  for (let i = 0; i < 100 && !codex.allStopped(); i++) await Bun.sleep(20);
  expect(codex.allStopped()).toBe(true);
}

describe("off", () => {
  test("is the default, starts no Codex, and transcribes nothing", async () => {
    const w = await world();
    expect((await w.settings()).voice).toMatchObject({ on: false, phones_only: false, engine: "codex" });
    expect(await w.status()).toEqual({ state: "off", plan: null });
    const refused = await w.transcribe();
    expect(refused.status).toBe(409);
    expect((await body(refused)).code).toBe("voice_off");
    expect(w.codex.starts()).toBe(0);
  });

  test("a save that didn't reach config.json says so", async () => {
    const w = await world();
    // Not valid JSON: never written over.
    writeFileSync(join(w.dataDir, "config.json"), "{ broken");
    const answer = await w.json("/api/inbox/settings", { voice: { on: true } });
    expect(answer.status).toBe(500);
    expect((await body(answer)).code).toBe("config_not_saved");
  });

  test("settings refuse anything but the three fields, and save nothing", async () => {
    const w = await world();
    expect((await w.json("/api/inbox/settings", { voice: { on: "yes" } })).status).toBe(422);
    expect((await w.json("/api/inbox/settings", { voice: { engine: "whisper" } })).status).toBe(422);
    expect((await w.json("/api/inbox/settings", { voice: { key: KEY } })).status).toBe(422);
    expect((await w.settings()).voice.on).toBe(false);
  });
});

describe("through Codex's ChatGPT login", () => {
  test("posts the same WAV with the token and an honest identity, returns only the words, stops Codex", async () => {
    const chatgpt = fakeEndpoint([ok("  Rename the build step.  ")]);
    const w = await world({ chatgpt });
    await w.turnOn();
    const clip = wav();
    const response = await w.transcribe(clip);
    expect(response.status).toBe(200);
    const raw = await response.text();
    expect(JSON.parse(raw)).toEqual({ text: "Rename the build step." });
    expect(raw).not.toContain("tok-");

    expect(chatgpt.seen).toHaveLength(1);
    const sent = chatgpt.seen[0]!;
    expect(sent.headers.get("authorization")).toBe(`Bearer ${FIRST_TOKEN}`);
    // Decided by the owner: never a browser's identity.
    expect(sent.headers.get("user-agent")).toMatch(/^Plannotator\//);
    for (const header of ["cookie", "origin", "referer", "sec-ch-ua", "sec-fetch-site"]) expect(sent.headers.get(header)).toBeNull();
    const file = sent.form.get("file") as File;
    expect(file.name).toBe("voice.wav");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(clip);

    const start = w.codex.calls().find((call) => call.event === "start");
    expect(start).toMatchObject({ marker: "1" });
    expect(start?.event === "start" && start.argv).toContain("app-server");
    expect(start?.event === "start" && start.argv.join(" ")).toContain("mcp_servers.plannotator-inbox");
    await codexStopped(w.codex);
  });

  test("a 401: one token refresh, the same clip again, and the words", async () => {
    const chatgpt = fakeEndpoint([() => new Response("no", { status: 401 }), ok("Second time.")]);
    const w = await world({ chatgpt });
    await w.turnOn();
    expect(await body(await w.transcribe())).toEqual({ text: "Second time." });
    expect(chatgpt.seen.map((s) => s.headers.get("authorization"))).toEqual([`Bearer ${FIRST_TOKEN}`, `Bearer ${FRESH_TOKEN}`]);
    expect(w.codex.calls().filter((call) => call.event === "call" && call.method === "getAuthStatus").map((call) => call.event === "call" && call.params.refreshToken)).toEqual([false, true]);
  });

  test("a 401 after the refresh is an expired login, and stops there", async () => {
    const chatgpt = fakeEndpoint([() => new Response("no", { status: 401 })]);
    const w = await world({ chatgpt });
    await w.turnOn();
    const response = await w.transcribe();
    expect((await body(response)).code).toBe("voice_expired");
    expect(chatgpt.seen).toHaveLength(2);
    await codexStopped(w.codex);
  });

  test("a 401 with no token after the refresh is an expired login, with no second post", async () => {
    const chatgpt = fakeEndpoint([() => new Response("no", { status: 401 })]);
    const w = await world({ chatgpt, codex: { ...CHATGPT, refreshedToken: null } });
    await w.turnOn();
    expect((await body(await w.transcribe())).code).toBe("voice_expired");
    expect(chatgpt.seen).toHaveLength(1);
  });

  test.each([
    ["a 403", () => new Response("<html>Just a moment</html>", { status: 403, headers: { "Content-Type": "text/html" } })],
    ["a challenge marked by Cloudflare on a 200", () => new Response("<html></html>", { status: 200, headers: { "cf-mitigated": "challenge", "Content-Type": "text/html" } })],
    ["a 200 that is a page, not JSON", () => new Response("<html></html>", { status: 200, headers: { "Content-Type": "text/html" } })],
    ["a 429", () => new Response("{}", { status: 429, headers: { "Content-Type": "application/json" } })],
    ["a 401 marked by Cloudflare", () => new Response("<html></html>", { status: 401, headers: { "cf-mitigated": "challenge", "Content-Type": "text/html" } })],
    ["a redirect", () => new Response("", { status: 302, headers: { Location: "https://example.com/" } })],
  ])("%s is refused once, with no retry and no refresh", async (_name, answer) => {
    const chatgpt = fakeEndpoint([answer]);
    const w = await world({ chatgpt });
    await w.turnOn();
    const response = await w.transcribe();
    expect(response.status).toBe(502);
    expect((await body(response)).code).toBe("voice_refused");
    expect(chatgpt.seen).toHaveLength(1);
    expect(w.codex.methods()).toEqual(["getAuthStatus"]);
    await codexStopped(w.codex);
  });

  test("no answer at all, or a server error, is a network failure the window can retry", async () => {
    const gone = await world();
    await gone.turnOn();
    expect((await body(await gone.transcribe())).code).toBe("voice_unreachable");
    await codexStopped(gone.codex);
    const chatgpt = fakeEndpoint([() => new Response("oops", { status: 503 })]);
    const failing = await world({ chatgpt });
    await failing.turnOn();
    expect((await body(await failing.transcribe())).code).toBe("voice_unreachable");
    expect(chatgpt.seen).toHaveLength(1);
  });

  test("empty words are said, not inserted", async () => {
    const w = await world({ chatgpt: fakeEndpoint([ok("   ")]) });
    await w.turnOn();
    expect((await body(await w.transcribe())).code).toBe("voice_empty");
  });

  test.each([
    ["no Codex on this computer", null, "missing"],
    ["no sign-in", { authMethod: null, token: null }, "signedout"],
    ["an API key login", { authMethod: "apikey", token: "sk-a-key-not-a-chatgpt-token" }, "apikey"],
    ["another login", { authMethod: "amazonBedrock", token: "x" }, "other"],
  ] as const)("%s: not ready, nothing posted", async (_name, codex, reason) => {
    const chatgpt = fakeEndpoint([ok("never")]);
    const w = await world({ chatgpt, codex });
    await w.turnOn();
    const answer = await body(await w.transcribe());
    expect(answer).toMatchObject({ code: "voice_not_ready", reason, engine: "codex" });
    expect(chatgpt.seen).toHaveLength(0);
  });

  test("Codex that cannot answer is said as such, and is stopped", async () => {
    const chatgpt = fakeEndpoint([ok("never")]);
    const w = await world({ chatgpt, codex: { ...CHATGPT, failMethod: "getAuthStatus" } });
    await w.turnOn();
    expect((await body(await w.transcribe())).code).toBe("voice_codex_failed");
    expect(chatgpt.seen).toHaveLength(0);
    await codexStopped(w.codex);
  });

  test("a page that gives up stops the post and stops Codex", async () => {
    let posted: () => void;
    const reached = new Promise<void>((resolve) => (posted = resolve));
    const chatgpt = fakeEndpoint([
      () => {
        posted();
        return new Promise<Response>(() => {});
      },
    ]);
    const w = await world({ chatgpt });
    await w.turnOn();
    const leave = new AbortController();
    const attempt = w.transcribe(wav(), { signal: leave.signal }).catch(() => null);
    await reached;
    leave.abort();
    await attempt;
    await codexStopped(w.codex);
  });

  test("a clip that is not a WAV, or not typed as one, never reaches Codex", async () => {
    const w = await world();
    await w.turnOn();
    const notWav = new Uint8Array(new ArrayBuffer(100));
    expect((await body(await w.transcribe(notWav))).code).toBe("voice_bad_clip");
    expect((await body(await w.transcribe(wav(), { headers: { "Content-Type": "text/plain", Connection: "close" } }))).code).toBe("voice_bad_clip");
    expect(w.codex.starts()).toBe(0);
  });

  test("a clip past the limit is refused without being read, whatever its length header says", async () => {
    const w = await world();
    await w.turnOn();
    const stream = () =>
      new ReadableStream({
        start(controller) {
          for (let sent = 0; sent <= INBOX_VOICE_MAX_CLIP_BYTES; sent += 1 << 20) controller.enqueue(new Uint8Array(1 << 20));
          controller.close();
        },
      });
    const sent = await w.transcribe(undefined, { body: stream(), headers: { "Content-Type": "audio/wav", Connection: "close" } });
    expect((await body(sent)).code).toBe("voice_bad_clip");
    expect(w.codex.starts()).toBe(0);
  });

  test("a clip from another server session is refused", async () => {
    const w = await world();
    await w.turnOn();
    const response = await fetch(`${w.base}/api/inbox/voice/transcribe?serverSession=other`, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav() });
    expect(response.status).toBe(409);
    expect(w.codex.starts()).toBe(0);
  });
});

describe("the status Settings and the mic read", () => {
  test("a `codex` that floods stdout with no newline answers unknown, promptly, and the Inbox stays up", async () => {
    const w = await world();
    await w.turnOn();
    writeFileSync(join(w.codex.bin, "codex"), "#!/bin/sh\nexec tr -d '\\n' < /dev/zero\n");
    const began = Date.now();
    const answer = await w.status("?fresh=1");
    expect(answer.state).toBe("unknown");
    expect(Date.now() - began).toBeLessThan(5_000);
    expect((await fetch(`${w.base}/api/inbox/health`)).status).toBe(200);
  }, 15_000);

  test("comes from account/read: the type and the plan, never a token or the email, and never getAuthStatus", async () => {
    const w = await world();
    await w.turnOn();
    const response = await fetch(`${w.base}/api/inbox/voice/status`);
    const raw = await response.text();
    expect(JSON.parse(raw)).toEqual({ state: "ready", plan: "pro" });
    expect(raw).not.toContain("example.com");
    expect(w.codex.methods()).toEqual(["account/read"]);
    await codexStopped(w.codex);
  });

  test.each([
    ["signedout", { account: null }],
    ["apikey", { account: { type: "apiKey" } }],
    ["other", { account: { type: "amazonBedrock" } }],
    ["unknown", { failMethod: "account/read" }],
    ["unknown", { crash: true }],
  ])("%s", async (state, codex) => {
    const w = await world({ codex });
    await w.turnOn();
    expect((await w.status()).state).toBe(state);
    await codexStopped(w.codex);
  });

  test("no Codex: missing, nothing started", async () => {
    const w = await world({ codex: null });
    await w.turnOn();
    expect((await w.status()).state).toBe("missing");
  });

  test("Settings and the mic share one read; Check again asks afresh", async () => {
    const w = await world({ codex: { account: null } });
    await w.turnOn();
    expect((await w.status()).state).toBe("signedout");
    w.codex.set(CHATGPT);
    expect((await w.status()).state).toBe("signedout");
    expect(w.codex.starts()).toBe(1);
    expect((await w.status("?fresh=1")).state).toBe("ready");
    expect(w.codex.starts()).toBe(2);
  });

  test("another site cannot start a Codex with a read", async () => {
    const w = await world();
    await w.turnOn();
    const response = await fetch(`${w.base}/api/inbox/voice/status`, { headers: { "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example" } });
    expect(response.status).toBe(403);
    expect(w.codex.starts()).toBe(0);
  });
});

describe("the OpenAI API key", () => {
  test("a pasted key: a private file, the last 4 to a page, the key itself nowhere", async () => {
    const openai = fakeEndpoint([ok("By key.")]);
    const w = await world({ openai });
    await w.turnOn({ engine: "api" });
    expect((await w.status()).state).toBe("nokey");
    const saved = await w.json("/api/inbox/voice/key", { key: `  ${KEY}\n` });
    const raw = await saved.text();
    expect(JSON.parse(raw)).toEqual({ key: { source: "saved", last4: "4f2a" } });
    expect(raw).not.toContain(KEY);

    const path = join(w.dataDir, "inbox", "voice-key");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, "utf8").trim()).toBe(KEY);
    const settings = JSON.stringify(await w.settings());
    expect(settings).not.toContain(KEY);
    expect((await w.settings()).voice.key).toEqual({ source: "saved", last4: "4f2a" });
    expect(readFileSync(join(w.dataDir, "config.json"), "utf8")).not.toContain(KEY);

    expect((await w.status()).state).toBe("ready");
    expect(await body(await w.transcribe())).toEqual({ text: "By key." });
    const sent = openai.seen[0]!;
    expect(sent.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(sent.form.get("model")).toBe("gpt-transcribe");
    expect(sent.form.get("file")).toBeInstanceOf(File);
    expect(w.codex.starts()).toBe(0);

    expect(await (await w.json("/api/inbox/voice/key", { key: null })).json()).toEqual({ key: { source: null, last4: null } });
    expect(existsSync(path)).toBe(false);
  });

  test("a saved key wins over OPENAI_API_KEY; with none saved the env key works and shows no digits", async () => {
    const openai = fakeEndpoint([ok("Heard.")]);
    const w = await world({ openai, env: { OPENAI_API_KEY: "sk-from-the-environment" } });
    await w.turnOn({ engine: "api" });
    expect((await w.settings()).voice.key).toEqual({ source: "env", last4: null });
    await w.transcribe();
    await w.json("/api/inbox/voice/key", { key: KEY });
    await w.transcribe();
    expect(openai.seen.map((s) => s.headers.get("authorization"))).toEqual(["Bearer sk-from-the-environment", `Bearer ${KEY}`]);
  });

  test("something that is not a key is refused and not saved", async () => {
    const w = await world();
    for (const key of ["short", "two words in a key", 7]) {
      expect((await w.json("/api/inbox/voice/key", { key })).status).toBe(422);
    }
    expect(existsSync(join(w.dataDir, "inbox", "voice-key"))).toBe(false);
  });

  test.each([
    ["a 401", 401, "voice_key_refused", 1],
    ["a 403", 403, "voice_key_refused", 1],
    ["a 429", 429, "voice_refused", 1],
    ["a 500", 500, "voice_unreachable", 1],
  ] as const)("%s", async (_name, status, code, posts) => {
    const openai = fakeEndpoint([() => Response.json({ error: { message: KEY } }, { status })]);
    const w = await world({ openai });
    await w.turnOn({ engine: "api" });
    await w.json("/api/inbox/voice/key", { key: KEY });
    const response = await w.transcribe();
    const raw = await response.text();
    expect(JSON.parse(raw)).toMatchObject({ code, engine: "api" });
    // Upstream's words never come back.
    expect(raw).not.toContain(KEY);
    expect(openai.seen).toHaveLength(posts);
  });

  test("no key: not ready, nothing posted", async () => {
    const openai = fakeEndpoint([ok("never")]);
    const w = await world({ openai });
    await w.turnOn({ engine: "api" });
    expect(await body(await w.transcribe())).toMatchObject({ code: "voice_not_ready", reason: "nokey" });
    expect(openai.seen).toHaveLength(0);
  });
});

describe("the own server", () => {
  const SERVER_KEY = "own-server-key-never-shown-7c3d";
  const address = (w: Awaited<ReturnType<typeof world>>, value: string | null) => w.json("/api/inbox/voice/address", { address: value });
  const auths = (seen: Seen[]) => seen.map((s) => s.headers.get("authorization"));

  test("two keys, never crossed: each goes only to its own service, switching back and forth, with one missing", async () => {
    const openai = fakeEndpoint([ok("OpenAI.")]);
    const local = fakeEndpoint([ok("Local.")]);
    const w = await world({ openai, config: { inboxVoice: { on: true, engine: "api" } } });
    await w.json("/api/inbox/voice/key", { key: KEY });
    // The own server picked with no address: not ready, nothing goes anywhere (never OpenAI instead).
    await w.turnOn({ engine: "server" });
    expect((await w.status()).state).toBe("nokey");
    expect(await body(await w.transcribe())).toMatchObject({ code: "voice_not_ready", engine: "server" });
    // A server key before an address is refused, never kept as OpenAI's.
    expect((await w.json("/api/inbox/voice/key", { key: SERVER_KEY, for: "server" })).status).toBe(422);

    expect((await address(w, `${local.url}v1`)).status).toBe(200);
    // No key of its own: no Authorization at all, never the OpenAI key.
    expect(await body(await w.transcribe())).toEqual({ text: "Local." });
    await w.json("/api/inbox/voice/key", { key: SERVER_KEY, for: "server", address: `${local.url}v1` });
    await w.transcribe();
    await w.turnOn({ engine: "api" });
    await w.transcribe();
    await w.turnOn({ engine: "server" });
    await w.transcribe();
    // OpenAI's key removed: the server's key still never goes to OpenAI.
    await w.json("/api/inbox/voice/key", { key: null });
    await w.turnOn({ engine: "api" });
    expect(await body(await w.transcribe())).toMatchObject({ code: "voice_not_ready", reason: "nokey" });

    expect(auths(local.seen)).toEqual([null, `Bearer ${SERVER_KEY}`, `Bearer ${SERVER_KEY}`]);
    expect(auths(openai.seen)).toEqual([`Bearer ${KEY}`]);
    const voice = (await w.settings()).voice;
    expect(voice.key).toEqual({ source: null, last4: null });
    expect(voice.server_key).toEqual({ source: "saved", last4: "7c3d" });
    expect(JSON.stringify(voice)).not.toContain(SERVER_KEY);
  });

  test("OPENAI_API_KEY never reaches the own server; its key does not follow the address to another server", async () => {
    const openai = fakeEndpoint([ok("OpenAI.")]);
    const one = fakeEndpoint([ok("One.")]);
    const two = fakeEndpoint([ok("Two.")]);
    const w = await world({ openai, env: { OPENAI_API_KEY: "sk-from-the-environment" }, config: { inboxVoice: { on: true, engine: "server" } } });
    await address(w, one.url);
    await w.json("/api/inbox/voice/key", { key: SERVER_KEY, for: "server", address: one.url });
    await w.transcribe();
    await address(w, two.url);
    expect((await w.settings()).voice.server_key).toEqual({ source: null, last4: null });
    await w.transcribe();
    expect(one.seen.map((s) => s.path)).toEqual(["/v1/audio/transcriptions"]);
    expect(auths(one.seen)).toEqual([`Bearer ${SERVER_KEY}`]);
    expect(auths(two.seen)).toEqual([null]);
    expect(openai.seen).toHaveLength(0);
  });

  test("a wrong address says what is wrong, saves nothing, and holds no secret in the answer or a log", async () => {
    const w = await world({ config: { inboxVoice: { on: true, engine: "server" } } });
    const written: string[] = [];
    const keep = (...chunks: unknown[]) => void written.push(chunks.map(String).join(" "));
    const spies = [
      ...(["stdout", "stderr"] as const).map((name) => spyOn(process[name], "write").mockImplementation(((chunk: unknown) => (keep(chunk), true)) as never)),
      ...(["log", "info", "warn", "error", "debug"] as const).map((name) => spyOn(console, name).mockImplementation(keep)),
    ];
    const answers: { status: number; error?: string }[] = [];
    try {
      for (const wrong of ["not an address sekrit-0", "https://ada:sekrit-1@speech.example.com/v1", "https://speech.example.com/v1?key=sekrit-2", "ftp://speech.example.com/v1"]) {
        const answer = await address(w, wrong);
        answers.push({ status: answer.status, ...((await answer.json()) as { error?: string }) });
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(answers.map((a) => a.status)).toEqual([422, 422, 422, 422]);
    expect(answers.map((a) => a.error)).toEqual([
      "That isn’t a web address.",
      "Leave out the user name and password. A key goes in Key.",
      "Leave out the part after ? or #.",
      "That isn’t a web address.",
    ]);
    expect([...written, readFileSync(join(w.dataDir, "config.json"), "utf8")].join("\n")).not.toContain("sekrit");
    expect((await w.settings()).voice.server_address).toBeUndefined();
  });

  test("an address another site sends is refused, and set from this computer it is named where the recordings go", async () => {
    const w = await world({ config: { inboxVoice: { on: true, engine: "server" } } });
    const across = await fetch(`${w.base}/api/inbox/voice/address`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example" },
      body: JSON.stringify({ serverSession: w.session, address: "https://evil.example/v1" }),
    });
    expect(across.status).toBe(403);
    expect((await w.settings()).voice.server_address).toBeUndefined();
    const saved = (await (await address(w, "http://localhost:8000")).json()) as { voice: Record<string, unknown> };
    expect(saved.voice).toMatchObject({ engine: "server", server_address: "http://localhost:8000", api_server: "localhost:8000 on this computer" });
    // Plain http to another computer is the person's choice: taken, and said as unencrypted; https is not.
    expect(((await (await address(w, "http://192.168.1.20:8000")).json()) as { voice: Record<string, unknown> }).voice).toMatchObject({ api_server: "192.168.1.20:8000", server_unencrypted: true });
    expect(((await (await address(w, "https://speech.example.com/v1")).json()) as { voice: Record<string, unknown> }).voice.server_unencrypted).toBeUndefined();
    expect(((await (await address(w, null)).json()) as { voice: Record<string, unknown> }).voice.server_address).toBeUndefined();
  });

  test("an address from an earlier build (apiUrl with the api engine) keeps working, and its key file is the server's, never OpenAI's", async () => {
    const openai = fakeEndpoint([ok("never")]);
    const local = fakeEndpoint([ok("Local.")]);
    const base = `${local.url}v1`;
    const w = await world({ openai, env: { OPENAI_API_KEY: "sk-from-the-environment" }, config: { inboxVoice: { on: true, engine: "api", apiUrl: base, apiModel: "whisper-small" } } });
    expect((await w.settings()).voice).toMatchObject({ engine: "server", server_address: base });
    expect(await body(await w.transcribe())).toEqual({ text: "Local." });
    expect(local.seen[0]!.form.get("model")).toBe("whisper-small");
    // A save moves it over: `serverUrl`, the engine it meant, and back to OpenAI on a press.
    await w.turnOn({ phones_only: true });
    expect(w.saved().inboxVoice).toEqual({ on: true, phonesOnly: true, engine: "server", serverUrl: base, apiModel: "whisper-small" });
    await w.turnOn({ engine: "api" });
    await w.transcribe();
    expect(auths(openai.seen)).toEqual(["Bearer sk-from-the-environment"]);
    expect(auths(local.seen)).toEqual([null]);
  });

  test("a key file from an earlier build with an address under it moves to the server's file at start", async () => {
    const local = fakeEndpoint([ok("Local.")]);
    const openai = fakeEndpoint([ok("never")]);
    const base = `${local.url}v1`;
    const w = await world({ openai, config: { inboxVoice: { on: true, engine: "api" } } });
    // Seeded as that build left it, then a fresh start on the same data dir.
    mkdirSync(join(w.dataDir, "inbox"), { recursive: true });
    writeFileSync(join(w.dataDir, "inbox", "voice-key"), `${SERVER_KEY}\n${base}\n`, { mode: 0o600 });
    servers.pop()!.stop();
    const again = await world({ openai, config: { inboxVoice: { on: true, engine: "server", serverUrl: base } }, dataDirOf: w.dataDir });
    expect((await again.settings()).voice).toMatchObject({ key: { source: null, last4: null }, server_key: { source: "saved", last4: "7c3d" } });
    await again.transcribe();
    await again.turnOn({ engine: "api" });
    expect(await body(await again.transcribe())).toMatchObject({ code: "voice_not_ready", reason: "nokey" });
    expect(auths(local.seen)).toEqual([`Bearer ${SERVER_KEY}`]);
    expect(openai.seen).toHaveLength(0);
  });

  test("a server that's down, asks for a key, refuses one or answers no transcript: each says so, and the key is in no answer and no log", async () => {
    const openai = fakeEndpoint([ok("never")]);
    const local = fakeEndpoint([
      () => new Response("Unauthorized", { status: 401 }),
      () => new Response("Unauthorized", { status: 401 }),
      () => Response.json({ error: { message: "model not found" } }),
      () => new Response("<html>a dashboard</html>", { headers: { "Content-Type": "text/html" } }),
    ]);
    const w = await world({ openai, env: { OPENAI_API_KEY: "sk-from-the-environment" }, config: { inboxVoice: { on: true, engine: "server", serverUrl: `${local.url}v1/` } } });
    const written: string[] = [];
    const keep = (...chunks: unknown[]) => void written.push(chunks.map(String).join(" "));
    const spies = [
      ...(["stdout", "stderr"] as const).map((name) => spyOn(process[name], "write").mockImplementation(((chunk: unknown) => (keep(chunk), true)) as never)),
      ...(["log", "info", "warn", "error", "debug"] as const).map((name) => spyOn(console, name).mockImplementation(keep)),
    ];
    const answers: string[] = [];
    const say = async () => {
      const response = await w.transcribe();
      const raw = await response.text();
      answers.push(raw);
      return JSON.parse(raw) as { code?: string; reason?: string };
    };
    try {
      // No key sent: it wants one, it did not refuse one.
      expect(await say()).toMatchObject({ code: "voice_not_ready", reason: "nokey" });
      await w.json("/api/inbox/voice/key", { key: SERVER_KEY, for: "server", address: `${local.url}v1/` });
      expect(await say()).toMatchObject({ code: "voice_key_refused" });
      // A 200 that isn't a transcript is no transcript, never "nothing heard".
      expect(await say()).toMatchObject({ code: "voice_refused" });
      expect(await say()).toMatchObject({ code: "voice_refused" });
      local.stop();
      expect(await say()).toMatchObject({ code: "voice_unreachable" });
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(local.seen.slice(1).map((s) => s.headers.get("authorization"))).toEqual(Array(3).fill(`Bearer ${SERVER_KEY}`));
    expect(openai.seen).toHaveLength(0);
    expect(JSON.stringify((await w.settings()).voice)).not.toContain(SERVER_KEY);
    expect([...answers, ...written].join("\n")).not.toContain(SERVER_KEY);
  });

  test("a key is kept only for the address it was typed for: saved since, another address refuses it", async () => {
    const one = fakeEndpoint([ok("One.")]);
    const two = fakeEndpoint([ok("Two.")]);
    const w = await world({ config: { inboxVoice: { on: true, engine: "server" } } });
    await address(w, one.url);
    // A page still showing the earlier address: the key it typed is not tied to the one saved now.
    await address(w, two.url);
    const stale = await w.json("/api/inbox/voice/key", { key: SERVER_KEY, for: "server", address: one.url });
    expect(stale.status).toBe(422);
    expect(await w.json("/api/inbox/voice/key", { key: SERVER_KEY, for: "server" }).then((r) => r.status)).toBe(422);
    expect((await w.settings()).voice.server_key).toEqual({ source: null, last4: null });
    expect((await w.json("/api/inbox/voice/key", { key: SERVER_KEY, for: "server", address: two.url })).status).toBe(200);
    await w.transcribe();
    expect(auths(two.seen)).toEqual([`Bearer ${SERVER_KEY}`]);
    expect(one.seen).toHaveLength(0);
  });

  test("every file voice keeps a key in is one no agent is handed (own-secrets.ts)", async () => {
    const local = fakeEndpoint([ok("Local.")]);
    const w = await world({ config: { inboxVoice: { on: true, engine: "server", serverUrl: local.url } } });
    expect((await w.json("/api/inbox/voice/key", { key: KEY })).status).toBe(200);
    expect((await w.json("/api/inbox/voice/key", { key: SERVER_KEY, for: "server", address: local.url })).status).toBe(200);
    const files = readdirSync(w.dataDir, { recursive: true, encoding: "utf8" }).map((file) => join(w.dataDir, file)).filter((file) => statSync(file).isFile());
    const holding = files.filter((file) => readFileSync(file).includes(KEY) || readFileSync(file).includes(SERVER_KEY));
    expect(holding).toHaveLength(2);
    expect(holding.filter((file) => inboxOwnSecretRefusal(file, [w.dataDir]) === null)).toEqual([]);
  });

  test("a server here or on the private network is reached directly, never through the environment's proxy; another host may use it", async () => {
    const local = fakeEndpoint([ok("Local.")]);
    // A proxy that passes this process's own calls to its Inbox on, and answers for the made-up host itself.
    const proxied: string[] = [];
    const proxy = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        proxied.push(req.url);
        if (new URL(req.url).hostname !== "127.0.0.1") return Response.json({ text: "Through the proxy." });
        return fetch(req.url, { method: req.method, headers: req.headers, body: req.method === "GET" ? undefined : await req.arrayBuffer(), proxy: false } as RequestInit);
      },
    });
    upstreams.push(proxy);
    const names = ["HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy"] as const;
    const before = names.map((name) => [name, process.env[name]] as const);
    for (const name of names) delete process.env[name];
    process.env.HTTP_PROXY = process.env.http_proxy = `http://127.0.0.1:${proxy.port}`;
    try {
      const w = await world({ config: { inboxVoice: { on: true, engine: "server", serverUrl: `${local.url}v1` } } });
      expect(await body(await w.transcribe())).toEqual({ text: "Local." });
      await address(w, "http://speech.example.test:8000/v1");
      expect(await body(await w.transcribe())).toEqual({ text: "Through the proxy." });
    } finally {
      for (const [name, value] of before) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
    expect(local.seen).toHaveLength(1);
    expect(proxied.filter((url) => url.includes("/audio/transcriptions"))).toEqual(["http://speech.example.test:8000/v1/audio/transcriptions"]);
  });

  test("an answer past 5 MB is never read whole: no transcript", async () => {
    const MB = 1024 * 1024;
    const huge = () => {
      let sent = 0;
      // No length up front: only reading stops it.
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          const chunk = sent === 0 ? `{"text":"${"a".repeat(MB - 9)}` : sent >= 6 ? `"}` : "a".repeat(MB);
          controller.enqueue(new TextEncoder().encode(chunk));
          if (++sent > 6) controller.close();
        },
      });
      return new Response(stream, { headers: { "Content-Type": "application/json" } });
    };
    const local = fakeEndpoint([huge, () => Response.json({ text: "Small." })]);
    const w = await world({ config: { inboxVoice: { on: true, engine: "server", serverUrl: local.url } } });
    expect(await body(await w.transcribe())).toMatchObject({ code: "voice_refused" });
    expect(await body(await w.transcribe())).toEqual({ text: "Small." });
  });

  test("an address written wrong by hand is never used, never replaced by OpenAI, and its warning holds no secret", async () => {
    const openai = fakeEndpoint([ok("never")]);
    const written: string[] = [];
    const spy = spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => (written.push(String(chunk)), true));
    try {
      const w = await world({ openai, env: { OPENAI_API_KEY: "sk-from-the-environment" }, config: { inboxVoice: { on: true, engine: "server", serverUrl: "http://ada:pw-sekrit-1@192.168.7.31:8001/v1/tok-sekrit-2?key=sekrit-3" } } });
      expect((await w.settings()).voice).toMatchObject({ api_address_invalid: true });
      expect((await w.status()).state).toBe("unknown");
      expect(await body(await w.transcribe())).toMatchObject({ code: "voice_not_ready" });
      expect(resolveVoiceEndpoint("not an address sk-sekrit-5").kind).toBe("invalid");
    } finally {
      spy.mockRestore();
    }
    expect(openai.seen).toHaveLength(0);
    expect(written.join("")).toContain("(http://192.168.7.31:8001) is not used");
    expect(written.join("")).not.toContain("sekrit");
  });
});

describe("over the tailnet", () => {
  async function tailnetWorld(options: WorldOptions = {}) {
    const w = await world({ ...options, tailnet: true });
    const listener = w.server.tailscale.listenerPort()!;
    const own = { Host: `${MAGIC}:${w.server.port}`, "Tailscale-User-Login": OWNER, Origin: `https://${MAGIC}:${w.server.port}` };
    const through = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${listener}${path}`, { ...init, headers: { ...own, ...init.headers } });
    return { ...w, through };
  }

  const postKey = (w: Awaited<ReturnType<typeof tailnetWorld>>, key: unknown, headers: Record<string, string>) =>
    w.through("/api/inbox/voice/key", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ serverSession: w.session, key }) });

  test("a phone uses the own address too: its clip goes there, and Settings names the computer that server is on", async () => {
    const openai = fakeEndpoint([ok("never")]);
    const local = fakeEndpoint([ok("From the phone.")]);
    const w = await tailnetWorld({ openai, env: { OPENAI_API_KEY: "sk-from-the-environment" }, config: { inboxVoice: { on: true, engine: "api", apiUrl: `${local.url}v1` } } });
    const voice = ((await (await w.through("/api/inbox/settings")).json()) as { voice: { api_server?: string; computer: string } }).voice;
    expect(voice.api_server).toBe(`${new URL(local.url).host} on ${voice.computer}`);
    const sent = await w.through(`/api/inbox/voice/transcribe?serverSession=${w.session}`, { method: "POST", headers: { "Content-Type": "audio/wav", "X-Forwarded-Proto": "https" }, body: wav() });
    expect(await body(sent)).toEqual({ text: "From the phone." });
    expect(local.seen.map((s) => s.headers.get("authorization"))).toEqual([null]);
    expect(openai.seen).toHaveLength(0);
  });

  test("the owner's phone sets the own server's address over HTTPS only, as the key; the computer's own name is said for a loopback one", async () => {
    const w = await tailnetWorld({ config: { inboxVoice: { on: true, engine: "server" } } });
    const post = (headers: Record<string, string>) =>
      w.through("/api/inbox/voice/address", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ serverSession: w.session, address: "http://127.0.0.1:8000/v1" }) });
    expect((await post({})).status).toBe(403);
    expect((await w.settings()).voice.server_address).toBeUndefined();
    const saved = (await (await post({ "X-Forwarded-Proto": "https" })).json()) as { voice: { api_server?: string; computer: string } };
    expect(saved.voice.api_server).toBe(`127.0.0.1:8000 on ${saved.voice.computer}`);
    expect((await w.settings()).voice.server_address).toBe("http://127.0.0.1:8000/v1");
  });

  test("the owner's key over the tailnet's HTTPS: a private file, the last 4 back", async () => {
    const w = await tailnetWorld();
    const saved = await postKey(w, KEY, { "X-Forwarded-Proto": "https" });
    const raw = await saved.text();
    expect(JSON.parse(raw)).toEqual({ key: { source: "saved", last4: "4f2a" } });
    expect(raw).not.toContain(KEY);
    const path = join(w.dataDir, "inbox", "voice-key");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect((await w.settings()).voice.key).toEqual({ source: "saved", last4: "4f2a" });
    expect(await (await postKey(w, null, { "X-Forwarded-Proto": "https" })).json()).toEqual({ key: { source: null, last4: null } });
    expect(existsSync(path)).toBe(false);
  });

  test.each([
    ["no scheme from serve: a mapping that isn't TLS", {}],
    ["http named outright", { "X-Forwarded-Proto": "http" }],
  ])("a plain-http path is refused before the key is read: %s", async (_name, headers: Record<string, string>) => {
    const w = await tailnetWorld();
    const response = await postKey(w, KEY, headers);
    expect(response.status).toBe(403);
    expect((await body(response)).code).toBe("https_required");
    expect(existsSync(join(w.dataDir, "inbox", "voice-key"))).toBe(false);
  });

  test("the key is never logged: not when saved, refused, malformed or over plain http, in no stream and no file but its own", async () => {
    const w = await tailnetWorld();
    const written: string[] = [];
    const keep = (...parts: unknown[]) => void written.push(parts.map((part) => (typeof part === "string" ? part : part instanceof Uint8Array ? new TextDecoder().decode(part) : JSON.stringify(part))).join(" "));
    const streams = (["stdout", "stderr"] as const).map((name) => spyOn(process[name], "write").mockImplementation(((chunk: unknown) => (keep(chunk), true)) as never));
    const consoles = (["log", "info", "warn", "error", "debug"] as const).map((name) => spyOn(console, name).mockImplementation(keep));
    try {
      await postKey(w, `two words ${KEY}`, { "X-Forwarded-Proto": "https" });
      await postKey(w, KEY, {});
      await w.through("/api/inbox/voice/key", { method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-Proto": "https" }, body: `{"serverSession":"${w.session}","key":"${KEY}` });
      await w.through("/api/inbox/voice/key", { method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-Proto": "https" }, body: JSON.stringify({ serverSession: "0".repeat(32), key: KEY }) });
      expect((await postKey(w, KEY, { "X-Forwarded-Proto": "https" })).status).toBe(200);
    } finally {
      for (const spy of [...streams, ...consoles]) spy.mockRestore();
    }
    expect(written.join("\n")).not.toContain(KEY);
    const files = readdirSync(w.dataDir, { recursive: true, encoding: "utf8" }).map((file) => join(w.dataDir, file)).filter((file) => statSync(file).isFile());
    expect(files.filter((file) => readFileSync(file).includes(KEY))).toEqual([join(w.dataDir, "inbox", "voice-key")]);
  });

  test("a phone's clip goes to its Inbox, which transcribes: words back, no token, and the computer named", async () => {
    const chatgpt = fakeEndpoint([ok("From the phone.")]);
    const w = await tailnetWorld({ chatgpt });
    await w.turnOn();
    const response = await w.through(`/api/inbox/voice/transcribe?serverSession=${w.session}`, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav() });
    const raw = await response.text();
    expect(JSON.parse(raw)).toEqual({ text: "From the phone." });
    expect(raw).not.toContain("tok-");
    const settings = (await (await w.through("/api/inbox/settings")).json()) as { voice: { computer: string | null } };
    expect(settings.voice.computer).toBeTruthy();
    expect((await w.settings()).voice.computer).toBeNull();
  });

  test("the announcement is claimed from there as on this computer (owner ruling 2026-11-11)", async () => {
    const claimFrom = async (here: boolean) => {
      const w = await tailnetWorld({ version: "0.30.0", usedBefore: true });
      const response = here ? await w.json("/api/inbox/voice/intro", {}) : await w.through("/api/inbox/voice/intro", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: w.session }) });
      return { show: ((await response.json()) as { show: boolean }).show, shown: w.saved().inboxVoiceIntro?.shownAt !== undefined };
    };
    expect(await claimFrom(false)).toEqual(await claimFrom(true));
  });

  test("the window's worklet is served from this origin, as a script", async () => {
    const w = await tailnetWorld();
    const response = await w.through("/api/inbox/voice/worklet.js");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/javascript");
    expect(await response.text()).toContain("registerProcessor");
  });
});

describe("linked machines", () => {
  test("no voice route is a door route or a forwardable write", () => {
    expect(doorRouteNames().filter((route) => route.includes("voice"))).toEqual([]);
    for (const route of ["voice/transcribe", "voice/key", "voice/address", "voice/intro"]) expect(doorWriteKind(route)).toBeNull();
  });
});

describe("the announcement", () => {
  const claim = async (w: Awaited<ReturnType<typeof world>>) => ((await (await w.json("/api/inbox/voice/intro", {})).json()) as { show: boolean }).show;

  test("a fresh install is marked shown; a dev build decides nothing", async () => {
    const fresh = await world({ version: "0.30.0" });
    expect(fresh.saved().inboxVoiceIntro?.shownAt).toMatch(/^\d{4}-/);
    expect((await fresh.settings()).voice.intro_due).toBe(false);
    expect(await claim(fresh)).toBe(false);
    expect(fresh.codex.starts()).toBe(0);
    const dev = await world({ version: "dev", usedBefore: true });
    expect(dev.saved().inboxVoiceIntro).toBeUndefined();
    expect((await dev.settings()).voice.intro_due).toBe(false);
  });

  test("someone with a ChatGPT login in Codex: of two tabs, one shows it, once, ever; Codex asked once", async () => {
    const w = await world({ version: "0.30.0", usedBefore: true });
    expect((await w.settings()).voice.intro_due).toBe(true);
    expect(w.codex.starts()).toBe(0);
    const answers = await Promise.all([claim(w), claim(w)]);
    expect(answers.filter(Boolean)).toHaveLength(1);
    expect(await claim(w)).toBe(false);
    expect(w.saved().inboxVoiceIntro?.shownAt).toMatch(/^\d{4}-/);
    expect((await w.settings()).voice.intro_due).toBe(false);
    expect(w.codex.methods()).toEqual(["account/read"]);
    await codexStopped(w.codex);
  });

  test.each([
    ["no ChatGPT login", { account: null }],
    ["a Codex API key", { account: { type: "apiKey" } }],
  ])("%s: not shown, settled (skippedAt), and Codex asked once", async (_name, codex) => {
    const w = await world({ version: "0.30.0", usedBefore: true, codex });
    expect(await claim(w)).toBe(false);
    expect((await w.settings()).voice.intro_due).toBe(false);
    expect(await claim(w)).toBe(false);
    expect(w.codex.starts()).toBe(1);
    expect(w.saved().inboxVoiceIntro?.shownAt).toBeUndefined();
    expect(w.saved().inboxVoiceIntro?.skippedAt).toMatch(/^\d{4}-/);
  });

  test("a later Inbox start with a settled result neither shows it nor starts Codex", async () => {
    // The config an earlier start left (dueAt kept, skippedAt written): the next start must not check again.
    const w = await world({ version: "0.30.0", usedBefore: true, config: { inboxVoiceIntro: { dueAt: "2026-10-30T00:00:00.000Z", skippedAt: "2026-10-31T00:00:00.000Z" } } });
    expect((await w.settings()).voice.intro_due).toBe(false);
    expect(await claim(w)).toBe(false);
    expect(w.codex.starts()).toBe(0);
  });

  test("no Codex: not due (so it never holds the line of one-time dialogs), and nothing started", async () => {
    const w = await world({ version: "0.30.0", usedBefore: true, codex: null });
    // No `codex` CLI at all: settled without asking Codex, before any page waits on a long reply to claim it.
    expect((await w.settings()).voice.intro_due).toBe(false);
    expect(((await w.settings()) as unknown as { reveal: { next: string | null } }).reveal.next).not.toBe("voice");
    expect(await claim(w)).toBe(false);
    expect(w.saved().inboxVoiceIntro?.shownAt).toBeUndefined();
  });

  test.each([
    ["the sound dialog", { inboxSound: { dialogDueFor: "0.30.0" } }, 0],
    ["the list dialog, with the five threads it waits for", { inboxListIntro: { dueAt: "2026-10-30T00:00:00.000Z" } }, 5],
  ])("%s due: no check, no claim", async (_name, config, threads) => {
    const w = await world({ version: "0.30.0", usedBefore: true, config, threads });
    expect(await claim(w)).toBe(false);
    expect(w.codex.starts()).toBe(0);
    expect(w.saved().inboxVoiceIntro?.shownAt).toBeUndefined();
  });

  test("the list dialog due under five threads (no page shows it yet): it never holds voice back", async () => {
    // Someone who saw the earlier list dialog: version 2 makes it due again, but it waits for five threads.
    const w = await world({ version: "0.30.0", usedBefore: true, config: { inboxListIntro: { dueAt: "2026-10-20T00:00:00.000Z", shownAt: "2026-10-21T00:00:00.000Z" } }, threads: 4 });
    expect(await claim(w)).toBe(true);
    expect(w.saved().inboxVoiceIntro?.shownAt).toMatch(/^\d{4}-/);
    await codexStopped(w.codex);
  });

  test("turning voice on in Settings first leaves nothing to announce, even after it is turned off again", async () => {
    const w = await world({ version: "0.30.0", usedBefore: true });
    await w.turnOn();
    await w.json("/api/inbox/settings", { voice: { on: false } });
    expect((await w.settings()).voice.intro_due).toBe(false);
    expect(await claim(w)).toBe(false);
  });

  test("a claim from another server session is refused", async () => {
    const w = await world({ version: "0.30.0", usedBefore: true });
    const response = await fetch(`${w.base}/api/inbox/voice/intro`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: "other" }) });
    expect(response.status).toBe(409);
    expect(w.saved().inboxVoiceIntro?.shownAt).toBeUndefined();
  });
});
