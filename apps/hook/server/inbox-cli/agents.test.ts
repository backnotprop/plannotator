/**
 * `plannotator inbox agents|subagents …` against a stand-in for the window's routes (no Inbox): what can regress is a
 * loose name stopping the wrong agent, a linked computer's agent stopped on this one, a stop sent for an agent the
 * window offers no Stop on, an older or away computer read as done, the person's given name sent to an agent, and the
 * hidden subagents switch read as "no subagents".
 */
import { describe, expect, test } from "bun:test";
import { runInboxCommand } from "./run";

const FAR = "ibx_far1";
const HERE = "ibx_here";

interface A {
  id: string;
  session?: string;
  label?: string;
  host?: string;
  state?: "waiting" | "working" | "idle" | "ended";
  launch?: { run: string | null; started?: boolean };
  thread?: string;
  continues?: string[];
  model?: string;
}

function agentOf(a: A) {
  return {
    id: a.id,
    session: a.session ?? a.id,
    ...(a.continues ? { continues: a.continues } : {}),
    host: a.host ?? "claude-code",
    ...(a.label ? { label: a.label } : {}),
    project: { id: "prj_1", name: "api" },
    state: a.state ?? "working",
    waiting: a.state === "waiting" ? 1 : 0,
    live: a.state !== "ended",
    started_at: "2026-12-16T09:00:00.000Z",
    last_seen_at: "2026-12-16T10:00:00.000Z",
    ...(a.model ? { model: a.model, effort: "high" } : {}),
    ...(a.launch ? { launch: { id: a.id, thread_id: a.thread ?? `msg_${a.id}`, started: a.launch.started ?? true, run: a.launch.run } } : {}),
  };
}

type Far = "away" | "older" | "subagents_off";

/** New message's launch block on a computer, as its `sessions` read carries it (folders included, which choices never prints). */
const LAUNCH = {
  agents: [{ agent: "claude-code", name: "Claude Code", choices: { models: ["opus", "sonnet"], efforts: ["low", "high"], effort_word: "Effort" } }],
  projects: [{ id: "prj_1", name: "api", root: "/Users/ada/secret-api", exists: true }],
  not_ready: [{ agent: "codex", name: "Codex", code: "not_signed_in" }],
  start_in: { default: "inbox", places: [{ id: "orca", agents: ["claude-code"], here: true }] },
};

const sub = (key: string, state: string, can: string[] = ["tell", "stop"]) => ({ key, session: key.split(".")[0], id: key.split(".")[1], name: `Explore ${key}`, state, started_at: 1_765_000_000_000, steps: 3, doing: { label: "Read", detail: "src/a.ts" }, can });

