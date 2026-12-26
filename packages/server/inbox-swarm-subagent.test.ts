/**
 * A sub-agent that runs in its parent's shell (a Claude Code sub-agent: the same session id as its parent) joining a
 * swarm with `--for`. The failures these guard: `--for` refused for the parent because the caller's own session was
 * left out of the members it could name; a refusal that does not name the parent as `swarm status` does; the
 * sub-agent's `say`, `doing` and `leave` acting on its parent's membership (its leave took the parent out); a rename
 * not reaching its sub-agents' `for`; and the same on a linked computer.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { joinSwarm, startSwarm } from "@plannotator/shared/inbox/swarm";
import { farSwarmAnswer, swarmRoute, type SwarmRouteContext } from "./inbox-swarm-route";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-swarm-sub-"));
  roots.push(dir);
  return dir;
};

const MACHINE_B = "ibx_01KAZ00000000000000000000B";
const OWNER: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_owner", name: "Claude Code" };
const OPS = { host: "claude-code", session: "ses_ops", name: "Claude Code" };
const CODEX = { host: "codex", session: "ses_codex", name: "Codex" };

/** A thread another session owns, in a project at a parent folder; the person tags one more Claude Code into it. */
function world() {
  const store = InboxStore.open(temp(), { now: () => new Date() });
  const project = store.ensureProject({ name: "work", root: "/work" });
  const thread = store.sendMessage({ project_id: project.id, author: OWNER, body: "Ship the fix.", subject: "Fix" }).message.id;
  startSwarm(store, thread);
  joinSwarm(store, thread, { session: OWNER.session, host: "claude-code", name: null });
  joinSwarm(store, thread, { session: CODEX.session, host: "codex", name: null });
  store.writeSwarmAdd(thread, { host: "claude-code", session: OPS.session, wakes: true }, "/swarm", "add-ops");
  const ctx: SwarmRouteContext = { store, on: () => true, live: () => null, ownSession: (s) => s === OPS.session || s === OWNER.session };
  return { store, thread, ctx };
}

const readBody = async (req: Request) => (await req.json()) as Record<string, unknown>;
const run = async (ctx: SwarmRouteContext, body: unknown) => {
  const req = new Request("http://127.0.0.1:1/api/inbox/swarm", { method: "POST", headers: { "Content-Type": "application/json", Host: "127.0.0.1:1" }, body: JSON.stringify(body) });
  const res = (await swarmRoute(req, new URL(req.url), ctx, readBody))!;
  return { status: res.status, json: (await res.json()) as Record<string, any> };
};
const names = (store: InboxStore, thread: string) => store.swarmOf(thread)!.members.map((m) => `${m.name}${m.for ? ` for ${m.for}` : ""}`);

test("a sub-agent in its parent's session joins --for the parent's current name; an old name is refused naming the parent", async () => {
  const { store, thread, ctx } = world();
  expect((await run(ctx, { action: "join", thread, by: OPS })).json.text).toContain("as Claude Code 2.");
  expect((await run(ctx, { action: "join", thread, as: "plannotator-ops", by: OPS })).json.text).toContain("Already in the swarm of thread");
  // The sub-agent's shell names its parent's session. The old name is refused, with the members as status shows them.
  const old = await run(ctx, { action: "join", thread, for: "Claude Code 2", as: "ops lessons", by: OPS });
  expect([old.status, old.json.code]).toEqual([404, "member_not_found"]);
  expect(old.json.error).toContain("plannotator-ops");
  const joined = await run(ctx, { action: "join", thread, for: "plannotator-ops", as: "ops lessons", by: OPS });
  expect(joined.status).toBe(200);
  expect(joined.json.text).toContain('add --as "ops lessons"');
  expect(joined.json.text).toContain("- ops lessons (for plannotator-ops)");
  expect(names(store, thread)).toEqual(["Claude Code", "Codex", "plannotator-ops", "ops lessons for plannotator-ops"]);
  // Joining again is the same member.
  await run(ctx, { action: "join", thread, for: "plannotator-ops", as: "ops lessons", by: OPS });
  expect(names(store, thread)).toHaveLength(4);
});

test("a sub-agent's say, doing and leave with --as are its own: the parent stays in, is told, and keeps its status", async () => {
  const { store, thread, ctx } = world();
  await run(ctx, { action: "join", thread, as: "plannotator-ops", by: OPS });
  await run(ctx, { action: "doing", text: "Release notes", by: OPS });
  await run(ctx, { action: "join", thread, for: "plannotator-ops", as: "ops lessons", by: OPS });
  expect((await run(ctx, { action: "doing", text: "Lessons file", as: "ops lessons", by: OPS })).status).toBe(200);
  const said = await run(ctx, { action: "say", text: "Lessons written.", as: "ops lessons", by: OPS });
  expect(said.status).toBe(200);
  const ghost = store.ghostMessages(store.swarmOf(thread)!.ghost_id!).at(-1)!;
  expect(ghost.author.kind === "agent" && ghost.author.name).toBe("ops lessons");
  // The parent is one of the others: it is handed the words.
  expect((ghost.tags ?? []).map((t) => t.name).sort()).toEqual(["Claude Code", "Codex", "plannotator-ops"]);
  const members = () => Object.fromEntries(store.swarmOf(thread)!.members.map((m) => [m.name, m.doing?.text ?? null]));
  expect(members()).toMatchObject({ "plannotator-ops": "Release notes", "ops lessons": "Lessons file" });
  expect((await run(ctx, { action: "leave", as: "ops lessons", by: OPS })).status).toBe(200);
  expect(names(store, thread)).toEqual(["Claude Code", "Codex", "plannotator-ops"]);
  expect((await run(ctx, { action: "doing", text: "Still here", by: OPS })).status).toBe(200);
  // A name the session never joined as is refused with the names it did.
  await run(ctx, { action: "join", thread, for: "plannotator-ops", as: "ops lessons", by: OPS });
  const wrong = await run(ctx, { action: "leave", as: "lessons", by: OPS });
  expect([wrong.json.code, wrong.json.error]).toEqual(["member_not_found", "No member is named lessons. Members: plannotator-ops, ops lessons."]);
});

