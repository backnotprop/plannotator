/**
 * The ACP host (inbox-launch-acp.ts) writes JSON lines to the agent it started (Mistral Vibe's `vibe-acp`,
 * Antigravity's `agy acp`) and closes its stdin to stop it. An agent that is gone makes Bun's FileSink fail by a
 * throw, by a promise write(), flush() and end() share, or by write()'s own rejected promise (child-input.ts). What
 * regresses: a rejection nobody holds, which ends the whole Inbox (Bun exits on an unhandled rejection), and a request
 * that never hears "<Agent> is not running" when its write fails later instead of at once (a start that waits out its
 * timeout, a turn that never ends). Bun.spawn is replaced, inside each test only, by a fake process whose stdin takes
 * each shape on purpose; no agent ever runs.
 */
import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxLaunchRecord } from "@plannotator/core/inbox-types";
import { resolveInboxLaunch } from "@plannotator/shared/config";
import { fakeProgramPath, removeOnceFree, writeFakeProgram } from "../../tests/helpers/fake-program";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createAntigravityLaunchHost } from "./inbox-launch-antigravity";
import type { LaunchEnv } from "./inbox-launch-env";
import type { LaunchHostContext } from "./inbox-launch-host";
import { createVibeLaunchHost } from "./inbox-launch-vibe";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

const epipe = () => Object.assign(new Error("EPIPE: broken pipe, write"), { code: "EPIPE" });

/** How a write to a gone agent fails (child-input.test.ts's shapes). */
type Shape = "write rejects on its own" | "write, flush and end share one rejected promise" | "write throws" | "write answers, flush rejects";
const SHAPES: Shape[] = ["write rejects on its own", "write, flush and end share one rejected promise", "write throws", "write answers, flush rejects"];

/** How closing the stdin of a gone agent fails. */
type EndShape = "end rejects" | "end throws";

interface FakeOptions {
  /** The methods whose write fails, in `shape`; every other request is answered. */
  failOn?: ReadonlySet<string>;
  shape?: Shape;
  end?: EndShape;
}

