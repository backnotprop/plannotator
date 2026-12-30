/**
 * Agents' and projects' marks, tags everywhere and a message sent on, against a stand-in for the window's routes (no
 * Inbox). What can regress: a delete made without --yes, or of an agent still at work; a tag's delete that its undo
 * cannot bring back on every computer; a change by command sent without who made it (so it would read as the person's).
 */
import { describe, expect, test } from "bun:test";
import { runInboxCommand } from "./run";

const HERE = "ibx_here";
const FAR = "ibx_far1";
const THREAD = "msg_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const row = { thread_id: THREAD, thread_name: "Release", subject: "x", project: { id: "prj_1", name: "api" }, section: "new", unread: false, message_count: 2, last_at: "2026-12-16T09:00:00.000Z", tags: [] };
const agent = (id: string, state: string, live: boolean) => ({ id, session: `ses-${id}`, title: id, host: "codex", state, live, waiting: 0, started_at: null, last_seen_at: null, launch: { id: `lch_${id}`, run: state === "ended" ? "stopped" : "working", thread_id: THREAD } });

function world() {
  const posts: { path: string; body: Record<string, any> }[] = [];
  const route = async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      posts.push({ path, body });
      if (path.endsWith("/to")) return Response.json({ message: { to: body.to } });
      return Response.json({ ok: true });
    }
    if (path === "/api/inbox/machines") return Response.json({ self: HERE, machines: [{ id: HERE, name: "Studio", self: true, state: "online" }, { id: FAR, name: "Mini", self: false, state: "online", marks: ["tags", "command-by"] }] });
    if (path.startsWith("/api/inbox/threads?")) {
      return Response.json({
        sections: [{ threads: [row] }],
        tags: [{ id: "ini_here", name: "release", machines: { [HERE]: "ini_here", [FAR]: "ini_far" } }],
        agents: [{ agents: [agent("done", "ended", false), agent("busy", "working", true)] }],
      });
    }
    if (path === "/api/inbox/projects") return Response.json({ projects: [{ id: "prj_1", name: "api", root: "/w/api", threads: 1, look: { hue: 2 } }, { id: "prj_2", name: "web", root: "/w/web", threads: 1, picture: "2026-12-01T00:00:00.000Z" }] });
    if (path === "/api/inbox/agent-faces") return Response.json({ faces: { done: { face: "glass-red", sessions: [] }, busy: { face: "agent", name: "Ada's helper", sessions: [] } }, rev: 1 });
    if (path === `/api/inbox/m/${FAR}/projects`) return Response.json({ projects: [] });
    if (path === `/api/inbox/threads/${THREAD}`) return Response.json({ thread: { messages: [{ id: THREAD, body: "Hi" }, { id: "msg_reply", body: "Go on", to: { session: "ses-old" } }] } });
    return Response.json({ error: "Not found.", code: "not_found" }, { status: 404 });
  };
  const run = async (noun: string, argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runInboxCommand(noun, argv, { json: true, self: "plannotator", route: async () => route, caller: () => ({ ok: true, by: { host: "codex", session: "s-1" } }), out: (t) => void out.push(t), err: (t) => void err.push(t) });
    return { code, answer: JSON.parse(out.join("") || err.join("")) };
  };
  return { posts, run };
}

describe("marks, tags and moves by command", () => {
  test("an agent's record is deleted only with --yes, only once it has ended, and the delete says there is no undo", async () => {
    const w = world();
    const dry = await w.run("agents", ["delete", "done"]);
    expect(dry.code).toBe(0);
    expect(dry.answer.deleted).toBe(false);
    const busy = await w.run("agents", ["delete", "busy", "--yes"]);
    expect(busy.answer.error.code).toBe("not_ended");
    expect(w.posts).toEqual([]);
    const done = await w.run("agents", ["delete", "done", "--yes"]);
    expect(done.answer).toMatchObject({ ok: true, deleted: true, undo: null });
    expect(w.posts.map((p) => p.path)).toEqual(["/api/inbox/launch/lch_done/delete"]);
  });

  test("a tag's delete reaches every computer that holds it, and its undo line brings it back on each", async () => {
    const w = world();
    const deleted = await w.run("tags", ["delete", "release"]);
    expect(w.posts.map((p) => [p.path, p.body.op])).toEqual([["/api/inbox/initiatives/ini_here", "delete"], [`/api/inbox/m/${FAR}/initiatives/ini_far`, "delete"]]);
    const undo = String(deleted.answer.undo).split(" ").slice(3);
    await w.run("tags", undo);
    expect(w.posts.slice(2).map((p) => [p.path, p.body.op])).toEqual([["/api/inbox/initiatives/ini_here", "restore"], [`/api/inbox/m/${FAR}/initiatives/ini_far`, "restore"]]);
  });

  test("every change by command names who made it, never the person", async () => {
    const w = world();
    await w.run("agents", ["rename", "done", "Helper"]);
    await w.run("agents", ["face", "done", "glass-blue"]);
    await w.run("projects", ["tag", "prj_1", "release"]);
    await w.run("messages", ["move", THREAD, "msg_reply", "--to", "ses-new"]);
    await w.run("tags", ["rename", "release", "shipping"]);
    expect(w.posts.length).toBeGreaterThanOrEqual(5);
    for (const post of w.posts) expect(post.body.by).toEqual({ host: "codex", session: "s-1" });
  });

  test("an undo puts back exactly what was there; what the person may have set is never written over", async () => {
    const w = world();
    expect((await w.run("agents", ["face", "done", "glass-blue"])).answer.undo).toBe("plannotator inbox agents face done glass-red");
    expect((await w.run("projects", ["picture", "prj_1", "--letters", "5"])).answer.undo).toBe("plannotator inbox projects picture prj_1 --letters 2");
    const posts = w.posts.length;
    expect((await w.run("agents", ["rename", "busy", "Mine"])).answer.error.code).toBe("person_value");
    expect((await w.run("agents", ["rename", "busy", "--reset"])).answer.error.code).toBe("person_value");
    expect((await w.run("projects", ["picture", "prj_2", "--reset"])).answer.error.code).toBe("person_value");
    expect(w.posts.length).toBe(posts);
  });

  test("a message is moved only within its own thread", async () => {
    const w = world();
    const r = await w.run("messages", ["move", THREAD, "msg_elsewhere", "--to", "ses-new"]);
    expect(r.answer.error.code).toBe("message_not_found");
    expect(w.posts).toEqual([]);
  });
});
