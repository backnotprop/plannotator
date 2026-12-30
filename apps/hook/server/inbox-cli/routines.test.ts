/**
 * Routines by command against a stand-in for the window's routes (no Inbox). What can regress: a stop sent for a
 * routine with no run under way, or without who asked; routines that are off read as none.
 */
import { describe, expect, test } from "bun:test";
import { runInboxCommand } from "./run";

function world(off = false) {
  const posts: { path: string; body: Record<string, any> }[] = [];
  const route = async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push({ path, body: JSON.parse(String(init.body)) });
      return Response.json({ scheduled: { id: "sch_back", name: "Nightly", state: "on", schedule_words: "every day" } });
    }
    if (path === "/api/inbox/machines") return Response.json({ self: "ibx_here", machines: [{ id: "ibx_here", name: "Studio", self: true, state: "online" }] });
    if (path.startsWith("/api/inbox/scheduled?")) {
      if (off) return Response.json({ error: "Routines are off on this computer.", code: "routines_off" }, { status: 404 });
      return Response.json({ scheduled: [{ id: "sch_run", name: "Nightly", state: "running", schedule_words: "every day", next_run: null, running_since: "2026-12-16T09:00:00.000Z", project_name: "api" }, { id: "sch_idle", name: "Weekly", state: "on", schedule_words: "every week", next_run: null, running_since: null, project_name: "api" }], computers: [] });
    }
    return Response.json({ error: "Not found.", code: "not_found" }, { status: 404 });
  };
  const run = async (argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runInboxCommand("routines", argv, { json: true, self: "plannotator", route: async () => route, caller: () => ({ ok: true, by: { host: "codex", session: "s-1" } }), out: (t) => void out.push(t), err: (t) => void err.push(t) });
    return { code, answer: JSON.parse(out.join("") || err.join("")) };
  };
  return { posts, run };
}

describe("routines by command", () => {
  test("stop reaches only a run under way, with who asked", async () => {
    const w = world();
    expect((await w.run(["stop", "Weekly"])).answer.changed).toBe(false);
    expect(w.posts).toEqual([]);
    await w.run(["stop", "Nightly"]);
    expect(w.posts).toEqual([{ path: "/api/inbox/scheduled/sch_run/stop", body: { by: { host: "codex", session: "s-1" } } }]);
  });

  test("routines off says so, never an empty list", async () => {
    expect((await world(true).run(["list"])).answer.error.code).toBe("routines_off");
  });
});
