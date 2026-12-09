/**
 * Agent commands in OpenCode 2 (INBOX_COMMANDS_POLL_FIELD): a real Inbox under a temp data dir and a fake OpenCode 2
 * host. Prompt templates are offered as `run`, skills as `skill`. A picked `run` command goes through the host's
 * command endpoint once the session is idle, and the turn's last assistant reply comes back as the session's message.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { findInboxConnection, registerInboxOpenCode2, type InboxToolDomainLike } from "./inbox";
import {
  createInboxWorld,
  destroyInboxWorld,
  QUESTION,
  registry,
  removeStubbedHtml,
  startInbox,
  stubBuiltHtml,
  thread,
  waitFor,
  type InboxWorld,
} from "../../tests/helpers/inbox-world";

let stubs: string[] = [];
const worlds: InboxWorld[] = [];
const saved = { ...process.env };
const stops: AbortController[] = [];

beforeAll(() => {
  stubs = stubBuiltHtml();
});
afterAll(() => {
  removeStubbedHtml(stubs);
});
afterEach(async () => {
  for (const stop of stops.splice(0)) stop.abort();
  for (const key of ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_INBOX_TOOL", "PLANNOTATOR_BIN"]) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  for (const w of worlds.splice(0)) await destroyInboxWorld(w);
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

async function personRuns(w: InboxWorld, messageId: string, name: string, args = ""): Promise<Response> {
  const { port } = registry(w);
  const health = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`)).json()) as { serverSession: string };
  const words = args ? `/${name} ${args}` : `/${name}`;
  return fetch(`http://127.0.0.1:${port}/api/inbox/messages/${messageId}/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}` },
    body: JSON.stringify({ serverSession: health.serverSession, idempotency_key: `window-${messageId}-${words}`, words, command: { name, args } }),
  });
}

/** Send, retried until the session's poll has sent its command list to the Inbox. */
async function pick(w: InboxWorld, messageId: string, name: string, args = ""): Promise<string> {
  return waitFor(`/${name} to be offered`, async () => {
    const response = await personRuns(w, messageId, name, args);
    return response.status === 200 ? ((await response.json()) as { reply: { id: string } }).reply.id : null;
  });
}

const assistant = (id: string, text: string) => ({ id, type: "assistant", content: [{ type: "text", text }] });

