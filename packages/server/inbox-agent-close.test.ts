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
    agent: () => agent,
    runsIn: () => (w.runs === undefined ? { in: "terminal", app: "ghostty" } : w.runs),
    launched: () => null,
    busy: () => false,
    stop: async () => void did.push("stop"),
    said: () => w.place ?? null,
    pending: () => false,
    otherWork: () => null,
    rex: {
      paneNow: async () => (w.pane && w.pane !== "gone" ? { ...w.pane, session: REX_SESSION } : (w.pane ?? null)),
      closePane: async (place) => (did.push(`rex close ${place.session} ${place.block}`), "closed"),
    },
    herdr: { paneNow: async () => w.pane ?? null, closePane: async (place) => (did.push(`herdr close ${place.pane}`), "closed") },
    t3: { ended: async () => true, settle: async () => (did.push("settle"), "settled") },
    hostPids: async () => [],
    claudeDir: null,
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
    ["unfinished work in another thread", "agent_has_other_work", { otherWork: () => ({ id: "msg_other", name: "Docs" }) }],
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
  test("a pane or terminal the person opened: only the agent's process ends, and the shell stays", async () => {
    for (const w of [world({ ...inRex, pane: idle }), world({ runs: { in: "herdr" }, place: { kind: "herdr", pane: "w1:p1" }, pane: idle }), world()]) {
      expect(await w.closer.close(SES)).toMatchObject({ closed: true, left: "shell" });
      expect(w.did).toEqual(["end 101"]);
    }
  });

  test("a pane whose own program is the agent holds nothing else: its app closes it", async () => {
    const rex = world({ ...inRex, pane: { ...idle, pids: [101], root: 101 } });
    expect(await rex.closer.close(SES)).toMatchObject({ closed: true, left: "nothing" });
    expect(rex.did).toEqual([`rex close ${REX_SESSION} ${BLOCK}`]);
    const herdr = world({ runs: { in: "herdr" }, place: { kind: "herdr", pane: "w1:p1" }, pane: { ...idle, pids: [101], root: 101 } });
    await herdr.closer.close(SES);
    expect(herdr.did).toEqual(["herdr close w1:p1"]);
  });

  test("Codex in a pane says nothing of its turns: Rex's word that it rests is enough", async () => {
    const listing = async () => "  100   1 -zsh\n  101 100 codex";
    const w = world({ ...inRex, who: { host: "codex" }, busy: () => null, pane: idle, listing });
    expect(await w.closer.close(SES)).toMatchObject({ closed: true, left: "shell" });
    expect(await refusal(world({ ...inRex, who: { host: "codex" }, busy: () => null, pane: { ...idle, status: null }, listing }))).toBe("turn_unknown");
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
      const w = world({ claudeDir: dir, listing: async () => "  501   1 claude\n  502   1 vim\n  503   1 claude" });
      await w.closer.close(SES);
      expect(w.did).toEqual(["end 501"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an agent the Inbox started goes by its own Stop; one the person has open with `attach` and types in does not", async () => {
    const launched = () => ({ in: "background" as const, block: null, ref: "a1b2c3d4" });
    const attached = `${LISTING}\n  600   1 claude attach a1b2c3d4`;
    const typing = world({ runs: { in: "background" }, launched, listing: async () => attached, typedAt: async (pid) => (pid === 600 ? NOW : null) });
    expect(await refusal(typing)).toBe("person_is_there");
    const w = world({ runs: { in: "background" }, launched });
    expect(await w.closer.close(SES)).toMatchObject({ closed: true, left: "nothing", restarts: true });
    expect(w.did).toEqual(["stop"]);
  });

  test("an agent the Inbox started in Rex that the person resumed in a pane of their own: that pane's shell stays", async () => {
    const w = world({ ...inRex, pane: idle, launched: () => ({ in: "rex", block: "block:01a1eb88-f030-7eb1-9448-000000000000", ref: null }) });
    expect(await w.closer.close(SES)).toMatchObject({ left: "shell" });
    expect(w.did).toEqual(["end 101"]);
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