test("a parent's rename reaches its sub-agents' --for", async () => {
  const { store, thread, ctx } = world();
  await run(ctx, { action: "join", thread, by: OPS });
  await run(ctx, { action: "join", thread, for: "Claude Code 2", as: "ops lessons", by: OPS });
  await run(ctx, { action: "join", thread, as: "plannotator-ops", by: OPS });
  expect(names(store, thread).sort()).toEqual(["Claude Code", "Codex", "ops lessons for plannotator-ops", "plannotator-ops"]);
});

test("on a linked computer: the member's sub-agent joins for it, and its leave keeps the parent in and its way there", async () => {
  const a = world();
  const b = InboxStore.open(temp(), { now: () => new Date() });
  const FAR = { host: "claude-code", session: "ses_far", name: "Claude Code" };
  const ctx: SwarmRouteContext = {
    store: b,
    on: () => true,
    live: () => null,
    far: {
      placeOf: async (ref) => (ref === a.thread ? { machine: "ibx_A", thread_id: a.thread } : null),
      nameOf: () => "Studio",
      ask: async (_machine, body) => {
        try {
          return { status: 200, json: farSwarmAnswer(a.ctx, MACHINE_B, body) };
        } catch (error) {
          return { status: 404, json: { code: (error as { code?: string }).code ?? "error", error: (error as Error).message } };
        }
      },
    },
  };
  expect((await run(ctx, { action: "join", thread: a.thread, as: "far-ops", by: FAR })).status).toBe(200);
  const sub = await run(ctx, { action: "join", thread: a.thread, for: "far-ops", as: "far lessons", by: FAR });
  expect(sub.status).toBe(200);
  expect(a.store.swarmOf(a.thread)!.members.filter((m) => m.machine === MACHINE_B).map((m) => `${m.name}${m.for ? ` for ${m.for}` : ""}`)).toEqual(["far-ops", "far lessons for far-ops"]);
  expect((await run(ctx, { action: "leave", as: "far lessons", by: FAR })).status).toBe(200);
  // The parent is still in, and its commands still find the swarm with no --thread.
  expect((await run(ctx, { action: "say", text: "Still on it.", by: FAR })).status).toBe(200);
  expect(names(a.store, a.thread)).toEqual(["Claude Code", "Codex", "far-ops"]);
});

test("a new sub-agent in the same shell cannot inherit a departed member's say receipt", async () => {
  const { ctx, thread } = world();
  await run(ctx, { action: "join", thread, as: "parent", by: OPS });
  const receipts = new Set<string>();
  for (const as of ["first", "second"]) {
    await run(ctx, { action: "join", thread, as, for: "parent", by: OPS });
    const said = await run(ctx, { action: "say", thread, as, by: OPS, key: "ready", text: "Ready" });
    expect(said.json.message_id).toBeString();
    receipts.add(said.json.message_id);
    await run(ctx, { action: "leave", thread, as, by: OPS });
  }
  expect(receipts.size).toBe(2);
});

test("--as resolves a shared-session member within the requested swarm", async () => {
  const { store, thread, ctx } = world();
  const other = store.sendMessage({ project_id: store.message(thread)!.project_id, author: OWNER, body: "Second task", subject: "Task" }).message.id;
  startSwarm(store, other);
  for (const id of [thread, other]) {
    await run(ctx, { action: "join", thread: id, as: "parent", by: OPS });
    if (id === other) await run(ctx, { action: "join", thread: id, as: "writer", for: "parent", by: OPS });
    await run(ctx, { action: "join", thread: id, as: "review", for: "parent", by: OPS });
  }
  const say = { action: "say", as: "review", by: OPS, text: "Checked" };
  expect((await run(ctx, say)).json.code).toBe("several_swarms");
  expect((await run(ctx, { ...say, thread: other })).status).toBe(200);
  expect(store.ghostMessages(store.swarmOf(other)!.ghost_id!)[0]!.author).toMatchObject({ name: "review" });

  // Removing the parent in the first swarm must not redirect its name to the second.
  await run(ctx, { action: "join", thread: other, as: "second parent", by: OPS });
  store.removeFromThread(thread, OPS.session);
  expect((await run(ctx, { ...say, as: "parent" })).json.code).toBe("removed_from_swarm");
  expect(store.ghostMessages(store.swarmOf(other)!.ghost_id!)).toHaveLength(1);
});
