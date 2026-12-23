/**
 * A conversation Claude Code handed over to a new session id while the old id
 * still polls (issue #4208: something kept polling as the old id for hours, so
 * new threads the person addressed to the conversation waited on that id and
 * never reached the session the person was using). The new session's poll
 * says which ids the host itself handed over to it (`handed_over`, a subset of
 * `continues`): those ids' waiting items are its own even while they poll.
 *
 * The failures these guard: a new thread or a reply left with an old id that
 * still polls; the old id's poll handed them too (twice); the old id's own
 * poll still handed an item it was handed before the new one polled; an item
 * lost when the continuing session goes away; a claim without the host's
 * record (a fork, an older mod) taking from a live session; one item handed to
 * two claimants; a line A → B → C where only C is the conversation now; two
 * sessions whose records name each other taking from one another; the window
 * listing the old id as an agent of its own.
 *
 * The live sessions over a real store in a temp folder: no server, no Inbox
 * process. The server's real doors are in inbox-continues.test.ts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { INBOX_CONTINUES_POLL_FIELD, INBOX_HANDED_OVER_POLL_FIELD, INBOX_SESSION_LIVE_MS } from "@plannotator/shared/inbox/connection";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxModClaimDir } from "@plannotator/shared/inbox/claims";
import { inboxAgentsGroup, inboxStartOfDay } from "./inbox-agents-list";
import { parseInboxHandedOver } from "./inbox-continuations";
import { createInboxLiveSessions } from "./inbox-sessions";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const OLD: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses-old", name: "Claude Code" };

/** What a poll says: `continues` and the ids of it the host handed over. */
type Claim = { continues?: string[]; handedOver?: string[]; busy?: boolean };

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-handover-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  let now = 1_000_000;
  const live = createInboxLiveSessions({ store, serverSession: "s", resolveRoot: async (path) => path, now: () => now });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const asked = store.sendMessage({ project_id: project.id, author: OLD, body: "Which runner should the nightly use?", subject: "Runner", wakes: true }).message;
  let key = 0;
  const personReplies = (words: string) => store.sendReply(asked.id, { words, idempotency_key: `k${(key += 1)}` }).reply;
  const personStarts = (session: string) =>
    store.startPersonThread({ project_id: project.id, body: "Start the release checks.", to: { host: "claude-code", session }, idempotency_key: `n${(key += 1)}` }).message;
  /** One poll that answers at once (the session is live for the live window after it); what it is handed. */
  const poll = async (session: string, claim: Claim = {}) => {
    const body: Record<string, unknown> = {
      ...(claim.continues ? { [INBOX_CONTINUES_POLL_FIELD]: claim.continues } : {}),
      ...(claim.handedOver ? { [INBOX_HANDED_OVER_POLL_FIELD]: claim.handedOver } : {}),
      ...(claim.busy === undefined ? {} : { busy: claim.busy }),
    };
    (await live.pollStarted(session, "claude-code", body))();
    return live.pendingOf(session).map((item) => item.message.id);
  };
  /** What the bridge's `delivered` event does. */
  const delivered = (session: string, id: string, named: string[] = []) => store.recordDelivery(id, { host: "claude-code", session: live.actingFor(session, id, named) });
  return { store, live, asked, personReplies, personStarts, poll, delivered, pass: (ms: number) => void (now += ms), now: () => now };
}

/** The new session's poll when Claude Code handed `ses-old` over to it. */
const HANDED: Claim = { continues: ["ses-old"], handedOver: ["ses-old"] };

