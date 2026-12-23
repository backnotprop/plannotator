/**
 * The Orca wake (inbox-orca-chat-wake.ts, #3869) against the Orca stand-in (tests/helpers/fake-orca.ts: an `orca` that
 * answers `agent show` and `orchestration send` as Orca 1.4.281's CLI does), with a store in a temp folder. What can
 * regress: a reply to a Claude Code session whose Orca chat sleeps waiting for a resume that never comes; a mail that
 * carries the reply or anything to act on (Orca's reply line drew a Bash permission on a real Orca); a reply marked
 * delivered before the mod took it; a chat rung in a loop; a mail while the mod still polls; a chat Orca closed, Orca
 * closed, or a session that never named a chat (an older mod) read as there; the chat forgotten by a restarted Inbox.
 * No Inbox server, no Orca, no agent.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { inboxModClaimDir } from "@plannotator/shared/inbox/claims";
import { INBOX_OFF_POLL_FIELD, INBOX_ORCA_DOORBELL_BODY, INBOX_SESSION_LIVE_MS, isInboxOrcaDoorbell } from "@plannotator/shared/inbox/connection";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { makeFakeOrca, type FakeOrcaState } from "../../tests/helpers/fake-orca";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createInboxOrcaWake, LOOK_BACKOFF_MS, LOOK_FRESH_MS, ORCA_RING_GAP_MS, ORCA_RINGS_PER_REPLY, orcaWakeHold, type InboxOrcaWake } from "./inbox-orca-chat-wake";
import { createInboxLiveSessions } from "./inbox-sessions";
import { inboxOffHold } from "./inbox-sessions-off";
import { orcaKnownOld } from "./inbox-orca-version";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const SESSION = "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f";
const CHAT = "3540ecf3-47c3-4876-b825-81bf5d6b3595";
const WORDS = "Yes, ship it after the freeze.";
const OTHER_SESSION = "7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const OTHER_CHAT = "9c1d2e3f-4a5b-4c6d-8e7f-a0b1c2d3e4f5";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

/** A Claude Code session that asked in a thread, an Orca stand-in on PATH (`orca-ide`, Linux's name), and the wake. */
function world(orca: Partial<FakeOrcaState> = {}, env: { PATH?: string } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-orca-wake-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const fake = makeFakeOrca(root, { running: true, repos: [], chats: { [CHAT]: { kind: "chat", open: true } }, ...orca }, "orca-ide");
  const store = InboxStore.open(join(root, "data", "inbox"));
  const project = store.ensureProject({ name: "shop", root: join(root, "shop") });
  const author: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: SESSION, name: "Claude Code" };
  const asked = store.sendMessage({ project_id: project.id, author, subject: "Ship it?", body: "Ship the worker today?", wakes: true }).message;
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: { PATH: env.PATH ?? `${fake.binDir}:/usr/bin:/bin`, HOME: home } });
  const state = { polls: false };
  /** The wake's clock (`now`), this far ahead of real time: a test moves it past how long Orca's last word stands. */
  const clock = { ahead: 0 };
  const logs: string[] = [];
  const wakes: InboxOrcaWake[] = [];
  /**
   * The wake, started a while ago (past the ring rule's wait after a start) unless `justStarted` (a restart now).
   * `extra`: its other options.
   */
  const start = (
    polls: (session: string) => boolean = () => state.polls,
    extra: Pick<Parameters<typeof createInboxOrcaWake>[0], "orcaCall" | "hold" | "far" | "sendTimeoutMs" | "recheckMs"> = {},
    justStarted = false,
  ) => {
    const before = clock.ahead;
    if (!justStarted) clock.ahead -= ORCA_RING_GAP_MS + 1;
    const wake = createInboxOrcaWake({ store, environment, polls, now: () => Date.now() + clock.ahead, log: (line) => logs.push(line), ...extra });
    clock.ahead = before;
    wakes.push(wake);
    cleanup.push(() => wake.stop());
    return wake;
  };
  let n = 0;
  const reply = (words = WORDS) => store.sendReply(asked.id, { words, idempotency_key: `k${++n}` }).reply!;
  const sends = () => fake.calls().filter((call) => call.argv[0] === "orchestration" && call.argv[1] === "send");
  const shows = (chat?: string) => fake.calls().filter((call) => call.argv[0] === "agent" && call.argv[1] === "show" && (!chat || call.argv.includes(`orca_session_id:${chat}`)));
  return { fake, store, start, reply, sends, shows, state, clock, logs, asked, project, home };
}

