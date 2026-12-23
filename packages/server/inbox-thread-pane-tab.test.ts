/**
 * Default tab for "Work and decisions" (`inboxThreadPaneTab`, `POST /api/inbox/settings` `{ thread_pane_tab }`) on a
 * real Inbox server:
 *
 *  - unset: reads as `"last"`, and another switch's `event: capabilities` leaves `thread_pane_tab` out;
 *  - invalid or older value in config.json: reads safely as `"last"`;
 *  - saved (`"waiting"`, `"working"`, `"decided"`, `"last"`): config.json `inboxThreadPaneTab` is written, persists
 *    across restarts, the answer and read follow, and every open window hears `event: capabilities`;
 *  - invalid POST values are refused with 422 (`field: "thread_pane_tab"`) and leave config.json unchanged.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer, type InboxServer } from "./inbox";
import { parseLinkOffer } from "./inbox-links";

realProcessTimeout();

const ENV_KEYS = ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_INBOX_TAILSCALE", "PLANNOTATOR_BROWSER", "HOME", "PLANNOTATOR_TEST_SANDBOX"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const roots: string[] = [];
const servers: InboxServer[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

type Frame = { steps?: { on: boolean }; thread_pane_tab?: unknown };

async function startAt(dataDir: string) {
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  const server = await startInboxServer({ dataDir, phones: false });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const read = async () => (await (await fetch(`${base}/api/inbox/settings`)).json()) as Frame;
  const post = (body: Record<string, unknown>) =>
    fetch(`${base}/api/inbox/settings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const save = async (body: Record<string, unknown>) => {
    const response = await post(body);
    expect(response.status).toBe(200);
    return (await response.json()) as Frame;
  };
  const saved = () => JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8")) as { inboxThreadPaneTab?: unknown };
  return { server, base, read, post, save, saved };
}

async function world(config: Record<string, unknown> | null) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-thread-pane-tab-")));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  if (config) writeFileSync(join(dataDir, "config.json"), JSON.stringify(config));
  return { dataDir, ...(await startAt(dataDir)) };
}

async function windowCapabilities(base: string) {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/inbox/events?window=thread-pane-tab-test`, { signal: controller.signal, headers: { "Sec-Fetch-Site": "same-origin" } });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const frames: Frame[] = [];
  let hello = false;
  let buffer = "";
  const pump = (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const event = /^event: (.+)$/m.exec(block)?.[1];
        if (event === "hello") hello = true;
        if (event === "capabilities") frames.push(JSON.parse(/^data: (.*)$/m.exec(block)![1]!) as Frame);
      }
    }
  })();
  const until = async (ready: () => boolean) => {
    const end = Date.now() + 5_000;
    while (!ready()) {
      if (Date.now() > end) throw new Error("timed out waiting for the event stream");
      await Bun.sleep(5);
    }
  };
  await until(() => hello);
  return { frames, next: (count: number) => until(() => frames.length >= count), stop: async () => (controller.abort(), await pump) };
}

test("unset: reads as last, and another switch's capabilities frame leaves thread_pane_tab out", async () => {
  const w = await world(null);
  expect((await w.read()).thread_pane_tab).toBe("last");
  const stream = await windowCapabilities(w.base);
  await w.save({ steps: { on: false } });
  await stream.next(1);
  expect("thread_pane_tab" in stream.frames[0]!).toBe(false);
  await stream.stop();
});

test("invalid or older config.json inboxThreadPaneTab values fall back cleanly to last", async () => {
  for (const bad of ["unknown", "", 42, true, null, { tab: "waiting" }]) {
    const w = await world({ inboxThreadPaneTab: bad });
    expect((await w.read()).thread_pane_tab).toBe("last");
  }
});

test("saving thread_pane_tab persists to config.json across restarts and notifies connected windows", async () => {
  const w = await world(null);
  const stream = await windowCapabilities(w.base);

  expect((await w.save({ thread_pane_tab: "waiting" })).thread_pane_tab).toBe("waiting");
  expect(w.saved().inboxThreadPaneTab).toBe("waiting");
  expect((await w.read()).thread_pane_tab).toBe("waiting");
  await stream.next(1);
  expect(stream.frames[0]!.thread_pane_tab).toBe("waiting");

  expect((await w.save({ thread_pane_tab: "decided" })).thread_pane_tab).toBe("decided");
  expect(w.saved().inboxThreadPaneTab).toBe("decided");
  await stream.next(2);
  expect(stream.frames[1]!.thread_pane_tab).toBe("decided");

  expect((await w.save({ thread_pane_tab: "working" })).thread_pane_tab).toBe("working");
  expect(w.saved().inboxThreadPaneTab).toBe("working");
  await stream.next(3);
  expect(stream.frames[2]!.thread_pane_tab).toBe("working");

  expect((await w.save({ thread_pane_tab: "last" })).thread_pane_tab).toBe("last");
  expect(w.saved().inboxThreadPaneTab).toBe("last");
  await stream.next(4);
  expect(stream.frames[3]!.thread_pane_tab).toBe("last");

  await stream.stop();

  // Save "waiting" and restart on the same dataDir to verify persistence.
  await w.save({ thread_pane_tab: "waiting" });
  w.server.stop();
  const restarted = await startAt(w.dataDir);
  expect((await restarted.read()).thread_pane_tab).toBe("waiting");
});

test("invalid thread_pane_tab POST values are refused with 422 and leave config.json unchanged", async () => {
  const w = await world({ inboxThreadPaneTab: "waiting" });
  for (const bad of ["all", "", "Waiting on you", 1, true, null, { tab: "waiting" }]) {
    const response = await w.post({ thread_pane_tab: bad });
    expect(response.status).toBe(422);
    expect((await response.json()).field).toBe("thread_pane_tab");
  }
  expect(w.saved().inboxThreadPaneTab).toBe("waiting");
});

function scriptedTailscale(): TailscaleRunner {
  const serve = new Map<number, string>();
  const magic = "inbox-host.tail0000.ts.net";
  return (args) => {
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[0] === "status") return ok(JSON.stringify({ Self: { DNSName: `${magic}.`, UserID: 42, TailscaleIPs: ["100.100.1.1"] }, User: { "42": { ID: 42, LoginName: "owner@example.com" } } }));
    if (args[1] === "status") {
      if (serve.size === 0) return ok("{}");
      return ok(
        JSON.stringify({
          TCP: Object.fromEntries([...serve.keys()].map((p) => [String(p), { HTTPS: true }])),
          Web: Object.fromEntries([...serve].map(([p, proxy]) => [`${magic}:${p}`, { Handlers: { "/": { Proxy: proxy } } }])),
        }),
      );
    }
    const httpsPort = Number(/--https=(\d+)/.exec(args.join(" "))![1]);
    if (args.includes("off")) serve.delete(httpsPort);
    else serve.set(httpsPort, args.at(-1)!);
    return ok(`https://${magic}:${httpsPort}/\n`);
  };
}

test("thread_pane_tab stays a local Inbox preference: not in linked-machine capability_set and refused on the machine capabilities door", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-thread-pane-tab-linked-")));
  roots.push(root);
  const dataDir = join(root, "data");
  const home = join(root, "home");
  for (const dir of [dataDir, home]) mkdirSync(dir, { recursive: true });
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  process.env.HOME = home;
  process.env.PLANNOTATOR_BROWSER = NO_BROWSER;
  process.env.PLANNOTATOR_TEST_SANDBOX = dataDir;
  delete process.env.PLANNOTATOR_INBOX_TAILSCALE;
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ updateCheck: false, inboxTailscale: true }));

  const server = await startInboxServer({ dataDir, binaryPath: null, phones: true, tailscale: scriptedTailscale(), readProjectRepo: async () => null });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

  // Save thread_pane_tab locally; it must not stamp capability flips.
  const savedResponse = await post("/api/inbox/settings", { serverSession: server.serverSession, thread_pane_tab: "waiting" }, { "Sec-Fetch-Site": "same-origin", Origin: base });
  expect(savedResponse.status).toBe(200);
  const rawConfig = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8")) as { inboxThreadPaneTab?: unknown; inboxCapabilityFlips?: Record<string, unknown> };
  expect(rawConfig.inboxThreadPaneTab).toBe("waiting");
  expect(rawConfig.inboxCapabilityFlips).toBeUndefined();

  // Pair a linked machine and verify capability_set omits thread_pane_tab and the door rejects it.
  const offered = (await (await post("/api/inbox/machines/offer", {})).json()) as { link: string };
  const machineToken = ((await (await post("/api/inbox/device/pair", { name: "MacBook", platform: "machine", secret: parseLinkOffer(offered.link)!.secret })).json()) as { token: string }).token;
  const list = (await (await fetch(`${base}/api/inbox/device/threads`, { headers: { Authorization: `Bearer ${machineToken}` } })).json()) as { capability_set?: Record<string, unknown> };
  expect(list.capability_set).toBeDefined();
  expect("thread_pane_tab" in (list.capability_set ?? {})).toBe(false);

  const doorReject = await post("/api/inbox/device/capabilities", { thread_pane_tab: "decided" }, { Authorization: `Bearer ${machineToken}` });
  expect(doorReject.status).toBe(422);
  expect((JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8")) as { inboxThreadPaneTab?: unknown }).inboxThreadPaneTab).toBe("waiting");
});
