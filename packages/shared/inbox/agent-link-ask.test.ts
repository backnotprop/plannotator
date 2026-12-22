/**
 * Ask AI on a thread through the link Pi, Oh My Pi and OpenCode 2 share (agent-link.ts `InboxWake`, its target's
 * `ask`; OpenCode 2's client is apps/opencode-plugin/inbox.ts `runAsk`). The failures these guard:
 *  - a host that cannot answer saying `ask` on its polls: the Inbox would route a question to it that nobody answers;
 *  - a host that can answer never saying it, or never starting its client when a question waits (`ask_waits`);
 *  - a second client started while one runs (every poll answer repeats `ask_waits` until the client connects), so two
 *    clients would answer the same question;
 *  - a client that stopped never started again for the next question;
 *  - a client left running after the wake is disposed, or after another process took the session over (it polls now,
 *    and the next question must reach its client, not this one).
 * A stand-in connection records what would go to the Inbox: no Inbox, no server, no agent.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_LEASE_EVERY_MS, InboxAgentConnection, InboxWake, inboxLeaseFileOf, type InboxWakeTarget } from "./agent-link";
import { INBOX_ASK_POLL_FIELD, INBOX_ASK_WAITS_FIELD, INBOX_BRIDGE_POLL_PATH } from "./connection";

const dirs: string[] = [];
const wakes: InboxWake[] = [];
afterEach(() => {
  for (const wake of wakes.splice(0)) wake.dispose();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const BRIDGE = { baseUrl: "http://127.0.0.1:4100/api/inbox/ask/ses-1", token: "inbox-token" };

/** A wake on a stand-in connection whose poll answers say a question waits while `waits()` says so. */
function wakeOf(ask: InboxWakeTarget["ask"], waits: () => boolean) {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-agent-link-ask-"));
  dirs.push(dataDir);
  const polls: Record<string, unknown>[] = [];
  const connection = {
    dataDir,
    host: "opencode",
    options: { env: {} },
    askBridge: () => BRIDGE,
    bridge: async (path: string, _session: string, body: Record<string, unknown>) => {
      if (path === INBOX_BRIDGE_POLL_PATH) polls.push(body);
      return { status: 200, text: JSON.stringify({ commands: [], ...(waits() ? { [INBOX_ASK_WAITS_FIELD]: true } : {}) }) };
    },
  } as unknown as InboxAgentConnection;
  const target: InboxWakeTarget = { isBusy: () => false, deliver: async () => {}, notify: () => {}, ...(ask ? { ask } : {}) };
  const wake = new InboxWake(connection, "ses-1", target, 5);
  wakes.push(wake);
  wake.start();
  return { wake, polls, dataDir };
}

const until = async (what: () => boolean) => {
  for (let i = 0; i < 400 && !what(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(what()).toBe(true);
};

describe("Ask AI through the shared link", () => {
  test("a host that can answer says so, starts one client per waiting question, and a new one after it stops", async () => {
    const started: { baseUrl: string; token: string; signal: AbortSignal; end: () => void }[] = [];
    const ask = (bridge: { baseUrl: string; token: string; signal: AbortSignal }) =>
      new Promise<void>((resolve) => {
        started.push({ ...bridge, end: resolve });
      });
    const { polls } = wakeOf(ask, () => true);
    await until(() => started.length === 1);
    expect(polls[0]![INBOX_ASK_POLL_FIELD]).toBe(true);
    expect(started[0]!.baseUrl).toBe(BRIDGE.baseUrl);
    expect(started[0]!.token).toBe(BRIDGE.token);
    // Every poll answer keeps saying a question waits, and none starts a second client while the first runs.
    const seen = polls.length;
    await until(() => polls.length > seen + 3);
    expect(started.length).toBe(1);
    // The client stopped (the Inbox closed its bridge): the next waiting question starts another.
    started[0]!.end();
    await until(() => started.length === 2);
  });

  test("a client that fails does not block the next question, and the person's session shows no line about it", async () => {
    let calls = 0;
    const notes: string[] = [];
    const ask = async () => {
      calls += 1;
      if (calls === 1) throw new Error("bridge refused");
      await new Promise(() => {});
    };
    const dataDir = mkdtempSync(join(tmpdir(), "plannotator-agent-link-ask-fail-"));
    dirs.push(dataDir);
    const connection = {
      dataDir,
      host: "opencode",
      options: { env: {} },
      askBridge: () => BRIDGE,
      bridge: async () => ({ status: 200, text: JSON.stringify({ commands: [], [INBOX_ASK_WAITS_FIELD]: true }) }),
    } as unknown as InboxAgentConnection;
    const wake = new InboxWake(connection, "ses-1", { isBusy: () => false, deliver: async () => {}, notify: (line) => notes.push(line), ask }, 5);
    wakes.push(wake);
    wake.start();
    await until(() => calls === 2);
    // The thread shows the question unanswered: no words of their own in the agent's window.
    expect(notes).toEqual([]);
  });

  test("disposing the wake aborts its running client", async () => {
    let signal: AbortSignal | null = null;
    const { wake } = wakeOf(
      (bridge) =>
        new Promise<void>(() => {
          signal = bridge.signal;
        }),
      () => true,
    );
    await until(() => signal !== null);
    expect(signal!.aborted).toBe(false);
    wake.dispose();
    expect(signal!.aborted).toBe(true);
  });

  test("another process taking the session over releases the running client", async () => {
    let signal: AbortSignal | null = null;
    const { dataDir } = wakeOf(
      (bridge) =>
        new Promise<void>(() => {
          signal = bridge.signal;
        }),
      () => true,
    );
    await until(() => signal !== null);
    expect(signal!.aborted).toBe(false);
    // The person works in another OpenCode process on this session: it holds the lease, touched later.
    const lease = inboxLeaseFileOf(dataDir, "opencode", "ses-1");
    mkdirSync(join(lease, ".."), { recursive: true });
    writeFileSync(lease, JSON.stringify({ owner: "other-process", at: Date.now(), touchedAt: Date.now() + 60_000 }));
    for (let i = 0; i < (INBOX_LEASE_EVERY_MS + 2_000) / 50 && !signal!.aborted; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(signal!.aborted).toBe(true);
  }, 20_000);

  test("a host without a client never says `ask`, and a waiting question starts nothing", async () => {
    const { polls } = wakeOf(undefined, () => true);
    await until(() => polls.length > 3);
    expect(polls.every((body) => !(INBOX_ASK_POLL_FIELD in body))).toBe(true);
  });
});