function world(here: A[], far: A[], options: { far?: Far; subagents?: Record<string, unknown>[]; givenName?: string; delivered?: boolean } = {}) {
  const sent: { path: string; body: Record<string, unknown> | null }[] = [];
  const rows = [...here, ...far].flatMap((a, i) => (a.thread ? [{ thread_id: a.thread, subject: `Thread ${i}`, thread_name: `Thread of ${a.label ?? a.id}`, project: { id: "prj_1", name: "api" }, section: "quiet", unread: false, resolved_at: null, tags: [], questions: { open: 0 }, message_count: 1, last_at: "2026-12-16T10:00:00.000Z", machine: far.includes(a) ? FAR : HERE }] : []));
  const route = async (path: string, init?: { method?: string; body?: string }) => {
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    sent.push({ path, body });
    if (path === "/api/inbox/machines") return Response.json({ self: HERE, machines: [{ id: HERE, name: "Studio", self: true }, { id: FAR, name: "Mini", self: false, state: options.far === "away" ? "offline" : "online", marks: ["subagents", "command-by"] }] });
    if (path.startsWith("/api/inbox/threads?")) {
      // The person's given name for an agent lives in `faces`: display only, never for an agent.
      const faces = options.givenName ? { faces: { [here[0]!.id]: { face: "agent", sessions: [], name: options.givenName } } } : {};
      return Response.json({ sections: [{ id: "quiet", threads: rows }], tags: [], agents: [{ agents: here.map(agentOf), total: here.length, ended_today: 0, ...faces }, { machine: FAR, agents: far.map(agentOf), total: far.length, ended_today: 0 }] });
    }
    const launch = /^\/api\/inbox\/(?:m\/(ibx_\w+)\/)?launch\/([^/]+)\/(stop|retry)$/.exec(path);
    if (launch?.[1] && options.far === "older") return Response.json({ error: "Only a press in the Inbox window there.", code: "window_only" }, { status: 403 });
    if (launch?.[1] && options.far === "away") return Response.json({ error: "Mini cannot be reached now.", code: "machine_offline" }, { status: 503 });
    if (launch) return Response.json({ run: launch[3] === "stop" ? { state: "stopped" } : { state: "starting" } });
    const subs = /^\/api\/inbox\/(?:m\/(ibx_\w+)\/)?threads\/([^/?]+)\/subagents(\/stop)?/.exec(path);
    if (subs && (options.far === "subagents_off" ? !!subs[1] : !options.subagents)) return Response.json({ error: "Not found", code: "not_found" }, { status: 404 });
    if (subs?.[3]) return Response.json({ ok: true });
    if (subs) return Response.json({ subagents: options.subagents, more_finished: 2, open: null, work: null, now: 0 });
    const told = /^\/api\/inbox\/(?:m\/ibx_\w+\/)?threads\/([^/]+)\/tell$/.exec(path);
    if (told) return Response.json({ message: { id: "msg_note", thread_id: told[1] }, to: body?.to ?? null });
    const sessions = /^\/api\/inbox\/(?:m\/(ibx_\w+)\/)?sessions$/.exec(path);
    if (sessions) return sessions[1] && options.far === "away" ? Response.json({ error: "Mini cannot be reached now.", code: "machine_offline" }, { status: 503 }) : Response.json({ projects: [], launch: LAUNCH, home: "/Users/ada" });
    const messages = options.delivered === undefined ? {} : { messages: [{ id: "msg_note", delivery: options.delivered ? { at: "2026-12-16T10:01:00.000Z" } : null }] };
    if (/\/threads\/[^/]+(\/steps)?$/.test(path)) return Response.json(path.endsWith("/steps") ? { steps: [] } : { thread: { run: null, ...messages } });
    return Response.json({ error: "No such route.", code: "not_found" }, { status: 404 });
  };
  const run = async (noun: string, argv: string[], json = true) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runInboxCommand(noun, argv, {
      json,
      self: "plannotator",
      route: async () => route,
      caller: () => ({ ok: true, by: { host: "codex", session: "s-1", name: "Codex" } }),
      out: (text) => void out.push(text),
      err: (text) => void err.push(text),
    });
    return { code, json: json && out.length ? JSON.parse(out.join("")) : null, stdout: out.join(""), stderr: err.join("") };
  };
  const posts = () => sent.filter((s) => s.body !== null);
  return { sent, posts, run };
}