const waitFor = async (check: () => boolean, ms = 4000) => {
  const until = Date.now() + ms;
  while (!check() && Date.now() < until) await Bun.sleep(20);
  return check();
};

describe("a reply to a Claude Code session whose Orca chat sleeps", () => {
  test("rings the chat with exactly one doorbell mail: the fixed argv and body, none of the reply, nothing claimed or marked", async () => {
    const w = world();
    const wake = w.start();
    wake.noteChat(SESSION, CHAT);
    const sent = w.reply();
    expect(await waitFor(() => w.fake.mail().length > 0)).toBe(true);

    const [call, ...more] = w.sends();
    expect(more).toHaveLength(0);
    expect(call!.argv).toEqual(["orchestration", "send", "--from", "plannotator-inbox", "--to", `orca_session_id:${CHAT}`, "--type", "status", "--subject", "Plannotator Inbox", "--body-file", "-", "--json"]);
    // Never as the chat that started the Inbox: no Orca identity reaches the command.
    expect(call!.env.filter((name) => name.startsWith("ORCA_"))).toEqual([]);
    const [mail] = w.fake.mail();
    // Only the doorbell: no command, nothing of the reply or its thread; the mod knows it as Orca shows it.
    expect(mail!.body).toBe(INBOX_ORCA_DOORBELL_BODY);
    expect(isInboxOrcaDoorbell(mail!.turn)).toBe(true);
    for (const text of [mail!.body!, mail!.subject!]) {
      for (const not of [WORDS, sent.id, w.asked.id, "plannotator_inbox", "orca orchestration"]) expect(text).not.toContain(not);
    }

    // The mod takes it: until then the reply waits for a session that is there, unmarked and unclaimed.
    await wake.sweep();
    expect(w.sends()).toHaveLength(1);
    expect(w.store.message(sent.id)!.delivery).toBeUndefined();
    expect(existsSync(inboxModClaimDir(w.store.dir, sent.id, SESSION)!)).toBe(false);
    expect(wake.status(SESSION)).toBe("alive");
  });

  // The review of #4203: the doorbell's turn took nothing (a freshly woken process still checking it owns the session,
  // or the 2.5 s wait passed) and the chat slept again before the reply went in. It was never rung again, while the
  // thread said "Queued … it gets this as its next turn.".
  test("a reply the doorbell's turn did not take rings again the next time the chat sleeps", async () => {
    const w = world();
    const wake = w.start();
    wake.noteChat(SESSION, CHAT);
    w.reply();
    expect(await waitFor(() => w.sends().length === 1)).toBe(true);
    // It woke (a poll), took nothing, then slept again with the reply still waiting.
    wake.noteChat(SESSION, CHAT);
    w.clock.ahead = ORCA_RING_GAP_MS + LOOK_FRESH_MS + 1;
    wake.status(SESSION);
    expect(await waitFor(() => w.sends().length === 2)).toBe(true);
  });

  test("a chat that never polls is not rung again for the same reply, however often it is looked at", async () => {
    const w = world();
    const wake = w.start();
    wake.noteChat(SESSION, CHAT);
    w.reply();
    expect(await waitFor(() => w.sends().length === 1)).toBe(true);
    for (const ahead of [1, 2, 3]) {
      w.clock.ahead = ahead * (ORCA_RING_GAP_MS + LOOK_FRESH_MS + 1);
      wake.status(SESSION);
      await wake.sweep();
    }
    await Bun.sleep(150);
    expect(w.sends()).toHaveLength(1);
  });

  test(`a chat that wakes and sleeps without ever taking the reply is rung for it ${ORCA_RINGS_PER_REPLY} times in all, not for good`, async () => {
    const w = world();
    const wake = w.start();
    wake.noteChat(SESSION, CHAT);
    w.reply();
    expect(await waitFor(() => w.sends().length === 1)).toBe(true);
    for (let spell = 1; spell <= ORCA_RINGS_PER_REPLY + 1; spell += 1) {
      wake.noteChat(SESSION, CHAT);
      w.clock.ahead = spell * (ORCA_RING_GAP_MS + LOOK_FRESH_MS + 1);
      wake.status(SESSION);
      await waitFor(() => w.sends().length === Math.min(spell + 1, ORCA_RINGS_PER_REPLY), 1500);
      await wake.sweep();
    }
    await Bun.sleep(150);
    expect(w.sends()).toHaveLength(ORCA_RINGS_PER_REPLY);
  });

  test("a doorbell that ran out of time does not keep a later reply from ringing", async () => {
    const w = world({ sendDelayMs: 2000 });
    const wake = w.start(undefined, { sendTimeoutMs: 200 });
    wake.noteChat(SESSION, CHAT);
    w.reply();
    expect(await waitFor(() => w.logs.some((line) => line.includes("ran out of time")))).toBe(true);
    expect(w.sends()).toHaveLength(1);
    w.fake.set({ sendDelayMs: undefined });
    // The same quiet spell, past the gap after that doorbell: a new reply rings.
    w.clock.ahead = ORCA_RING_GAP_MS + 1;
    w.reply("And the docs.");
    expect(await waitFor(() => w.sends().length === 2)).toBe(true);
  });

  test("a reply in the gap after a doorbell waits for the gap's end, then rings once if the chat still has not polled", async () => {
    const w = world();
    const wake = w.start();
    wake.noteChat(SESSION, CHAT);
    w.reply();
    expect(await waitFor(() => w.sends().length === 1)).toBe(true);
    w.reply("And the docs.");
    await Bun.sleep(150);
    expect(w.sends()).toHaveLength(1);
    w.clock.ahead = ORCA_RING_GAP_MS + 1;
    await wake.sweep();
    expect(await waitFor(() => w.sends().length === 2)).toBe(true);
    await wake.sweep();
    await Bun.sleep(100);
    expect(w.sends()).toHaveLength(2);
  });

  // The review of #4203: the hold read only the sessions-off file, which `plannotator inbox off` never writes for
  // Claude Code; its `/plannotator-inbox off` reaches the Inbox only on its polls, and a sleeping chat does not poll.
  test("a chat whose last poll said the Inbox is off is not rung once it sleeps, nor Orca asked; a poll saying on lifts it", async () => {
    const w = world();
    const live = createInboxLiveSessions({ store: w.store, serverSession: "s", resolveRoot: async (where) => where, now: () => Date.now() + w.clock.ahead });
    const poll = async (body: Record<string, unknown>) => (await live.pollStarted(SESSION, "claude-code", body))();
    const offFile = { isOff: () => false };
    const wake = w.start((session) => live.pollsNow("claude-code", session), { hold: orcaWakeHold(inboxOffHold(offFile, (session) => live.keepsOwnOff(session)), live) });
    await poll({ [INBOX_OFF_POLL_FIELD]: true });
    wake.noteChat(SESSION, CHAT);
    // The chat sleeps: its polls no longer stand for it.
    w.clock.ahead = INBOX_SESSION_LIVE_MS + 1;
    expect(live.pollsNow("claude-code", SESSION)).toBe(false);
    const sent = w.reply();
    await wake.sweep();
    await Bun.sleep(150);
    expect(w.sends()).toHaveLength(0);
    expect(w.shows()).toHaveLength(0);
    expect(w.store.message(sent.id)!.delivery).toBeUndefined();

    // The person turns it on in the chat, which then sleeps again: the reply that waits rings.
    await poll({ [INBOX_OFF_POLL_FIELD]: false });
    wake.noteChat(SESSION, CHAT);
    w.clock.ahead = 2 * (INBOX_SESSION_LIVE_MS + 1);
    await wake.sweep();
    expect(await waitFor(() => w.sends().length === 1)).toBe(true);
  });

  // The review of #4203: after a doorbell turn that took nothing, the re-ring waited for a window's status read.
  test("a rung reply the chat's turn did not take rings again once the chat sleeps, with no window reading it", async () => {
    const w = world();
    const wake = w.start(undefined, { recheckMs: 60 });
    wake.noteChat(SESSION, CHAT);
    w.reply();
    expect(await waitFor(() => w.sends().length === 1)).toBe(true);
    // It wakes and polls, held open past the first look again, takes nothing, then sleeps.
    w.state.polls = true;
    wake.noteChat(SESSION, CHAT);
    w.clock.ahead = ORCA_RING_GAP_MS + 1;
    await Bun.sleep(200);
    expect(w.sends()).toHaveLength(1);
    w.state.polls = false;
    expect(await waitFor(() => w.sends().length === 2)).toBe(true);
  });

  // A thread on a linked computer: its reply reaches this Inbox as a far wake, which the chat's mod gets in its poll.
  test("a reply from a thread on a linked computer rings the sleeping chat here, once", async () => {
    const w = world();
    const far = { ids: [] as string[], listener: null as ((session: string) => void) | null };
    const wake = w.start(undefined, {
      far: {
        idsFor: (session) => (session === SESSION ? far.ids : []),
        onWake: (listener) => {
          far.listener = listener;
          return () => {
            far.listener = null;
          };
        },
      },
    });
    wake.noteChat(SESSION, CHAT);
    far.ids.push("msg_far_reply");
    far.listener?.(SESSION);
    expect(await waitFor(() => w.fake.mail().length === 1)).toBe(true);
    expect(w.fake.mail()[0]!.body).toBe(INBOX_ORCA_DOORBELL_BODY);
    await wake.sweep();
    await Bun.sleep(100);
    expect(w.sends()).toHaveLength(1);
  });

  test("reads as there (`alive`) while Orca has the chat open, once Orca was asked; Orca is asked once per quiet spell", async () => {
    const w = world();
    const wake = w.start();
    wake.noteChat(SESSION, CHAT);
    // The mod polls: its own rules, and Orca is not asked.
    w.state.polls = true;
    expect(wake.status(SESSION)).toBeNull();
    expect(w.shows()).toHaveLength(0);
    w.state.polls = false;
    wake.status(SESSION);
    expect(await waitFor(() => wake.status(SESSION) === "alive")).toBe(true);
    for (let i = 0; i < 20; i += 1) wake.status(SESSION);
    await Bun.sleep(50);
    expect(w.shows()).toHaveLength(1);
    expect(w.shows()[0]!.argv).toEqual(["agent", "show", `orca_session_id:${CHAT}`, "--json"]);
  });

  test("while the mod still polls, nothing is sent: the mod puts it in itself", async () => {
    const w = world();
    w.state.polls = true;
    const wake = w.start();
    wake.noteChat(SESSION, CHAT);
    const sent = w.reply();
    await wake.sweep();
    await Bun.sleep(100);
    expect(w.sends()).toHaveLength(0);
    expect(w.store.message(sent.id)!.delivery).toBeUndefined();
  });

  test("a reply the mod already claimed (its Claude woke) is not sent again", async () => {
    const w = world();
    const wake = w.start();
    wake.noteChat(SESSION, CHAT);
    const sent = w.reply();
    mkdirSync(inboxModClaimDir(w.store.dir, sent.id, SESSION)!, { recursive: true });
    await wake.sweep();
    await Bun.sleep(100);
    expect(w.sends()).toHaveLength(0);
  });
});

