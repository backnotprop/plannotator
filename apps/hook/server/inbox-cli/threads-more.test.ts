/**
 * Combine, Tidy and the Storage delete by command, against a stand-in for the window's routes (no Inbox). What can
 * regress: old archived threads deleted without --yes, or more of them than were shown; a Combine or a Tidy sent
 * without who asked (its wake would read as the person's); a Combine asked of an agent that is not running.
 */
import { describe, expect, test } from "bun:test";
import { commandAsk } from "../../../../packages/server/inbox-command-by";
import { inboxCombineInstruction, inboxCombineWordsLine } from "@plannotator/core/inbox-combine";
import { runInboxCommand } from "./run";

const A = "msg_01ARZ3NDEKTSV4RRFFQ69G5FAA";
const B = "msg_01ARZ3NDEKTSV4RRFFQ69G5FAB";
const CMB = "cmb_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const row = (id: string, name: string) => ({ thread_id: id, thread_name: name, subject: name, project: { id: "prj_1", name: "api" }, section: "quiet", unread: false, message_count: 1, last_at: "2026-01-01T00:00:00.000Z", tags: [] });

function world() {
  const posts: { path: string; body: Record<string, any> }[] = [];
  const route = async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      posts.push({ path, body });
      if (path === "/api/inbox/combine") return Response.json({ combine: { id: CMB, state: "asked" } });
      if (path.endsWith("/cancel")) return Response.json({ combine: { id: CMB, state: "stopped" } });
      if (path === "/api/inbox/tidy") return Response.json({ run: null, asked: body.sessions });
      if (path.endsWith("/old-archived/delete")) return Response.json({ ok: true, deleted: body.thread_ids.length });
      return Response.json({ ok: true });
    }
    if (path === "/api/inbox/machines") return Response.json({ self: "ibx_here", machines: [{ id: "ibx_here", name: "Studio", self: true, state: "online" }] });
    if (path.startsWith("/api/inbox/threads?")) return Response.json({ sections: [{ threads: [row(A, "One"), row(B, "Two")] }], tags: [] });
    if (path.startsWith("/api/inbox/combine?")) return Response.json({ agents: [{ session: "ses-live", host: "codex", name: "Codex" }], combines: [] });
    if (path.startsWith("/api/inbox/tidy?")) return Response.json({ agents: [{ session: "ses-live", host: "codex" }], count: 1, run: null });
    if (path === "/api/inbox/settings/storage/old-archived") return Response.json({ ages: [{ days: 90, threads: 2, bytes: 4096, thread_ids: [A, B] }] });
    return Response.json({ error: "Not found.", code: "not_found" }, { status: 404 });
  };
  const run = async (argv: string[], session = "ses-me") => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runInboxCommand("threads", argv, { json: true, self: "plannotator", route: async () => route, caller: () => ({ ok: true, by: { host: "codex", session } }), out: (t) => void out.push(t), err: (t) => void err.push(t) });
    return { code, answer: JSON.parse(out.join("") || err.join("")) };
  };
  return { posts, run };
}

describe("combine, tidy and the Storage delete by command", () => {
  test("old archived threads go only with --yes, and only those the preview counted", async () => {
    const w = world();
    const dry = await w.run(["delete-archived", "90"]);
    expect(dry.answer).toMatchObject({ would_delete: 2, deleted: 0 });
    expect(w.posts).toEqual([]);
    const done = await w.run(["delete-archived", "90", "--yes"]);
    expect(done.answer).toMatchObject({ ok: true, deleted: 2, undo: null });
    expect(w.posts).toEqual([{ path: "/api/inbox/settings/storage/old-archived/delete", body: { days: 90, thread_ids: [A, B], by: { host: "codex", session: "ses-me" } } }]);
  });

  test("a Combine asks only a running agent, names who asked, and its undo stops it", async () => {
    const w = world();
    const notLive = await w.run(["combine", A, B]);
    expect(notLive.answer.error.code).toBe("session_not_live");
    expect(w.posts).toEqual([]);
    const asked = await w.run(["combine", A, B, "--agent", "ses-live"]);
    expect(w.posts[0]).toMatchObject({ path: "/api/inbox/combine", body: { thread_ids: [A, B], session: "ses-live", by: { host: "codex", session: "ses-me" } } });
    expect(asked.answer.undo).toBe(`plannotator inbox threads combine-stop ${CMB}`);
    expect((await w.run(asked.answer.undo.split(" ").slice(3))).answer).toMatchObject({ changed: true });
  });

  test("a Tidy names who asked", async () => {
    const w = world();
    await w.run(["tidy", A, B]);
    expect(w.posts[0]!.body.by).toEqual({ host: "codex", session: "ses-me" });
  });

  test("the wake of a Combine asked by command says another agent asked, never the person", () => {
    const wake = commandAsk([inboxCombineInstruction(CMB), inboxCombineWordsLine("keep the dates")].join("\n\n"), { host: "codex", session: "ses-me" });
    expect(wake).not.toContain("The person picked");
    expect(wake).not.toContain("The person added");
    expect(wake).toContain("It is not the person's own words");
    expect(wake).toContain("another agent working with the person, picked these threads");
  });
});
