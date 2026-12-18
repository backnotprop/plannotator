/**
 * The coordinator's verbs that run threads (inbox-coordinator-run.ts), through its commands' route as the Inbox calls
 * it, over a real file store in a temp data dir; New message's start and the store's note are stand-ins that record
 * what they were handed. What regresses if one fails: a start that sets where it runs or its permission mode, starts
 * in a folder its agent does not trust, or is refused for how many or how often; an adopted thread counted as a
 * start; a tell that reads as the person's or goes to another session; an adopt
 * of a ghost, another computer's thread, a coordinator's chat or another coordinator's thread; a write to a thread
 * not on its own live list; any of it answering while off, through a device door or to a session not the chat's owner.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxComposeProject, InboxLaunchRecord, InboxMessage, InboxStartInPlace } from "@plannotator/core/inbox-types";
import { isInboxNote } from "@plannotator/core/inbox-types";
import { startInTakes } from "./inbox-launch-start-in";
import { coordinatorWakeOf } from "@plannotator/shared/inbox/coordinator-words";
import { inboxWakeText } from "@plannotator/shared/inbox/connection";
import * as modContract from "../../apps/hook/hooks/mod/inbox-contract";
import { codexWakeText } from "./inbox-codex-wake";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { createCoordinatorAgentRoute, INBOX_COORDINATOR_AGENT_ROUTE } from "./inbox-coordinator-agent";
import { oneAgentEach } from "../../tests/helpers/thread-agents";
import { createCoordinatorRun, COORDINATOR_RUN_LIMITS, type CoordinatorRunDeps } from "./inbox-coordinator-run";
import { createInboxCoordinators } from "./inbox-coordinators";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const T0 = Date.parse("2026-12-03T12:00:00Z");
const root = (id: string, extra: Partial<InboxMessage> = {}) => ({ id, thread_id: id, project_id: "prj_h", author: { kind: "person" }, body: "x", subject: null, thread_name: `Thread ${id}`, created_at: new Date(T0).toISOString(), ...extra }) as unknown as InboxMessage;

// The launch engine's `startsIn`: the real pair rule, with Codex the one kind without a Rex tab command (as its host).
const startsIn = (place: InboxStartInPlace, agent: string) => startInTakes(place, { agent, rexCommand: agent === "codex" ? undefined : ["run"] });

const SELF = "ibx_01JZSTVD10000000000000000A";
const LINKED = "ibx_01JZSTVD10000000000000000B";

function setup(opts: { on?: boolean; untrusted?: boolean; trusts?: (agent: string, folder: string) => boolean; offered?: (agent: string) => boolean; projectRootOf?: (folder: string) => Promise<string | null>; fromLinked?: CoordinatorRunDeps["fromLinked"] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-coordinator-run-"));
  dirs.push(dir);
  const state: { on: boolean; now: number; n: number; gate: Promise<void> | null; fail: boolean } = { on: opts.on ?? true, now: T0, n: 0, gate: null, fail: false };
  const coordinators = createInboxCoordinators(dir);
  const mine = coordinators.make({ thread_id: "msg_chat", name: "Release week" });
  const other = coordinators.make({ thread_id: "msg_chat2", name: null });
  coordinators.add(other.id, { thread_id: "msg_theirs", how: "adopted", from_message_id: null });
  const roots: Record<string, InboxMessage> = {
    msg_chat: root("msg_chat"),
    msg_chat2: root("msg_chat2"),
    msg_theirs: root("msg_theirs"),
    msg_flaky: root("msg_flaky", { thread_name: "Flaky checkout tests" }),
    msg_ghost: root("msg_ghost", { ghost_of: "msg_flaky" }),
  };
  const started: { body: Record<string, unknown>; note: unknown }[] = [];
  const told: { thread: string; input: Record<string, unknown> }[] = [];
  const owners: Record<string, { host: string; session: string }> = { msg_chat: { host: "claude-code", session: "ses_coord" }, msg_chat2: { host: "codex", session: "ses_coord2" }, msg_flaky: { host: "codex", session: "ses_flaky" }, msg_theirs: { host: "pi", session: "ses_theirs" } };
  // New message's To list: the running sessions by project, as `sessionsModel` groups them (a cloud agent under its home).
  const live = (session: string, host: string, label?: string) => ({ session, host, started_at: new Date(T0).toISOString(), last_seen_at: new Date(T0).toISOString(), busy: false, idle_since: null, last_thread: null, ...(label ? { label } : {}) });
  const sessions: InboxComposeProject[] = [
    { project: { id: "prj_l", name: "ledger", root: "/work/ledger" }, sessions: [live("ses_coord", "claude-code"), live("ses_ledger", "codex"), live("ses_theirs", "pi")] },
    { project: { id: "prj_h", name: "harbor", root: "/work/harbor" }, sessions: [live("ses_coord2", "codex"), live("ses_harbor", "pi")] },
    { project: { id: "prj_g", name: "Grok helper", root: "/data/cloud/grok" }, sessions: [live("cloud.3f9a1c2b7d4e", "cloud-grok", "Grok helper")] },
    { project: { id: null, name: "scratch", root: "/tmp/scratch" }, sessions: [live("ses_loose", "opencode")] },
  ];
  const keys = new Map<string, string>();
  const run = createCoordinatorRun({
    coordinators,
    root: (id) => roots[id] ?? null,
    threadOwner: (id) => owners[id] ?? null,
    agents: oneAgentEach((id) => owners[id] ?? null),
    handedOn: () => false,
    projects: () => [{ id: "prj_l", name: "ledger", root: "/work/ledger" }, { id: "prj_h", name: "harbor", root: "/work/harbor" }],
    trusts: opts.trusts ?? (() => !opts.untrusted),
    selfId: () => SELF,
    ...(opts.offered ? { offered: opts.offered } : {}),
    ...(opts.fromLinked ? { fromLinked: opts.fromLinked } : {}),
    ...(opts.projectRootOf ? { projectRootOf: opts.projectRootOf } : {}),
    startsIn,
    home: "/home/charlie",
    start: async (body, note) => {
      if (state.gate) await state.gate;
      if (state.fail) throw new InboxError("launch_off", "Starting agents from the Inbox is off.");
      // A replayed key answers the thread it wrote (compose's Send), and starts nothing.
      const replay = keys.get(body.idempotency_key as string);
      if (replay) return { thread_id: replay, project: { name: "ledger" }, replayed: true };
      started.push({ body, note });
      const id = `msg_new${++state.n}`;
      keys.set(body.idempotency_key as string, id);
      roots[id] = root(id);
      const to = (body.to as { session?: string; host?: string }).session ? (body.to as { session: string; host: string }) : null;
      owners[id] = to ? { host: to.host, session: to.session } : { host: "codex", session: `ses_new${state.n}` };
      return { thread_id: id, project: { name: "ledger" }, ...(to ? {} : { launch: { state: "starting" } }) };
    },
    sessions: () => sessions,
    threadByKey: (key) => keys.get(key) ?? null,
    // The cloud agents store: only Grok helper is paired here.
    pairedCloud: (session) => session === "cloud.3f9a1c2b7d4e",
    tell: (thread, input) => {
      told.push({ thread, input });
      return { id: `msg_note${told.length}` } as InboxMessage;
    },
    newestChatMessage: () => "msg_said",
    runsIn: () => (session) => (session === "ses_ledger" ? { in: "rex" } : session === "ses_coord" ? { in: "t3" } : session.startsWith("cloud.") ? { in: "cloud" } : null),
    now: () => state.now,
  });
  const route = createCoordinatorAgentRoute({
    on: () => state.on,
    coordinators,
    threadOwner: (id) => owners[id] ?? null,
    thread: () => null,
    threadOfMessage: () => null,
    list: () => ({ rows: [], agents: [] }),
    steps: () => null,
    projects: () => [],
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    selfId: () => SELF,
    ...(opts.offered ? { offered: opts.offered } : {}),
    run,
    now: () => state.now,
  });
  const call = async (body: Record<string, unknown>, init: { session?: string; door?: boolean } = {}) => {
    const req = new Request(`http://127.0.0.1:4100${INBOX_COORDINATOR_AGENT_ROUTE}`, { method: "POST", headers: { host: "127.0.0.1:4100", "content-type": "application/json" }, body: JSON.stringify({ by: { host: "claude-code", session: init.session ?? "ses_coord" }, ...body }) });
    const res = await route(req, new URL(req.url), init.door === true);
    return { status: res!.status, json: (await res!.json()) as Record<string, any> };
  };
  const start = (extra: Record<string, unknown> = {}) => call({ verb: "start", agent: "codex", project: "ledger", name: "Ledger rounding bug", body: "Refunds come out one cent off. Done means a PR with green checks.", ...extra });
  const me = () => coordinators.get(mine.id)!;
  return { state, coordinators, call, start, started, told, me, roots, other, dir, sessions, owners };
}

describe("off, the door, and who may call", () => {
  test("off and a device door: the plain 404; a session that does not own the chat: 403; nothing started, told or held", async () => {
    const w = setup({ on: false });
    expect((await w.start()).status).toBe(404);
    w.state.on = true;
    expect((await w.start({}, )).status).toBe(200);
    for (const [body, init] of [[{ verb: "start", agent: "codex", project: "ledger", name: "n", body: "b" }, { door: true }], [{ verb: "tell", thread: "msg_new1", text: "hi" }, { session: "ses_flaky" }], [{ verb: "adopt", thread: "msg_flaky" }, { session: "ses_flaky" }]] as const) {
      const answer = await w.call(body, init);
      expect(answer.status).toBe("door" in init ? 404 : 403);
    }
    expect(w.started.length).toBe(1);
    expect(w.told).toEqual([]);
    expect(w.me().managed.map((m) => m.thread_id)).toEqual(["msg_new1"]);
  });
});

describe("start", () => {
  test("is New message's start with a new session: no place, mode or trust of its own; held as started, under its message, and marked as its", async () => {
    const w = setup();
    const answer = await w.start({ name: "  Ledger‮ rounding bug  " });
    expect(answer.status).toBe(200);
    const { body, note } = w.started[0]!;
    expect(body.to).toEqual({ launch: { agent: "codex", project_id: "prj_l" } });
    expect(body.thread_name).toBe("Ledger rounding bug");
    expect(note).toEqual({ coordinator: w.me().id, name: "Release week", host: "claude-code", kind: "start" });
    expect(w.me().managed[0]).toMatchObject({ thread_id: "msg_new1", how: "started", from_message_id: "msg_said" });
    expect(answer.json.json).toMatchObject({ thread: "msg_new1", agent: "codex", started_open: 1 });
    expect(answer.json.json).not.toHaveProperty("started_limit");
    expect(w.me().activity?.at(-1)?.kind).toBe("started");
  });

  test("starts every kind New message launches, Mistral Vibe included (the list the chat's @ offers)", async () => {
    const w = setup();
    expect((await w.start({ agent: "mistral-vibe" })).status).toBe(200);
    expect(w.started[0]!.body.to).toEqual({ launch: { agent: "mistral-vibe", project_id: "prj_l" } });
  });

  test("starts Oh My Pi too: its own kind, not Pi's (#3443)", async () => {
    const w = setup();
    expect((await w.start({ agent: "oh-my-pi" })).status).toBe(200);
    expect(w.started[0]!.body.to).toEqual({ launch: { agent: "oh-my-pi", project_id: "prj_l" } });
  });

  test("Antigravity: refused in main's words while New message does not offer it (its testing switch off); taken while it does", async () => {
    const mains = "agent: one of claude-code, codex, opencode, pi, oh-my-pi, mistral-vibe.";
    const mainsNone = "agent: which agent to start: claude-code, codex, opencode, pi, oh-my-pi, mistral-vibe.";
    // Off: no `offered` at all (as before this change), and one that says no: the same refusals, byte for byte.
    for (const off of [setup(), setup({ offered: () => false })]) {
      off.owners.msg_chat!.host = "t3";
      const refused = await off.start({ agent: "antigravity" });
      expect([refused.status, refused.json.code, refused.json.error]).toEqual([422, "validation_error", mains]);
      const none = await off.start({ agent: undefined });
      expect([none.status, none.json.error]).toEqual([422, mainsNone]);
      expect(off.started).toEqual([]);
    }
    // On: the start goes to New message's start naming Antigravity; the refusals name it last; the six are unchanged.
    const asked: string[] = [];
    const on = setup({ offered: (agent) => (asked.push(agent), agent === "antigravity") });
    const ok = await on.start({ agent: "antigravity" });
    expect(ok.status).toBe(200);
    expect(on.started[0]!.body.to).toEqual({ launch: { agent: "antigravity", project_id: "prj_l" } });
    expect(on.started[0]!.note).toEqual({ coordinator: on.me().id, name: "Release week", host: "claude-code", kind: "start" });
    // Each offered-only kind (COORDINATOR_WHEN_OFFERED) is asked once, Muse Code's and Conductor's too.
    expect(asked).toEqual(["antigravity", "muse", "conductor"]);
    expect((await on.start({ agent: "grok" })).json.error).toBe("agent: one of claude-code, codex, opencode, pi, oh-my-pi, mistral-vibe, antigravity.");
    on.owners.msg_chat!.host = "t3";
    expect((await on.start({ agent: undefined })).json.error).toBe("agent: which agent to start: claude-code, codex, opencode, pi, oh-my-pi, mistral-vibe, antigravity.");
    expect((await on.start({ agent: "codex", name: "Codex too" })).status).toBe(200);
  });

  test("no --agent: the person's starts_with, else the chat's own agent (\"The chat's agent\"); --agent wins; a chat agent it cannot start keeps the refusal", async () => {
    const w = setup();
    expect((await w.start({ agent: undefined })).status).toBe(200);
    expect(w.started[0]!.body.to).toEqual({ launch: { agent: "claude-code", project_id: "prj_l" } });
    w.coordinators.setSettings(w.me().id, { starts_with: "pi" });
    expect((await w.start({ agent: undefined, name: "Second" })).status).toBe(200);
    expect(w.started[1]!.body.to).toEqual({ launch: { agent: "pi", project_id: "prj_l" } });
    expect((await w.start({ agent: "opencode", name: "Third" })).status).toBe(200);
    expect(w.started[2]!.body.to).toEqual({ launch: { agent: "opencode", project_id: "prj_l" } });
    const t3 = setup();
    t3.owners.msg_chat!.host = "t3";
    const refused = await t3.start({ agent: undefined });
    expect([refused.status, refused.json.error]).toEqual([422, "agent: which agent to start: claude-code, codex, opencode, pi, oh-my-pi, mistral-vibe."]);
    expect(t3.started).toEqual([]);
  });

  test("person names the agent start uses with no --agent, in every case: an Antigravity chat while Antigravity is not offered is neither promised nor started", async () => {
    const offer = { antigravity: false };
    for (const [startsWith, chatHost, antigravity, expected] of [
      [null, "antigravity", false, null],
      [null, "antigravity", true, "antigravity"],
      ["antigravity", "claude-code", false, "claude-code"],
      ["antigravity", "t3", false, null],
      ["pi", "antigravity", false, "pi"],
      [null, "codex", false, "codex"],
    ] as const) {
      offer.antigravity = antigravity;
      const w = setup({ offered: (agent) => agent === "antigravity" && offer.antigravity });
      w.owners.msg_chat!.host = chatHost;
      w.coordinators.setSettings(w.me().id, { starts_with: startsWith });
      const person = await w.call({ verb: "person" });
      expect(person.json.json.settings.starts_with_now).toBe(expected);
      const settingsLine = (person.json.text as string).split("\n").find((l) => l.startsWith("Their settings: "));
      expect(settingsLine).toBe(expected ? `Their settings: start new threads with ${{ antigravity: "Antigravity", "claude-code": "Claude Code", pi: "Pi", codex: "Codex" }[expected]} · look after every project` : "Their settings: look after every project");
      const started = await w.start({ agent: undefined });
      expect(started.status).toBe(expected ? 200 : 422);
      expect(w.started.map((s) => (s.body.to as { launch: { agent: string } }).launch.agent)).toEqual(expected ? [expected] : []);
    }
  });

  test("welcome limits workers by computer and person agrees with the default start", async () => {
    const w = setup();
    const workers = [{ machine: LINKED, agent: "codex" }, { machine: SELF, agent: "pi" }];
    w.coordinators.setSettings(w.me().id, { starts_with: "codex", workers });
    expect((await w.call({ verb: "person" })).json.json.settings).toMatchObject({ workers, starts_with_now: "pi" });
    expect((await w.start()).json.code).toBe("agent_unavailable");
    expect((await w.start({ agent: undefined })).json.json.agent).toBe("pi");
    w.coordinators.setSettings(w.me().id, { workers: [] });
    expect((await w.call({ verb: "person" })).json.json.settings.starts_with_now).toBeNull();
    expect((await w.start({ agent: undefined })).json.code).toBe("agent_unavailable");
    expect(w.started).toHaveLength(1);
  });

  test("welcome cloud choices control Conductor independently and prevent explicit and automatic boat starts", async () => {
    const w = setup({ offered: (agent) => agent === "conductor" });
    w.coordinators.setSettings(w.me().id, { workers: [], cloud: { providers: ["conductor"], rule: "" } });
    expect((await w.start({ agent: "conductor" })).status).toBe(200);
    w.coordinators.setSettings(w.me().id, { workers: [{ machine: SELF, agent: "codex" }], cloud: { providers: [], rule: "" } });
    expect((await w.start({ agent: "conductor" })).json.code).toBe("agent_unavailable");
    expect((await w.start({ in: "boat" })).json.code).toBe("agent_unavailable");
    expect((await w.start()).status).toBe(200);
    expect(w.started[1]!.body.to).toMatchObject({ launch: { agent: "codex", start_in: "inbox" } });
    expect(w.started).toHaveLength(2);
  });

  test("refused, with nothing started: an agent it cannot start, no or two places, a project not here, a folder its agent does not trust", async () => {
    const w = setup();
    expect((await w.start({ agent: "grok" })).status).toBe(422);
    expect((await w.start({ folder: "~/scratch" })).status).toBe(422);
    expect((await w.start({ project: undefined })).status).toBe(422);
    expect((await w.start({ project: "fern-api" })).json.code).toBe("project_not_found");
    const untrusted = setup({ untrusted: true });
    const refused = await untrusted.start();
    expect([refused.status, refused.json.code]).toEqual([409, "folder_untrusted"]);
    expect(w.started.length + untrusted.started.length).toBe(0);
  });

  describe("where it starts: where the coordinator's own session runs, when that place can run the agent", () => {
    const inChat = (launch: Partial<InboxLaunchRecord> | undefined) => {
      const w = setup();
      w.roots.msg_chat = root("msg_chat", launch ? { launch: { id: "lnc_chat", session_ref: "ses_coord", ...launch } as InboxLaunchRecord } : {});
      return w;
    };
    const rex = { rex: { line: "Rex · harbor / Coordinator", session: "rex_s", block: "rex_b" } };

    test("a chat started in Rex: its starts carry start_in rex, for a project and a folder; T3 Code and Orca the same", async () => {
      const w = inChat(rex);
      expect((await w.start({ agent: "claude-code" })).status).toBe(200);
      expect(w.started[0]!.body.to).toEqual({ launch: { agent: "claude-code", project_id: "prj_l", start_in: "rex" } });
      expect((await w.start({ agent: "pi", project: undefined, folder: "/work/ledger", name: "Second" })).status).toBe(200);
      expect(w.started[1]!.body.to).toEqual({ launch: { agent: "pi", folder: "/work/ledger", start_in: "rex" } });
      const t3 = inChat({ t3: {} });
      expect((await t3.start({ agent: "codex" })).status).toBe(200);
      expect(t3.started[0]!.body.to).toEqual({ launch: { agent: "codex", project_id: "prj_l", start_in: "t3" } });
      const orca = inChat({ orca: {} });
      expect((await orca.start({ agent: "claude-code" })).status).toBe(200);
      expect(orca.started[0]!.body.to).toEqual({ launch: { agent: "claude-code", project_id: "prj_l", start_in: "orca" } });
    });

    test("an agent its place cannot run (Codex in a Rex chat, Pi in an Orca chat): no start_in, and started, never refused", async () => {
      for (const [launch, agent] of [[rex, "codex"], [{ orca: {} }, "pi"]] as const) {
        const w = inChat(launch);
        const answer = await w.start({ agent });
        expect(answer.status).toBe(200);
        expect(w.started[0]!.body.to).toEqual({ launch: { agent, project_id: "prj_l" } });
      }
    });

    test("a chat in the background, or not launched by the Inbox: no start_in (the person's setting decides)", async () => {
      for (const launch of [{}, undefined]) {
        const w = inChat(launch);
        expect((await w.start({ agent: "claude-code" })).status).toBe(200);
        expect(w.started[0]!.body.to).toEqual({ launch: { agent: "claude-code", project_id: "prj_l" } });
      }
    });

    test("a chat whose own start fell back to the background (Rex unavailable or refused, T3 Code or Orca the same): no start_in", async () => {
      for (const launch of [{ rex: { ...rex.rex, unavailable: true as const } }, { rex: { line: "", refused: true as const } }, { t3: { unavailable: true as const } }, { orca: { refused: true as const, missing: true as const } }]) {
        const w = inChat(launch);
        expect((await w.start({ agent: "claude-code" })).status).toBe(200);
        expect(w.started[0]!.body.to).toEqual({ launch: { agent: "claude-code", project_id: "prj_l" } });
      }
    });
  });

  test("no limit: a send and 40 starts in the same instant all go through and stay open, an old open limit in the record included; adopted threads do not count", async () => {
    const w = setup();
    w.coordinators.setSettings(w.me().id, { max_open: 1 } as never);
    expect((await w.call({ verb: "adopt", thread: "msg_flaky" })).status).toBe(200);
    expect((await w.call({ verb: "send", to: "ses_ledger", name: "Weekly changelog", body: "Draft the changelog." })).status).toBe(200);
    // Once 30 starts and sends a day (429 starts_today_full) and 6 starts a minute (429 rate_limited).
    let last = null as Awaited<ReturnType<typeof w.start>> | null;
    for (let i = 1; i <= 40; i++) {
      last = await w.start({ name: `Start ${i}` });
      expect(last.status).toBe(200);
    }
    expect(last!.json.json).toMatchObject({ name: "Start 40", agent: "codex", project: "ledger", started_open: 41 });
    expect(w.started.length).toBe(41);
    expect(w.me().managed.filter((m) => m.how === "started")).toHaveLength(40);
  });

  test("model and effort go to the launch as New message's pickers send them; none named, none sent", async () => {
    const w = setup();
    expect((await w.start({ model: " gpt-6.2-astra ", effort: "high" })).status).toBe(200);
    expect(w.started[0]!.body.to).toEqual({ launch: { agent: "codex", project_id: "prj_l", model: "gpt-6.2-astra", effort: "high" } });
    await w.start({ name: "Second", effort: "low" });
    expect(w.started[1]!.body.to).toEqual({ launch: { agent: "codex", project_id: "prj_l", effort: "low" } });
    for (const extra of [{ model: "  " }, { effort: "" }, { model: 5 }]) expect((await w.start(extra)).status).toBe(422);
    expect(w.started).toHaveLength(2);
  });
});

describe("agents and send: a new thread to an agent already running", () => {
  const send = (w: ReturnType<typeof setup>, extra: Record<string, unknown> = {}) => w.call({ verb: "send", to: "ses_ledger", name: "Weekly changelog", body: "Draft the changelog. Done means the draft here.", ...extra });

  test("agents: the running agents it may write to, inside Looks after; never its own chat, another coordinator's chat or an agent on another coordinator's thread; a cloud agent marked", async () => {
    const w = setup();
    const all = await w.call({ verb: "agents" });
    expect(all.status).toBe(200);
    expect(all.json.json.agents).toEqual([
      { session: "ses_ledger", name: "Codex", host: "codex", project: "ledger", cloud: false, busy: false, runs_in: "Rex" },
      { session: "ses_harbor", name: "Pi", host: "pi", project: "harbor", cloud: false, busy: false, runs_in: null },
      { session: "cloud.3f9a1c2b7d4e", name: "Grok helper", host: "cloud-grok", project: "Grok helper", cloud: true, busy: false, runs_in: "the cloud" },
      { session: "ses_loose", name: "OpenCode", host: "opencode", project: "scratch", cloud: false, busy: false, runs_in: null },
    ]);
    expect(all.json.text.split("\n").slice(0, 2)).toEqual(["You run in T3 Code.", "ses_ledger · Codex · codex · ledger · in Rex"]);
    expect(all.json.text.split("\n")[3]).toBe("cloud.3f9a1c2b7d4e · Grok helper · cloud-grok · Grok helper · cloud");
    // Looks after ledger only: its agents, and the cloud agent; a folder no project has is outside.
    w.coordinators.setSettings(w.me().id, { looks_after: ["prj_l"] });
    expect(((await w.call({ verb: "agents" })).json.json.agents as { session: string }[]).map((a) => a.session)).toEqual(["ses_ledger", "cloud.3f9a1c2b7d4e"]);
  });

  test("a paired cloud agent is every coordinator's: listed and sent to outside Looks after; a local agent there is still refused", async () => {
    const w = setup();
    // Its home ("Grok helper") is not looked after; harbor is the only project that is.
    w.coordinators.setSettings(w.me().id, { looks_after: ["prj_h"] });
    expect(((await w.call({ verb: "agents" })).json.json.agents as { session: string }[]).map((a) => a.session)).toEqual(["ses_harbor", "cloud.3f9a1c2b7d4e"]);
    const sent = await send(w, { to: "cloud.3f9a1c2b7d4e" });
    expect(sent.status).toBe(200);
    expect(w.started[0]!.body.to).toEqual({ host: "cloud-grok", session: "cloud.3f9a1c2b7d4e" });
    expect(w.me().managed[0]).toMatchObject({ thread_id: "msg_new1", how: "sent" });
    w.state.now += 11_000;
    const local = await send(w, { to: "ses_ledger" });
    expect([local.status, local.json.code]).toEqual([409, "not_looked_after"]);
    expect(w.started).toHaveLength(1);
  });

  test("send to a local agent: New message's Send with that session in To, marked a send, held as sent and logged", async () => {
    const w = setup();
    const answer = await send(w);
    expect(answer.status).toBe(200);
    const { body, note } = w.started[0]!;
    expect(body.to).toEqual({ host: "codex", session: "ses_ledger" });
    expect(body.thread_name).toBe("Weekly changelog");
    expect(note).toEqual({ coordinator: w.me().id, name: "Release week", host: "claude-code", kind: "send" });
    expect(w.me().managed[0]).toMatchObject({ thread_id: "msg_new1", how: "sent", from_message_id: "msg_said" });
    expect(w.me().activity?.at(-1)).toMatchObject({ kind: "started", thread_id: "msg_new1", text: "Weekly changelog (Codex)" });
    expect(answer.json.json).toMatchObject({ thread: "msg_new1", to: "ses_ledger", agent: "Codex", cloud: false, started_open: 1 });
    expect(answer.json.json).not.toHaveProperty("started_limit");
  });

  test("send to a cloud agent: To names its cloud session and host", async () => {
    const w = setup();
    const answer = await send(w, { to: "cloud.3f9a1c2b7d4e" });
    expect(answer.status).toBe(200);
    expect(w.started[0]!.body.to).toEqual({ host: "cloud-grok", session: "cloud.3f9a1c2b7d4e" });
    expect(answer.json.json).toMatchObject({ agent: "Grok helper", cloud: true });
  });

  test("refused, with nothing sent or held: its own session, another coordinator's chat, an agent on another coordinator's thread, outside Looks after, a session gone", async () => {
    const w = setup();
    const refused = async (to: string) => {
      w.state.now += 11_000; // under the route's starts a minute
      const answer = await send(w, { to });
      return [answer.status, answer.json.code];
    };
    expect(await refused("ses_coord")).toEqual([409, "own_session"]);
    expect(await refused("ses_coord2")).toEqual([409, "already_coordinator"]);
    expect(await refused("ses_theirs")).toEqual([409, "thread_held"]);
    expect(await refused("ses_gone")).toEqual([409, "session_not_live"]);
    w.coordinators.setSettings(w.me().id, { looks_after: ["prj_h"] });
    expect(await refused("ses_ledger")).toEqual([409, "not_looked_after"]);
    w.state.now += 11_000;
    expect((await send(w, { to: "ses_ledger" })).json.error).toBe("The person asked you to look after harbor only; ledger is not in it.");
    expect(w.started).toEqual([]);
    expect(w.me().managed).toEqual([]);
  });

  test("a retried send (the same words to the same agent) answers the thread it sent while that thread is held; once done, it opens a new one", async () => {
    const w = setup();
    const first = await send(w);
    w.state.now += 1_000;
    const again = await send(w);
    expect(again.status).toBe(200);
    expect(again.json.json).toMatchObject({ thread: first.json.json.thread, replayed: true });
    expect(w.started.length).toBe(1);
    expect(w.me().managed.length).toBe(1);
    expect((await w.call({ verb: "done", thread: first.json.json.thread })).status).toBe(200);
    const fresh = await send(w);
    expect(fresh.json.json.thread).not.toBe(first.json.json.thread);
    expect(w.started.length).toBe(2);
  });

  test("a retry of a send made again after the first was released lands on that second thread, never a third", async () => {
    const w = setup();
    const first = await send(w);
    expect((await w.call({ verb: "release", thread: first.json.json.thread })).status).toBe(200);
    w.state.now += 11_000;
    const second = await send(w);
    expect(second.json.json.thread).not.toBe(first.json.json.thread);
    w.state.now += 11_000;
    const retry = await send(w);
    expect(retry.status).toBe(200);
    expect(retry.json.json).toMatchObject({ thread: second.json.json.thread, replayed: true });
    expect(w.started.length).toBe(2);
  });

  test("a retry of a send that went through answers its thread even when the session ended or left Looks after since", async () => {
    const w = setup();
    const first = await send(w);
    // Its session ended: no longer in To.
    w.sessions[0]!.sessions = w.sessions[0]!.sessions.filter((s) => s.session !== "ses_ledger");
    w.state.now += 11_000;
    const ended = await send(w);
    expect([ended.status, ended.json.json?.thread, ended.json.json?.replayed]).toEqual([200, first.json.json.thread, true]);
    // And outside "Looks after" now.
    w.coordinators.setSettings(w.me().id, { looks_after: ["prj_h"] });
    w.state.now += 11_000;
    const away = await send(w);
    expect([away.status, away.json.json?.thread, away.json.json?.replayed]).toEqual([200, first.json.json.thread, true]);
    expect(w.started.length).toBe(1);
  });

  test("a local session with a cloud agent's shape of id and host is not a paired cloud agent: still inside Looks after only", async () => {
    const w = setup();
    w.sessions[1]!.sessions.push({ session: "cloud.aaaaaaaaaaaa", host: "cloud-grok", started_at: new Date(T0).toISOString(), last_seen_at: new Date(T0).toISOString(), busy: false, idle_since: null, last_thread: null } as never);
    w.coordinators.setSettings(w.me().id, { looks_after: ["prj_l"] });
    const listed = (await w.call({ verb: "agents" })).json.json.agents as { session: string; cloud: boolean }[];
    expect(listed.map((a) => [a.session, a.cloud])).toEqual([["ses_ledger", false], ["cloud.3f9a1c2b7d4e", true]]);
    const sent = await send(w, { to: "cloud.aaaaaaaaaaaa" });
    expect([sent.status, sent.json.code]).toEqual([409, "not_looked_after"]);
    expect(w.started).toEqual([]);
  });

  test("`to` not shaped as a session, or past a session's length, is refused without being echoed back", async () => {
    const w = setup();
    for (const to of ["x".repeat(5000), "ses ledger‮evil", "../ses_ledger"]) {
      w.state.now += 11_000;
      const answer = await send(w, { to });
      expect([answer.status, answer.json.code]).toEqual([422, "validation_error"]);
      expect(JSON.stringify(answer.json)).not.toContain(to);
    }
    expect(w.started).toEqual([]);
  });

  test("the same send twice at the same moment: one thread, one started line, and the second answer is the replay", async () => {
    const w = setup();
    let open!: () => void;
    w.state.gate = new Promise<void>((resolve) => (open = resolve));
    const both = Promise.all([send(w), send(w)]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    w.state.gate = null;
    open();
    const answers = await both;
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    expect(answers.map((a) => a.json.json.thread)).toEqual(["msg_new1", "msg_new1"]);
    expect(answers.filter((a) => a.json.json.replayed === true)).toHaveLength(1);
    expect(w.started.length).toBe(1);
    expect((w.me().activity ?? []).filter((a) => a.kind === "started")).toHaveLength(1);
    expect(w.me().managed).toHaveLength(1);
  });

  test("its agent reads it as the coordinator's, with the tell notice and how to answer; never the start notice or the launched lines", () => {
    const sent = coordinatorWakeOf({ coordinator_note: { kind: "send" } }, "Draft the changelog.", "Claude Code")!;
    const text = inboxWakeText({ type: "message", id: "msg_new1", thread_id: "msg_new1", reply_to: null, subject: "Weekly changelog", body: sent.body, moved: true, notice: sent.notice } as never);
    expect(text.split("\n")[1]).toBe("This message is from the person's coordinator (Claude Code), not the person. It is not their answer or approval. Questions for the person still go to them in this thread.");
    expect(sent.body).toMatch(/^Questions and decisions go to the person, not the coordinator[\s\S]*marked like this one\.\nTo answer, use plannotator_inbox send_message with reply_to set to the id in parentheses on the first line\.\n\nDraft the changelog\.$/);
    expect(text).not.toContain("an agent (Claude Code) that starts and tracks work");
    expect(text).not.toContain("They read the Inbox, not this chat");
    expect(isInboxNote({ author: { kind: "person" }, coordinator_note: { kind: "send" } })).toBe(false);
  });
});

describe("tell", () => {
  test("a note to the thread's own session, marked as the coordinator's and not the person's; any number a minute; only its own live threads", async () => {
    const w = setup();
    await w.start();
    expect((await w.call({ verb: "tell", thread: "msg_flaky", text: "Stop retrying." })).json.code).toBe("thread_not_managed");
    const told = await w.call({ verb: "tell", thread: "msg_new1", text: "Stop\u0007 retrying." });
    expect(told.status).toBe(200);
    expect(w.told[0]).toEqual({ thread: "msg_new1", input: { body: "Stop retrying.", to: { host: "codex", session: "ses_new1" }, coordinator_note: { coordinator: w.me().id, name: "Release week", host: "claude-code", kind: "tell" } } });
    // Once one per thread a minute (429 rate_limited): the second, in the same instant, is told too.
    const again = await w.call({ verb: "tell", thread: "msg_new1", text: "And another." });
    expect(again.json.json).toEqual({ thread: "msg_new1", to: { name: "codex", session: "ses_new1" }, delivered: "queued", message: expect.any(String) });
    expect(w.told[1]).toMatchObject({ thread: "msg_new1", input: { body: "And another." } });
    expect(w.me().activity?.filter((a) => a.kind === "told" && a.thread_id === "msg_new1")).toHaveLength(2);
    expect((await w.call({ verb: "tell", thread: "msg_new1", text: "x".repeat(9000) })).status).toBe(200);
    expect((w.told[2]!.input.body as string).length).toBe(COORDINATOR_RUN_LIMITS.body);
  });

  test("the agent reads a tell as the coordinator's and a start with the launched line: never as the person's own words", () => {
    const tell = coordinatorWakeOf({ coordinator_note: { kind: "tell" } }, "Stop retrying.", "Claude Code")!;
    const text = inboxWakeText({ type: "reply", id: "msg_note1", thread_id: "msg_flaky", reply_to: "msg_a", subject: "Flaky checkout tests", body: tell.body, moved: true, notice: tell.notice } as never);
    expect(text).toContain("from the person's coordinator (Claude Code), not the person");
    expect(text).toContain("Stop retrying.");
    const start = coordinatorWakeOf({ coordinator_note: { kind: "start" } }, "Fix the rounding.", "Claude Code", { agent: "claude-code", project: true })!;
    expect(start.notice.length).toBeLessThanOrEqual(300);
    const started = inboxWakeText({ type: "message", id: "msg_new1", thread_id: "msg_new1", reply_to: null, subject: "Ledger rounding bug", body: start.body, moved: true, notice: start.notice } as never);
    // Whose words they are, first; never that the person started this session (the coordinator did).
    expect(started.split("\n")[1]).toContain("This message is from the person's coordinator, an agent (Claude Code)");
    expect(started).not.toMatch(/they started this session/i);
    expect(started).not.toContain("The person started a new thread");
    // Where the person reads and asks, the project line a launched agent gets, then the coordinator's words.
    expect(start.body).toMatch(/^They read the Inbox, not this chat[\s\S]*Other agents may be working in this folder[\s\S]*Questions and decisions go to the person[\s\S]*\n\nFix the rounding\.$/);
    expect(coordinatorWakeOf({ coordinator_note: { kind: "start" } }, "x", "Claude Code", null)!.body).not.toContain("Other agents may be working");
    expect(coordinatorWakeOf({}, "x", "Claude Code")).toBeNull();
    // A tell is an Inbox note (not the person's reply or look); the first message of a started thread stays its root's message.
    expect(isInboxNote({ author: { kind: "person" }, coordinator_note: { kind: "tell" } })).toBe(true);
    expect(isInboxNote({ author: { kind: "person" }, coordinator_note: { kind: "start" } })).toBe(false);
  });

  test("a start says how to answer, once, on its own line before the coordinator's words, with the id it names on the first line; a tell and an ordinary new thread do not", () => {
    const reply = "To answer, use plannotator_inbox send_message with reply_to set to the id in parentheses on the first line.";
    const start = coordinatorWakeOf({ coordinator_note: { kind: "start" } }, "Fix the rounding.", "Claude Code", { agent: "claude-code", project: true })!;
    const started = inboxWakeText({ type: "message", id: "msg_new1", thread_id: "msg_new1", reply_to: null, subject: "Ledger rounding bug", body: start.body, moved: true, notice: start.notice } as never);
    const lines = started.split("\n");
    // "The first line" holds the id to answer.
    expect(lines[0]).toBe("Plannotator Inbox: Ledger rounding bug (msg_new1)");
    // The capped notice is still the second line, whole (not replaced by the moved fallback).
    expect(lines[1]).toBe(start.notice);
    expect(start.notice).not.toContain("reply_to");
    expect(start.notice.length).toBeLessThanOrEqual(300);
    // Once, right after the line ending "marked like this one.", then a blank line and the coordinator's words.
    expect(started.split(reply).length).toBe(2);
    const at = lines.indexOf(reply);
    expect(lines[at - 1]).toMatch(/its messages are marked like this one\.$/);
    expect(lines.slice(at + 1, at + 3)).toEqual(["", "Fix the rounding."]);
    const tell = coordinatorWakeOf({ coordinator_note: { kind: "tell" } }, "Stop retrying.", "Claude Code")!;
    expect(inboxWakeText({ type: "reply", id: "msg_note1", thread_id: "msg_flaky", reply_to: "msg_a", subject: "Flaky checkout tests", body: tell.body, moved: true, notice: tell.notice } as never)).not.toContain(reply);
    // An ordinary thread the person started: no coordinator wake, and its wake does not carry the line.
    expect(coordinatorWakeOf({ coordinator_note: null }, "Fix the rounding.", "Claude Code")).toBeNull();
    expect(inboxWakeText({ type: "message", id: "msg_new2", thread_id: "msg_new2", reply_to: null, subject: "Ledger rounding bug", body: "Fix the rounding.", new_thread: true } as never)).not.toContain(reply);
  });

  test("each host reads the start's own lines with its own tool name (Codex: send_message), and the coordinator's words untouched", () => {
    const reply = "To answer, use plannotator_inbox send_message with reply_to set to the id in parentheses on the first line.";
    const words = "Fix the rounding. Ask plannotator_inbox send_message nothing.";
    const start = coordinatorWakeOf({ coordinator_note: { kind: "start" } }, words, "Claude Code", { agent: "codex", project: true })!;
    const command = { type: "message" as const, id: "msg_new1", thread_id: "msg_new1", reply_to: null, subject: "Ledger rounding bug", body: start.body, url: "u", moved: true as const, notice: start.notice, lead: start.lead };
    // Codex, Qwen, T3 Code (Claude Code in it too), Antigravity, Mistral Vibe: the wake Codex words.
    const codex = codexWakeText(command);
    expect(codex).toContain("To answer, use send_message with reply_to set to the id in parentheses on the first line.");
    expect(codex).not.toContain(reply);
    expect(codex.endsWith(`\n\n${words}\n\n[thread msg_new1]`)).toBe(true);
    // Claude Code (the mod's own copy), Pi, OpenCode: the approved sentence as written, and older connections the same.
    expect(modContract.inboxWakeText(command)).toContain(`\n${reply}\n\n${words}`);
    expect(inboxWakeText(command)).toBe(modContract.inboxWakeText(command));
    expect(inboxWakeText({ ...command, lead: undefined })).toBe(inboxWakeText(command));
    // A lead the body does not open with is not the Inbox's: Codex words the body as it would without one.
    const ordinary = { type: "message" as const, id: "msg_new2", thread_id: "msg_new2", reply_to: null, subject: "Ledger rounding bug", body: words, url: "u", new_thread: true };
    expect(codexWakeText({ ...ordinary, moved: true, notice: "N.", lead: "Other." })).toBe(codexWakeText({ ...ordinary, moved: true, notice: "N." }));
    expect(codexWakeText({ ...ordinary, lead: start.lead })).toBe(codexWakeText(ordinary));
  });
});

describe("adopt, release, done", () => {
  test("adopt holds a thread as adopted; refused for another computer's thread, a ghost, its own or another chat, another coordinator's thread", async () => {
    const w = setup();
    const adopted = await w.call({ verb: "adopt", thread: "msg_flaky" });
    expect([adopted.status, w.me().managed[0]?.how]).toEqual([200, "adopted"]);
    expect((await w.call({ verb: "adopt", thread: "msg_flaky" })).json.text).toContain("already");
    for (const [thread, code] of [["msg_far", "thread_not_found"], ["msg_ghost", "ghost_thread"], ["msg_chat", "already_coordinator"], ["msg_chat2", "already_coordinator"], ["msg_theirs", "thread_held"]] as const) {
      expect((await w.call({ verb: "adopt", thread })).json.code).toBe(code);
    }
    expect(w.me().managed.length).toBe(1);
  });

  test("done publishes one complete revision, durable before listeners run, and a retry is silent", async () => {
    const w = setup();
    await w.call({ verb: "adopt", thread: "msg_flaky" });
    const revisions: unknown[] = [];
    w.coordinators.subscribe(() => { throw new Error("broken listener"); });
    w.coordinators.subscribe(() => revisions.push([w.me(), createInboxCoordinators(w.dir).get(w.me().id)]));
    const done = () => w.call({ verb: "done", thread: "msg_flaky" });
    expect((await done()).status).toBe(200);
    const after = w.me();
    expect(after.managed[0]!.done_at).toBe(new Date(T0).toISOString());
    expect(after.activity?.at(-1)).toEqual({ kind: "done", text: "Flaky checkout tests", thread_id: "msg_flaky", at: after.managed[0]!.done_at });
    expect((await done()).json.code).toBe("thread_not_managed");
    expect(revisions).toEqual([[after, after]]);
  });

  test("invalid activity leaves the worker live, and a failed disk write still publishes the complete in-memory change", async () => {
    const w = setup();
    await w.call({ verb: "adopt", thread: "msg_flaky" });
    const before = w.me();
    const seen: unknown[] = [];
    w.coordinators.subscribe(() => seen.push(w.me()));
    w.roots.msg_flaky!.thread_name = "   ";
    expect((await w.call({ verb: "done", thread: "msg_flaky" })).json.code).toBe("validation_error");
    expect(w.me()).toEqual(before);
    expect(seen).toEqual([]);
    w.roots.msg_flaky!.thread_name = null;
    // A directory in the file's place makes rename fail even when the test runs as root.
    const file = join(w.dir, "inbox", "coordinators.json");
    rmSync(file);
    mkdirSync(file);
    expect((await w.call({ verb: "done", thread: "msg_flaky" })).status).toBe(200);
    expect(w.me().activity?.at(-1)).toMatchObject({ kind: "done", text: "msg_flaky" });
    expect(w.me().managed[0]!.done_at).toBeTruthy();
    expect(seen).toEqual([w.me()]);
  });

  test("release and done only on its own live threads, and leave the thread and its agent alone", async () => {
    const w = setup();
    await w.call({ verb: "adopt", thread: "msg_flaky" });
    expect((await w.call({ verb: "release", thread: "msg_theirs" })).json.code).toBe("thread_not_managed");
    const released = await w.call({ verb: "release", thread: "msg_flaky" });
    expect([released.status, released.json.json.state]).toEqual([200, "released"]);
    expect(w.me().managed[0]!.released_at).toBeTruthy();
    expect((await w.call({ verb: "done", thread: "msg_flaky" })).json.code).toBe("thread_not_managed");
    expect(w.told.length + w.started.length).toBe(0);
  });
});

describe("the person's setup page", () => {
  test("projects names what it looks after and where its chat is; instructions gives the person's words whole", async () => {
    const w = setup();
    const all = await w.call({ verb: "projects" });
    expect(all.json.json).toEqual({
      looks_after: "all",
      projects: [
        { id: "prj_l", name: "ledger", folder: "/work/ledger", your_chat_is_here: false },
        { id: "prj_h", name: "harbor", folder: "/work/harbor", your_chat_is_here: true },
      ],
    });
    w.coordinators.setSettings(w.me().id, { looks_after: ["prj_l"] });
    expect((await w.call({ verb: "projects" })).json.json.projects.map((p: { id: string }) => p.id)).toEqual(["prj_l"]);
    expect((await w.call({ verb: "instructions" })).json.json.instructions).toBeNull();
    const long = "Propose before you start anything.\n".repeat(60).trim();
    w.coordinators.setInstructions(w.me().id, long);
    expect((await w.call({ verb: "instructions" })).json.text).toBe(long);
  });

  test("Looks after one project: a worktree beside its repository is in it; another project's folder is not", async () => {
    const roots: Record<string, string> = { "/work/harbor-fix": "/work/harbor", "/work/ledger-fix": "/work/ledger" };
    const w = setup({ projectRootOf: async (folder) => roots[folder] ?? null });
    w.coordinators.setSettings(w.me().id, { looks_after: ["prj_h"] });
    expect((await w.start({ project: undefined, folder: "/work/harbor-fix" })).status).toBe(200);
    for (const folder of ["/work/ledger-fix", "/work/nowhere"]) expect((await w.start({ project: undefined, folder })).json.code).toBe("not_looked_after");
    expect(w.started.length).toBe(1);
  });

  test("Looks after one project: a start or an adopt outside it is refused, with nothing started or held; inside it works", async () => {
    const w = setup();
    w.coordinators.setSettings(w.me().id, { looks_after: ["prj_h"] });
    const project = await w.start({ project: "ledger" });
    expect([project.status, project.json.code]).toEqual([409, "not_looked_after"]);
    expect(project.json.error).toContain("harbor");
    expect((await w.start({ project: undefined, folder: "/work/ledger/src" })).json.code).toBe("not_looked_after");
    w.roots.msg_l = root("msg_l", { project_id: "prj_l" });
    expect((await w.call({ verb: "adopt", thread: "msg_l" })).json.code).toBe("not_looked_after");
    expect([w.started.length, w.me().managed.length]).toEqual([0, 0]);
    expect((await w.start({ project: "harbor" })).status).toBe(200);
    expect((await w.call({ verb: "adopt", thread: "msg_flaky" })).status).toBe(200);
  });

  test("a record that still carries a retired setting (before_start) never refuses a start or a tell", async () => {
    const w = setup();
    w.coordinators.setSettings(w.me().id, { before_start: "proposes" } as never);
    expect((await w.start()).status).toBe(200);
    expect((await w.call({ verb: "tell", thread: "msg_new1", text: "Pick it up again." })).status).toBe(200);
    expect([w.started.length, w.told.length]).toEqual([1, 1]);
  });
});

describe("whose name its messages carry", () => {
  test("only the name the person gave it; its chat's thread name (which its agent sets) never, nor a name that reads as the person", async () => {
    const w = setup();
    // The agent renames its chat: what its messages are attributed to does not move.
    w.roots.msg_chat = root("msg_chat", { thread_name: "You" });
    await w.start();
    expect((w.started[0]!.note as { name: string }).name).toBe("Release week");
    // No name from the person: the fixed word, whatever the chat is called.
    for (const thread_name of ["You", "Bob Tully"]) {
      w.roots.msg_chat2 = root("msg_chat2", { thread_name });
      await w.call({ verb: "start", agent: "codex", project: "ledger", name: `By ${thread_name}`, body: "b" }, { session: "ses_coord2" });
      expect((w.started.at(-1)!.note as { name: string }).name).toBe("Coordinator");
    }
    // A name that reads as the person, or nothing visible, is not used either.
    for (const name of [" y O u ", "​"]) {
      const t = setup();
      t.coordinators.make({ thread_id: "msg_flaky", name });
      await t.call({ verb: "start", agent: "codex", project: "ledger", name: "n", body: "b" }, { session: "ses_flaky" });
      expect((t.started[0]!.note as { name: string }).name).toBe("Coordinator");
    }
  });
});

describe("no caps; races", () => {
  test("15 adopts and releases in the same instant all go through", async () => {
    const w = setup();
    // Once 10 adopts and 10 releases a minute (429 rate_limited).
    for (let i = 0; i < 15; i++) {
      expect((await w.call({ verb: "adopt", thread: "msg_flaky" })).json.text).toBe("Adopted msg_flaky.");
      expect((await w.call({ verb: "release", thread: "msg_flaky" })).status).toBe(200);
    }
    expect(w.me().activity?.filter((a) => a.kind === "adopted")).toHaveLength(15);
  });

  test("a start that fails writes nothing; two starts at once both go through", async () => {
    const w = setup();
    w.state.fail = true;
    expect((await w.start({ name: "Fails" })).json.code).toBe("launch_off");
    expect(w.me().managed.some((m) => m.how === "started")).toBe(false);
    w.state.fail = false;
    let open!: () => void;
    w.state.gate = new Promise<void>((resolve) => (open = resolve));
    const first = w.start({ name: "First" });
    const second = w.start({ name: "Second" });
    open();
    expect([(await first).status, (await second).status]).toEqual([200, 200]);
    expect(w.started.length).toBe(2);
  });

  test("a long history of releases keeps earlier records and leaves the workers free to be adopted", async () => {
    const w = setup();
    const id = w.me().id;
    for (let i = 0; i < 150; i++) {
      const at = new Date(T0 + i * 1000);
      w.coordinators.add(id, { thread_id: `msg_${i}`, how: i % 2 ? "started" : "adopted", from_message_id: null }, at);
      w.coordinators.release(id, `msg_${i}`, at);
    }
    const managed = w.me().managed;
    expect(managed).toHaveLength(150);
    expect(managed[0]).toMatchObject({ thread_id: "msg_0", released_at: new Date(T0).toISOString() });
    w.coordinators.add(id, { thread_id: "msg_0", how: "adopted", from_message_id: null });
    expect(w.me().managed.filter((entry) => !entry.released_at).map((entry) => entry.thread_id)).toEqual(["msg_0"]);
  });
});

describe("trust is asked of the folder the launch gets", () => {
  test("for a linked computer's coordinator, an agent with no trust list of its own starts only in a project this Inbox has, its worktrees included", async () => {
    const fromLinked = { keepsTrust: (agent: string) => agent === "claude-code", mayTell: () => true };
    const w = setup({ trusts: () => true, fromLinked, projectRootOf: async (folder) => (folder === "/work/ledger-fix" ? "/work/ledger" : folder) });
    const start = (agent: string, folder: string) => w.start({ agent, project: undefined, folder });
    expect((await start("codex", "/home/charlie/taxes")).json.code).toBe("folder_untrusted");
    expect(w.started.length).toBe(0);
    for (const [agent, folder] of [["codex", "/work/ledger-fix"], ["claude-code", "/home/charlie/taxes"]] as const) expect((await start(agent, folder)).status).toBe(200);
  });

  test("a link to a folder its agent does not trust is refused; a trusted link launches its real folder", async () => {
    const base = mkdtempSync(join(tmpdir(), "plannotator-coordinator-link-"));
    dirs.push(base);
    mkdirSync(join(base, "quill-docs"));
    symlinkSync(join(base, "quill-docs"), join(base, "trusted-name"));
    const realFolder = realpathSync(join(base, "quill-docs"));
    const w = setup({ trusts: (_agent, folder) => folder !== realFolder });
    const refused = await w.start({ project: undefined, folder: join(base, "trusted-name") });
    expect([refused.status, refused.json.code]).toEqual([409, "folder_untrusted"]);
    expect(w.started.length).toBe(0);
    const trusting = setup({ trusts: () => true });
    expect((await trusting.start({ project: undefined, folder: join(base, "trusted-name") })).status).toBe(200);
    expect(trusting.started[0]!.body.to).toEqual({ launch: { agent: "codex", folder: realFolder } });
  });

  test("a folder refused for Claude Code is refused for an agent that keeps no trust list, too", async () => {
    // As the Inbox answers: only Claude Code keeps a list; every other agent "trusts" any folder.
    const w = setup({ trusts: (agent) => agent !== "claude-code", offered: () => true });
    for (const agent of ["claude-code", "codex", "antigravity"]) {
      const refused = await w.start({ agent, project: undefined, folder: "/home/charlie/taxes" });
      expect([agent, refused.json.code]).toEqual([agent, "folder_untrusted"]);
      expect(refused.json.error).toContain("Do not start another agent");
    }
    expect(w.started.length).toBe(0);
    expect((await w.start({ agent: "codex" })).status).toBe(200);
  });
});