describe("as before: the session reads as ended and the reply waits", () => {
  for (const [name, orca] of [
    ["the chat is open in no workspace", { chats: { [CHAT]: { kind: "chat" as const, open: false } } }],
    ["Orca no longer has the chat", { chats: {} }],
    ["Orca is closed", { running: false }],
    ["it is a terminal agent (Orca types no mail into one)", { chats: { [CHAT]: { kind: "terminal" as const, open: true } } }],
  ] as const) {
    test(name, async () => {
      const w = world(orca);
      const wake = w.start();
      wake.noteChat(SESSION, CHAT);
      const sent = w.reply();
      await wake.sweep();
      wake.status(SESSION);
      await Bun.sleep(150);
      expect(wake.status(SESSION)).toBeNull();
      expect(w.sends()).toHaveLength(0);
      expect(w.store.message(sent.id)!.delivery).toBeUndefined();
    });
  }

  test("Orca refuses the send: nothing is marked or claimed, and the chat no longer reads as there", async () => {
    const w = world({ refuseSend: "send_failed" });
    const wake = w.start();
    wake.noteChat(SESSION, CHAT);
    const sent = w.reply();
    await waitFor(() => w.sends().length > 0);
    await wake.sweep();
    expect(w.sends()).toHaveLength(1);
    expect(w.store.message(sent.id)!.delivery).toBeUndefined();
    expect(existsSync(inboxModClaimDir(w.store.dir, sent.id, SESSION)!)).toBe(false);
    expect(wake.status(SESSION)).toBeNull();
  });

  test("a session that never named a chat (an older mod) is never this wake's: Orca is not even run", async () => {
    const w = world();
    const wake = w.start();
    w.reply();
    await wake.sweep();
    expect(wake.status(SESSION)).toBeNull();
    await Bun.sleep(100);
    expect(w.fake.calls()).toHaveLength(0);
  });

  test("a poll with no chat any more drops it", async () => {
    const w = world();
    const wake = w.start();
    wake.noteChat(SESSION, CHAT);
    wake.noteChat(SESSION, null);
    expect(wake.chatOf(SESSION)).toBeNull();
    w.reply();
    await wake.sweep();
    expect(w.sends()).toHaveLength(0);
  });
});

