/**
 * A reply's "Start a new one" (inbox-reply-add-launch.ts) on a real launch engine (tests/helpers/reply-add-launch-world.ts).
 *
 * The first message of a session whose host hands it over itself (T3 Code's `startsWithTurn`), built by inbox.ts's own
 * pieces (inbox-tagged-wake.ts: `launchFirstTurn`, `wakeTagOf`, `taggedWakeOf`) from the engine's view of the reply:
 * the launched line, the folder line, the added lines, the owner line, and never the false redirected line ("has
 * ended": the asker still runs). Regresses when the first turn is built from the view (it reads as the owner's wake)
 * or the tagged wake loses its launched lines; only the joined tag is marked delivered, never the asker's.
 *
 * The thread's own line: a joined session never becomes the thread's launch. An Inbox-started thread keeps its own
 * run line, Copy (attach), `taken_over: false`, row and attention after a joined start that failed; the failure is on
 * the reply's line (`joinedRuns`).
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { INBOX_ADDED_INSTRUCTION, INBOX_LAUNCHED_LINE, INBOX_LAUNCHED_PROJECT_LINE_CLAUDE, INBOX_TOOL_NAME, inboxRedirectedLine } from "@plannotator/shared/inbox/connection";
import type { InboxListRow } from "@plannotator/core/inbox-types";
import { FAKE } from "../../tests/helpers/fake-launch-host";
import { cleanUp, replyAddLaunchWorld, until } from "../../tests/helpers/reply-add-launch-world";
import { launchFirstTurn, taggedWakeOf, wakeTagOf } from "./inbox-tagged-wake";

afterEach(cleanUp);

/** As codexWakeText words it for T3 Code: the tool named bare. */
const bare = (line: string) => line.split(`${INBOX_TOOL_NAME} `).join("");

describe("the first message T3 Code hands a session a reply started into the thread", () => {
  test("launched line, folder line, added lines, owner line, in that order; no redirected line; only its tag delivered", async () => {
    const world = replyAddLaunchWorld({
      turns: true,
      agent: "claude-code",
      firstTurn: (store) => (root) =>
        launchFirstTurn(store, root, (reply, sendNow, session) => {
          const tag = wakeTagOf(store, reply, session);
          // The owner's wake stands in as inbox.ts's: a turn built for the owner has no added lines.
          const owner: InboxReplyCommand = { type: "reply", id: reply.id, thread_id: reply.thread_id, subject: null, body: reply.body, redirected_from: "Claude Code" };
          return tag ? taggedWakeOf(store, reply, tag, { subject: store.agentTitle(reply, session), url: "http://127.0.0.1/t", sendNow }) : owner;
        }),
    });
    const { store, asked, send, turns } = world;
    const { reply } = await send("k1", "Take the dead-letter page.");
    await until(() => !!store.message(reply.id)!.launch!.session_ref);
    expect(turns).toHaveLength(1);
    const text = turns[0]!;
    const at = (line: string) => text.indexOf(line);
    const order = [INBOX_LAUNCHED_LINE, INBOX_LAUNCHED_PROJECT_LINE_CLAUDE, bare(INBOX_ADDED_INSTRUCTION), "The thread's owner is Claude Code."].map((line) => at(bare(line)));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text).not.toContain(bare(inboxRedirectedLine("Claude Code", reply.id)));
    expect(text).not.toContain("has ended");
    expect(text).toContain("Take the dead-letter page.");
    // T3 put it in as the first turn: the joined tag is delivered, the asker's own copy still waits for it.
    const now = store.message(reply.id)!;
    expect(now.tags![0]).toMatchObject({ session: "session-f1", delivery: { state: "delivered", session: "session-f1" } });
    expect(store.pendingReplies("ses-asker").map((m) => m.id)).toContain(reply.id);
    expect(asked.thread_id).toBe(now.thread_id);
  });

  test("a thread's own launch still gets the owner's first turn (the view's `to`)", async () => {
    const sessions: (string | null)[] = [];
    const world = replyAddLaunchWorld({
      turns: true,
      firstTurn: (store) => (root) =>
        launchFirstTurn(store, root, (reply, _sendNow, session) => {
          sessions.push(session);
          return { type: "message", id: reply.id, thread_id: reply.thread_id, subject: null, body: reply.body };
        }),
    });
    const { store, launch, project } = world;
    const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body: "Tidy the queue.", resolveProject: async () => project });
    const root = store.startPersonThread({ project_id: project.id, body: "Tidy the queue.", to: prepared.to, idempotency_key: "root", thread_name: "Tidy", launch: prepared.launch }).message;
    launch.begin(root);
    await until(() => !!store.message(root.id)!.launch!.session_ref);
    expect(sessions).toEqual([`launch:${root.launch!.id}`]);
  });
});

describe("the thread's own line after a reply started one more session into it", () => {
  test("an Inbox-started thread keeps its line, Copy, row and taken_over: false; the joined failure is the reply's", async () => {
    const { store, fake, launch, project, send } = replyAddLaunchWorld();
    const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body: "Tidy the queue.", resolveProject: async () => project });
    const root = store.startPersonThread({ project_id: project.id, body: "Tidy the queue.", to: prepared.to, idempotency_key: "root", thread_name: "Tidy", launch: prepared.launch }).message;
    launch.begin(root);
    await until(() => store.message(root.id)!.launch!.session_ref === "f1");
    const row = { thread_id: root.thread_id, resolved_at: null, delivery: { state: "pending" } } as unknown as InboxListRow;
    const before = { run: await launch.runOf(root.thread_id), attach: launch.attachOf(root.thread_id), rootRun: launch.rootRun(root.thread_id), row: launch.rowDecorator()(row) };
    expect(before.attach).toBe("fake attach f1");
    fake.faults.untrusted = true;
    const { reply } = await send("k1", "Take the dead-letter page.", {}, root.id);
    await until(() => !!store.message(reply.id)!.launch!.error);
    // The thread's line, Copy and Stop target are still its own launch's.
    expect(await launch.runOf(root.thread_id)).toEqual(before.run);
    expect(launch.attachOf(root.thread_id)).toBe("fake attach f1");
    expect(launch.threadRun(root.thread_id)?.run ?? null).toEqual(before.run ?? null);
    expect(launch.rootRun(root.thread_id)).toEqual({ ...before.rootRun!, taken_over: false });
    expect(launch.didNotStart(root.thread_id)).toBe(false);
    expect(launch.attentionSince()(root.thread_id)).toBeNull();
    // Its row reads as before (a failed start would turn a waiting reply's tick to "not delivered").
    expect(launch.rowDecorator()(row)).toEqual(before.row);
    expect(launch.decorateLaunched(row)).toEqual(before.row);
    // The failure, with its Try again's launch, is on the reply that started it.
    expect(launch.joinedRuns(root.thread_id, true)).toEqual({ [reply.id]: expect.objectContaining({ state: "failed", launch_id: reply.launch!.id }) });
  });
});
