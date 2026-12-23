/**
 * Pull requests read by command against a stand-in for the window's routes (no Inbox). What can regress: a linked
 * computer's PR read from this one; the person's risk rules or a folder on disk printed; a write sent by a read.
 */
import { describe, expect, test } from "bun:test";
import { runInboxCommand } from "./run";

const FAR = "ibx_far1";
const RULES = "Anything touching billing is high, says Ada";
const pull = (n: number, machine?: string) => ({ key: `github.com/acme/api#${n}`, host: "github.com", repo: "acme/api", number: n, url: `https://github.com/acme/api/pull/${n}`, title: `PR ${n}`, author: "bob", state: "open", checks: "passing", review: null, updated_at: "2026-12-16T09:00:00.000Z", ...(machine ? { machine } : {}) });

function world() {
  const asked: string[] = [];
  const route = async (path: string, init?: RequestInit) => {
    asked.push(`${init?.method ?? "GET"} ${path}`);
    if (path === "/api/inbox/machines") return Response.json({ self: "ibx_here", machines: [{ id: "ibx_here", name: "Studio", self: true, state: "online" }, { id: FAR, name: "Mini", self: false, state: "online" }] });
    if (path.startsWith("/api/inbox/threads?")) return Response.json({ sections: [{ threads: [{ thread_id: "msg_1", thread_name: "t", subject: "t", project: { id: "prj_1", name: "api" }, section: "new", unread: false, message_count: 1, last_at: "2026-12-16T09:00:00.000Z", tags: [] }] }], tags: [] });
    if (path.startsWith("/api/inbox/pulls?")) return Response.json({ pulls: [pull(1), pull(2, FAR)] });
    if (path.startsWith(`/api/inbox/m/${FAR}/pulls/details`)) return Response.json({ key: pull(2).key, description: "Adds retries", labels: [], reviewers: [{ login: "ada", state: "APPROVED" }], checks: [], comments: [], threads: [{ id: "t1", file: "src/retry.ts", line: 4, start_line: null, side: "new", resolved: false, outdated: false, comments: [{ id: "c1", author: "ada", at: "2026-12-16T09:00:00.000Z", body: "Cap it at 3", url: "u" }] }] });
    if (path.endsWith("/pulls/risk")) return Response.json({ rules: RULES, provider: null, model: null, agents: [], judgments: path.includes(FAR) ? { [pull(2).key]: { level: "high", why: "Touches billing" } } : { [pull(1).key]: { level: "low", why: "Docs only" } } });
    if (path.startsWith("/api/inbox/reviews/local")) return Response.json({ items: [{ project_id: "prj_1", kind: "branch", branch: "feat/x", base: "main", at: "2026-12-16T09:00:00.000Z", folder: "/Users/ada/work/api-wt", folder_real: "/Users/ada/work/api-wt" }], unread: 0 });
    return Response.json({ error: "Not found.", code: "not_found" }, { status: 404 });
  };
  const run = async (argv: string[], json = true) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runInboxCommand("pulls", argv, { json, self: "plannotator", route: async () => route, caller: () => ({ ok: true, by: { host: "codex", session: "s-1" } }), out: (t) => void out.push(t), err: (t) => void err.push(t) });
    return { code, said: out.join("") + err.join("") };
  };
  return { asked, run };
}

describe("pull requests read by command", () => {
  test("a linked computer's PR is read there, with its review threads, and nothing is written", async () => {
    const w = world();
    const { said } = await w.run(["show", "acme/api#2"]);
    expect(JSON.parse(said).pull.threads[0]).toMatchObject({ file: "src/retry.ts", comments: [{ body: "Cap it at 3" }] });
    expect(w.asked.some((a) => a.startsWith(`GET /api/inbox/m/${FAR}/pulls/details`))).toBe(true);
    expect(w.asked.some((a) => a.startsWith("POST"))).toBe(false);
  });

  test("risk is highest first across computers, and neither it nor branches prints the person's rules or a folder", async () => {
    const w = world();
    const risk = JSON.parse((await w.run(["risk"])).said);
    expect(risk.risk.map((r: { level: string }) => r.level)).toEqual(["high", "low"]);
    for (const json of [true, false]) {
      for (const argv of [["risk"], ["branches"]]) {
        const { said } = await w.run(argv, json);
        expect(said).not.toContain(RULES);
        expect(said).not.toContain("/Users/ada");
      }
    }
  });
});
