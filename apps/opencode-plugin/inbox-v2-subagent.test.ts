/**
 * OpenCode 2 subagents and the Plannotator Inbox (inbox-subagents.md): a subagent runs in a child session. Its
 * `plannotator_inbox` call is signed by the root session and says which child made it, and that an answer for it
 * goes straight to it. A reply the Inbox marks for that child goes into the child session at once, even while the
 * root runs, and the root gets a row that starts no turn; OpenCode itself reports the child's next result to the
 * root. A reply for a session that is not a child of this root goes to the root, as any other.
 *
 * The host is a fake with an event stream; the Inbox is a recorder (health, MCP, polls, events): no build, no agent.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerInboxOpenCode2, type InboxToolDomainLike } from "./inbox";
import { InboxAgentConnection } from "../../packages/shared/inbox/agent-link";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_SUBAGENT_META_KEY, type InboxReplyCommand } from "../../packages/shared/inbox/connection";
import { markInboxTurnedOn } from "../../packages/shared/inbox/turned-on";

const roots: string[] = [];
const stops: AbortController[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop.abort();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function eventStream() {
  const queue: unknown[] = [];
  let wake: (() => void) | null = null;
  return {
    emit(event: unknown) {
      queue.push(event);
      wake?.();
    },
    subscribe({ signal }: { signal?: AbortSignal } = {}) {
      return (async function* () {
        while (!signal?.aborted) {
          if (queue.length > 0) {
            yield queue.shift();
            continue;
          }
          await new Promise<void>((resolve) => {
            wake = resolve;
            signal?.addEventListener("abort", () => resolve(), { once: true });
          });
        }
      })();
    },
  };
}

async function until(what: string, check: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await Bun.sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const reply = (subagent: { id: string; name: string }): InboxReplyCommand => ({
  type: "reply",
  id: "msg_01ANSWER",
  thread_id: "msg_01THREAD",
  reply_to: "msg_01ASKED",
  subject: "Worker one",
  body: "Use the short list.",
  url: "http://127.0.0.1:4100/#thread=msg_01THREAD",
  subagent,
});

/** A root session with one child (`ses_child`, title "worker one"), and a recorded Inbox that hands out `command`. */
async function world(command: InboxReplyCommand | null) {
  const root = mkdtempSync(join(tmpdir(), "plannotator-oc2-subagent-"));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(join(dataDir, "inbox"), { recursive: true });
  markInboxTurnedOn(dataDir);
  const metas: Record<string, unknown>[] = [];
  const acked: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const path = new URL(req.url).pathname;
      if (path === "/api/inbox/health") return Response.json({ serverSession: "srv" });
      if (path === "/mcp") {
        const body = (await req.json()) as { params?: { _meta?: Record<string, unknown> } };
        metas.push(body.params?._meta ?? {});
        return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "Sent." }] } });
      }
      if (path === INBOX_BRIDGE_EVENT_PATH) {
        const body = (await req.json()) as { type?: string; id?: string };
        if (body.type === "delivered" && body.id) acked.push(body.id);
        return Response.json({});
      }
      if (path === INBOX_BRIDGE_POLL_PATH) return Response.json({ commands: command && !acked.includes(command.id) ? [command] : [] });
      return Response.json({});
    },
  });
  writeFileSync(join(dataDir, "inbox", "inbox.json"), JSON.stringify({ v: 1, pid: process.pid, port: server.port, token: "t".repeat(40), serverSession: "srv", url: `http://127.0.0.1:${server.port}` }));
  const events = eventStream();
  const parents: Record<string, string> = { ses_child: "ses_root" };
  const prompts: { sessionID: string; text: string; delivery?: unknown }[] = [];
  const synthetics: { sessionID: string; text: string; resume?: boolean }[] = [];
  const v2 = {
    location: { directory: root },
    event: { subscribe: events.subscribe },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => ({ location: { directory: root }, title: sessionID === "ses_child" ? "worker one" : "", parentID: parents[sessionID] }),
      wait: async () => undefined,
      prompt: async (input: { sessionID: string; text: string; delivery?: unknown }) => void prompts.push(input),
      synthetic: async (input: { sessionID: string; text: string; resume?: boolean }) => void synthetics.push(input),
    },
  };
  const resolveRoot = async (sessionID: string) => {
    const parent = parents[sessionID];
    return parent ? { root: parent, subagent: true } : { root: sessionID, subagent: false };
  };
  const connection = new InboxAgentConnection({ dataDir, host: "opencode", agentName: "OpenCode", tools: [{ name: "send_message", description: "", inputSchema: { type: "object", properties: { body: { type: "string" } } } }] });
  let apply: Parameters<NonNullable<InboxToolDomainLike["transform"]>>[0] | null = null;
  const stop = new AbortController();
  stops.push(stop);
  stop.signal.addEventListener("abort", () => void server.stop(true));
  await registerInboxOpenCode2({ transform: (fn) => void (apply = fn) }, v2 as never, connection, resolveRoot, { signal: stop.signal });
  let tool: { execute: (input: unknown, context: { sessionID: string }) => Promise<unknown> } | null = null;
  apply!({ add: (definition) => (tool = definition as never) });
  return { metas, acked, events, prompts, synthetics, call: (sessionID: string) => tool!.execute({ action: "send_message", body: "Which list?" }, { sessionID }) };
}

describe.skipIf(process.platform === "win32")("OpenCode 2 subagents", () => {
  test("a child session's call is signed by its root and names the child; the root's own call names none", async () => {
    const { metas, call } = await world(null);
    await call("ses_child");
    await call("ses_root");
    expect(metas[0]![INBOX_SUBAGENT_META_KEY]).toEqual({ id: "ses_child", name: "worker one", direct: true });
    expect(metas[1]![INBOX_SUBAGENT_META_KEY]).toBeUndefined();
  });

  test("a reply for the child goes into the child at once while the root runs; the root gets a row with no turn", async () => {
    const { acked, events, prompts, synthetics, call } = await world(reply({ id: "ses_child", name: "worker one" }));
    events.emit({ type: "session.execution.started", data: { sessionID: "ses_root" } });
    await call("ses_child");
    await until("the reply delivered", () => acked.includes("msg_01ANSWER"));
    expect(prompts.map((one) => [one.sessionID, one.delivery])).toEqual([["ses_child", "steer"]]);
    expect(prompts[0]!.text).toContain("Use the short list.");
    expect(synthetics.map((one) => [one.sessionID, one.resume])).toEqual([["ses_root", false]]);
    expect(synthetics[0]!.text).toContain('your subagent "worker one"');
  });

  test("a reply marked for a session that is not this root's child goes to the root once it is idle", async () => {
    const { acked, prompts, synthetics, call } = await world(reply({ id: "ses_stranger", name: "someone" }));
    await call("ses_root");
    await until("the reply delivered", () => acked.includes("msg_01ANSWER"));
    expect(prompts.map((one) => [one.sessionID, one.delivery])).toEqual([["ses_root", "queue"]]);
    expect(prompts[0]!.text).toContain("Use the short list.");
    expect(synthetics).toEqual([]);
  });
});