describe("what asks Orca: only a reply newly waiting for a sleeping chat, once per burst", () => {
  test("writes for other sessions and delivery records run no `orca` at all", async () => {
    const w = world({ chats: { [CHAT]: { kind: "chat", open: false } } });
    const wake = w.start();
    wake.noteChat(SESSION, CHAT);
    // A reply the mod took while it still polled, then its delivery record written once it sleeps.
    w.state.polls = true;
    const taken = w.reply("Taken while it polled.");
    await Bun.sleep(30);
    w.state.polls = false;
    w.store.recordDelivery(taken.id, { host: "claude-code", session: SESSION });
    await Bun.sleep(30);
    expect(w.fake.calls()).toHaveLength(0);
    // Then a reply waits for the chat Orca has closed: Orca is asked once, and that word has gone stale since.
    w.reply("Waits for the chat.");
    expect(await waitFor(() => w.shows().length === 1)).toBe(true);
    await wake.sweep(); // Orca's answer is in (the stand-in logs a call before it answers).
    w.clock.ahead = LOOK_BACKOFF_MS + LOOK_FRESH_MS;
    // Another agent's thread: its question, the person's replies, their deliveries.
    const other = w.store.sendMessage({ project_id: w.asked.project_id, author: { kind: "agent", host: "codex", session: "019a0000-0000-7000-8000-000000000001", name: "Codex" }, subject: "Other", body: "Another question?", wakes: true }).message;
    for (let i = 0; i < 8; i += 1) {
      const answer = w.store.sendReply(other.id, { words: `Answer ${i}`, idempotency_key: `other-${i}` }).reply!;
      w.store.recordDelivery(answer.id, { host: "codex", session: "019a0000-0000-7000-8000-000000000001" });
    }
    await Bun.sleep(200);
    // None of those lines is for the waiting reply's session: Orca is not asked again.
    expect(w.fake.calls()).toHaveLength(1);
  });

  for (const open of [true, false]) {
    test(`a burst of replies for one sleeping chat asks Orca once and rings it at most once (its chat ${open ? "open" : "not open"})`, async () => {
      const w = world({ chats: { [CHAT]: { kind: "chat", open }, [OTHER_CHAT]: { kind: "chat", open: false } } });
      const wake = w.start();
      wake.noteChat(SESSION, CHAT);
      wake.noteChat(OTHER_SESSION, OTHER_CHAT);
      // Another sleeping chat has a reply waiting, and Orca's word that it is closed has gone stale.
      const author: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: OTHER_SESSION, name: "Claude Code" };
      const other = w.store.sendMessage({ project_id: w.project.id, author, subject: "Other", body: "Another question?", wakes: true }).message;
      w.store.sendReply(other.id, { words: "Waits for its chat.", idempotency_key: "other" });
      expect(await waitFor(() => w.shows(OTHER_CHAT).length === 1)).toBe(true);
      await wake.sweep(); // Orca's answer is in (the stand-in logs a call before it answers).
      w.clock.ahead = LOOK_BACKOFF_MS + LOOK_FRESH_MS;
      const sent = [w.reply("One."), w.reply("Two."), w.reply("Three.")];
      await Bun.sleep(30);
      sent.push(w.reply("Four."), w.reply("Five."));
      await waitFor(() => (open ? w.sends().length > 0 : false), open ? 4000 : 300);
      await Bun.sleep(300);
      // The burst asks about its own chat once, and never about the other one; one doorbell wakes it for all five.
      expect(w.shows(CHAT)).toHaveLength(1);
      expect(w.shows(OTHER_CHAT)).toHaveLength(1);
      expect(w.sends()).toHaveLength(open ? 1 : 0);
    });
  }
});

