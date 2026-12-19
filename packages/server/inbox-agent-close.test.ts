/**
 * Closing a finished agent on this computer (inbox-agent-close.ts), with every app, process and terminal a stand-in:
 * nothing is started, signalled or asked of a real host. What regresses if these fail: an agent ended mid-turn, while it
 * waits on the person, while the person types to it, or with work left elsewhere; another program or another session's
 * agent ended in its place; the person's own shell closed; or a close that says it worked when nothing ended.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAgent, InboxRunsIn } from "@plannotator/core/inbox-types";
import type { InboxSessionPlace } from "@plannotator/shared/inbox/connection";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { createInboxAgentClose, TYPED_WITHIN_MS, type InboxAgentCloseDeps } from "./inbox-agent-close";
import type { InboxPaneNow } from "./inbox-herdr";

const NOW = Date.parse("2026-12-14T12:00:00.000Z");
const SES = "0b6c2c9e-7c53-4f57-9d0a-aaaaaaaaaaaa";
const BLOCK = "block:01a1eb88-f030-7eb1-9448-bf75ec96f726";
const REX_SESSION = "session:01a1eb88-f030-7da4-aa20-0dc3df15fce2";
const idle: InboxPaneNow = { inFront: false, status: "idle", pids: [100, 101], root: 100 };
/** A shell (100) running Claude Code (101) on the session, another session's Claude Code (300), and an editor. */
const LISTING = [`  100   1 -zsh`, `  101 100 claude --resume ${SES}`, `  300   1 claude --resume 11111111-2222-3333-4444-555555555555`, `  400   1 vim notes-${SES}.md`].join("\n");

interface World extends Partial<InboxAgentCloseDeps> {
  who?: Partial<InboxAgent> | null;
  runs?: InboxRunsIn | null;
  place?: InboxSessionPlace | null;
  pane?: InboxPaneNow | "gone" | null;
  typedMsAgo?: number | null | undefined;
}
function world(w: World = {}) {
  const did: string[] = [];
  const agent = w.who === null ? null : ({ session: SES, host: "claude-code", live: true, state: "idle", ...w.who } as unknown as InboxAgent);
  const deps: InboxAgentCloseDeps = {
    agents: () => (agent ? [agent] : []),
    runsIn: () => (w.runs === undefined ? { in: "terminal", app: "ghostty" } : w.runs),
    launched: () => null,
    busy: () => false,
    stop: async () => void did.push("stop"),
    said: () => w.place ?? null,
    pending: () => false,
    coordinates: () => false,
    owes: () => null,
    owesElsewhere: async () => null,
    rex: {
      paneNow: async () => (w.pane && w.pane !== "gone" ? { ...w.pane, session: REX_SESSION } : (w.pane ?? null)),
      closePane: async (place) => (did.push(`rex close ${place.session} ${place.block}`), "closed"),
    },
    herdr: { paneNow: async () => w.pane ?? null, closePane: async (place) => (did.push(`herdr close ${place.pane}`), "closed") },
    t3: { ended: async () => true, settle: async () => (did.push("settle"), "settled") },
    hostPids: async () => [],
    claudeDirs: () => [],
    saysBusy: () => false,
    lastPoll: () => ({ at: NOW - 5_000, holding: true }),
    startedAt: async () => NOW - 3_600_000,
    listing: async () => LISTING,
    endProcess: (pid) => (did.push(`end ${pid}`), true),
    typedAt: async () => ("typedMsAgo" in w ? (w.typedMsAgo == null ? (w.typedMsAgo as null | undefined) : NOW - w.typedMsAgo) : NOW - TYPED_WITHIN_MS - 1),
    now: () => NOW,
  };
  const overrides = Object.fromEntries(Object.entries(w).filter(([key]) => key in deps)) as Partial<InboxAgentCloseDeps>;
  return { did, closer: createInboxAgentClose({ ...deps, ...overrides }), agent };
}
async function refusal(w: ReturnType<typeof world>): Promise<string> {
  try {
    await w.closer.close(SES);
  } catch (error) {
    expect(w.did).toEqual([]);
    return (error as InboxError).code;
  }
  return "closed";
}
const inRex: World = { runs: { in: "rex" }, place: { kind: "rex", block: BLOCK } };