/** A fake `Bun.spawn` result: stdout answers the host's requests; stdin fails as `options` say. */
function fakeProcess(options: FakeOptions) {
  let out!: ReadableStreamDefaultController<Uint8Array>;
  const stdout = new ReadableStream<Uint8Array>({ start: (c) => void (out = c) });
  const stderr = new ReadableStream<Uint8Array>({ start: (c) => c.close() });
  let exit!: (code: number) => void;
  const exited = new Promise<number>((done) => (exit = done));
  let gone = false;
  const finish = (code: number) => {
    if (gone) return;
    gone = true;
    exit(code);
    try {
      out.close();
    } catch {}
  };
  const answer = (message: Record<string, unknown>) => {
    if (!gone) out.enqueue(new TextEncoder().encode(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`));
  };
  /** Set by the failing write: what flush and end hand back after it. */
  let failing: Shape | null = null;
  let shared: Promise<number> | undefined;
  const pending = () => (shared ??= Promise.reject(epipe()));
  const stdin = {
    write(text: string): unknown {
      const message = JSON.parse(text) as { id?: string; method?: string; params?: Record<string, unknown> };
      if (message.method && options.failOn?.has(message.method)) {
        failing = options.shape ?? "write rejects on its own";
        if (failing === "write rejects on its own") return Promise.reject(epipe());
        if (failing === "write, flush and end share one rejected promise") return pending();
        if (failing === "write throws") throw epipe();
        return text.length;
      }
      if (message.id !== undefined && message.method) {
        const id = message.id;
        if (message.method === "initialize") queueMicrotask(() => answer({ id, result: { protocolVersion: 1 } }));
        else if (message.method === "session/new") queueMicrotask(() => answer({ id, result: { sessionId: "agent-session-1" } }));
        else queueMicrotask(() => answer({ id, result: {} }));
      }
      return text.length;
    },
    flush(): unknown {
      if (failing === "write, flush and end share one rejected promise") return pending();
      if (failing === "write answers, flush rejects") {
        failing = null;
        return Promise.reject(epipe());
      }
      return 0;
    },
    end(): unknown {
      // The agent reads its stdin closing as the end, as Vibe does.
      queueMicrotask(() => finish(0));
      if (options.end === "end rejects") return Promise.reject(epipe());
      if (options.end === "end throws") throw epipe();
      if (failing === "write, flush and end share one rejected promise") return pending();
      if (failing === "write throws") throw epipe();
      return 0;
    },
  };
  return {
    pid: 999_999,
    stdin,
    stdout,
    stderr,
    exited,
    kill: () => finish(143),
  };
}

/** Bun.spawn answers fake processes for the rest of this test; the real one comes back after it. */
function fakeSpawn(options: FakeOptions) {
  const spawned: ReturnType<typeof fakeProcess>[] = [];
  const spy = spyOn(Bun, "spawn").mockImplementation((() => {
    const made = fakeProcess(options);
    spawned.push(made);
    return made;
  }) as unknown as typeof Bun.spawn);
  cleanup.push(() => spy.mockRestore());
  return spawned;
}

/** Runs `body` and answers the promise rejections nobody handled meanwhile (child-input.test.ts's helper). */
async function unhandledRejectionsDuring<T>(body: () => Promise<T>): Promise<{ value: T; unhandled: unknown[] }> {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => void unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    const value = await body();
    await new Promise((resolve) => setTimeout(resolve, 30));
    return { value, unhandled };
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
}

async function until<T>(what: string, check: () => T | null | undefined | false, ms = 3_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await Bun.sleep(10);
  }
}

/** A sandboxed context, with an executable `vibe-acp` and `agy` on its PATH (never run: Bun.spawn is the fake). */
function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-acp-stdin-")));
  cleanup.push(() => removeOnceFree(root));
  const home = join(root, "home");
  const bin = join(root, "bin");
  const dataDir = join(root, "data");
  const folder = join(root, "project");
  for (const dir of [home, bin, dataDir, folder]) mkdirSync(dir, { recursive: true, mode: 0o755 });
  writeFileSync(join(bin, "never-run.js"), "");
  for (const program of ["vibe-acp", "agy"]) {
    writeFakeProgram(bin, program, "never-run.js");
  }
  const env = { HOME: home, PATH: fakeProgramPath(bin) };
  const logs: string[] = [];
  const ctx: LaunchHostContext = {
    dataDir,
    homeDir: home,
    platform: process.platform,
    selfCommand: ["plannotator"],
    ownEnv: () => env,
    environment: async () => createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env }),
    shell: () => null,
    loginEnv: async (): Promise<LaunchEnv> => ({ ...env }),
    config: () => resolveInboxLaunch({}),
    launchDir: (id) => join(dataDir, "inbox", "launch", id),
    startLog: () => {},
    displayFolder: (p) => p,
    bridge: { runStateOf: () => null },
    log: (line) => logs.push(line),
  };
  const launch = (agent: string): InboxLaunchRecord =>
    ({ id: `launch-${agent}`, agent, session_ref: null, folder, scratch: false, started_at: new Date().toISOString() }) as InboxLaunchRecord;
  return { ctx, env, logs, launch };
}

/** Both agents the ACP host serves, by the name the person reads. */
const AGENTS = [
  { name: "Vibe", agent: "vibe", make: (ctx: LaunchHostContext) => createVibeLaunchHost(ctx, { readyMs: 1_500, requestMs: 1_500, interruptMs: 200 }) },
  { name: "Antigravity", agent: "antigravity", make: (ctx: LaunchHostContext) => createAntigravityLaunchHost(ctx, { readyMs: 1_500, requestMs: 1_500, interruptMs: 200 }) },
] as const;

for (const { name, agent, make } of AGENTS) {
  test(`${name}: a start whose first write fails says "${name} is not running" and leaves no rejection unhandled`, async () => {
    for (const shape of SHAPES) {
      const { ctx, env, launch } = setup();
      fakeSpawn({ failOn: new Set(["initialize"]), shape });
      const host = make(ctx);
      const { value, unhandled } = await unhandledRejectionsDuring(() => host.start(launch(agent), { name: "t", login: { ...env } }));
      // Without the guard, a write that rejects later leaves `initialize` waiting out readyMs ("did not answer").
      expect({ shape, unhandled: unhandled.length, result: value }).toEqual({ shape, unhandled: 0, result: { ok: false, code: "failed", text: `${name} is not running.` } });
      host.close();
    }
  });

  test(`${name}: a turn whose write fails later ends with "${name} is not running" and leaves no rejection unhandled`, async () => {
    for (const shape of SHAPES) {
      const { ctx, env, logs, launch } = setup();
      fakeSpawn({ failOn: new Set(["session/prompt"]), shape });
      const host = make(ctx);
      const started = await host.start(launch(agent), { name: "t", login: { ...env } });
      expect(started).toMatchObject({ ok: true, ref: "agent-session-1" });
      const running = { ...launch(agent), session_ref: "agent-session-1" };
      const { value, unhandled } = await unhandledRejectionsDuring(async () => {
        const delivered = await host.deliver(running, "hello", new AbortController().signal);
        // The turn's request is rejected: it ends (a turn's request waits forever otherwise) with the agent's words.
        await until(`${shape}: the turn ended`, () => logs.find((line) => line.includes(`a ${name} turn ended with an error: ${name} is not running`)));
        return delivered;
      });
      expect({ shape, unhandled: unhandled.length, delivered: value }).toEqual({ shape, unhandled: 0, delivered: "delivered" });
      host.close();
    }
  });

  test(`${name}: closing the stdin of an agent that is gone leaves no rejection unhandled (Stop, the Inbox's exit, a failed start)`, async () => {
    for (const end of ["end rejects", "end throws"] as const) {
      const { ctx, env, launch } = setup();
      fakeSpawn({ end });
      // Stop.
      const stopHost = make(ctx);
      const stopped = await unhandledRejectionsDuring(async () => {
        const started = await stopHost.start(launch(agent), { name: "t", login: { ...env } });
        expect(started).toMatchObject({ ok: true });
        return stopHost.stop("agent-session-1");
      });
      expect({ end, path: "stop", unhandled: stopped.unhandled.length, exitCode: stopped.value.exitCode }).toEqual({ end, path: "stop", unhandled: 0, exitCode: 0 });
      // The Inbox stops.
      const closeHost = make(ctx);
      const closed = await unhandledRejectionsDuring(async () => {
        const started = await closeHost.start(launch(agent), { name: "t", login: { ...env } });
        expect(started).toMatchObject({ ok: true });
        closeHost.close();
      });
      expect({ end, path: "close", unhandled: closed.unhandled.length }).toEqual({ end, path: "close", unhandled: 0 });
    }
    // A start that fails closes the stdin too (its `initialize` refused).
    for (const end of ["end rejects", "end throws"] as const) {
      const { ctx, env, launch } = setup();
      fakeSpawn({ end, failOn: new Set(["initialize"]), shape: "write throws" });
      const host = make(ctx);
      const failed = await unhandledRejectionsDuring(() => host.start(launch(agent), { name: "t", login: { ...env } }));
      expect({ end, path: "failed start", unhandled: failed.unhandled.length, ok: failed.value.ok }).toEqual({ end, path: "failed start", unhandled: 0, ok: false });
    }
  });
}
