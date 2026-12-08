/**
 * Make this a swarm (`POST threads/:id/swarm/start`, `convertToSwarm`): a thread under way with two or more agents
 * becomes a swarm with no plan step. Stores in temp folders, the agents resolved by a stand-in for the reply's tags. No
 * Inbox, no network.
 *
 * The failures these guard: an agent of the thread never told it is in a swarm (no message, or no join line in its
 * wake); an agent that ended refusing the whole press, or handed the message; a removed agent pulled back in; a plan
 * asked for or written (the `propose` hint after join, a plan message); a swarm made while Swarm is off or with one
 * agent; a second press writing a second message; the agents unable to talk in the ghost thread once they joined.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxMessage, InboxTag } from "@plannotator/core/inbox-types";
import { SWARM_CONVERT_BODY, SWARM_SKILL, swarmJoinLine } from "@plannotator/core/swarm-skill";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { SWARM_WORDS, joinSwarm, saySwarm, swarmJoinText, swarmWire } from "@plannotator/shared/inbox/swarm";
import { inboxMessageStartsSwarm } from "@plannotator/shared/inbox/swarm-start";
import { swarmWindowRoute, type SwarmRouteContext } from "./inbox-swarm-route";
import { swarmWakeOf } from "./inbox-swarm-wake";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const CLAUDE = { host: "claude-code", session: "ses_claude", name: null };
const CODEX = { host: "codex", session: "ses_codex", name: null };

/** The agents that are still running, as the reply's tags resolve them. `ses_old` ended; `ses_qwen` is running. */
const LIVE: Record<string, InboxTag> = {
  ses_claude: { host: "claude-code", session: "ses_claude", wakes: true },
  ses_codex: { host: "codex", session: "ses_codex", wakes: true },
  ses_qwen: { host: "qwen", session: "ses_qwen", wakes: true },
};

