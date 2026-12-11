/**
 * Try again on a launched session's failed turn (`store.sendAgain`): the Inbox hands the same message to the session
 * once more, with its claim removed. The link Pi, Oh My Pi and OpenCode share (agent-link.ts `InboxWake`) has to put it
 * in again. The failure this guards: the Inbox recorded the first delivery, but the link's next poll was still held
 * when Try again came, so no poll ever answered without the message; the link kept it as already settled, and every
 * later poll handed it out again for nothing. The message never went in until the agent's process restarted.
 * A stand-in Inbox answers the bridge (a held poll, a recorded delivery): no Inbox, no server, no agent.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxAgentConnection, InboxWake, type InboxWakeTarget } from "./agent-link";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, inboxClaimName, type InboxReplyCommand } from "./connection";

const dirs: string[] = [];
const wakes: InboxWake[] = [];
afterEach(() => {
  for (const wake of wakes.splice(0)) wake.dispose();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const SESSION = "ses-ledger";
const MESSAGE: InboxReplyCommand = {
  type: "reply",
  id: "msg_01SECOND",
  thread_id: "msg_01THREAD",
  reply_to: "msg_01THREAD",
  subject: "ledger pages",
  body: "Second try: use 2,500 accounts a page instead.",
  url: "http://127.0.0.1:4100/#thread=msg_01THREAD",
};

const until = async (what: () => boolean, ms = 2_000) => {
  for (let waited = 0; waited < ms && !what(); waited += 5) await new Promise((resolve) => setTimeout(resolve, 5));
  return what();
};

/** The Inbox's side of the bridge: the message waits until a `delivered` records it; a poll with a wait is held until something changes. */
function standInInbox(dataDir: string) {
  let waiting = true;
  let held: (() => void)[] = [];
  const release = () => {
    const now = held;
    held = [];
    for (const answer of now) answer();
  };
  const answer = () => ({ status: 200, text: JSON.stringify({ commands: waiting ? [MESSAGE] : [] }) });
  const connection = {
    dataDir,
    host: "pi",
    options: { env: {} },
    bridge: async (path: string, _session: string, body: Record<string, unknown>, signal?: AbortSignal) => {
      if (path === INBOX_BRIDGE_EVENT_PATH) {
        if (body.type === "delivered" && body.id === MESSAGE.id) waiting = false;
        return { status: 200, text: "{}" };
      }
      if (path !== INBOX_BRIDGE_POLL_PATH) return { status: 404, text: "{}" };
      const waitMs = typeof body.waitMs === "number" ? body.waitMs : 0;
      if (waiting || waitMs === 0) return answer();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, waitMs);
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        held.push(done);
        signal?.addEventListener("abort", done);
      });
      return answer();
    },
  } as unknown as InboxAgentConnection;
  return {
    connection,
    held: () => held.length,
    /**
     * The message waits for the session again and a held poll answers at once. Try again removes its claim
     * (`keepClaim` false); `keepClaim` is a hand-out with the claim still standing (an answer read before the delivery was recorded).
     */
    handOutAgain(keepClaim = false) {
      if (!keepClaim) rmSync(join(dataDir, "inbox", "claims", inboxClaimName(MESSAGE.id, SESSION)), { recursive: true, force: true });
      waiting = true;
      release();
    },
  };
}

test("Try again while the link's poll is held puts the same message in again", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-agent-link-again-"));
  dirs.push(dataDir);
  const inbox = standInInbox(dataDir);
  const delivered: string[] = [];
  const target: InboxWakeTarget = { isBusy: () => false, deliver: async (_text, command) => void delivered.push(command.id), notify: () => {} };
  const wake = new InboxWake(inbox.connection, SESSION, target, 5);
  wakes.push(wake);
  wake.start();
  expect(await until(() => delivered.length === 1)).toBe(true);
  // Delivered and recorded: the link's next poll waits (the turn fails meanwhile), and the person presses Try again.
  expect(await until(() => inbox.held() > 0)).toBe(true);
  inbox.handOutAgain();
  expect(await until(() => delivered.length === 2)).toBe(true);
  expect(delivered).toEqual([MESSAGE.id, MESSAGE.id]);
});

test("a message handed out again while its claim stands is not put in twice", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-agent-link-again-"));
  dirs.push(dataDir);
  const inbox = standInInbox(dataDir);
  const delivered: string[] = [];
  const target: InboxWakeTarget = { isBusy: () => false, deliver: async (_text, command) => void delivered.push(command.id), notify: () => {} };
  const wake = new InboxWake(inbox.connection, SESSION, target, 5);
  wakes.push(wake);
  wake.start();
  expect(await until(() => delivered.length === 1)).toBe(true);
  expect(await until(() => inbox.held() > 0)).toBe(true);
  inbox.handOutAgain(true);
  expect(await until(() => delivered.length > 1, 300)).toBe(false);
});