describe("never closed", () => {
  const cases: [string, string, World][] = [
    ["mid-turn", "agent_working", { who: { state: "working" } as Partial<InboxAgent> }],
    ["its own mark says working", "agent_working", { who: { status_mark: { state: "working" } } as Partial<InboxAgent> }],
    ["waiting on the person", "agent_waits_on_person", { who: { state: "waiting" } as Partial<InboxAgent> }],
    ["at a prompt in its terminal", "agent_waits_on_person", { who: { status_mark: { state: "blocked", where: "terminal" } } as Partial<InboxAgent> }],
    ["a message on its way to it", "message_waiting", { pending: () => true }],
    ["unfinished work in another thread", "agent_has_other_work", { owes: () => ({ id: "msg_other", name: "Docs", waits: false }) }],
    ["it waits on the person in another thread (a snoozed question reads idle)", "agent_waits_on_person", { owes: () => ({ id: "msg_other", name: "Docs", waits: true }) }],
    ["unfinished work in a thread on a linked computer", "agent_has_other_work", { owesElsewhere: async () => ({ id: "msg_far", name: "Docs", waits: false }) }],
    ["a coordinator's own session", "own_session", { coordinates: () => true }],
    ["its pane is in front of the person", "person_is_there", { ...inRex, pane: { ...idle, inFront: true } }],
    ["Rex says its program works", "agent_working", { ...inRex, pane: { ...idle, status: "working" } }],
    ["Herdr says it waits at a prompt", "agent_waits_on_person", { runs: { in: "herdr" }, place: { kind: "herdr", pane: "w1:p1" }, pane: { ...idle, status: "blocked" } }],
    ["Rex does not answer", "close_failed", { ...inRex, pane: null }],
    ["the person typed in its terminal a moment ago", "person_is_there", { typedMsAgo: 30_000 }],
    ["typing cannot be told", "close_unsure", { typedMsAgo: undefined }],
    ["its turns cannot be told, and no app says it rests", "turn_unknown", { busy: () => null }],
    ["its connection says a turn runs before the list does", "agent_working", { busy: () => true }],
    ["no process is surely its own", "close_unsure", { listing: async () => "  400   1 vim x" }],
    ["the processes cannot be listed", "close_unsure", { listing: async () => null }],
    ["Orca", "close_not_offered", { runs: { in: "orca" } }],
    ["Conductor", "close_not_offered", { runs: { in: "conductor" } }],
    ["the cloud", "close_not_offered", { runs: { in: "cloud" } }],
    ["T3 says its turn runs", "agent_working", { runs: { in: "t3" }, t3: { ended: async () => false, settle: async () => "settled" } }],
    ["T3 refuses", "close_failed", { runs: { in: "t3" }, t3: { ended: async () => true, settle: async () => "refused" } }],
  ];
  for (const [name, code, w] of cases) {
    test(`${name}: ${code}`, async () => {
      expect(await refusal(world(w))).toBe(code);
    });
  }

  test("a turn that starts while the Inbox looks is caught right before the end", async () => {
    const w = world({ typedAt: async () => ((w.agent as { state: string }).state = "working", null) });
    expect(await refusal(w)).toBe("agent_working");
  });
});

