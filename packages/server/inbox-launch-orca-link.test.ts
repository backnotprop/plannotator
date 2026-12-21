/**
 * An Orca start whose chat's Claude Code reached the Inbox BEFORE the start settled (a slow `agent launch` and Try
 * again, a restarted Inbox, or a first turn shorter than Orca's answer). Its mod's poll named the chat while no launch
 * had it yet, then Orca put it to sleep: it never polls again. What can regress: the message staying addressed to
 * Orca's chat, which no wake reads, and the run line later saying the chat "hasn't connected".
 *
 * Through the real poll path: the live sessions' `pollStarted` (inbox-sessions.ts) with the chat in the poll's
 * INBOX_ORCA_CHAT_POLL_FIELD, the Orca wake (inbox-orca-chat-wake.ts) that keeps it, and the launch engine with the
 * real Orca runner against the Orca stand-in (tests/helpers/fake-orca.ts), wired as inbox.ts wires them. No Inbox
 * server, no Orca and no agent run.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { realpathSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_ORCA_CHAT_POLL_FIELD, INBOX_ORCA_DOORBELL_BODY } from "@plannotator/shared/inbox/connection";
import { FAKE_ORCA_SESSION, makeFakeOrca, type FakeOrcaState } from "../../tests/helpers/fake-orca";
import { t3LaunchSetup, until } from "../../tests/helpers/t3-launch";
import { createInboxOrcaWake, ORCA_RING_GAP_MS, type InboxOrcaWake } from "./inbox-orca-chat-wake";
import { createInboxLiveSessions } from "./inbox-sessions";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const CLAUDE = "5b0c7d1e-2f3a-4b5c-8d9e-0f1a2b3c4d5e";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

function world(orca: Partial<FakeOrcaState>, extra: { orcaStartTimeoutMs?: number } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-orca-link-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const fake = makeFakeOrca(root, { running: true, repos: [], ...orca });
  const linked: { wake: InboxOrcaWake | null } = { wake: null };
  const t = t3LaunchSetup(cleanup, { startIn: "orca", t3: false, pathFirst: fake.binDir, ...extra, orcaSessionsOf: (chat) => linked.wake?.sessionsOf(chat) ?? [] });
  const asleep = { now: false };
  // An Inbox that has run a while: past the ring rule's wait after its start.
  const clock = { ahead: -ORCA_RING_GAP_MS - 1 };
  const wake = createInboxOrcaWake({ store: t.store, environment: t.environment, polls: () => !asleep.now, now: () => Date.now() + clock.ahead });
  clock.ahead = 0;
  linked.wake = wake;
  cleanup.push(() => wake.stop());
  // inbox.ts's `onOrcaChat`: the wake keeps the chat, and the engine links a launch that has it.
  const live = createInboxLiveSessions({
    store: t.store,
    serverSession: "srv",
    resolveRoot: async (path) => path,
    onOrcaChat: (session, chat) => {
      wake.noteChat(session, chat);
      t.launch.orcaChat(session, chat);
    },
  });
  /** One poll from the chat's mod, naming its chat, then Orca puts it to sleep. */
  const pollThenSleep = async () => {
    const end = await live.pollStarted(CLAUDE, "claude-code", { [INBOX_ORCA_CHAT_POLL_FIELD]: FAKE_ORCA_SESSION });
    end();
    asleep.now = true;
  };
  const launches = () => fake.calls().filter((c) => c.argv[0] === "agent" && c.argv[1] === "launch");
  return { t, fake, wake, pollThenSleep, launches };
}

describe("the chat's Claude Code polled before the start settled, and sleeps", () => {
  test("a slow start, then Try again: one chat, and the message and a reply written meanwhile go to its session through the wake", async () => {
    const w = world({ loseReply: 1, loseAs: "hang" }, { orcaStartTimeoutMs: 1500 });
    const root = await w.t.send("Fix the checkout total.", "claude-code", "Checkout copy");
    await until("the failed start", () => w.t.store.message(root.id)!.launch!.error);
    // Orca made the chat meanwhile: its Claude polls, names the chat, and sleeps. No launch has the chat yet, so the
    // root stays addressed to its launch, not to the session.
    await w.pollThenSleep();
    expect(w.t.store.message(root.id)!.to).toEqual({ host: "claude-code", session: `launch:${w.t.store.message(root.id)!.launch!.id}` });
    const early = w.t.store.sendReply(root.id, { words: "Also the tax line.", questions: [], idempotency_key: "early" } as never).reply!;

    await w.t.route(w.t.store.message(root.id)!.launch!.id, "retry");
    // Settled on that chat and linked at once: the root and the early reply are the session's, and the wake rings the
    // chat once for both (its mod hands them over when it wakes; nothing is marked delivered by the mail).
    expect(await until("the root is the session's", () => w.t.store.message(root.id)!.to?.session === CLAUDE)).toBe(true);
    expect(await until("the doorbell", () => w.fake.mail().length > 0)).toBe(true);
    await Bun.sleep(200);
    expect(w.fake.mail()).toEqual([expect.objectContaining({ to: `orca_session_id:${FAKE_ORCA_SESSION}`, body: INBOX_ORCA_DOORBELL_BODY })]);
    expect(w.t.store.message(root.id)!.delivery).toBeUndefined();
    expect(w.t.store.message(early.id)!.delivery).toBeUndefined();
    // One chat for the one message.
    expect(Object.keys(w.fake.state().chats ?? {})).toEqual([FAKE_ORCA_SESSION]);
    expect(new Set(w.launches().map((c) => c.argv[c.argv.indexOf("--retry-launch") + 1])).size).toBe(1);
    expect(w.t.background).toHaveLength(0);
  });

  test("a first turn shorter than Orca's answer: the poll came first, and the start links it as it settles", async () => {
    const w = world({ chats: { [FAKE_ORCA_SESSION]: { kind: "chat", open: true } } });
    await w.pollThenSleep();
    const root = await w.t.send("Fix the checkout total.", "claude-code", "Checkout copy");
    expect(await until("the root is the session's", () => w.t.store.message(root.id)!.to?.session === CLAUDE)).toBe(true);
    expect(await until("the doorbell", () => w.fake.mail().length > 0)).toBe(true);
    expect(w.fake.mail()).toEqual([expect.objectContaining({ body: INBOX_ORCA_DOORBELL_BODY })]);
  });
});