describe.skipIf(process.platform === "win32")("OpenCode 2 agent commands", () => {
  async function world(name: string, host: { listed?: unknown[]; skills?: unknown[]; run?: (input: { sessionID: string; name: string; text: string }) => Promise<unknown>; context?: () => unknown[] }) {
    const w = createInboxWorld("plannotator-inbox-oc2-commands-", name, "opencode2");
    worlds.push(w);
    startInbox(w);
    mkdirSync(w.dataDir, { recursive: true });
    writeFileSync(path.join(w.dataDir, "config.json"), JSON.stringify({ inboxTool: { opencode: true } }));
    process.env.PLANNOTATOR_DATA_DIR = w.dataDir;
    process.env.PLANNOTATOR_BIN = path.join(w.bin, "plannotator");
    const connection = await findInboxConnection();
    const events = eventStream();
    const runs: { sessionID: string; name: string; text: string }[] = [];
    const prompts: { text: string; delivery: string }[] = [];
    const v2 = {
      location: { directory: w.project },
      event: { subscribe: events.subscribe },
      command: { list: async () => ({ data: host.listed ?? [] }) },
      skill: { list: async () => ({ data: host.skills ?? [] }) },
      session: {
        get: async () => ({ location: { directory: w.project } }),
        wait: async () => undefined,
        context: async () => host.context?.() ?? [],
        prompt: async (input: { text: string; delivery: string }) => {
          prompts.push({ text: input.text, delivery: input.delivery });
        },
        command: async (input: { sessionID: string; name: string; text: string }) => {
          runs.push(input);
          return host.run?.(input);
        },
      },
    };
    let pending: Parameters<NonNullable<InboxToolDomainLike["transform"]>>[0] | null = null;
    const stop = new AbortController();
    stops.push(stop);
    await registerInboxOpenCode2({ transform: (apply) => void (pending = apply) }, v2 as never, connection!, async (sessionID) => ({ root: sessionID }), { signal: stop.signal });
    let tool: { execute: (input: unknown, context: { sessionID: string }) => Promise<{ content: string }> } | null = null;
    pending!({ add: (definition) => (tool = definition as never) });
    const sessionID = "ses_commands";
    events.emit({ type: "session.execution.started", data: { sessionID } });
    const sent = await tool!.execute({ action: "send_message", body: QUESTION }, { sessionID });
    const asked = JSON.parse(sent.content.slice(sent.content.indexOf("{"))) as { message_id: string; thread_id: string };
    events.emit({ type: "session.execution.succeeded", data: { sessionID } });
    return { w, events, runs, prompts, sessionID, asked };
  }

  const resultOf = async (w: InboxWorld, threadId: string, replyId: string) =>
    (await thread(w, threadId)).messages.find((m) => (m as { command_result?: { reply: string } }).command_result?.reply === replyId);

  test("prompt templates are offered as run, skills as skill, and compact never", async () => {
    const { w, asked } = await world("09-opencode2-commands-offered", {
      listed: [{ name: "review", description: "Review changes" }, { name: "compact", description: "Not a command" }],
      skills: [{ name: "tidy-up", description: "Tidy" }],
    });
    expect((await waitFor("/review offered", async () => ((await personRuns(w, asked.message_id, "review")).status === 200 ? true : null)))).toBe(true);
    for (const name of ["tidy-up", "compact"]) {
      const response = await personRuns(w, asked.message_id, name);
      expect(response.status).toBe(409);
      expect(((await response.json()) as { code: string }).code).toBe("command_unavailable");
    }
  }, 60_000);

  test("a run command goes through the host's command endpoint once, never as a prompt, and the turn's last reply comes back", async () => {
    let turn = 0;
    const { w, events, runs, prompts, sessionID, asked } = await world("10-opencode2-commands-run", {
      listed: [{ name: "review", description: "Review changes" }],
      run: async () => {
        turn++;
        events.emit({ type: "session.execution.started", data: { sessionID } });
        events.emit({ type: "session.execution.succeeded", data: { sessionID } });
      },
      context: () => (turn === 0 ? [assistant("msg_old", "An older reply.")] : [assistant("msg_old", "An older reply."), assistant("msg_new", "Two findings."), ]),
    });
    const replyId = await pick(w, asked.message_id, "review", "main");
    const result = await waitFor("the result message", () => resultOf(w, asked.thread_id, replyId));
    expect(result).toMatchObject({ body: "Two findings.", command_result: { name: "review", ok: true } });
    await Bun.sleep(3_000);
    expect(runs).toEqual([{ sessionID, name: "review", text: "main" }]);
    expect(prompts).toEqual([]);
  }, 60_000);

  test("a busy session holds the command until its turn ends", async () => {
    const { w, events, runs, sessionID, asked } = await world("11-opencode2-commands-held", {
      listed: [{ name: "review", description: "Review changes" }],
      run: async () => {
        events.emit({ type: "session.execution.started", data: { sessionID } });
        events.emit({ type: "session.execution.succeeded", data: { sessionID } });
      },
    });
    events.emit({ type: "session.execution.started", data: { sessionID } });
    const replyId = await pick(w, asked.message_id, "review");
    await Bun.sleep(4_000);
    expect(runs).toEqual([]);
    events.emit({ type: "session.execution.succeeded", data: { sessionID } });
    await waitFor("the result message", () => resultOf(w, asked.thread_id, replyId));
    expect(runs).toHaveLength(1);
  }, 60_000);

  test("a command the host refuses comes back as a failure", async () => {
    const { w, asked } = await world("12-opencode2-commands-error", {
      listed: [{ name: "review", description: "Review changes" }],
      run: async () => {
        throw new Error("no such template");
      },
    });
    const replyId = await pick(w, asked.message_id, "review");
    const result = await waitFor("the result message", () => resultOf(w, asked.thread_id, replyId));
    expect(result).toMatchObject({ body: "no such template", command_result: { ok: false } });
  }, 60_000);
});
