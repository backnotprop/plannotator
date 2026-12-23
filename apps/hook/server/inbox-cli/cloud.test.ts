/**
 * Cloud agents by command against a stand-in for the window's routes (no Inbox). What can regress: a move made while
 * the person has cloud agents off; a move sent without who asked; a move whose undo does not bring the agent back.
 */
import { describe, expect, test } from "bun:test";
import { runInboxCommand } from "./run";

const THREAD = "msg_01ARZ3NDEKTSV4RRFFQ69G5FAV";

function world(on: boolean) {
  const posts: { path: string; body: Record<string, any> }[] = [];
  const route = async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push({ path, body: JSON.parse(String(init.body)) });
      return Response.json({ moved: { state: "moving" } });
    }
    if (path === "/api/inbox/machines") return Response.json({ self: "ibx_here", machines: [{ id: "ibx_here", name: "Studio", self: true, state: "online" }] });
    if (path.startsWith("/api/inbox/settings")) return Response.json({ experimental: on ? { cloud_agents: { on: true } } : {} });
    if (path.startsWith("/api/inbox/threads?")) return Response.json({ sections: [{ threads: [{ thread_id: THREAD, thread_name: "Retries", subject: "Retries", project: { id: "prj_1", name: "api" }, section: "new", unread: false, message_count: 1, last_at: "2026-12-16T09:00:00.000Z", tags: [] }] }], tags: [] });
    if (path === `/api/inbox/threads/${THREAD}`) return Response.json({ thread: { messages: [{ id: THREAD, author: { kind: "agent", session: "ses-a" } }] } });
    return Response.json({ error: "Not found.", code: "not_found" }, { status: 404 });
  };
  const run = async (argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runInboxCommand("cloud-agents", argv, { json: true, self: "plannotator", route: async () => route, caller: () => ({ ok: true, by: { host: "codex", session: "s-1" } }), out: (t) => void out.push(t), err: (t) => void err.push(t) });
    return { code, answer: JSON.parse(out.join("") || err.join("")) };
  };
  return { posts, run };
}

describe("cloud agents by command", () => {
  test("off: each command says so and changes nothing", async () => {
    const w = world(false);
    for (const argv of [["list"], ["move", THREAD], ["test", "cloud.0123456789ab"]]) expect((await w.run(argv)).answer.error.code).toBe("cloud_agents_off");
    expect(w.posts).toEqual([]);
  });

  test("a move names who asked, and its undo brings the agent back", async () => {
    const w = world(true);
    const moved = await w.run(["move", THREAD]);
    expect(w.posts[0]).toEqual({ path: "/api/inbox/cloud-moves/ses-a/move", body: { thread_id: THREAD, by: { host: "codex", session: "s-1" } } });
    await w.run(moved.answer.undo.split(" ").slice(3));
    expect(w.posts[1]!.path).toBe("/api/inbox/cloud-moves/ses-a/bring-back");
  });
});