// A start that settles on a chat links the first of these: the chat's live Claude, never an older session of it.
test("several sessions named one chat: the one that polls now comes first, else the latest to name it", async () => {
  const w = world();
  const live = new Set<string>();
  const wake = w.start((session) => live.has(session));
  wake.noteChat(SESSION, CHAT);
  await Bun.sleep(5);
  wake.noteChat(OTHER_SESSION, CHAT);
  expect(wake.sessionsOf(CHAT)).toEqual([OTHER_SESSION, SESSION]);
  live.add(SESSION);
  expect(wake.sessionsOf(CHAT)).toEqual([SESSION, OTHER_SESSION]);
  live.clear();
  // The first one polls again (it names the same chat): it is the latest now.
  await Bun.sleep(5);
  wake.noteChat(SESSION, CHAT);
  expect(wake.sessionsOf(CHAT)).toEqual([SESSION, OTHER_SESSION]);
  expect(wake.sessionsOf(OTHER_CHAT)).toEqual([]);
});

test("a sweep with nothing to do leaves the wake working: a reply written after it still rings", async () => {
  const w = world();
  const wake = w.start();
  await wake.sweep();
  wake.noteChat(SESSION, CHAT);
  w.reply();
  expect(await waitFor(() => w.sends().length === 1)).toBe(true);
});

