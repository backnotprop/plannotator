/**
 * The Board by command against a stand-in for the window's routes (no Inbox). What can regress: a change made while
 * the person has the Board off; a card's edit sent without who made it (it would read as the person's); an edit whose
 * undo does not put the title and notes back.
 */
import { describe, expect, test } from "bun:test";
import { runInboxCommand } from "./run";

const CARD = "crd_01ARZ3NDEKTSV4RRFFQ69G5FAV";

function world(on: boolean) {
  const posts: { path: string; body: Record<string, any> }[] = [];
  const route = async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      posts.push({ path, body });
      if (path === "/api/inbox/initiatives") return Response.json({ initiative: { id: "ini_new", name: body.name, deleted_at: null } });
      return Response.json({ card: {} });
    }
    if (path === "/api/inbox/machines") return Response.json({ self: "ibx_here", machines: [{ id: "ibx_here", name: "Studio", self: true, state: "online" }] });
    if (path.startsWith("/api/inbox/settings")) return Response.json({ board: { on } });
    if (path === "/api/inbox/projects") return Response.json({ projects: [] });
    if (path.startsWith("/api/inbox/cards?")) return Response.json({ cards: [{ id: CARD, title: "Old title", notes: "Old notes", project_id: "prj_1", column: "doing" }], initiatives: [{ id: "ini_gone", name: "Payments", deleted_at: "2026-12-01T00:00:00.000Z" }] });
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

describe("the Board by command", () => {
  test("while the Board is off nothing changes", async () => {
    const w = world(false);
    for (const [noun, argv] of [["cards", ["edit", CARD, "--title", "New"]], ["initiatives", ["create", "Payments v2"]], ["initiatives", ["restore", "Payments"]]] as const) {
      expect((await w.run(noun, [...argv])).answer.error.code).toBe("board_off");
    }
    expect(w.posts).toEqual([]);
  });

  test("an edit names who made it, and its undo puts the title and notes back", async () => {
    const w = world(true);
    const edited = await w.run("cards", ["edit", CARD, "--title", "New title", "--clear-notes"]);
    expect(w.posts[0]).toEqual({ path: `/api/inbox/cards/${CARD}`, body: { op: "edit", title: "New title", notes: null, by: { host: "codex", session: "s-1" } } });
    expect(edited.answer.undo).toBe(`plannotator inbox cards edit ${CARD} --title 'Old title' --notes 'Old notes'`);
    await w.run("initiatives", ["create", "Payments v2"]);
    expect(w.posts[1]).toEqual({ path: "/api/inbox/initiatives", body: { name: "Payments v2", by: { host: "codex", session: "s-1" } } });
  });
});
