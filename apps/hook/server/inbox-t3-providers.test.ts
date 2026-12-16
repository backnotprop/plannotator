/**
 * The agents T3 Code runs besides Claude, as the Inbox MCP shim files their
 * calls. T3 sets T3CODE_THREAD_ID for every agent it runs (Codex's MCP
 * servers, Pi, ACP agents), and the session a call is filed as decides where
 * the person's reply goes: into the T3 thread (the T3 wake: T3's command here,
 * else a saved sign-in), or to the agent's own session (the Codex or Qwen
 * wake). Pure: no Inbox, no T3, no agent CLI. The whole way, a reply going in
 * once, is in inbox-t3-shim.test.ts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fillInboxToolArguments, inboxCallHostSession, inboxClaudeCallSession, inboxQwenShimContext } from "./inbox-mcp-shim";

const THREAD = "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f";
const CODEX_THREAD = "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a5b";
const CLAUDE_SESSION = "0f3c2a51-7d4e-4b8a-9e21-5c6d7e8f9a0b";
const QWEN_SESSION = "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a99";

const t3 = { host: "t3", session: THREAD, name: "T3 Code" };
const asThread = { body: "hi", project_path: "/work", agent_session: THREAD, agent_host: "t3", agent_name: "T3 Code" };
const asCodex = { body: "hi", project_path: "/work", agent_session: CODEX_THREAD, agent_host: "codex", agent_name: "Codex" };
/** What Codex puts on each of its MCP tool calls. */
const CODEX_META = { threadId: CODEX_THREAD, "x-codex-turn-metadata": { turn_trigger: "user", turn_started_at_unix_ms: 1 } };

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function scratch(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-t3-providers-")));
  roots.push(root);
  return root;
}

/** The arguments a send_message call goes to the Inbox with, from a shim inside `host`. */
function filled(
  args: Record<string, unknown>,
  options: { host?: { host: string; session: string; name: string }; meta?: Record<string, unknown>; client?: string | null; t3Here?: boolean } = {},
): Record<string, unknown> | undefined {
  const message = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", arguments: args, ...(options.meta ? { _meta: options.meta } : {}) } };
  return fillInboxToolArguments(message, "/work", "ses_OWN", options.host ?? t3, options.client ?? null, null, options.t3Here ?? true).params!.arguments as Record<string, unknown> | undefined;
}

/** A record Qwen writes in its registry for a session (cross-session protocol, schema 1). */
function writeQwenRecord(home: string, pid: number, sessionId: string, name: string, kind = "tui"): void {
  mkdirSync(join(home, "sessions"), { recursive: true });
  writeFileSync(join(home, "sessions", name), JSON.stringify({ schemaVersion: 1, pid, sessionId, cwd: "/work", kind, startedAt: 1 }));
}

describe("T3 Code provider routing in the Inbox MCP shim", () => {
  test("a Codex thread in T3 stays its Codex thread where the Inbox can run T3's command, and is the T3 thread where it cannot", () => {
    // Here the Codex wake puts the reply into the T3 thread with `t3 thread send`, and a Codex the Inbox started in T3
    // is known by the Codex thread it writes as (`t3LaunchWriterOf`).
    expect(filled({ body: "hi" }, { meta: CODEX_META, client: "codex-mcp-client" })).toEqual(asCodex);
    expect(filled({ body: "hi", agent_host: "codex" }, { meta: CODEX_META, client: "codex-mcp-client" })).toEqual(asCodex);
    // Windows, or no `t3` here: the T3 thread, which the T3 wake reaches through a saved sign-in. Codex naming itself is that thread too.
    expect(filled({ body: "hi" }, { meta: CODEX_META, client: "codex-mcp-client", t3Here: false })).toEqual(asThread);
    expect(filled({ body: "hi", agent_host: "codex" }, { meta: CODEX_META, client: "codex-mcp-client", t3Here: false })).toEqual(asThread);
    // Outside a T3 thread nothing changes: Codex's call is its thread's, whatever else the environment says.
    const claude = { host: "claude-code", session: CLAUDE_SESSION, name: "Claude Code" };
    expect(filled({ body: "hi" }, { host: claude, meta: CODEX_META, client: "codex-mcp-client", t3Here: false })).toEqual(asCodex);
  });

  test("in a T3 thread, an agent naming no host, t3, claude-code or pi is the thread; codex on a call Codex did not mark, or any other host, is not", () => {
    for (const host of [undefined, "t3", "claude-code", "pi"]) {
      expect(filled(host === undefined ? { body: "hi" } : { body: "hi", agent_host: host })).toEqual(asThread);
    }
    // Not this thread: a reply to it must not go into the T3 thread.
    for (const host of ["codex", "acp", "gemini"]) {
      for (const t3Here of [true, false]) {
        expect(filled({ body: "hi", agent_host: host }, { t3Here })).toEqual({ body: "hi", project_path: "/work", agent_session: "ses_OWN", agent_host: host });
      }
    }
    // Claude in T3 stays the thread over Claude Code's own MCP session.
    expect(inboxClaudeCallSession(t3, { host: "claude-code", session: CLAUDE_SESSION, name: "Claude Code" }, "claude-code")).toEqual(t3);
  });

  describe("Qwen Code in a T3 thread (T3's terminal sets the thread id in every shell, so only T3's own ACP run is the thread)", () => {
    const pid = 41337;
    const client = "qwen-cli-mcp-client-plannotator-inbox";
    const qwen = { host: "qwen", session: QWEN_SESSION, name: "Qwen Code" };
    const contextOf = (home: string) => inboxQwenShimContext({ QWEN_HOME: home, QWEN_CODE_SESSION_ID: QWEN_SESSION }, "/nowhere", "/work", pid);

    test("a Qwen that T3 runs over ACP (its process hosts several sessions) is the thread", () => {
      for (const kind of ["tui", "headless", "external"]) {
        const acp = scratch();
        writeQwenRecord(acp, pid, QWEN_SESSION, `${pid}-0a1b2c3d.json`, kind);
        expect(inboxCallHostSession(t3, contextOf(acp), undefined, client)).toEqual(t3);
      }
    });

    test("a Qwen daemon started in T3's terminal keeps its own session, never the thread", () => {
      // Its calls name their session.
      const daemon = { "qwen-code/invocation": { version: 1, sessionId: QWEN_SESSION } };
      expect(inboxCallHostSession(null, contextOf(scratch()), daemon, client)).toEqual(qwen);
      expect(inboxCallHostSession(t3, contextOf(scratch()), daemon, client)).toEqual(qwen);
      // A call without that name: its record says `serve`.
      const serve = scratch();
      writeQwenRecord(serve, pid, QWEN_SESSION, `${pid}-0a1b2c3d.json`, "serve");
      expect(inboxCallHostSession(t3, contextOf(serve), undefined, client)).toEqual(qwen);
    });

    test("a Qwen Code started by hand in T3's terminal keeps its own session, which the Qwen wake messages", () => {
      for (const kind of ["tui", "headless"]) {
        const own = scratch();
        writeQwenRecord(own, pid, QWEN_SESSION, `${pid}.json`, kind);
        expect(inboxCallHostSession(t3, contextOf(own), undefined, client)).toEqual(qwen);
      }
    });
  });
});