describe("agents by command", () => {
  test("message: a note into its thread for that agent, with the caller and --key; never to itself; an Inbox that would read it as the person's is refused", async () => {
    const w = world([{ id: "launch_a", session: "ses_a", label: "Docs bot", thread: "msg_a", launch: { run: null } }, { id: "s-1", label: "Me", thread: "msg_me" }], [{ id: "launch_c", label: "Release", thread: "msg_c", launch: { run: "working" } }]);
    const sent = await w.run("agents", ["message", "Docs bot", "Use", "the", "v2", "API.", "--key", "k-7"]);
    expect([sent.code, sent.stderr]).toEqual([0, ""]);
    expect(w.posts().at(-1)).toEqual({ path: "/api/inbox/threads/msg_a/tell", body: { body: "Use the v2 API.", to: { host: "claude-code", session: "ses_a" }, idempotency_key: "k-7", by: { host: "codex", session: "s-1", name: "Codex" } } });
    const posted = w.posts().length;
    const own = await w.run("agents", ["message", "s-1", "Hello me."]);
    expect([own.code, JSON.parse(own.stderr).error.code]).toEqual([1, "own_session"]);
    // Mini's Inbox has no `agent-command`: it would store the words as the person's own, so nothing is sent there.
    const older = await w.run("agents", ["message", "Release on Mini", "Ship it."]);
    expect([older.code, JSON.parse(older.stderr).error.code]).toEqual([1, "update_needed"]);
    const start = await w.run("agents", ["start", "Go.", "--thread", "msg_c"]);
    expect([start.code, JSON.parse(start.stderr).error.code]).toEqual([1, "update_needed"]);
    expect(w.posts().length).toBe(posted);
  });

  test("start: --project with --agent, or --thread without the agent choices", async () => {
    const w = world([{ id: "launch_a", label: "Docs bot", thread: "msg_a", launch: { run: null } }], []);
    for (const argv of [["start", "Go."], ["start", "Go.", "--project", "api"], ["start", "Go.", "--thread", "msg_a", "--model", "opus"], ["start", "--thread", "msg_a"]]) {
      expect((await w.run("agents", argv)).code).not.toBe(0);
    }
    expect(w.posts()).toEqual([]);
  });

  test("list: both computers' agents, most pressing first, paged; the person's given name is never printed", async () => {
    const w = world(
      [{ id: "launch_a", label: "Docs bot", state: "idle", launch: { run: null }, thread: "msg_a", model: "opus" }, { id: "ses_b", state: "ended" }],
      [{ id: "launch_c", label: "Release", state: "waiting", launch: { run: "working" }, thread: "msg_c" }],
      { givenName: "My secret pet name" },
    );
    const page = await w.run("agents", ["list", "--limit", "2"]);
    expect(page.code).toBe(0);
    expect(page.json.agents.map((a: { id: string }) => a.id)).toEqual(["launch_c", "launch_a"]);
    expect(page.json).toMatchObject({ total: 3, next: 2, counts: { waiting: 1, idle: 1, ended: 1 } });
    expect(page.json.agents[0]).toMatchObject({ computer: "Mini", thread: { id: "msg_c", name: "Thread of Release" }, run: "working", can: ["stop"] });
    expect(page.json.agents[1]).toMatchObject({ name: "Docs bot", model: "opus", effort: "high", computer: "Studio" });
    const text = await w.run("agents", ["list", "--all"], false);
    expect(text.stdout).not.toContain("pet name");
    expect(text.stdout).toContain("launch_c  Release  (api · Mini)  waiting");
    expect((await w.run("agents", ["list", "--computer", "Mini"])).json.total).toBe(1);
    expect((await w.run("agents", ["list", "--state", "ended"])).json.agents.map((a: { id: string }) => a.id)).toEqual(["ses_b"]);
  });

  test("stop names one agent exactly: a name on two computers is refused, part of a name names none, a session it had names it", async () => {
    const w = world([{ id: "launch_a", label: "Release", launch: { run: "working" }, continues: ["ses_old"] }], [{ id: "launch_c", label: "Release", launch: { run: "working" } }]);
    const both = await w.run("agents", ["stop", "Release"]);
    expect([both.code, both.json]).toEqual([1, null]);
    expect(JSON.parse(both.stderr).error).toMatchObject({ code: "ambiguous" });
    expect(JSON.parse(both.stderr).error.message).toContain("launch_a");
    expect(JSON.parse(both.stderr).error.message).toContain("launch_c");
    expect(JSON.parse((await w.run("agents", ["stop", "Rele"])).stderr).error.code).toBe("agent_not_found");
    expect(w.posts()).toEqual([]);

    // Its earlier session names it; the stop goes to this computer's launch route with the caller.
    const mine = await w.run("agents", ["stop", "ses_old"]);
    expect(mine.code).toBe(0);
    expect(mine.json).toMatchObject({ ok: true, agent: { id: "launch_a", run: "stopped" }, by: null });
    expect(w.posts().map((p) => p.path)).toEqual(["/api/inbox/launch/launch_a/stop"]);
    expect(w.posts()[0]!.body).toMatchObject({ by: { host: "codex", session: "s-1" } });

    // `<name> on <computer>`: the linked computer's, through its forward, with a key.
    expect((await w.run("agents", ["stop", "Release on Mini"])).code).toBe(0);
    expect(w.posts()[1]!.path).toBe(`/api/inbox/m/${FAR}/launch/launch_c/stop`);
    expect(typeof w.posts()[1]!.body!.idempotency_key).toBe("string");
  });

  test("nothing is sent for an agent the window offers no Stop or Try again on", async () => {
    const w = world([{ id: "ses_live", label: "Shell agent" }, { id: "launch_s", label: "Stopped one", launch: { run: "stopped" } }, { id: "launch_w", label: "Working", launch: { run: "working" } }], []);
    const notOurs = await w.run("agents", ["stop", "ses_live"]);
    expect([notOurs.code, JSON.parse(notOurs.stderr).error.code]).toEqual([1, "not_launched"]);
    const again = await w.run("agents", ["stop", "launch_s"]);
    expect([again.code, again.json.changed]).toEqual([0, false]);
    const resume = await w.run("agents", ["resume", "launch_s"]);
    expect([resume.code, JSON.parse(resume.stderr).error.code]).toEqual([1, "no_try_again"]);
    // A stopped one: the window starts it again only with a message, and the refusal hands over that command.
    expect(JSON.parse(resume.stderr).error.message).toContain("plannotator inbox agents message launch_s ");
    expect(JSON.parse((await w.run("agents", ["resume", "launch_w"])).stderr).error.code).toBe("no_try_again");
    expect(w.posts()).toEqual([]);
  });

  test("Try again on a failed start goes to its retry route", async () => {
    const w = world([{ id: "launch_f", label: "Failed", launch: { run: "failed" } }], []);
    const r = await w.run("agents", ["resume", "launch_f"]);
    expect([r.code, r.json.agent.run]).toEqual([0, "starting"]);
    expect(w.posts().map((p) => p.path)).toEqual(["/api/inbox/launch/launch_f/retry"]);
  });

  test("a linked computer that is away refuses at once, nothing waits; an older one gets one sentence to update", async () => {
    const away = world([], [{ id: "launch_c", label: "Release", launch: { run: "working" } }], { far: "away" });
    const r = await away.run("agents", ["stop", "launch_c"]);
    expect([r.code, r.json]).toEqual([1, null]);
    expect(JSON.parse(r.stderr).error).toMatchObject({ code: "machine_offline" });
    expect(JSON.parse(r.stderr).error.message).toContain("it does not wait for Mini. Run this again when Mini is back");

    const older = world([], [{ id: "launch_c", label: "Release", launch: { run: "working" } }], { far: "older" });
    const o = await older.run("agents", ["stop", "launch_c"], false);
    expect([o.code, o.stdout]).toEqual([1, ""]);
    expect(o.stderr).toStartWith("update_needed: Won't go until Plannotator on Mini is updated (it has ");
    expect(o.stderr).toContain("run this again then: plannotator inbox agents stop launch_c");
  });
});

