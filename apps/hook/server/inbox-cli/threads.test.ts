/**
 * `plannotator inbox threads …` against a stand-in for the window's routes (no Inbox): what can regress is a name that
 * picks the wrong thread, a linked computer's thread changed on this one, an undo line that does not undo, a held
 * write read as a refusal (or as done there), and an error on stdout.
 */
import { describe, expect, test } from "bun:test";
import { runInboxCommand } from "./run";
import { THREAD_COMMANDS, untilOf } from "./threads";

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
  tags?: string[];
  priority?: boolean;
  read_at?: string | null;
}

/** What the linked computer's side answers a write: held while away, a delete refused while away, gone there, or older there. */
type Far = "away" | "gone" | "older";

function world(threads: T[], options: { far?: Far; dropPosts?: boolean; farMarks?: string[]; by?: Record<string, string | true> | null } = {}) {
  const sent: { path: string; body: Record<string, unknown> | null }[] = [];
  const row = (t: T) => ({ thread_id: t.thread_id, subject: t.subject, thread_name: t.thread_name ?? null, project: { id: "prj_1", name: "api" }, section: t.section ?? "quiet", unread: false, resolved_at: t.resolved_at ?? null, pinned_at: t.pinned_at ?? null, read_at: t.read_at ?? null, ...(t.priority ? { priority: { kind: "person", at: "2026-12-15T09:00:00.000Z" } } : {}), tags: t.tags ?? [], questions: { open: 0 }, message_count: 2, last_at: "2026-12-15T10:00:00.000Z", machine: t.machine });
  const route = async (path: string, init?: { method?: string; body?: string }) => {
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    sent.push({ path, body });
    if (path === "/api/inbox/machines") return Response.json({ self: HERE, machines: [{ id: HERE, name: "Studio", self: true }, { id: FAR, name: "Mini", self: false, ...(options.farMarks ? { marks: options.farMarks } : {}) }] });
    if (path.startsWith("/api/inbox/threads?")) return Response.json({ sections: [{ id: "quiet", threads: threads.map(row) }], tags: [{ id: "ini_rel", name: "release" }] });
    // The connection drops after the write was sent: whether it was made is not known here.
    if (body && options.dropPosts) throw new Error("socket hang up");
    const m = /^\/api\/inbox\/(?:m\/(ibx_\w+)\/)?threads\/([^/]+)\/([\w-]+)$/.exec(path);
    if (m?.[1] && options.far === "older") return Response.json({ error: "This isn't available from another computer.", code: "device_route_not_found" }, { status: 404 });
    if (m?.[1] && options.far === "gone") return Response.json({ error: `No thread ${m[2]}.`, code: "thread_not_found" }, { status: 404 });
    const t = threads.find((x) => x.thread_id === m?.[2] && x.machine === (m?.[1] ?? HERE));
    if (!m || !t) return Response.json({ error: "No such thread.", code: "thread_not_found" }, { status: 404 });
    // A linked computer that is asleep: the forward refuses a command's delete at once (sent now or not at all) and holds
    // every other write (202), sending it when that computer is back.
    if (m[1] && options.far === "away" && m[3] === "delete") return Response.json({ error: "Mini cannot be reached now.", code: "machine_offline" }, { status: 503 });
    if (m[1] && options.far === "away") return Response.json({ outbox: { state: "queued" }, machine: { state: "offline" } }, { status: 202 });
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
      caller: () => ({ ok: true, by: options.by === undefined ? { host: "codex", session: "s-1", name: "Codex" } : options.by }),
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

  test("a change by command to a linked computer too old to record who did it is refused, nothing sent, whatever its by says", async () => {
    const threads: T[] = [{ thread_id: "msg_far", subject: "Far", machine: FAR }];
    const older = world(threads, { farMarks: ["priority", "remove-agent"] });
    for (const argv of [["remove-agent", "msg_far", "ses_hooks"], ["priority", "msg_far"]]) {
      const r = await older.run(argv);
      expect([r.code, r.stdout]).toEqual([1, ""]);
      expect(r.stderr).toStartWith("update_needed: ");
      expect(r.stderr).toContain("Won't go until Plannotator on Mini is updated");
    }
    expect(older.sent.filter((s) => s.body)).toEqual([]);
    // A `by` that claims the person, or names no one, is a command's all the same: refused there too.
    for (const by of [{ person: true }, {}] as Record<string, string | true>[]) {
      const posing = world(threads, { farMarks: ["priority", "remove-agent"], by });
      expect((await posing.run(["remove-agent", "msg_far", "ses_hooks"])).stderr).toStartWith("update_needed: ");
      expect(posing.sent.filter((s) => s.body)).toEqual([]);
    }
    // One that records it takes the agent's.
    const current = world(threads, { farMarks: ["priority", "remove-agent", "command-by"] });
    expect((await current.run(["remove-agent", "msg_far", "ses_hooks"])).code).toBe(0);
  });

  test("a shell's rename carries who ran it and the name it saw", async () => {
    const threads: T[] = [{ thread_id: "msg_a", subject: "Old", thread_name: "Old name", machine: HERE }];
    const w = world(threads, { by: { terminal: true } });
    expect((await w.run(["rename", "msg_a", "New"])).code).toBe(0);
    expect(w.sent.at(-1)!.body).toEqual({ name: "New", was: "Old name", agent: { session: null, host: null }, by: { terminal: true } });
  });

  test("a change to a linked computer that is asleep says first that it waits, and its JSON never says it is done", async () => {
    const w = world([{ thread_id: "msg_far1", subject: "Release", machine: FAR }], { far: "away" });
    const r = await w.run(["pin", "msg_far1"], true);
    expect(r.code).toBe(0);
    const json = JSON.parse(r.stdout);
    expect(json).toMatchObject({ waiting_for: "Mini", undo: "plannotator inbox threads unpin msg_far1", thread: { pinned: false } });
    expect(json.ok).toBeUndefined();
    const text = await w.run(["pin", "msg_far1"]);
    expect(text.stdout.startsWith("Waits and goes when Mini is back.")).toBe(true);
    expect(text.stdout).not.toContain("Pinned");
  });

  test("a delete of a linked computer's thread while it is asleep is refused, not said to be done", async () => {
    const w = world([{ thread_id: "msg_far1", subject: "Release", machine: FAR }], { far: "away" });
    const r = await w.run(["delete", "msg_far1"]);
    expect([r.code, r.stdout]).toEqual([1, ""]);
    expect(r.stderr).toContain("machine_offline: Nothing was deleted: it does not wait for Mini. Run this again when Mini is back: plannotator inbox threads delete msg_far1.");
  });

  test("a change on a linked thread gone there says it is gone; an older Inbox there says it is older", async () => {
    const gone = await world([{ thread_id: "msg_far1", subject: "Release", machine: FAR }], { far: "gone" }).run(["pin", "msg_far1"]);
    expect([gone.code, gone.stderr.split(":")[0]]).toEqual([1, "gone"]);
    const older = await world([{ thread_id: "msg_far1", subject: "Release", machine: FAR }], { far: "older" }).run(["pin", "msg_far1"]);
    expect([older.code, older.stderr.split(":")[0]]).toEqual([1, "update_needed"]);
    expect(older.stderr).toContain("run this again then: plannotator inbox threads pin msg_far1");
  });

  test("a change that would change nothing sends nothing and prints no undo, here and on a linked computer", async () => {
    for (const machine of [HERE, FAR]) {
      const threads: T[] = [
        { thread_id: "msg_open", subject: "Open", machine },
        { thread_id: "msg_pinned", subject: "Pinned", machine, pinned_at: "2026-12-15T09:00:00.000Z", tags: ["ini_rel"], priority: true, read_at: "2026-12-15T09:00:00.000Z" },
      ];
      const w = world(threads);
      for (const argv of [["unarchive", "msg_open"], ["unpin", "msg_open"], ["unsnooze", "msg_open"], ["untag", "msg_open", "release"], ["read", "msg_open", "--undo"], ["pin", "msg_pinned"], ["tag", "msg_pinned", "Release"], ["read", "msg_pinned"]]) {
        const r = await w.run(argv, true);
        expect([argv.join(" "), r.code, JSON.parse(r.stdout).undo, JSON.parse(r.stdout).changed]).toEqual([argv.join(" "), 0, null, false]);
        expect((await w.run(argv)).stdout).toMatch(/ is (already|not) /);
      }
      expect(w.sent.filter((s) => s.body !== null)).toEqual([]);
    }
  });

  test("a change cut off on its way is sent once and the answer says it may have been made", async () => {
    const w = world([{ thread_id: "msg_a", subject: "A", machine: FAR }], { dropPosts: true });
    const r = await w.run(["pin", "msg_a"]);
    expect([r.code, r.stdout]).toEqual([1, ""]);
    expect(r.stderr).toContain("It may have been made");
    expect(w.sent.filter((s) => s.body !== null).length).toBe(1);
  });

  test("the undo of a rename of a thread that had no name gives back the title it showed", async () => {
    const threads: T[] = [{ thread_id: "msg_a", subject: "Flaky login test", thread_name: null, machine: HERE }];
    const w = world(threads);
    const r = await w.run(["rename", "msg_a", "Login"]);
    expect(undoOf(r.stdout)).toBe("plannotator inbox threads rename msg_a 'Flaky login test'");
    // A subject too long to be a name: no undo line that would be refused.
    threads.push({ thread_id: "msg_b", subject: "x".repeat(150), thread_name: null, machine: HERE });
    expect((await w.run(["rename", "msg_b", "Short"])).stdout).not.toContain("To undo");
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

  test("a snooze time is a length or a date and time; anything else is bad usage with examples and nothing sent", async () => {
    expect(untilOf("2h", Date.parse("2026-12-15T10:00:00.000Z"))).toBe("2026-12-15T12:00:00.000Z");
    expect(untilOf("2026-12-20 9:30")).toBe(new Date(2026, 11, 20, 9, 30).toISOString());
    expect(untilOf("2026-12-20")).toBe(new Date(2026, 11, 20).toISOString());
    expect(untilOf("2026-12-20T09:00:00Z")).toBe("2026-12-20T09:00:00.000Z");
    const w = world([{ thread_id: "msg_a", subject: "A", machine: HERE }]);
    // "1" is year 2001 to Date.parse; "0m" is now.
    for (const when of ["soonish", "1", "0m", "Dec 20"]) {
      const r = await w.run(["snooze", "msg_a", when]);
      expect([when, r.code, r.stdout]).toEqual([when, 2, ""]);
      expect(r.stderr).toContain("2h");
    }
    expect(w.sent.some((s) => s.path.endsWith("/snooze"))).toBe(false);
  });
});

test("with the Priority ranking on, an agent's priority is sent as its item, and never to a computer that would keep it as the person's", async () => {
  const command = THREAD_COMMANDS.find((c) => c.verb === "priority")!;
  const sent: unknown[] = [];
  const run = (word: string, marks: string[]) => {
    const ref = { row: { thread_id: "msg_far1", subject: "Release", project: { name: "api" }, questions: {}, section: "quiet" }, tags: [], computer: { id: FAR, name: "Mini", self: false, marks } };
    const ctx = { self: "plannotator", again: "again", by: { host: "codex" }, post: async (_ref: unknown, body: unknown) => (sent.push(body), {}) };
    return command.run({ refs: [ref], words: [word], flags: new Map([["--urgency", "high"], ["--blocks", "docs; deploy"]]) } as never, ctx as never);
  };
  await run("on", ["priority-items", "ranking"]);
  await run("off", ["priority-items", "ranking"]);
  expect(sent).toEqual([{ item: true, priority: { urgency: "high", blocks: ["docs", "deploy"] } }, { item: true, priority: false }]);
  const bare = { row: { thread_id: "msg_1", subject: "Release", project: { name: "api" }, questions: {}, section: "waiting" }, tags: [], computer: { id: FAR, name: "Studio", self: true } };
  await command.run({ refs: [bare], words: ["on"], flags: new Map() } as never, { self: "plannotator", again: "again", by: null, post: async (_ref: unknown, body: unknown) => (sent.push(body), {}) } as never);
  expect(sent.pop()).toEqual({ item: true, priority: {} });
  await expect(run("off", ["priority", "command-by"])).rejects.toThrow();
  expect(sent).toHaveLength(2);
});

test("a re-rank by command on an older linked computer sends every field, and nothing when its item cannot be read", async () => {
  const command = THREAD_COMMANDS.find((c) => c.verb === "priority")!;
  const sent: any[] = [];
  const was = { thread_id: "msg_far1", why: "Codex waits", urgency: "high", blocks: ["docs"], blocked_by: ["the audit"], by: { session: "ses_b" } };
  const run = (word: string, marks: string[], list: () => Record<string, unknown>, flags: [string, string][] = [["--urgency", "urgent"]]) => {
    const ref = { row: { thread_id: "msg_far1", subject: "Release", project: { name: "api" }, questions: {}, section: "quiet" }, tags: [], computer: { id: FAR, name: "Mini", self: false, marks, version: "0.29.51" } };
    const ctx = { self: "plannotator", again: "again", by: { host: "codex", session: "ses_a" }, tool: async () => list(), post: async (_ref: unknown, body: any) => (sent.push(body.priority), {}) };
    return command.run({ refs: [ref], words: [word], flags: new Map(flags) } as never, ctx as never);
  };
  const older = ["priority", "priority-items"];
  await run("on", older, () => ({ priority: [was] }));
  await run("on", older, () => ({ priority: [], not_read: ["ibx_other"] }));
  await run("on", [...older, "ranking"], () => ({ priority: [was] }));
  expect(sent).toEqual([{ why: "Codex waits", urgency: "urgent", blocks: ["docs"], blocked_by: ["the audit"] }, { urgency: "urgent" }, { urgency: "urgent" }]);

  for (const unread of [() => ({ priority: [], not_read: [FAR] }), () => { throw new Error("asleep"); }]) await expect(run("on", older, unread)).rejects.toMatchObject({ refusal: { code: "update_needed" } });
  await expect(run("off", older, () => ({ priority: [was] }))).rejects.toMatchObject({ refusal: { code: "priority_not_yours" } });
  expect(sent).toHaveLength(3);
});
