/**
 * A named file attached, the Artifacts wall's pins, Storage and the Decided list by command, against a stand-in for
 * the window's routes (no Inbox). What can regress: a place on the person's disk printed; a pin by command sent
 * without who made it; a pin whose undo does not take it back.
 */
import { describe, expect, test } from "bun:test";
import { runInboxCommand } from "./run";

const THREAD = "msg_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const FAR = "ibx_far1";

function world() {
  const posts: { path: string; body: Record<string, any> }[] = [];
  const route = async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      posts.push({ path, body });
      if (path.endsWith("/open-in/file/attach")) return Response.json({ attachment: { id: "att_new", name: "plan.md", kind: "markdown", size: 10, message_id: "msg_agent", sent_at: "2026-12-16T09:00:00.000Z", current: {}, path: "/Users/ada/work/plan.md" } });
      return Response.json({ pins: [] });
    }
    if (path === "/api/inbox/machines") return Response.json({ self: "ibx_here", machines: [{ id: "ibx_here", name: "Studio", self: true, state: "online" }, { id: FAR, name: "Mini", self: false, state: "online" }] });
    if (path.startsWith("/api/inbox/threads?")) return Response.json({ sections: [{ threads: [{ thread_id: THREAD, thread_name: "Plan", subject: "Plan", project: { id: "prj_1", name: "api" }, section: "new", unread: false, message_count: 2, last_at: "2026-12-16T09:00:00.000Z", tags: [] }] }], tags: [] });
    if (path.startsWith("/api/inbox/artifacts?")) return Response.json({ artifacts: [{ key: "att_far", thread_id: "msg_far", thread_title: "Far thread", project: { name: "web" }, message_id: "msg_far", at: "2026-12-16T09:00:00.000Z", type: "image", attachment: { name: "shot.png" }, guide: null, archived: false, pinned_at: null, machine: FAR }], next_cursor: null, total: 1 });
    if (path === "/api/inbox/settings/storage") return Response.json({ dir: "/Users/ada/.plannotator/inbox", bytes: 2048, projects: [{ id: "prj_1", name: "api", root: "/Users/ada/work/api", bytes: 2048, threads: [{ thread_id: THREAD, subject: "Plan", bytes: 2048 }] }] });
    if (path.startsWith("/api/inbox/decided?")) return Response.json({ decided: [{ id: "msg_a/d1", text: "Used the jobs queue", at: "2026-12-16T09:00:00.000Z", agent: { host: "codex", name: "Codex", session: "s" }, message_id: "msg_a", thread: { id: THREAD, subject: "Plan" }, project: { id: "prj_1", name: "api" } }], more: false, away: [] });
    return Response.json({ error: "Not found.", code: "not_found" }, { status: 404 });
  };
  const run = async (noun: string, argv: string[], json = true) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runInboxCommand(noun, argv, { json, self: "plannotator", route: async () => route, caller: () => ({ ok: true, by: { host: "codex", session: "s-1" } }), out: (t) => void out.push(t), err: (t) => void err.push(t) });
    return { code, said: out.join("") + err.join("") };
  };
  return { posts, run };
}

describe("files attached, artifacts, storage and decided by command", () => {
  test("no answer prints a place on the person's disk", async () => {
    const w = world();
    for (const json of [false, true]) {
      for (const [noun, argv] of [["files", ["attach", THREAD, "msg_agent", "plan.md"]], ["storage", ["show"]], ["artifacts", ["list"]], ["decided", ["list"]]] as const) {
        const { code, said } = await w.run(noun, [...argv], json);
        expect(code).toBe(0);
        expect(said).not.toContain("/Users/ada");
      }
    }
  });

  test("a pin goes to the artifact's own computer with who made it, and its undo takes it back", async () => {
    const w = world();
    const pinned = JSON.parse((await w.run("artifacts", ["pin", "att_far"])).said);
    expect(w.posts[0]).toEqual({ path: `/api/inbox/m/${FAR}/artifact-pins`, body: { thread_id: "msg_far", key: "att_far", pinned: true, by: { host: "codex", session: "s-1" }, idempotency_key: expect.any(String) } });
    expect(pinned.undo).toBe("plannotator inbox artifacts unpin att_far");
  });
});
