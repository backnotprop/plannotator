/**
 * Pulls and cards by command against a stand-in for the window's routes (no Inbox): what can regress is a PR change sent
 * to an older linked computer, which would record it as the person's; and the Board read while the person has it off.
 */
import { describe, expect, test } from "bun:test";
import { runInboxCommand } from "./run";

const HERE = "ibx_here";
const FAR = "ibx_far1";

function world(options: { farMarks?: string[]; board: boolean }) {
  const sent: { path: string; post: boolean }[] = [];
  const route = async (path: string, init?: { method?: string; body?: string }) => {
    sent.push({ path, post: !!init?.body });
    if (path === "/api/inbox/machines") return Response.json({ self: HERE, machines: [{ id: HERE, name: "Studio", self: true }, { id: FAR, name: "Mini", self: false, state: "online", marks: options.farMarks }] });
    if (path.startsWith("/api/inbox/threads?")) return Response.json({ sections: [{ id: "quiet", threads: [{ thread_id: "msg_far1", subject: "API", project: { id: "prj_1", name: "api" }, section: "quiet", unread: false, tags: [], questions: { open: 0 }, message_count: 1, last_at: "2026-12-16T10:00:00.000Z", machine: FAR }] }] });
    if (path.startsWith("/api/inbox/projects")) return Response.json({ projects: [] });
    if (path.startsWith("/api/inbox/settings")) return Response.json({ board: { on: options.board } });
    if (path.startsWith("/api/inbox/cards")) return Response.json({ cards: [] });
    return Response.json({ pulls: [], groups: [], removed: [] });
  };
  const run = async (noun: string, argv: string[]) => {
    const err: string[] = [];
    const code = await runInboxCommand(noun, argv, { json: false, self: "plannotator", route: async () => route, caller: () => ({ ok: true, by: { host: "codex", session: "s-1", name: "Codex" } }), out: () => {}, err: (t) => void err.push(t) });
    return { code, stderr: err.join("") };
  };
  return { sent, run };
}

describe("pulls and cards by command", () => {
  test("a PR change to a linked computer too old to record it as the agent's is refused, and nothing is sent", async () => {
    const w = world({ farMarks: ["command-by", "agent-command"], board: true });
    const refused = await w.run("pulls", ["add", "msg_far1", "acme/api#4"]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toStartWith("update_needed: Won't go until Plannotator on Mini is updated");
    expect(w.sent.filter((s) => s.post)).toEqual([]);
    expect((await world({ board: true }).run("pulls", ["add", "msg_far1", "acme/api#4"])).stderr).toStartWith("update_needed: Won't go until Plannotator on Mini is updated");
    // With the mark, it goes there, through the forward.
    const ok = world({ farMarks: ["command-by", "agent-command", "pulls-by"], board: true });
    expect((await ok.run("pulls", ["add", "msg_far1", "acme/api#4"])).code).toBe(0);
    expect(ok.sent.filter((s) => s.post).map((s) => s.path)).toEqual([`/api/inbox/m/${FAR}/threads/msg_far1/pulls`]);
  });

  test("while the Board is off, cards says so and reads no card", async () => {
    const w = world({ farMarks: [], board: false });
    const off = await w.run("cards", ["list"]);
    expect(off.code).toBe(1);
    expect(off.stderr).toStartWith("board_off:");
    expect(w.sent.some((s) => s.path.startsWith("/api/inbox/cards"))).toBe(false);
  });
});