test("a restarted Inbox still knows the chat, and the reply that waited rings it", async () => {
  const w = world({ running: false });
  const first = w.start();
  first.noteChat(SESSION, CHAT);
  const sent = w.reply();
  await first.sweep();
  first.stop();
  expect(w.sends()).toHaveLength(0);
  w.fake.set({ running: true });
  const second = w.start(undefined, {}, true);
  expect(second.chatOf(SESSION)).toBe(CHAT);
  // Every chat first has the time a mod takes to poll the new Inbox: nothing rings at the start.
  await Bun.sleep(200);
  expect(w.sends()).toHaveLength(0);
  // No poll came in that time: the chat sleeps, and the reply that waited rings it.
  w.clock.ahead = ORCA_RING_GAP_MS + 1;
  await second.sweep();
  expect(await waitFor(() => w.sends().length === 1)).toBe(true);
  expect(w.store.message(sent.id)!.delivery).toBeUndefined();
});

// The review of #4203: the start-up sweep ran before any mod had polled, so a busy, awake chat got a stray doorbell turn.
test("a restarted Inbox rings no chat whose mod polls it within the wait after the start", async () => {
  const w = world();
  const first = w.start();
  first.noteChat(SESSION, CHAT);
  w.state.polls = true;
  w.reply();
  first.stop();
  w.state.polls = false;
  const second = w.start(undefined, {}, true);
  await Bun.sleep(100);
  // Its mod polls the new Inbox: awake, it takes the reply itself.
  w.state.polls = true;
  second.noteChat(SESSION, CHAT);
  w.clock.ahead = ORCA_RING_GAP_MS + 1;
  await second.sweep();
  await Bun.sleep(150);
  expect(w.sends()).toHaveLength(0);
});

