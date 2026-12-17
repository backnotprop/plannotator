/**
 * The computers and who works on them (inbox-coordinator-computers.ts, shared coordinator-computers.ts). What regresses
 * if one fails: an agent with a coordinator counted as nobody's (two coordinators then both take it on), a nearly full
 * disk that reads as room, a computer that is away read as idle, a linked computer said to start agents it lacks.
 */
import { expect, test } from "bun:test";
import type { InboxAgent } from "@plannotator/core/inbox-types";
import { computersText } from "@plannotator/shared/inbox/coordinator-computers";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { createCoordinatorComputers } from "./inbox-coordinator-computers";
import { kindsReadyThere } from "./inbox-coordinator-run";

const NOW = Date.parse("2026-12-15T22:30:00Z");
const agent = (session: string, over: Partial<InboxAgent> = {}) => ({ id: session, session, host: "claude-code", label: session, project: { id: "prj_l", name: "ledger" }, state: "working", live: true, waiting: 0, started_at: null, last_seen_at: null, ...over }) as InboxAgent;
const held = (thread_id: string, over: object = {}) => ({ thread_id, how: "started", from_message_id: null, added_at: "", ...over });
const coordinator = (id: string, name: string, managed: object[], over: object = {}) => ({ id, name, thread_id: `chat_${id}`, managed, created_at: "", ...over }) as unknown as InboxCoordinator;

/** Each thread's agent is the session named after it. */
const setup = (ask: () => Promise<Record<string, unknown>> = async () => Promise.reject(new InboxError("machine_offline", "Away."))) =>
  createCoordinatorComputers({
    machines: () => [{ id: "ibx_here", name: "MacBook" }, { id: "ibx_mini", name: "Mini" }],
    load: async () => ({ memory_free_percent: 60, memory_pressure: "normal", swap_used_gb: 15.7, disk: { free_gb: 2.2, total_gb: 460 }, processor: { load: 8.6, cores: 18 } }),
    agents: () => [agent("chat_coo_a"), agent("t_own"), agent("t_far", { state: "idle" }), agent("t_again", { continues: ["t_before"] }), agent("t_done"), agent("loose", { state: "idle", label: undefined, title: "Fix the $links\n" }), agent("ended", { live: false, state: "ended" })],
    runsIn: () => (session) => (session === "loose" ? { in: "rex" } : null),
    coordinators: () => [coordinator("coo_a", "Release", [held("t_own"), held("t_before"), held("t_done", { done_at: "2026-12-15T20:00:00Z" })], { summary: { text: "- Needs you: a name\n- **Working:** the export", at: "2026-12-15T22:25:00Z" } }), coordinator("coo_old", "Ended", [held("loose")], { ended_at: "2026-12-14T00:00:00Z" })],
    nameOf: (c) => c.name,
    team: () => ({ host: "claude-code", doing: "working", agents: { open: 2, working: 2 } }),
    personWaits: () => "2026-12-15T22:21:00Z",
    threadSession: (id) => id,
    far: async () => [{ machine: { id: "ibx_mini" }, coordinators: [coordinator("coo_b", "Spaces", [held("t_far", { machine: "ibx_here" }), held("loose")])] }],
    ask,
  });

test("each agent here has its coordinator, one on a linked computer too; only the rest are nobody's", async () => {
  const one = await setup().one("macbook", "chat_coo_a");
  expect(Object.fromEntries(one.agent_list!.map((a) => [a.session, a.coordinator]))).toEqual({ chat_coo_a: "Release", t_own: "Release", t_far: "Spaces", t_again: "Release", t_done: null, loose: null });
  expect(one.agents).toMatchObject({ open: 6, no_coordinator: 2 });
});

test("what is printed: a nearly full disk, who waits, what a coordinator works on first, and a computer that is away", async () => {
  const computers = setup();
  const lines = computersText(await computers.all("chat_coo_a"), "ibx_here", NOW).split("\n");
  expect(lines[0]).toContain("MacBook (this computer) · memory 60% free");
  expect(lines[0]).toContain("disk 2.2 GB free of 460, nearly full");
  expect(lines[0]).toContain("2 of them with no coordinator");
  expect(lines[1]).toContain('"Release" (you)');
  expect(lines[1]).toContain("the person's message has waited 9 min");
  expect(lines[1]!.indexOf("the export")).toBeLessThan(lines[1]!.indexOf("a name"));
  expect(lines.slice(2)).toEqual(["Mini · cannot be reached now"]);
  // One line an agent, whatever is in its title.
  const shown = computersText([await computers.one("MacBook", null)], "ibx_here", NOW).split("\n");
  expect(shown).toHaveLength(2 + 6);
  expect(shown.at(-1)).toContain("Fix the $links · Claude Code · ledger · idle · in Rex · no coordinator");
});

test("a linked computer's kinds: only those ready there; all of them from one that does not say", () => {
  const agents = ["claude-code", "codex", "pi", "opencode"];
  const workers = [{ agent: "claude-code", name: "Claude Code" }, { agent: "pi", name: "Pi", code: "signed_out" }];
  expect(kindsReadyThere({ agents, workers })).toEqual(["claude-code"]);
  expect(kindsReadyThere({ agents, workers, workersPending: true })).toEqual(["claude-code", "codex", "opencode"]);
  expect(kindsReadyThere({ agents })).toEqual(agents);
});
