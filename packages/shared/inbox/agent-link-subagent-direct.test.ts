/**
 * A reply the Inbox marks for one of the session's subagents (`command.subagent`, inbox-subagents.md), as the shared
 * link (agent-link.ts `InboxWake`) hands it on for OpenCode 2: straight to that subagent, at once, even while the
 * session itself is busy; the session gets a note that starts no turn. When the subagent cannot take it (gone), the
 * session gets the reply as any other, once it is idle. A stand-in connection: no Inbox, no server, no agent.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxAgentConnection, InboxWake, type InboxWakeTarget } from "./agent-link";
import { INBOX_BRIDGE_POLL_PATH, type InboxReplyCommand } from "./connection";

const dirs: string[] = [];
const wakes: InboxWake[] = [];
afterEach(() => {
  for (const wake of wakes.splice(0)) wake.dispose();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const FOR_WORKER: InboxReplyCommand = {
  type: "reply",
  id: "msg_01ANSWER",
  thread_id: "msg_01THREAD",
  reply_to: "msg_01ASKED",
  subject: "Worker one",
  body: "Use the short list.",
  url: "http://127.0.0.1:4100/#thread=msg_01THREAD",
  subagent: { id: "ses_child", name: "worker one" },
};

function world(target: InboxWakeTarget) {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-agent-link-subagent-"));
  dirs.push(dataDir);
  const acked: string[] = [];
  const connection = {
    dataDir,
    host: "opencode",
    options: { env: {} },
    bridge: async (path: string, _session: string, body: { type?: string; id?: string }) => {
      if (path !== INBOX_BRIDGE_POLL_PATH) {
        if (body?.type === "delivered" && body.id) acked.push(body.id);
        return { status: 200, text: "{}" };
      }
      return { status: 200, text: JSON.stringify({ commands: acked.includes(FOR_WORKER.id) ? [] : [FOR_WORKER] }) };
    },
  } as unknown as InboxAgentConnection;
  const wake = new InboxWake(connection, "ses_root", target, 5);
  wakes.push(wake);
  wake.start();
  return { acked };
}

const until = async (done: () => boolean) => {
  for (let i = 0; i < 400 && !done(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
};

test("a reply for a subagent goes to it at once while its session is busy; the session gets only a note", async () => {
  const told: { id: string; text: string }[] = [];
  const notes: string[] = [];
  const delivered: string[] = [];
  const { acked } = world({
    isBusy: () => true,
    deliver: async (text) => void delivered.push(text),
    tellSubagent: async (id, text) => void told.push({ id, text }),
    noteToSession: async (text) => void notes.push(text),
    notify: () => {},
  });
  await until(() => acked.includes(FOR_WORKER.id));
  expect(told.map((one) => one.id)).toEqual(["ses_child"]);
  expect(told[0]!.text).toContain("Use the short list.");
  expect(delivered).toEqual([]);
  expect(notes).toHaveLength(1);
  expect(notes[0]).toContain('your subagent "worker one"');
  expect(acked).toEqual([FOR_WORKER.id]);
});

test("a subagent that cannot take it: its session gets the reply once idle, and the subagent is not tried again", async () => {
  let tries = 0;
  const delivered: string[] = [];
  const { acked } = world({
    isBusy: () => false,
    deliver: async (text) => void delivered.push(text),
    tellSubagent: async () => {
      tries += 1;
      throw new Error("Session not found");
    },
    notify: () => {},
  });
  await until(() => delivered.length > 0 && acked.includes(FOR_WORKER.id));
  expect(tries).toBe(1);
  expect(delivered).toHaveLength(1);
  expect(delivered[0]).toContain("Use the short list.");
  expect(acked).toEqual([FOR_WORKER.id]);
});
