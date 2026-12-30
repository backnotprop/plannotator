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
import { convertToSwarm } from "./inbox-swarm-convert";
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
function world(options: { on?: boolean; tags?: InboxTag[]; live?: Record<string, InboxTag>; ms?: number } = {}) {
  const live = options.live ?? LIVE;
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
    tagOf: async (value) => {
      // A linked computer's agent is asked over the network: the answer comes later.
      if (options.ms) await new Promise((resolve) => setTimeout(resolve, options.ms));
      return (value as { session: string }[]).map((item) => {
        const tag = live[item.session];
        if (!tag) throw Object.assign(new Error("A session you tagged is not live any more"), { code: "session_not_live" });
        return tag;
      });
    },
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
  const root = store.sendMessage({ project_id: project.id, author: { kind: "agent", ...CLAUDE, name: "Claude Code" }, body: "I drafted the 2.4 release notes.", subject: "Release notes for 2.4", wakes: true }).message;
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

test("two presses at once with different keys (two windows) write one message", async () => {
  const { store, thread, ctx } = world({ ms: 20 });
  const before = store.threadMessageIds(thread).length;
  const answers = await Promise.all([start(ctx, thread, "desk-1"), start(ctx, thread, "phone-1")]);
  expect(answers.map((a) => a.status)).toEqual([200, 200]);
  expect(store.threadMessageIds(thread).length).toBe(before + 1);
  expect(store.threadMessageIds(thread).filter((id) => inboxMessageStartsSwarm(store.message(id)!))).toHaveLength(1);
});

/** A thread an agent started (`rootSession`), with Codex and Qwen asked in a reply. */
function agentRooted(store: InboxStore, rootSession: string, wakes: boolean): string {
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const root = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: rootSession, name: null }, body: "I drafted the 2.4 release notes.", subject: "Release notes for 2.4", ...(wakes ? { wakes: true } : {}) }).message;
  store.sendReply(root.id, { words: "@Codex @Qwen the migration steps, please.", idempotency_key: "r1", tags: [LIVE.ses_codex!, LIVE.ses_qwen!] });
  return root.id;
}

test("the agent that started the thread has ended: the first running agent owns the message, and the ended one is handed nothing", async () => {
  const { store, ctx } = world();
  const thread = agentRooted(store, "ses_gone", true);
  expect((await start(ctx, thread)).status).toBe(200);
  const sent = latest(store, thread);
  expect(inboxMessageStartsSwarm(sent)).toBe(true);
  expect(store.isFor(sent, "ses_gone")).toBe(false);
  expect(store.recipientsOf(sent).map((r) => [r.session, r.owner])).toEqual([["ses_codex", true], ["ses_qwen", false]]);
  expect(store.pendingReplies("ses_gone", { tags: true }).map((m) => m.id)).not.toContain(sent.id);
  // Its wake still ends with the join line.
  expect(command(store, sent).body.endsWith(swarmJoinLine(thread))).toBe(true);
});

test("the agent that started the thread was removed from it: it is not pulled back in", async () => {
  const { store, ctx } = world();
  const thread = agentRooted(store, "ses_claude", true);
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  store.sendMessage({ project_id: project.id, author: { kind: "agent", ...CODEX, name: "Codex" }, reply_to: thread, body: "On it." });
  store.removeFromThread(thread, "ses_claude");
  expect((await start(ctx, thread)).status).toBe(200);
  const sent = latest(store, thread);
  expect(store.isFor(sent, "ses_claude")).toBe(false);
  expect(store.swarmRemoved(thread).has("ses_claude")).toBe(true);
  expect(store.recipientsOf(sent).map((r) => r.session)).toEqual(["ses_codex", "ses_qwen"]);
});

test("the agent that started the thread is running but its first message asked for no wake: the message wakes it anyway", async () => {
  const { store, ctx } = world();
  const thread = agentRooted(store, "ses_claude", false);
  expect((await start(ctx, thread)).status).toBe(200);
  const sent = latest(store, thread);
  // Addressed to it (`to`), so it is woken, once: not also tagged.
  expect(sent.to?.session).toBe("ses_claude");
  expect(store.recipientsOf(sent).map((r) => [r.session, r.owner, r.wakes])).toEqual([["ses_claude", true, true], ["ses_codex", false, true], ["ses_qwen", false, true]]);
});

test("an agent only seen lately through MCP (no wake) does not make the two; with two others it is tagged as well", async () => {
  const live = { ...LIVE, ses_mcp: { host: null, session: "ses_mcp", wakes: false } };
  const lone = world({ live, tags: [{ host: null, session: "ses_mcp", wakes: false }] });
  const refused = await start(lone.ctx, lone.thread);
  expect(refused.status).toBe(409);
  expect(refused.json.code).toBe("too_few_agents");
  expect(lone.store.swarmOf(lone.thread)).toBeNull();

  const three = world({ live, tags: [LIVE.ses_codex!, { host: null, session: "ses_mcp", wakes: false }] });
  expect((await start(three.ctx, three.thread)).status).toBe(200);
  expect((latest(three.store, three.thread).tags ?? []).map((t) => t.session)).toEqual(["ses_claude", "ses_codex", "ses_mcp"]);
});

test("a converted swarm waits only on the agents its message went to and those added since, not an ended agent the thread named", async () => {
  const { store, thread, ctx } = world({ live: { ...LIVE, ses_pi: { host: "pi", session: "ses_pi", wakes: true } } });
  await start(ctx, thread);
  const waiting = () => swarmWire(store, thread, () => null)!.members.filter((m) => !m.joined).map((m) => m.session);
  expect(waiting()).toEqual(["ses_claude", "ses_codex", "ses_qwen"]);
  // Swarm's Add an agent afterwards: listed too.
  const req = new Request(`http://127.0.0.1:1/api/inbox/threads/${thread}/swarm/add`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: "srv_page", idempotency_key: "add-1", session: "ses_pi", host: "pi" }) });
  expect((await swarmWindowRoute(req, new URL(req.url), ctx, readBody))!.status).toBe(200);
  expect(waiting()).toEqual(["ses_claude", "ses_codex", "ses_qwen", "ses_pi"]);
  joinSwarm(store, thread, CLAUDE);
  expect(waiting()).toEqual(["ses_codex", "ses_qwen", "ses_pi"]);
});

test("the message failed to write after the swarm started: the next press writes it", async () => {
  const { store, thread, ctx } = world();
  const write = store.writeSwarmAdd.bind(store);
  store.writeSwarmAdd = () => {
    throw new Error("disk full");
  };
  await expect(convertToSwarm(ctx, thread, { idempotency_key: "start-1" })).rejects.toThrow("disk full");
  expect(store.swarmOf(thread)?.converted).toBe(true);
  store.writeSwarmAdd = write;
  await convertToSwarm(ctx, thread, { idempotency_key: "start-2" });
  const sent = latest(store, thread);
  expect(inboxMessageStartsSwarm(sent)).toBe(true);
  expect(sent.body).toContain(SWARM_CONVERT_BODY);
  // Done now: another press writes nothing.
  const after = store.threadMessageIds(thread).length;
  await convertToSwarm(ctx, thread, { idempotency_key: "start-3" });
  expect(store.threadMessageIds(thread).length).toBe(after);
});
