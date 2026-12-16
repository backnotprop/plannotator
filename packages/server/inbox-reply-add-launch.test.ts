/**
 * A reply that starts an additional session into a live thread ("Start a new one", inbox-reply-add-launch.ts), on a
 * real launch engine and store over a temp data dir (tests/helpers/reply-add-launch-world.ts): the reply route's three
 * steps. What each test guards: nothing starts before the reply is written and it starts once, in the thread's
 * project; the reply keeps its own recipient (the live asker) and the new session joins it as a tag, moved to the real
 * session once it started, so the reply is pending for it and it is one of the thread's agents; its wake facts are
 * added + launched and never redirected; a failed start keeps the reply, with the failed line on the reply (not the
 * thread's) and its Try again; the reply launch's own guards refuse it, and an agent that cannot start, a bare call
 * that is no person's press, or a Trust and start not pressed by the owner in a window, before anything is written; a
 * linked computer's window and a paired device start it; and the old `to.launch` is still refused while the asker runs.
 * The first message and the thread's own line: inbox-reply-add-launch-thread.test.ts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { inboxLaunchView } from "@plannotator/core/inbox-run-line";
import { FAKE } from "../../tests/helpers/fake-launch-host";
import { cleanUp, replyAddLaunchWorld as setup, starts, until, WINDOW_PRESS } from "../../tests/helpers/reply-add-launch-world";
import { joinedLaunchWake } from "./inbox-reply-add-launch";

afterEach(cleanUp);

describe("a reply that starts one more session into a live thread", () => {
  test("the check before the write starts nothing", async () => {
    const { fake, asked, addLaunch } = setup();
    await addLaunch.prepare(asked.id, { idempotency_key: "k0", words: "Go.", add_launch: { agent: FAKE } }, null, WINDOW_PRESS);
    await Bun.sleep(20);
    expect(starts(fake.calls)).toEqual([]);
  });

  test("written, it starts once; the reply stays the asker's and the new session rides it as a joined tag", async () => {
    const { store, fake, asked, send } = setup();
    const { reply } = await send("k1", "Take the dead-letter page.");
    // The reply's own recipient is untouched: the session that asked (no `to`), never taken over.
    expect(reply.to).toBeUndefined();
    expect(reply.took_over).toBeUndefined();
    expect(reply.launch).toMatchObject({ agent: FAKE, joins: true });
    const placeholder = `launch:${reply.launch!.id}`;
    expect(reply.tags).toEqual([{ host: FAKE, session: placeholder, label: "Fake Agent (harbor)", wakes: true, joined: true }]);
    expect(store.isOwner(reply, "ses-asker")).toBe(true);
    await until(() => store.message(reply.id)!.launch!.session_ref === "f1");
    expect(starts(fake.calls)).toEqual(["start Retry queue for webhook deliveries"]);
    const now = store.message(reply.id)!;
    // Started: the tag moved to the real session; the reply still goes to the asker.
    expect(now.to).toBeUndefined();
    expect(now.tags).toEqual([{ host: FAKE, session: "session-f1", label: "Fake Agent (harbor)", wakes: true, joined: true }]);
    expect(store.isOwner(now, "ses-asker")).toBe(true);
    // It is handed this reply, and the asker too.
    expect(store.pendingReplies("session-f1").map((m) => m.id)).toContain(reply.id);
    expect(store.pendingReplies("ses-asker").map((m) => m.id)).toContain(reply.id);
    // It is one of the thread's agents now; the thread's owner is still the asker.
    expect(store.threadOwner(asked.thread_id)?.session).toBe("ses-asker");
    // The engine reads the launch as the new session's.
    expect(inboxLaunchView(now).to).toEqual({ host: FAKE, session: "session-f1" });
  });

  test("it starts in the thread's own project, whatever project the body names", async () => {
    const { store, fake, elsewhere, send } = setup();
    const { reply } = await send("k1", "Go.", { add_launch: { agent: FAKE, project_id: elsewhere.id } });
    await until(() => !!store.message(reply.id)!.launch!.session_ref);
    expect(store.message(reply.id)!.launch!.folder.endsWith("/harbor")).toBe(true);
    expect(starts(fake.calls)).toHaveLength(1);
  });

  test("its wake facts: added and launched, for its own tag only; never redirected, nothing for the asker", async () => {
    const { store, asked, send } = setup();
    const { reply } = await send("k1", "Go.");
    await until(() => !!store.message(reply.id)!.launch!.session_ref);
    const now = store.message(reply.id)!;
    expect(joinedLaunchWake(now, "session-f1")).toEqual({ launched: { agent: FAKE, project: true } });
    expect(joinedLaunchWake(now, "ses-asker")).toEqual({});
    expect(store.redirectedFrom(now)).toBeNull();
    // An ordinary "Add instead" tag carries no launch.
    const plain = store.sendReply(asked.id, { words: "Also you.", idempotency_key: "k2", tags: [{ host: "codex", session: "ses-codex", wakes: true, joined: true }] }).reply;
    expect(joinedLaunchWake(plain, "ses-codex")).toEqual({});
  });

  test("a replayed Send, or the same Send twice at once, starts no second agent", async () => {
    const { store, fake, asked, send } = setup();
    const [one, two] = await Promise.all([send("k1", "Go."), send("k1", "Go.")]);
    expect(two.reply.id).toBe(one.reply.id);
    await until(() => !!store.message(one.reply.id)!.launch!.session_ref);
    expect((await send("k1", "Go.")).replayed).toBe(true);
    await Bun.sleep(30);
    expect(starts(fake.calls)).toHaveLength(1);
    expect(store.threadMessageIds(asked.thread_id)).toHaveLength(2);
  });

  test("a start that fails keeps the reply, its words and its recipient; the failed line is the reply's, and Try again starts it", async () => {
    const { store, fake, launch, asked, send } = setup();
    fake.faults.untrusted = true;
    const { reply } = await send("k1", "Take the dead-letter page.");
    await until(() => !!store.message(reply.id)!.launch!.error);
    const kept = store.message(reply.id)!;
    expect(kept.body).toContain("Take the dead-letter page.");
    expect(store.isOwner(kept, "ses-asker")).toBe(true);
    expect(kept.tags![0]!.session).toBe(`launch:${reply.launch!.id}`);
    // Under the reply, never the thread's own line (an agent started this thread: it has none).
    const failed = launch.joinedRuns(asked.thread_id, true)[reply.id];
    expect(failed).toMatchObject({ state: "failed", untrusted: true, launch_id: reply.launch!.id });
    expect(await launch.runOf(asked.thread_id)).toBeUndefined();
    expect(launch.didNotStart(asked.thread_id)).toBe(false);
    // Its Try again (the run line's, by launch id) starts it.
    fake.faults.untrusted = false;
    const at = `/api/inbox/launch/${reply.launch!.id}/retry`;
    await launch.route(new Request(`http://127.0.0.1${at}`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), at, "local");
    await until(() => store.message(reply.id)!.launch!.session_ref === "f1");
    expect(store.message(reply.id)!.tags![0]!.session).toBe("session-f1");
  });

  test("refused by the reply launch's own guards, nothing written or started", async () => {
    const { store, fake, asked, addLaunch, config } = setup();
    const body = { idempotency_key: "k1", words: "Go.", add_launch: { agent: FAKE } };
    await expect(addLaunch.prepare(asked.id, body, { from: null, window: false })).rejects.toMatchObject({ code: "window_only" });
    config(false);
    await expect(addLaunch.prepare(asked.id, body, null, WINDOW_PRESS)).rejects.toMatchObject({ code: "launch_off" });
    await expect(addLaunch.prepare(asked.id, { ...body, to: { launch: { agent: FAKE } } }, null, WINDOW_PRESS)).rejects.toMatchObject({ code: "validation_error" });
    expect(store.threadMessageIds(asked.thread_id)).toHaveLength(1);
    await Bun.sleep(20);
    expect(fake.calls).toEqual([]);
  });

  test("a bare call (no window, no paired device) is refused before the write; a paired device's press starts it", async () => {
    const { store, fake, asked, addLaunch } = setup();
    const body = { idempotency_key: "k1", words: "Go.", add_launch: { agent: FAKE } };
    await expect(addLaunch.prepare(asked.id, body, null)).rejects.toMatchObject({ code: "window_only" });
    await expect(addLaunch.prepare(asked.id, body, null, { window: false, owner: true })).rejects.toMatchObject({ code: "window_only" });
    expect(store.threadMessageIds(asked.thread_id)).toHaveLength(1);
    await Bun.sleep(20);
    expect(fake.calls).toEqual([]);
    expect(await addLaunch.prepare(asked.id, body, null, { window: false, owner: false, device: true })).toMatchObject({ input: { launch: { agent: FAKE } } });
  });

  test("an agent that cannot start there is refused before the write: the thread is unchanged and nothing starts", async () => {
    const { store, fake, asked, addLaunch } = setup();
    await expect(addLaunch.prepare(asked.id, { idempotency_key: "k1", words: "Go.", add_launch: { agent: "no-such-agent" } }, null, WINDOW_PRESS)).rejects.toMatchObject({ code: "validation_error" });
    expect(store.threadMessageIds(asked.thread_id)).toHaveLength(1);
    await Bun.sleep(20);
    expect(fake.calls).toEqual([]);
  });

  test("Trust and start is a press in a window by this computer's owner, refused otherwise before anything is written", async () => {
    const { store, fake, asked, addLaunch } = setup();
    const body = { idempotency_key: "k1", words: "Go.", add_launch: { agent: FAKE, trust: { folder: "/x", facts: [] } } };
    // An agent's call (no window), a paired device's, and a window whose person is not the owner (a device door's).
    await expect(addLaunch.prepare(asked.id, body, null, { window: false, owner: true })).rejects.toMatchObject({ code: "window_only" });
    await expect(addLaunch.prepare(asked.id, body, null, { window: false, owner: false, device: true })).rejects.toMatchObject({ code: "window_only" });
    await expect(addLaunch.prepare(asked.id, body, null, { window: true, owner: false })).rejects.toMatchObject({ code: "owner_only" });
    expect(store.threadMessageIds(asked.thread_id)).toHaveLength(1);
    await Bun.sleep(20);
    expect(fake.calls).toEqual([]);
  });

  test("a linked computer's window starts it here and the launch names that computer; its agent's call does not", async () => {
    const { store, asked, addLaunch } = setup();
    const from = { machine: "mach_laptop", name: "Laptop" };
    const body = { idempotency_key: "k1", words: "Go.", add_launch: { agent: FAKE } };
    await expect(addLaunch.prepare(asked.id, body, { from, window: false })).rejects.toMatchObject({ code: "window_only" });
    const added = await addLaunch.prepare(asked.id, body, { from, window: true });
    expect(added!.input.launch).toMatchObject({ agent: FAKE, from });
    const { reply } = store.sendReply(asked.id, { words: "Go.", idempotency_key: "k1", add_launch: added!.input });
    addLaunch.settle(added, { message: reply, replayed: false });
    await until(() => !!store.message(reply.id)!.launch!.session_ref);
  });

  test("the old to.launch is still refused while the asker runs", async () => {
    const { asked, replyLaunch, project } = setup();
    await expect(replyLaunch.prepare(asked.id, { idempotency_key: "k1", words: "Go.", to: { launch: { agent: FAKE, project_id: project.id } } }, null)).rejects.toMatchObject({ code: "session_still_live" });
  });
});