describe("closed", () => {
  const inHerdr = { runs: { in: "herdr" as const }, place: { kind: "herdr" as const, pane: "w1:p1" } };

  test("a Rex or Herdr pane the person opened goes with its shell; a plain terminal keeps its shell", async () => {
    for (const pane of [idle, { ...idle, pids: [101], root: 101 }]) {
      const rex = world({ ...inRex, pane });
      expect(await rex.closer.close(SES)).toMatchObject({ closed: true, left: "nothing" });
      expect(rex.did).toEqual([`rex close ${REX_SESSION} ${BLOCK}`]);
      const herdr = world({ ...inHerdr, pane });
      expect(await herdr.closer.close(SES)).toMatchObject({ closed: true, left: "nothing" });
      expect(herdr.did).toEqual(["herdr close w1:p1"]);
    }
    const terminal = world();
    expect(await terminal.closer.close(SES)).toMatchObject({ closed: true, left: "shell" });
    expect(terminal.did).toEqual(["end 101"]);
  });

  test("another agent in the same pane is never ended with it: the pane stays, and only the finished agent ends", async () => {
    const shared = async () => `${LISTING}\n  102 100 codex`;
    for (const at of [inRex, inHerdr]) {
      const w = world({ ...at, pane: idle, listing: shared });
      expect(await w.closer.close(SES)).toMatchObject({ closed: true, left: "shell" });
      expect(w.did).toEqual(["end 101"]);
    }
    // Its app does not say which program the pane runs: nobody can tell what else is in it.
    const unknown = world({ ...inRex, pane: { ...idle, root: null } });
    expect(await unknown.closer.close(SES)).toMatchObject({ left: "shell" });
    expect(unknown.did).toEqual(["end 101"]);
  });

  test("an agent the finished one started and that still runs is never taken down with it; its MCP server and Claude Code's background host are no such agent", async () => {
    const started = (rows: string) => world({ ...inRex, pane: idle, listing: async () => `${LISTING}\n${rows}` });
    expect(await refusal(started("  102 101 /bin/zsh -c codex exec review\n  103 102 codex exec review"))).toBe("agent_working");
    for (const rows of ["  102 101 codex mcp-server", "  102 101 claude daemon run\n  103 102 claude bg-pty-host --bg-pty-host /tmp/x.sock\n  104 103 claude --session-id 11111111-2222-3333-4444-000000000000"]) {
      const w = started(rows);
      // The host's other agents hang under this pane in `ps`, so the pane stays.
      expect(await w.closer.close(SES)).toMatchObject({ closed: true });
    }
  });

  test("two agents of one kind in a pane, neither naming its session: nobody can tell which, so neither is closed", async () => {
    const codex = { who: { host: "codex" } as Partial<InboxAgent>, pane: { ...idle, pids: [100, 101, 102] } };
    for (const at of [inRex, inHerdr]) expect(await refusal(world({ ...at, ...codex, listing: async () => "  100 1 -zsh\n  101 100 codex\n  102 100 codex" }))).toBe("close_unsure");
    // `node …/codex` and the `codex` it runs are one; so is one behind `caffeinate`, which its app does not name.
    for (const listing of ["  100 1 -zsh\n  101 100 node /opt/bin/codex\n  102 101 /opt/vendor/codex", "  100 1 -zsh\n  105 100 caffeinate -i codex\n  106 105 codex"]) {
      expect(await world({ ...inHerdr, ...codex, listing: async () => listing }).closer.close(SES)).toMatchObject({ left: "nothing" });
    }
  });

  test("started in the background and resumed by the person in a terminal: what runs there must say it rests, and is ended or said", async () => {
    const resumed = (host: string, command: string): World => ({ who: { host } as Partial<InboxAgent>, runs: { in: "background" }, launched: () => ({ in: "background", block: null, ref: null }), listing: async () => `  100 1 -zsh\n  101 100 ${command}` });
    for (const [host, command] of [["codex", `codex resume ${SES}`], ["mistral-vibe", `vibe --resume ${SES}`], ["antigravity", `agy --conversation=${SES}`]] as const) {
      // The host answers for its own run only: the terminal's turn is not known.
      expect(await refusal(world({ ...resumed(host, command), saysBusy: () => null }))).toBe("turn_unknown");
      const w = world(resumed(host, command));
      expect(await w.closer.close(SES)).toMatchObject({ closed: true, left: "shell" });
      expect(w.did).toEqual(["stop", "end 101"]);
    }
    await expect(world({ ...resumed("codex", `codex resume ${SES}`), endProcess: () => false }).closer.close(SES)).rejects.toMatchObject({ code: "close_failed" });
  });

  test("Codex in a pane says nothing of its turns: Rex's word that it rests is enough", async () => {
    const listing = async () => "  100   1 -zsh\n  101 100 codex";
    const w = world({ ...inRex, who: { host: "codex" }, busy: () => null, pane: idle, listing });
    expect(await w.closer.close(SES)).toMatchObject({ closed: true, left: "nothing" });
    expect(await refusal(world({ ...inRex, who: { host: "codex" }, busy: () => null, pane: { ...idle, status: null }, listing }))).toBe("turn_unknown");
  });

  test("the same session open in two places is left alone: an idle pane says nothing of a turn in the other", async () => {
    const listing = async () => `${LISTING}\n  700 1 -zsh\n  701 700 claude --resume ${SES}`;
    const launched = { rex: () => ({ in: "rex" as const, block: BLOCK, ref: null }), background: () => ({ in: "background" as const, block: null, ref: "a1b2c3d4" }) };
    for (const at of [{}, { ...inRex, pane: idle }, { ...inRex, pane: idle, launched: launched.rex }, { runs: { in: "background" as const }, launched: launched.background }]) {
      expect(await refusal(world({ ...at, listing }))).toBe("close_unsure");
    }
  });

  test("one agent behind a shim that stays running is one, not two copies", async () => {
    for (const rows of [`  101 100 pi --session ${SES}\n  102 101 pi --session ${SES}`, `  101 100 pi --session ${SES}\n  102 101 node /opt/bin/pi --session ${SES}\n  103 102 pi --session ${SES}`]) {
      const listing = async () => `  100 1 -zsh\n${rows}`;
      expect(await world({ ...inRex, who: { host: "pi" }, pane: idle, listing }).closer.close(SES)).toMatchObject({ left: "nothing" });
      const terminal = world({ who: { host: "pi" }, listing });
      expect(await terminal.closer.close(SES)).toMatchObject({ left: "shell" });
      expect(terminal.did).toHaveLength(1);
    }
  });

  test("OpenCode started by hand on a session the Inbox's server runs is a second copy; the Inbox's own terminal on it is not", async () => {
    const on = (flag: string) => world({ who: { host: "opencode" }, runs: { in: "background" }, launched: () => ({ in: "background", block: null, ref: SES }), listing: async () => `  100 1 -zsh\n  101 100 opencode ${flag}--session ${SES}` });
    expect(await refusal(on(""))).toBe("close_unsure");
    for (const flag of ["--standalone ", "--server http://127.0.0.1:1 "]) expect(await on(flag).closer.close(SES)).toMatchObject({ closed: true });
  });

  test("a process known only by its pane is ended only while the session's own connection vouches for it", async () => {
    const codex = { who: { host: "codex" } as Partial<InboxAgent>, pane: idle, listing: async () => "  100 1 -zsh\n  101 100 codex" };
    const me = { session: SES, host: "codex", live: true, state: "idle" } as unknown as InboxAgent;
    const next = { ...me, session: "ses-next", state: "working" } as InboxAgent;
    const inHerdr = { runs: { in: "herdr" as const }, place: { kind: "herdr" as const, pane: "w1:p1" } };
    for (const at of [inRex, inHerdr]) {
      const w = { ...at, ...codex };
      expect(await refusal(world(w))).toBe("closed");
      // It quit, and a new agent started in its pane has not told the Inbox its place yet (or is not listed at all).
      expect(await refusal(world({ ...w, agents: () => [me, next], said: (s) => (s === SES ? at.place! : null), startedAt: async () => NOW - 1_000 }))).toBe("close_unsure");
      expect(await refusal(world({ ...w, startedAt: async () => NOW - 1_000 }))).toBe("close_unsure");
      expect(await refusal(world({ ...w, startedAt: async () => null }))).toBe("close_unsure");
      expect(await refusal(world({ ...w, lastPoll: () => ({ at: NOW - 5_000, holding: false }) }))).toBe("close_unsure");
      expect(await refusal(world({ ...w, lastPoll: () => null }))).toBe("close_unsure");
      // Its own connection holds, and another live agent says the same pane.
      expect(await refusal(world({ ...w, agents: () => [me, next], said: () => at.place! }))).toBe("close_unsure");
      expect(await refusal(world({ ...w, agents: () => [me, next], said: (s) => (s === SES ? at.place! : { kind: "terminal", app: "ghostty" }) }))).toBe("closed");
      // It quits while the Inbox looks.
      let quit = false;
      expect(await refusal(world({ ...w, lastPoll: () => ({ at: NOW - 5_000, holding: !quit }), startedAt: async () => ((quit = true), NOW - 3_600_000) }))).toBe("close_unsure");
    }
    // One that names its session needs no such word.
    expect(await refusal(world({ ...inRex, pane: idle, lastPoll: () => null }))).toBe("closed");
  });

  test("a flag's value is no session, and an agent behind its interpreter is still an agent", async () => {
    const pane = { ...idle, pids: [100, 101] };
    for (const [host, command] of [["codex", "codex -s workspace-write"], ["codex", "codex resume --last"], ["claude-code", "claude --resume --dangerously-skip-permissions"], ["pi", "omp"], ["mistral-vibe", "/opt/py/bin/python3.12 /opt/bin/vibe"], ["gemini", "node --no-warnings=x /opt/bin/gemini.js"]] as const) {
      expect([command, (await world({ ...inRex, who: { host }, pane, listing: async () => `  100 1 -zsh\n  101 100 ${command}` }).closer.close(SES)).left]).toEqual([command, "nothing"]);
    }
    // One beside it, or one it started, seen the same way.
    const beside = world({ ...inRex, pane: idle, listing: async () => `${LISTING}\n  102 100 python3 /opt/bin/vibe` });
    expect(await beside.closer.close(SES)).toMatchObject({ left: "shell" });
    const under = (command: string) => world({ ...inRex, pane: idle, listing: async () => `${LISTING}\n  102 101 ${command}` });
    expect(await refusal(under("python3 /opt/bin/vibe -p go"))).toBe("agent_working");
    expect(await refusal(under("codex fix the mcp-server"))).toBe("agent_working");
    expect(await refusal(under("codex --full-auto fix mcp-server auth"))).toBe("agent_working");
    expect(await under("codex -c model=x mcp-server").closer.close(SES)).toMatchObject({ left: "nothing" });
  });

  test("another session's agent now in its pane is left alone", async () => {
    expect(await refusal(world({ ...inRex, pane: { ...idle, pids: [300], root: 300 } }))).toBe("close_unsure");
  });

  test("Claude Code started with no session on its command line is found by its own session file, and only while that process is Claude Code", async () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-agent-close-"));
    try {
      mkdirSync(join(dir, "sessions"));
      for (const [pid, session] of [[501, SES], [502, SES], [503, "another"]] as const) writeFileSync(join(dir, "sessions", `${pid}.json`), JSON.stringify({ pid, sessionId: session }));
      // 502's file is from a process that ended; its number is an editor's now.
      const w = world({ claudeDirs: () => [dir], listing: async () => "  501   1 claude\n  502   1 vim\n  503   1 claude" });
      await w.closer.close(SES);
      expect(w.did).toEqual(["end 501"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an agent the Inbox started goes by its own Stop; one the person has open with `attach` and types in does not", async () => {
    const launched = () => ({ in: "background" as const, block: null, ref: "a1b2c3d4" });
    const attached = `${LISTING}\n  600   1 claude attach a1b2c3d4`;
    // Picked from Claude Code's own list, no session is on that terminal's command line.
    const picked = `${LISTING}\n  601   1 claude agents`;
    expect(await refusal(world({ runs: { in: "background" }, launched, listing: async () => picked, typedAt: async (pid) => (pid === 601 ? NOW : null) }))).toBe("person_is_there");
    const typing = world({ runs: { in: "background" }, launched, listing: async () => attached, typedAt: async (pid) => (pid === 600 ? NOW : null) });
    expect(await refusal(typing)).toBe("person_is_there");
    const w = world({ runs: { in: "background" }, launched, typedMsAgo: null });
    expect(await w.closer.close(SES)).toMatchObject({ closed: true, left: "nothing", restarts: true });
    expect(w.did).toEqual(["stop"]);
    // Its host's hidden terminal was made a moment ago: nobody types there.
    const hidden = world({ runs: { in: "background" }, launched, typedMsAgo: 1_000, listing: async () => `  50 1 claude daemon run\n  51 50 claude bg-pty-host --bg-pty-host /tmp/x.sock -- claude --session-id ${SES}\n  52 51 claude --session-id ${SES}` });
    expect(await hidden.closer.close(SES)).toMatchObject({ closed: true, left: "nothing" });
    // Resumed in a terminal hours ago: the process there ends too, and its shell stays.
    const resumed = world({ runs: { in: "background" }, launched });
    expect(await resumed.closer.close(SES)).toMatchObject({ closed: true, left: "shell" });
    expect(resumed.did).toEqual(["stop", "end 101"]);
    const inPane = world({ ...inRex, runs: { in: "background" }, launched, pane: idle });
    expect(await inPane.closer.close(SES)).toMatchObject({ closed: true, left: "nothing" });
    expect(inPane.did).toEqual(["stop", `rex close ${REX_SESSION} ${BLOCK}`]);
    // Its connection says a terminal, and no process of it is found: nobody can tell whether the person types there.
    expect(await refusal(world({ runs: { in: "background" }, launched, place: { kind: "terminal", app: "ghostty" }, listing: async () => "  1 1 init" }))).toBe("close_unsure");
  });

  test("an agent the Inbox started in Rex that the person resumed in a pane of their own: that pane closes, never by the tab's Stop", async () => {
    const w = world({ ...inRex, pane: idle, launched: () => ({ in: "rex", block: "block:01a1eb88-f030-7eb1-9448-000000000000", ref: null }) });
    expect(await w.closer.close(SES)).toMatchObject({ left: "nothing" });
    expect(w.did).toEqual([`rex close ${REX_SESSION} ${BLOCK}`]);
  });

  test("started in Rex, then resumed by the person in another terminal, or its tab gone: that process is checked and ended, never the tab's Stop", async () => {
    const launched = () => ({ in: "rex" as const, block: BLOCK, ref: null });
    const elsewhere: World[] = [
      { runs: { in: "terminal", app: "ghostty" }, place: { kind: "terminal", app: "ghostty" }, pane: idle, launched },
      { runs: { in: "rex" }, place: null, pane: "gone", launched },
    ];
    for (const one of elsewhere) {
      expect(await refusal(world({ ...one, typedMsAgo: 5_000 }))).toBe("person_is_there");
      const w = world(one);
      expect(await w.closer.close(SES)).toMatchObject({ closed: true, left: "shell" });
      expect(w.did).toEqual(["end 101"]);
    }
    // Rex names no process in its tab: nothing to check for typing, so nothing is closed.
    expect(await refusal(world({ runs: { in: "rex" }, pane: { ...idle, pids: [], root: null }, launched, listing: async () => "  1 1 init" }))).toBe("close_unsure");
    // In its own tab: the Inbox's Stop.
    const own = world({ runs: { in: "rex" }, pane: idle, launched });
    expect(await own.closer.close(SES)).toMatchObject({ left: "nothing", restarts: true });
    expect(own.did).toEqual(["stop"]);
  });

  test("its coordinator closes one that only waits on the person's answer only where the Inbox started it, so their reply starts it again", async () => {
    const waits = { who: { state: "waiting" } as Partial<InboxAgent> };
    const own = world({ ...waits, runs: { in: "rex" }, pane: idle, launched: () => ({ in: "rex" as const, block: BLOCK, ref: null }) });
    expect(await own.closer.close(SES, { waiting: ["msg_wait"] })).toMatchObject({ closed: true, restarts: true });
    expect(own.did).toEqual(["stop"]);
    const background = world({ ...waits, runs: { in: "background" }, launched: () => ({ in: "background" as const, block: null, ref: "a1b2c3d4" }), typedMsAgo: null });
    expect(await background.closer.close(SES, { waiting: ["msg_wait"] })).toMatchObject({ closed: true, restarts: true });
    // A pane the person opened, or a plain terminal: nothing would start it again.
    for (const w of [world({ ...waits, ...inRex, pane: idle }), world(waits)]) {
      await expect(w.closer.close(SES, { waiting: ["msg_wait"] })).rejects.toMatchObject({ code: "agent_waits_on_person" });
      expect(w.did).toEqual([]);
    }
    // At a prompt in its terminal, or with no thread it may wait in: never.
    const prompt = world({ who: { state: "waiting", status_mark: { state: "blocked", where: "terminal" } } as Partial<InboxAgent>, runs: { in: "rex" }, pane: idle, launched: () => ({ in: "rex" as const, block: BLOCK, ref: null }) });
    await expect(prompt.closer.close(SES, { waiting: ["msg_wait"] })).rejects.toMatchObject({ code: "agent_waits_on_person" });
    expect(await refusal(world({ ...waits, runs: { in: "rex" }, pane: idle, launched: () => ({ in: "rex" as const, block: BLOCK, ref: null }) }))).toBe("agent_waits_on_person");
  });

  test("in a Rex or Herdr pane, input its terminal got is no sign of the person (Rex writes to every pane): only the pane in front is", async () => {
    for (const at of [inRex, { runs: { in: "herdr" as const }, place: { kind: "herdr" as const, pane: "w1:p1" } }]) {
      const w = world({ ...at, pane: idle, typedMsAgo: 5_000 });
      expect(await w.closer.close(SES)).toMatchObject({ closed: true });
    }
    expect(await refusal(world({ typedMsAgo: 5_000 }))).toBe("person_is_there");
  });

  test("a fork of its conversation is another agent: left alone, by its session file or its command line", async () => {
    const listing = async () => `  101   1 claude --resume ${SES}\n  102   1 claude --resume ${SES} --fork-session`;
    const w = world({ listing });
    await w.closer.close(SES);
    expect(w.did).toEqual(["end 101"]);
    const dir = mkdtempSync(join(tmpdir(), "plannotator-agent-close-"));
    try {
      mkdirSync(join(dir, "sessions"));
      writeFileSync(join(dir, "sessions", "101.json"), JSON.stringify({ pid: 101, sessionId: "another" }));
      expect(await refusal(world({ listing, claudeDirs: () => [dir] }))).toBe("close_unsure");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a conversation that goes on under a new session id is weighed by all its ids; an earlier id that is another agent's now is not", async () => {
    const asked: string[][] = [];
    const now = { session: "ses-now", host: "claude-code", live: true, state: "idle", continues: [SES, "ses-mid"] } as unknown as InboxAgent;
    const other = { session: "ses-mid", host: "claude-code", live: true, state: "idle" } as unknown as InboxAgent;
    const w = world({ agents: () => [other, now], owes: (ids) => (asked.push([...ids]), { id: "msg_t2", name: "Docs", waits: false }) });
    expect(await refusal(w)).toBe("agent_has_other_work");
    expect(asked).toEqual([[SES, "ses-now"]]);
  });

  test("T3 Code: settled there, never ended here; one that is not running: said, and nothing done", async () => {
    const t3 = world({ runs: { in: "t3" } });
    expect(await t3.closer.close(SES)).toMatchObject({ closed: true, left: "t3_thread" });
    expect(t3.did).toEqual(["settle"]);
    for (const who of [null, { live: false }, { state: "ended" }] as (Partial<InboxAgent> | null)[]) {
      const gone = world({ who });
      expect(await gone.closer.close(SES)).toMatchObject({ closed: false, already: true });
      expect(gone.did).toEqual([]);
    }
  });
});