describe("subagents by command", () => {
  test("off on the thread's computer: said so, never 'no subagents', and nothing is stopped", async () => {
    const w = world([{ id: "launch_a", launch: { run: "working" }, thread: "msg_a" }], []);
    const list = await w.run("subagents", ["list", "msg_a"]);
    expect([list.code, JSON.parse(list.stderr).error.code]).toEqual([1, "subagents_off"]);
    const stop = await w.run("subagents", ["stop", "msg_a", "s.1"]);
    expect([stop.code, JSON.parse(stop.stderr).error.code]).toEqual([1, "subagents_off"]);
    expect(w.posts()).toEqual([]);
  });

  test("list shows what each is doing; stop takes one by key, on the thread's computer, only while it is at work", async () => {
    const subagents = [sub("s.done", "done"), sub("s.work", "working"), sub("s.old", "working", ["tell"])];
    const w = world([], [{ id: "launch_c", launch: { run: "working" }, thread: "msg_c" }], { subagents });
    const list = await w.run("subagents", ["list", "msg_c"]);
    expect(list.json.subagents.map((s: { key: string }) => s.key)).toEqual(["s.work", "s.old", "s.done"]);
    expect(list.json.subagents[0]).toMatchObject({ doing: "Read: src/a.ts", can_stop: true });
    expect(list.json.more_finished).toBe(2);
    expect(JSON.parse((await w.run("subagents", ["stop", "msg_c", "s.done"])).stderr).error.code).toBe("not_stoppable");
    expect(JSON.parse((await w.run("subagents", ["stop", "msg_c", "s.old"])).stderr).error.code).toBe("not_stoppable");
    expect(w.posts()).toEqual([]);
    const stopped = await w.run("subagents", ["stop", "msg_c", "s.work"]);
    expect(stopped.code).toBe(0);
    expect(w.posts().map((p) => [p.path, p.body!.key])).toEqual([[`/api/inbox/m/${FAR}/threads/msg_c/subagents/stop`, "s.work"]]);
  });
});