describe("a conversation the host handed over, while its old id still polls", () => {
  test("a new thread and a reply for the old id reach the new session once, and the old id's poll gets neither", async () => {
    const { store, live, personReplies, personStarts, poll, delivered } = world();
    await poll("ses-old");
    await poll("ses-new", HANDED);
    const started = personStarts("ses-old");
    const reply = personReplies("Use the ARM runner.");

    // The old id keeps polling: it is handed nothing of its own.
    expect(await poll("ses-old")).toEqual([]);
    expect(await poll("ses-new", HANDED)).toEqual([started.id, reply.id]);
    expect(live.pendingOf("ses-new").map((item) => item.as)).toEqual(["ses-old", "ses-old"]);
    expect(await poll("ses-old")).toEqual([]);

    // Each is recorded for the session the thread knows, once.
    expect(delivered("ses-new", started.id).delivery).toMatchObject({ state: "delivered", session: "ses-old" });
    expect(delivered("ses-new", reply.id).delivery).toMatchObject({ state: "delivered", session: "ses-old" });
    expect(await poll("ses-new", HANDED)).toEqual([]);
    expect(await poll("ses-old")).toEqual([]);
    expect(store.pendingReplies("ses-old")).toEqual([]);
  });

  test("the thread reads its agent as the new session: connected as it is, and one agent in the list", async () => {
    const { live, personStarts, poll, now } = world();
    await poll("ses-old", { busy: false });
    await poll("ses-new", { ...HANDED, busy: true });
    personStarts("ses-old");
    expect(live.continuedBy("ses-old")).toBe("ses-new");
    expect(live.askerLive("ses-old")).toBe(true);
    // The old id reads as connected as the new one is (busy), not as its own stale poll says (idle).
    expect(live.deliveryConnectionOf("ses-old")?.busy).toBe(true);
    const group = inboxAgentsGroup({
      sessions: live.agentSessions(inboxStartOfDay(now())),
      launches: [],
      waits: [],
      archived: new Set(),
      projectOf: () => ({ id: "prj_harbor", name: "harbor" }),
      projectById: (id) => ({ id, name: "harbor" }),
      lastHeardOf: live.lastHeardOf,
      continuedBy: live.continuedBy,
      continuesOf: live.continuesOf,
      labels: true,
    });
    expect(group.agents.map((agent) => [agent.id, agent.continues])).toEqual([["ses-new", ["ses-old"]]]);
  });

  test("an item the old id's poll was handed before the new session polled is not its own any more: its check before delivery drops it", async () => {
    const { personReplies, poll, delivered } = world();
    await poll("ses-old");
    const reply = personReplies("Use the ARM runner.");
    // Handed out to the old id's connection, not yet delivered.
    expect(await poll("ses-old")).toEqual([reply.id]);
    await poll("ses-new", HANDED);
    // The old connection's look just before it delivers (`pendingNow(0)`) no longer lists it.
    expect(await poll("ses-old")).toEqual([]);
    expect(await poll("ses-new", HANDED)).toEqual([reply.id]);
    delivered("ses-new", reply.id);
    expect(await poll("ses-new", HANDED)).toEqual([]);
  });

  test("when the new session goes away its items fall back to the old id, and come back with it; nothing is lost", async () => {
    const { personStarts, poll, pass } = world();
    await poll("ses-old");
    await poll("ses-new", HANDED);
    const started = personStarts("ses-old");
    expect(await poll("ses-new", HANDED)).toEqual([started.id]);
    pass(INBOX_SESSION_LIVE_MS + 1);
    expect(await poll("ses-old")).toEqual([started.id]);
    expect(await poll("ses-new", HANDED)).toEqual([started.id]);
    expect(await poll("ses-old")).toEqual([]);
  });

  test("a claim the host did not hand over (a fork, an older mod, an older Inbox that ignores the field) leaves a live old id its own", async () => {
    const { personStarts, poll } = world();
    await poll("ses-old");
    const started = personStarts("ses-old");
    expect(await poll("ses-new", { continues: ["ses-old"] })).toEqual([]);
    expect(await poll("ses-old")).toEqual([started.id]);
    // A hand-over that names an id outside `continues` is no claim at all.
    expect(await poll("ses-new", { continues: ["ses-other"], handedOver: ["ses-old"] })).toEqual([]);
    expect(await poll("ses-old")).toEqual([started.id]);
  });

  test("the old conversation going on again: once the host stops saying it handed it over, the old id keeps its own", async () => {
    const { personStarts, poll } = world();
    await poll("ses-old");
    await poll("ses-new", HANDED);
    const started = personStarts("ses-old");
    expect(await poll("ses-new", HANDED)).toEqual([started.id]);
    // The person went back to the old session (a turn followed the record): the new one still continues it, weakly.
    expect(await poll("ses-new", { continues: ["ses-old"] })).toEqual([]);
    expect(await poll("ses-old")).toEqual([started.id]);
  });

  test("A handed to B handed to C, with A and B both still polling: C, the conversation now, gets all of it", async () => {
    const { store, asked, poll, personReplies } = world();
    const b = store.sendMessage({ project_id: asked.project_id, author: { ...OLD, session: "ses-b" }, body: "And the deploy?", subject: "Deploy", wakes: true }).message;
    await poll("ses-old");
    await poll("ses-b", HANDED);
    await poll("ses-c", { continues: ["ses-b", "ses-old"], handedOver: ["ses-b", "ses-old"] });
    const toA = personReplies("ARM.");
    const toB = store.sendReply(b.id, { words: "Friday.", idempotency_key: "b-1" }).reply;
    expect(await poll("ses-old")).toEqual([]);
    expect(await poll("ses-b", HANDED)).toEqual([]);
    expect(await poll("ses-c", { continues: ["ses-b", "ses-old"], handedOver: ["ses-b", "ses-old"] })).toEqual([toA.id, toB.id]);
  });

  test("two sessions that both say the old id was handed to them: one of them is handed its items, never both", async () => {
    const { personStarts, poll, pass } = world();
    await poll("ses-old");
    await poll("ses-one", HANDED);
    await poll("ses-two", HANDED);
    const started = personStarts("ses-old");
    const one = await poll("ses-one", HANDED);
    const two = await poll("ses-two", HANDED);
    expect([...one, ...two]).toEqual([started.id]);
    expect(one).toEqual([started.id]);
    // The holder goes away: the other takes over, still once.
    pass(INBOX_SESSION_LIVE_MS + 1);
    await poll("ses-old");
    expect(await poll("ses-two", HANDED)).toEqual([started.id]);
  });

  test("the host's hand-over outranks a fork that held the old id first", async () => {
    const { personStarts, poll, pass } = world();
    await poll("ses-old");
    pass(INBOX_SESSION_LIVE_MS + 1);
    await poll("ses-fork", { continues: ["ses-old"] });
    const started = personStarts("ses-old");
    expect(await poll("ses-fork", { continues: ["ses-old"] })).toEqual([started.id]);
    expect(await poll("ses-new", HANDED)).toEqual([started.id]);
    expect(await poll("ses-fork", { continues: ["ses-old"] })).toEqual([]);
  });

  test("an item the old id's own connection already claimed when the hand-over began goes in there, never twice", async () => {
    const { store, personReplies, poll, delivered } = world();
    await poll("ses-old");
    const reply = personReplies("Use the ARM runner.");
    const other = personReplies("And keep the cache.");
    expect(await poll("ses-old")).toEqual([reply.id, other.id]);
    // The old connection claims the first and is putting it in (its claim folder, as the mod makes it).
    const claim = inboxModClaimDir(store.dir, reply.id, "ses-old")!;
    mkdirSync(claim, { recursive: true });
    writeFileSync(join(claim, "alive"), String(Date.now()));
    // The hand-over lands now: the new session is handed only what nobody is putting in.
    expect(await poll("ses-new", HANDED)).toEqual([other.id]);
    // The old connection says delivered (its acknowledgement, as itself): nothing of it is left for anyone.
    expect(delivered("ses-old", reply.id).delivery).toMatchObject({ state: "delivered", session: "ses-old" });
    expect(await poll("ses-new", HANDED)).toEqual([other.id]);
    // A claim its connection gave up on (it reported it undeliverable) is the new session's to put in.
    const third = personReplies("Ship it Friday.");
    const gaveUp = inboxModClaimDir(store.dir, third.id, "ses-old")!;
    mkdirSync(gaveUp, { recursive: true });
    writeFileSync(join(gaveUp, "reported"), "1");
    expect(await poll("ses-new", HANDED)).toEqual([other.id, third.id]);
    // A claim whose own process went quiet (its `alive` word is old) is the new session's too, though another
    // connection still polls as the old id: that poll says nothing about the process that made the claim.
    const fourth = personReplies("Tag it v2.");
    const quiet = inboxModClaimDir(store.dir, fourth.id, "ses-old")!;
    mkdirSync(quiet, { recursive: true });
    writeFileSync(join(quiet, "alive"), "1"); // long before this world's clock
    await poll("ses-old");
    expect(await poll("ses-new", HANDED)).toEqual([other.id, third.id, fourth.id]);
  });

  test("an acknowledgement lands for the old id after the stand-in changed or the Inbox restarted", async () => {
    const { store, personStarts, poll, delivered } = world();
    await poll("ses-old");
    await poll("ses-new", HANDED);
    const started = personStarts("ses-old");
    const reply = personStarts("ses-old");
    expect(await poll("ses-new", HANDED)).toEqual([started.id, reply.id]);
    // The person went back to the old session before the acknowledgement came: the new one no longer stands in.
    expect(await poll("ses-new", { continues: ["ses-old"] })).toEqual([]);
    expect(delivered("ses-new", started.id, ["ses-old"]).delivery).toMatchObject({ state: "delivered", session: "ses-old" });
    // An Inbox that restarted knows no claim at all: the acknowledgement's own `continues` still finds the old id.
    const restarted = createInboxLiveSessions({ store, serverSession: "s2", resolveRoot: async (path) => path, now: () => 2_000_000 });
    expect(restarted.actingFor("ses-new", reply.id, ["ses-old"])).toBe("ses-old");
    // An id the item is not for is never taken: the session acts as itself (and the store refuses it, as before).
    expect(restarted.actingFor("ses-new", reply.id, ["ses-other"])).toBe("ses-new");
    expect(restarted.actingFor("ses-new", reply.id)).toBe("ses-new");
  });

  test("records that name each other: neither live session takes the other's", async () => {
    const { store, asked, personStarts, poll } = world();
    store.sendMessage({ project_id: asked.project_id, author: { ...OLD, session: "ses-two" }, body: "Hello.", subject: "Two", wakes: true });
    await poll("ses-one", { continues: ["ses-two"], handedOver: ["ses-two"] });
    await poll("ses-two", { continues: ["ses-one"], handedOver: ["ses-one"] });
    const toOne = personStarts("ses-one");
    const toTwo = personStarts("ses-two");
    expect(await poll("ses-one", { continues: ["ses-two"], handedOver: ["ses-two"] })).toEqual([toOne.id]);
    expect(await poll("ses-two", { continues: ["ses-one"], handedOver: ["ses-one"] })).toEqual([toTwo.id]);
  });
});

describe("the poll field", () => {
  test("only ids of `continues`, as a list or one id, nothing else", () => {
    expect(parseInboxHandedOver(["ses-a", "ses-x", "ses-b", "ses-a", 4], ["ses-a", "ses-b"])).toEqual(["ses-a", "ses-b"]);
    expect(parseInboxHandedOver("ses-a", ["ses-a"])).toEqual(["ses-a"]);
    expect(parseInboxHandedOver(["ses-a"], [])).toEqual([]);
    expect(parseInboxHandedOver({ session: "ses-a" }, ["ses-a"])).toEqual([]);
    expect(parseInboxHandedOver(undefined, ["ses-a"])).toEqual([]);
  });
});
