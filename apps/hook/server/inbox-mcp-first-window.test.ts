/**
 * A chat app that starts the Inbox through `plannotator inbox mcp` opens its window once, the first time ever no
 * window is open, and never again; a terminal agent's start opens nothing. The shim runs against a stand-in `/mcp`
 * on loopback; no Inbox starts and no browser opens (PLANNOTATOR_BROWSER is NO_BROWSER, and the opener is a spy).
 */
import { afterAll, afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxRegistryEntry } from "@plannotator/shared/inbox/registry";
import { inboxDir } from "@plannotator/shared/inbox/schema";
import { markInboxTurnedOn } from "@plannotator/shared/inbox/turned-on";
import { NO_BROWSER } from "../../../tests/helpers/no-browser";
import { INBOX_MCP_WINDOW_OPENED_FILE, openInboxWindowOnce } from "./inbox-mcp-first-window";
import { runInboxMcpShim, type InboxHostSession } from "./inbox-mcp-shim";

const browserBefore = process.env.PLANNOTATOR_BROWSER;
process.env.PLANNOTATOR_BROWSER = NO_BROWSER;
afterAll(() => {
  if (browserBefore === undefined) delete process.env.PLANNOTATOR_BROWSER;
  else process.env.PLANNOTATOR_BROWSER = browserBefore;
});

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function dataDir(): string {
  const root = mkdtempSync(join(tmpdir(), "plannotator-mcp-first-window-"));
  roots.push(root);
  markInboxTurnedOn(root);
  return root;
}

const URL_ = "http://localhost:19432/";

test("the window opens the first time no window is open, and never again", async () => {
  const dir = dataDir();
  const opened: string[] = [];
  const open = (url: string) => void opened.push(url);
  // A tab from the last run is open: nothing opens and nothing is remembered.
  expect(await openInboxWindowOnce({ dataDir: dir, url: URL_, open, windows: async () => 1, waitMs: 0 })).toBe(false);
  expect(existsSync(join(inboxDir(dir), INBOX_MCP_WINDOW_OPENED_FILE))).toBe(false);
  // An Inbox that cannot say (null) is left alone too.
  expect(await openInboxWindowOnce({ dataDir: dir, url: URL_, open, windows: async () => null, waitMs: 0 })).toBe(false);
  expect(await openInboxWindowOnce({ dataDir: dir, url: URL_, open, windows: async () => 0, waitMs: 0 })).toBe(true);
  expect(await openInboxWindowOnce({ dataDir: dir, url: URL_, open, windows: async () => 0, waitMs: 0 })).toBe(false);
  expect(opened).toEqual([URL_]);
});

/** One `initialize` from `client` through the shim, with no Inbox running: the shim's start is `ensureRunning`. */
async function startFrom(client: string, hostSession: InboxHostSession | null = null): Promise<number> {
  const dir = dataDir();
  const mcp = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ jsonrpc: "2.0", id: 1, result: {} }) });
  let starts = 0;
  try {
    const entry = { port: mcp.port, url: `http://localhost:${mcp.port}/` } as unknown as InboxRegistryEntry;
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const message = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: client, version: "1" } } };
    await runInboxMcpShim({
      dataDir: dir,
      cwd: dir,
      hostSession,
      ensureRunning: async () => entry,
      chatAppStarted: async () => void starts++,
      input: new ReadableStream<Uint8Array>({ start(value) { controller = value; controller.enqueue(new TextEncoder().encode(`${JSON.stringify(message)}\n`)); } }),
      write: () => controller.close(),
    });
  } finally {
    mcp.stop(true);
  }
  return starts;
}

test("only a known chat app's start opens it: never a terminal agent, an unknown client or a session the shim runs inside", async () => {
  expect(await startFrom("claude-ai")).toBe(1);
  expect(await startFrom("some-terminal-agent")).toBe(0);
  expect(await startFrom("inbox-sim-1")).toBe(0);
  expect(await startFrom("codex-mcp-client")).toBe(0);
  expect(await startFrom("claude-code")).toBe(0);
  expect(await startFrom("qwen-code-mcp-client")).toBe(0);
  expect(await startFrom("claude-ai", { host: "pi", session: "ses_pi", name: "Pi" })).toBe(0);
});
