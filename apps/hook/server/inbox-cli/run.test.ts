/**
 * `plannotator inbox projects …` against a stand-in for the window's routes (no Inbox): what can regress is a name
 * that picks the wrong project, an undo line that does not undo, a write that does not say who made it, a linked
 * computer's refusal that reads as done, and an error on stdout.
 */
import { describe, expect, test } from "bun:test";
import { runInboxCommand } from "./run";

const A = "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const B = "prj_01BX5ZZKBKACTAV9WEVGEMMVRZ";
const C = "prj_01CX5ZZKBKACTAV9WEVGEMMVRZ";
const FAR = "ibx_far1";

interface P {
  id: string;
  name: string;
  root: string;
  threads: number;
  display_name?: string;
  merged_into?: string;
}

/** A small stateful Inbox: this computer's projects, and a linked computer whose forward does not take project writes yet. */
function world(far: P[] = []) {
  const here: P[] = [
    { id: A, name: "docs", root: "/code/docs", threads: 2 },
    { id: B, name: "docs-site", root: "/code/docs-site", threads: 1 },
  ];
  const sent: { path: string; body: Record<string, unknown> | null }[] = [];
  let archived: string[] = [];
  const view = (list: P[]) =>
    list.filter((p) => !p.merged_into).map((p) => ({ ...p, name: p.display_name ?? p.name, combined: list.filter((m) => m.merged_into === p.id).map(({ id, name, root }) => ({ id, name, root })) }));
  const route = async (path: string, init?: { method?: string; body?: string }) => {
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    sent.push({ path, body });
    if (path === "/api/inbox/machines") return Response.json({ self: "ibx_here", machines: [{ id: "ibx_here", name: "Studio", self: true }, ...(far.length ? [{ id: FAR, name: "Mini", self: false }] : [])] });
    if (path === "/api/inbox/projects") return Response.json({ projects: view(here) });
    if (path === `/api/inbox/m/${FAR}/projects`) return Response.json({ projects: view(far) });
    if (path.startsWith(`/api/inbox/m/${FAR}/`)) return Response.json({ error: "Not a forwarded route.", code: "not_found" }, { status: 404 });
    if (path.startsWith("/api/inbox/tidy")) return Response.json({ combine: [] });
    const m = /^\/api\/inbox\/projects\/([^/]+)\/(\w+)$/.exec(path);
    const p = here.find((x) => x.id === m?.[1]);
    if (!m || !p) return Response.json({ error: "No such project.", code: "project_not_found" }, { status: 404 });
    const shown = () => view(here).find((x) => x.id === (p.merged_into ?? p.id)) ?? null;
    if (m[2] === "name") {
      if (body!.name === null) delete p.display_name;
      else p.display_name = String(body!.name);
      return Response.json({ project: shown() });
    }
    if (m[2] === "combine") {
      if (body!.into === null) delete p.merged_into;
      else p.merged_into = String(body!.into);
      return Response.json({ project: shown() });
    }
    if (m[2] === "resolve" && body!.resolved !== false) {
      archived = ["msg_1", "msg_2"];
      return Response.json({ project: shown(), batch: { resolved: archived, read: ["msg_3"] } });
    }
    if (m[2] === "resolve") {
      const threads = body!.threads as { resolved: string[]; read: string[] };
      archived = archived.filter((id) => !threads.resolved.includes(id));
      return Response.json({ project: shown(), threads: [...threads.resolved, ...threads.read].map((id) => ({ id })), skipped: [] });
    }
    if (m[2] === "delete") {
      here.splice(here.indexOf(p), 1);
      return Response.json({ ok: true });
    }
    return Response.json({ error: "?", code: "not_found" }, { status: 404 });
  };
  const run = async (argv: string[], options: { json?: boolean; by?: Record<string, string> | null } = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runInboxCommand("projects", argv, {
      json: options.json ?? false,
      self: "plannotator",
      route: async () => route,
      caller: () => ({ ok: true, by: options.by === undefined ? { host: "codex", session: "s-1", name: "Codex" } : options.by }),
      out: (text) => void out.push(text),
      err: (text) => void err.push(text),
      tidyWaitMs: 0,
    });
    return { code, stdout: out.join(""), stderr: err.join("") };
  };
  /** Runs a printed undo line as the shell would split it. */
  const runLine = (line: string) => run(line.replace(/^plannotator inbox projects /, "").match(/'[^']*'|\S+/g)!.map((w) => w.replace(/^'|'$/g, "")));
  return { here, far, sent, run, runLine, archived: () => archived };
}

const undoOf = (stdout: string) => /To undo: (.*)$/m.exec(stdout)![1]!;

describe("projects by command", () => {
  test("rename by the name the window shows, naming the agent and its computer, and the printed undo brings the old name back", async () => {
    const w = world();
    const renamed = await w.run(["rename", "docs-site", "Marketing", "site"]);
    expect(renamed.code).toBe(0);
    expect(w.sent.at(-1)).toEqual({ path: `/api/inbox/projects/${B}/name`, body: { name: "Marketing site", by: { host: "codex", session: "s-1", name: "Codex", computer: "Studio" } } });
    expect(w.here[1]!.display_name).toBe("Marketing site");
    // Renamed again, the undo goes back to the name the person had given, not the folder's.
    const again = await w.run(["rename", "Marketing site", "Site"]);
    expect((await w.runLine(undoOf(again.stdout))).code).toBe(0);
    expect(w.here[1]!.display_name).toBe("Marketing site");
    expect((await w.runLine(undoOf(renamed.stdout))).code).toBe(0);
    expect(w.here[1]!.display_name).toBeUndefined();
  });

  test("combine two by name, rename the result, and the printed undo separates them", async () => {
    const w = world();
    const combined = await w.run(["combine", "docs-site", "--into", "docs"]);
    expect(combined.code).toBe(0);
    expect(w.here[1]!.merged_into).toBe(A);
    expect((await w.run(["rename", "docs", "Docs"])).code).toBe(0);
    expect(w.here[0]!.display_name).toBe("Docs");
    // A combined project is still found by its name, and the old `undo` form separates it too.
    expect((await w.runLine(undoOf(combined.stdout))).code).toBe(0);
    expect(w.here[1]!.merged_into).toBeUndefined();
    expect((await w.run(["combine", B, A])).code).toBe(0);
    expect((await w.run(["undo", B])).code).toBe(0);
    expect(w.here[1]!.merged_into).toBeUndefined();
  });

  test("separating a project that is not combined is refused, never read as done", async () => {
    const w = world();
    const r = await w.run(["separate", "docs"]);
    expect([r.code, r.stdout]).toEqual([1, ""]);
    expect(r.stderr).toStartWith("not_combined:");
  });

  test("archive's undo line brings back exactly the threads it took", async () => {
    const w = world();
    const archived = await w.run(["archive", "docs"]);
    expect(archived.code).toBe(0);
    expect((await w.runLine(undoOf(archived.stdout))).code).toBe(0);
    expect(w.sent.at(-1)!.body).toMatchObject({ resolved: false, threads: { resolved: ["msg_1", "msg_2"], read: ["msg_3"] } });
    expect(w.archived()).toEqual([]);
  });

  test("a name two projects share is refused with each id and computer; the id works", async () => {
    const w = world([{ id: C, name: "docs", root: "/Users/x/docs", threads: 4 }]);
    const r = await w.run(["rename", "docs", "Main"]);
    expect([r.code, r.stdout]).toEqual([1, ""]);
    expect(r.stderr).toStartWith("ambiguous:");
    expect(r.stderr).toContain(A);
    expect(r.stderr).toContain(`${C} on Mini`);
    expect((await w.run(["rename", A, "Main"])).code).toBe(0);
    // `name · Computer`, as the window shows it, is one project.
    expect((await w.run(["show", "docs · Mini", "--json"])).stdout).toContain(C);
  });

  test("a linked computer's project goes through the forward, and its refusal comes back in plain words", async () => {
    const w = world([{ id: C, name: "api", root: "/Users/x/api", threads: 1 }]);
    const r = await w.run(["rename", "api", "API"]);
    expect(w.sent.at(-1)!.path).toBe(`/api/inbox/m/${FAR}/projects/${C}/name`);
    expect([r.code, r.stdout]).toEqual([1, ""]);
    expect(r.stderr).toStartWith("not_yet_linked: Mini");
    const json = await w.run(["rename", "api", "API", "--computer", "Mini"], { json: true });
    expect(JSON.parse(json.stderr)).toMatchObject({ error: { code: "not_yet_linked" } });
    const nowhere = await w.run(["list", "--computer", "Laptop"]);
    expect(nowhere.stderr).toStartWith("computer_not_found:");
  });

  test("delete says what it removed and offers no undo", async () => {
    const w = world();
    const r = await w.run(["delete", "docs-site", "--json"], { json: true });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: true, deleted: true, undo: null, project: { id: B, threads: 1 } });
    expect(w.here.map((p) => p.id)).toEqual([A]);
  });

  test("bad usage exits 2 and sends nothing", async () => {
    const w = world();
    for (const argv of [["merge"], ["rename", "docs"], ["combine", "docs"], ["show", "docs", "extra"], ["list", "--force"], ["unarchive", "docs"]]) {
      const r = await w.run(argv);
      expect([argv.join(" "), r.code, r.stdout]).toEqual([argv.join(" "), 2, ""]);
    }
    expect(w.sent.filter((s) => s.body !== null)).toEqual([]);
  });
});