// The review of #4203: the doorbell test took the three strings anywhere in a prompt, so a pasted Orca transcript (or a
// web page quoting one) in an Orca chat was taken for the doorbell: the person's request dropped, or a reply taken in.
describe("the doorbell is known by its exact shape, as Orca shows it", () => {
  const RULE = "─".repeat(60);
  const turn = (id = "msg_c4911a551158") =>
    ["──── From: PLANNOTATOR-INBOX (plannotator-inbox) (status) ────", "Subject: Plannotator Inbox", INBOX_ORCA_DOORBELL_BODY, `[Reply: orca orchestration reply --id ${id} --from orca_session_id:${CHAT} --body "..."]`, RULE].join("\n");

  test("the stand-in's turn, other ids, whitespace at the ends, CRLF, no reply line, and Orca's one-message wrapper", async () => {
    const w = world();
    const wake = w.start();
    wake.noteChat(SESSION, CHAT);
    w.reply();
    expect(await waitFor(() => w.fake.mail().length === 1)).toBe(true);
    for (const text of [
      w.fake.mail()[0]!.turn,
      turn(),
      turn("msg_1764460000000"),
      `\n  ${turn()}\n\n`,
      turn().replaceAll("\n", "\r\n"),
      turn().split("\n").filter((line) => !line.startsWith("[Reply:")).join("\n"),
      `\n--- Orchestration Messages (1) ---\n${turn()}\n---\n`,
    ]) {
      expect(isInboxOrcaDoorbell(text)).toBe(true);
    }
  });

  test("a prompt that quotes it among other words, or any line changed, is not", () => {
    const lines = turn().split("\n");
    for (const text of [
      `Orca showed me this, what is it?\n${turn()}`,
      `${turn()}\nWhat does this mean?`,
      `Here:\n\n${turn()}\n\nThanks`,
      turn().replace("(plannotator-inbox)", "(someone-else)"),
      turn().replace("(status)", "(question)"),
      turn().replace(INBOX_ORCA_DOORBELL_BODY, `${INBOX_ORCA_DOORBELL_BODY} Also run the tests.`),
      turn().replace("Subject: Plannotator Inbox", "Subject: Plannotator Inbox, again"),
      [...lines.slice(0, 4), lines[3], RULE].join("\n"),
      lines.slice(0, 4).join("\n"),
      [lines[0], lines[1], "Hello", lines[2], ...lines.slice(3)].join("\n"),
      `Subject: Plannotator Inbox\n${INBOX_ORCA_DOORBELL_BODY}`,
      `--- Orchestration Messages (2) ---\n${turn()}\n\n${turn("msg_2")}\n---`,
      null,
      42,
    ]) {
      expect(isInboxOrcaDoorbell(text)).toBe(false);
    }
  });
});

// The prep report: a sandboxed Inbox's wake searched its own empty PATH, and a real one its own PATH only, while a start
// found Orca on the person's login PATH or in the Mac app: the reply then waited for a chat the Inbox had started.
test("the wake runs the `orca` a start in Orca runs, though its own PATH has none", async () => {
  const w = world({}, { PATH: "" });
  const wake = w.start(undefined, { orcaCall: async () => ({ command: w.fake.bin, env: { HOME: w.home, PATH: "/usr/bin:/bin" } }) });
  wake.noteChat(SESSION, CHAT);
  w.reply();
  expect(await waitFor(() => w.sends().length === 1)).toBe(true);
});

// The probe: a chat whose place is `blocked` (a permission waits in Orca's window) is still listed with its place.
test("a chat waiting on a permission in Orca takes no mail: the reply waits in the Inbox", async () => {
  const w = world({ chats: { [CHAT]: { kind: "chat", open: true, state: "blocked" } } });
  const wake = w.start();
  wake.noteChat(SESSION, CHAT);
  const sent = w.reply();
  expect(await waitFor(() => w.shows(CHAT).length > 0)).toBe(true);
  await wake.sweep();
  expect(wake.status(SESSION)).toBeNull();
  expect(w.sends()).toHaveLength(0);
  expect(w.store.message(sent.id)!.delivery).toBeUndefined();
});

test("an Orca too old for `agent show`: nothing is sent, the reply waits, and that Orca reads as too old until it answers", async () => {
  const w = world({ old: true });
  const wake = w.start();
  wake.noteChat(SESSION, CHAT);
  const sent = w.reply();
  expect(await waitFor(() => w.shows(CHAT).length > 0)).toBe(true);
  expect(await waitFor(() => orcaKnownOld(w.fake.bin))).toBe(true);
  expect(wake.status(SESSION)).toBeNull();
  expect(w.sends()).toHaveLength(0);
  expect(w.store.message(sent.id)!.delivery).toBeUndefined();
  // Orca updated in place (the same file here): its next answer clears it, and the chat is rung.
  w.fake.set({ old: undefined });
  w.clock.ahead = LOOK_BACKOFF_MS + 1;
  w.reply("And the docs.");
  expect(await waitFor(() => w.sends().length === 1)).toBe(true);
  expect(orcaKnownOld(w.fake.bin)).toBe(false);
});