/** A thread under way: Claude Code owns it, the person brought Codex in, an agent that has since ended, and Qwen. */
function world(options: { on?: boolean; tags?: InboxTag[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-swarm-convert-"));
  roots.push(dir);
  const store = InboxStore.open(dir, { now: () => new Date() });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const thread = store.startPersonThread({
    project_id: project.id,
    body: "Write the release notes for 2.4.",
    idempotency_key: "k1",
    to: { host: "claude-code", session: "ses_claude" },
    tags: options.tags ?? [
      { host: "codex", session: "ses_codex", wakes: true },
      { host: "pi", session: "ses_old", wakes: true },
      { host: "qwen", session: "ses_qwen", wakes: true },
    ],
  }).message.id;
  let on = options.on ?? true;
  const ctx: SwarmRouteContext = {
    store,
    on: () => on,
    live: () => null,
    serverSession: "srv_page",
    tagOf: async (value) =>
      (value as { session: string }[]).map((item) => {
        const tag = LIVE[item.session];
        if (!tag) throw Object.assign(new Error("A session you tagged is not live any more"), { code: "session_not_live" });
        return tag;
      }),
  };
  return { store, thread, ctx, turn: (next: boolean) => void (on = next) };
}

const readBody = async (req: Request) => (await req.json()) as Record<string, unknown>;
const start = async (ctx: SwarmRouteContext, thread: string, key = "start-1") => {
  const req = new Request(`http://127.0.0.1:1/api/inbox/threads/${thread}/swarm/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: "srv_page", idempotency_key: key }) });
  const res = (await swarmWindowRoute(req, new URL(req.url), ctx, readBody))!;
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};
const command = (store: InboxStore, reply: InboxMessage) => swarmWakeOf(store, reply, { type: "reply", id: reply.id, thread_id: reply.thread_id, reply_to: reply.reply_to, subject: null, body: reply.body, url: "http://x/" }, true);
const latest = (store: InboxStore, thread: string) => store.message(store.threadMessageIds(thread).at(-1)!)!;

test("every agent still in the thread is handed one message with the swarm text and its join line; ended and removed ones are left out", async () => {
  const { store, thread, ctx } = world();
  store.removeFromThread(thread, "ses_qwen");
  const before = store.threadMessageIds(thread).length;
  const answer = await start(ctx, thread);
  expect(answer.status).toBe(200);
  expect((answer.json.swarm as { on: boolean }).on).toBe(true);
  expect(store.swarmOf(thread)?.converted).toBe(true);

  expect(store.threadMessageIds(thread).length).toBe(before + 1);
  const sent = latest(store, thread);
  expect(sent.author.kind).toBe("person");
  expect(inboxMessageStartsSwarm(sent)).toBe(true);
  expect(sent.body).toContain(SWARM_CONVERT_BODY);
  expect(sent.body).not.toContain(SWARM_SKILL.body);
  expect((sent.tags ?? []).map((t) => t.session)).toEqual(["ses_claude", "ses_codex"]);
  // The person's own first message has no owner to answer: every agent is tagged. Claude Code, its `to`, is in the
  // thread already; Codex, only asked before, is added now.
  expect((sent.tags ?? []).map((t) => t.joined ?? false)).toEqual([false, true]);
  for (const session of ["ses_claude", "ses_codex"]) expect(store.isFor(sent, session)).toBe(true);
  for (const session of ["ses_old", "ses_qwen"]) expect(store.isFor(sent, session)).toBe(false);
  // Its wake ends with the join line: the swarm was on before the message was written.
  expect(command(store, sent).body.endsWith(swarmJoinLine(thread))).toBe(true);
});

test("a thread an agent started: that agent owns the message and is not tagged too; agents already in are not added again", async () => {
  const { store, ctx } = world();
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const root = store.sendMessage({ project_id: project.id, author: { kind: "agent", ...CLAUDE, name: "Claude Code" }, body: "I drafted the 2.4 release notes.", subject: "Release notes for 2.4" }).message;
  const asked = store.sendReply(root.id, { words: "@Codex the migration steps, please.", idempotency_key: "r1", tags: [{ host: "codex", session: "ses_codex", wakes: true }] }).reply!;
  store.sendMessage({ project_id: project.id, author: { kind: "agent", ...CODEX, name: "Codex" }, reply_to: asked.id, body: "On it." });
  expect((await start(ctx, root.id)).status).toBe(200);
  const sent = latest(store, root.id);
  expect(inboxMessageStartsSwarm(sent)).toBe(true);
  // Claude Code gets it once, as its owner; Codex by its tag, with no second "You added".
  expect(store.recipientsOf(sent).map((r) => r.session).sort()).toEqual(["ses_claude", "ses_codex"]);
  expect((sent.tags ?? []).map((t) => [t.session, t.joined ?? false])).toEqual([["ses_codex", false]]);
  // The swarm lists both until they join, its owner too (no person tag names it).
  expect(swarmWire(store, root.id, () => null)!.members.map((m) => [m.session, m.joined])).toEqual([["ses_claude", false], ["ses_codex", false]]);
  expect(command(store, sent).body.endsWith(swarmJoinLine(root.id))).toBe(true);
});

test("no plan step: no plan message is written, and join asks for no proposal", async () => {
  const { store, thread, ctx } = world();
  await start(ctx, thread);
  expect(store.threadMessageIds(thread).some((id) => store.message(id)?.swarm_plan)).toBe(false);
  expect(store.swarmOf(thread)?.plan ?? null).toBeNull();
  const joined = joinSwarm(store, thread, CLAUDE);
  const text = swarmJoinText(store, thread, swarmWire(store, thread, () => null)!, joined.member.name, false);
  expect(text).toContain(SWARM_WORDS.joined(joined.member.name, thread, false));
  expect(text).not.toContain("swarm propose");
});

test("the agents talk to each other in the ghost thread once two have joined", async () => {
  const { store, thread, ctx } = world();
  await start(ctx, thread);
  joinSwarm(store, thread, CLAUDE);
  joinSwarm(store, thread, CODEX);
  const said = saySwarm(store, thread, CLAUDE, "I have the changelog; can you take the migration notes?").message;
  expect(store.ghostWaitsFor(said)).toEqual(["ses_codex"]);
  expect(store.pendingReplies("ses_codex", { tags: true }).map((m) => m.id)).toContain(said.id);
});

test("refused with fewer than two running agents, and while Swarm is off: nothing is written", async () => {
  const lone = world({ tags: [{ host: "pi", session: "ses_old", wakes: true }] });
  const before = lone.store.threadMessageIds(lone.thread).length;
  const refused = await start(lone.ctx, lone.thread);
  expect(refused.status).toBe(409);
  expect(refused.json.code).toBe("too_few_agents");
  expect(lone.store.swarmOf(lone.thread)).toBeNull();
  expect(lone.store.threadMessageIds(lone.thread).length).toBe(before);

  const off = world({ on: false });
  const offBefore = off.store.threadMessageIds(off.thread).length;
  expect((await start(off.ctx, off.thread)).status).toBe(404);
  expect(off.store.swarmOf(off.thread)).toBeNull();
  expect(off.store.threadMessageIds(off.thread).length).toBe(offBefore);
});

test("pressed twice, or sent again by the outbox, it writes one message", async () => {
  const { store, thread, ctx } = world();
  await start(ctx, thread, "start-1");
  const after = store.threadMessageIds(thread).length;
  expect((await start(ctx, thread, "start-1")).status).toBe(200);
  expect((await start(ctx, thread, "start-2")).status).toBe(200);
  expect(store.threadMessageIds(thread).length).toBe(after);
});
