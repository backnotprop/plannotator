/**
 * `plannotator inbox threads …` against a stand-in for the window's routes (no Inbox): what can regress is a name that
 * picks the wrong thread, a linked computer's thread changed on this one, an undo line that does not undo, a held
 * write read as a refusal (or as done there), and an error on stdout.
 */
import { describe, expect, test } from "bun:test";
import { runInboxCommand } from "./run";
import { untilOf } from "./threads";

const FAR = "ibx_far1";
const HERE = "ibx_here";

interface T {
  thread_id: string;
  subject: string;
  thread_name?: string | null;
  machine: string;
  pinned_at?: string | null;
  resolved_at?: string | null;
  section?: string;
}

function world(threads: T[], options: { farAway?: boolean } = {}) {
  const sent: { path: string; body: Record<string, unknown> | null }[] = [];
  const row = (t: T) => ({ thread_id: t.thread_id, subject: t.subject, thread_name: t.thread_name ?? null, project: { id: "prj_1", name: "api" }, section: t.section ?? "quiet", unread: false, resolved_at: t.resolved_at ?? null, pinned_at: t.pinned_at ?? null, questions: { open: 0 }, message_count: 2, last_at: "2026-12-15T10:00:00.000Z", machine: t.machine });
  const route = async (path: string, init?: { method?: string; body?: string }) => {
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    sent.push({ path, body });
    if (path === "/api/inbox/machines") return Response.json({ self: HERE, machines: [{ id: HERE, name: "Studio", self: true }, { id: FAR, name: "Mini", self: false }] });
    if (path.startsWith("/api/inbox/threads?")) return Response.json({ sections: [{ id: "quiet", threads: threads.map(row) }], tags: [] });
    const m = /^\/api\/inbox\/(?:m\/(ibx_\w+)\/)?threads\/([^/]+)\/(\w+)$/.exec(path);
    const t = threads.find((x) => x.thread_id === m?.[2] && x.machine === (m?.[1] ?? HERE));
    if (!m || !t) return Response.json({ error: "No such thread.", code: "thread_not_found" }, { status: 404 });
    // A linked computer that is away: the window's forward holds the write (202) and sends it when it is back.
    if (m[1] && options.farAway) return Response.json({ outbox: { state: "queued" }, machine: { state: "offline" } }, { status: 202 });
    if (m[3] === "pin") t.pinned_at = body!.pinned ? "2026-12-15T11:00:00.000Z" : null;
    if (m[3] === "name") t.thread_name = String(body!.name);
    return Response.json({ ok: true });
  };
  const run = async (argv: string[], json = false) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runInboxCommand("threads", argv, {
      json,
      self: "plannotator",
      route: async () => route,
      caller: () => ({ ok: true, by: { host: "codex", session: "s-1", name: "Codex" } }),
      out: (text) => void out.push(text),
      err: (text) => void err.push(text),
    });
    return { code, stdout: out.join(""), stderr: err.join("") };
  };
  const runLine = (line: string) => run(line.replace(/^plannotator inbox threads /, "").match(/'[^']*'|\S+/g)!.map((w) => w.replace(/^'|'$/g, "")));
  return { sent, run, runLine };
}

const undoOf = (stdout: string) => /To undo: (.*)$/m.exec(stdout)![1]!;

describe("threads by command", () => {
  test("a linked computer's thread, named '<name> on <computer>', is changed there, and its printed undo changes it back there", async () => {
    const threads: T[] = [
      { thread_id: "msg_here1", subject: "Release", machine: HERE },
      { thread_id: "msg_far1", subject: "Release", machine: FAR },
    ];
    const w = world(threads);
    // The bare name fits both: refused, naming each id.
    const both = await w.run(["pin", "Release"]);
    expect([both.code, both.stdout]).toEqual([1, ""]);
    expect(both.stderr).toContain("msg_here1");
    expect(both.stderr).toContain("msg_far1");
    const pinned = await w.run(["pin", "Release on Mini"]);
    expect(pinned.code).toBe(0);
    expect(w.sent.at(-1)!.path).toBe(`/api/inbox/m/${FAR}/threads/msg_far1/pin`);
    expect(threads[1]!.pinned_at).not.toBeNull();
    expect(threads[0]!.pinned_at ?? null).toBeNull();
    expect((await w.runLine(undoOf(pinned.stdout))).code).toBe(0);
    expect(threads[1]!.pinned_at).toBeNull();
    // --computer keeps to one computer, so the bare name fits one.
    expect((await w.run(["rename", "Release", "--computer", "Studio", "Notes"])).code).toBe(0);
    expect(threads[0]!.thread_name).toBe("Notes");
    expect(threads[1]!.thread_name ?? null).toBeNull();
  });

  test("rename is the agent's rename, and its undo gives the old name back", async () => {
    const threads: T[] = [{ thread_id: "msg_a", subject: "Old", thread_name: "Old name", machine: HERE }];
    const w = world(threads);
    const r = await w.run(["rename", "msg_a", "New", "name"]);
    expect(w.sent.at(-1)!.body).toMatchObject({ name: "New name", agent: { session: "s-1", host: "codex" } });
    expect((await w.runLine(undoOf(r.stdout))).code).toBe(0);
    expect(threads[0]!.thread_name).toBe("Old name");
  });

  test("a change to a linked computer that is away says it waits, not that it failed or that it is done", async () => {
    const w = world([{ thread_id: "msg_far1", subject: "Release", machine: FAR }], { farAway: true });
    const r = await w.run(["pin", "msg_far1"], true);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: true, held: "Mini", undo: "plannotator inbox threads unpin msg_far1" });
    const text = await w.run(["pin", "msg_far1"]);
    expect(text.stdout).toContain("Mini is away: this goes when it is back.");
  });

  test("list leaves archived threads out unless asked, and pages with --after", async () => {
    const threads: T[] = Array.from({ length: 25 }, (_, i) => ({ thread_id: `msg_${String(i).padStart(2, "0")}`, subject: `T${i}`, machine: i % 2 ? FAR : HERE }));
    threads[0]!.resolved_at = "2026-12-14T00:00:00.000Z";
    const w = world(threads);
    const first = JSON.parse((await w.run(["list"], true)).stdout);
    expect([first.total, first.threads.length, first.next]).toEqual([24, 20, 20]);
    const rest = JSON.parse((await w.run(["list", "--after", "20"], true)).stdout);
    expect([rest.threads.length, rest.next]).toEqual([4, null]);
    expect(JSON.parse((await w.run(["list", "--archived"], true)).stdout).total).toBe(25);
    expect(JSON.parse((await w.run(["list", "--computer", "Mini"], true)).stdout).threads.every((t: { computer: string }) => t.computer === "Mini")).toBe(true);
  });

  test("a snooze time in words is a time, and nonsense is bad usage with nothing sent", async () => {
    expect(untilOf("2h", Date.parse("2026-12-15T10:00:00.000Z"))).toBe("2026-12-15T12:00:00.000Z");
    const w = world([{ thread_id: "msg_a", subject: "A", machine: HERE }]);
    const r = await w.run(["snooze", "msg_a", "soonish"]);
    expect([r.code, r.stdout]).toEqual([2, ""]);
    expect(w.sent.some((s) => s.path.endsWith("/snooze"))).toBe(false);
  });
});