describe("what agents can be started with, and whether words arrived", () => {
  test("choices: each computer's agents with their models, efforts and places, and what cannot start now; never a folder", async () => {
    const w = world([], []);
    const r = await w.run("agents", ["choices"]);
    expect(r.code).toBe(0);
    expect(r.json.computers.map((c: { computer: string }) => c.computer)).toEqual(["Studio", "Mini"]);
    expect(r.json.computers[1]).toMatchObject({ answered: true, agents: [{ agent: "claude-code", models: ["opus", "sonnet"], efforts: ["low", "high"] }], not_ready: [{ agent: "codex" }], in: { default: "inbox", values: ["inbox", "orca"] } });
    expect(w.sent.some((x) => x.path === `/api/inbox/m/${FAR}/sessions`)).toBe(true);
    const text = await w.run("agents", ["choices", "--computer", "Mini"], false);
    expect(text.stdout).toContain("--agent claude-code");
    expect(`${r.stdout}${text.stdout}${JSON.stringify(r.json)}`).not.toContain("secret-api");
    const away = await world([], [], { far: "away" }).run("agents", ["choices"]);
    expect(away.json.computers[1]).toMatchObject({ computer: "Mini", answered: false, agents: [] });
  });

  test("a message says whether its agent has it yet, as the thread's delivery line does", async () => {
    const agents = [{ id: "launch_a", session: "ses_a", label: "Docs bot", thread: "msg_a", launch: { run: null } }];
    const delivered = await world(agents, [], { delivered: true }).run("agents", ["message", "Docs bot", "Use v2."]);
    expect([delivered.code, delivered.json.delivery]).toEqual([0, { state: "delivered", at: "2026-12-16T10:01:00.000Z" }]);
    const waiting = await world(agents, [], { delivered: false }).run("agents", ["message", "Docs bot", "Use v2."]);
    expect([waiting.code, waiting.json.delivery]).toEqual([0, { state: "waiting", at: null }]);
  });

  test("subagents takes an agent for its thread", async () => {
    const w = world([], [{ id: "launch_c", label: "Release", launch: { run: "working" }, thread: "msg_c" }], { subagents: [sub("s.work", "working")] });
    const list = await w.run("subagents", ["list", "launch_c"]);
    expect([list.code, list.json.thread.id]).toEqual([0, "msg_c"]);
    expect(w.sent.some((x) => x.path === `/api/inbox/m/${FAR}/threads/msg_c/subagents`)).toBe(true);
    const none = await w.run("subagents", ["list", "nobody"]);
    expect(JSON.parse(none.stderr).error.code).toBe("thread_not_found");
  });
});
