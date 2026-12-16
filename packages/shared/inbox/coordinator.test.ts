/**
 * The `coordinator` switch's rules (coordinator.ts; docs/agent-guides/inbox-coordinator.md). What regresses if one
 * fails: a thread held by two coordinators at once, a chat made of a thread the person did not start with a launched
 * agent (an agent's own thread, a routine's run, a ghost thread), a coordinator's held thread shown in the wrong state,
 * or the switch copied to linked computers or offered to agents.
 */
import { describe, expect, test } from "bun:test";
import type { InboxCoordinator } from "./coordinator-types";
import { INBOX_CAPABILITY_AGENT_IDS, INBOX_CAPABILITY_SET_KEYS, INBOX_CAPABILITY_SWITCH_KEYS } from "@plannotator/core/inbox-types";
import { EXPERIMENTAL_FEATURES, resolveExperimental } from "../config";
import { addRefusal, chatRefusal, coordinatorHolding, coordinatorStateOf, makeRefusal } from "./coordinator";
import { GRID_QUIET_MS, GRID_STALE_MS } from "./grid";

const AT = "2026-12-03T10:00:00.000Z";
const coordinator = (id: string, chat: string, managed: InboxCoordinator["managed"] = [], ended = false): InboxCoordinator => ({
  id,
  thread_id: chat,
  name: null,
  managed,
  created_at: AT,
  ...(ended ? { ended_at: AT } : {}),
});
const held = (thread: string, extra: Partial<InboxCoordinator["managed"][number]> = {}) => ({ thread_id: thread, how: "started" as const, from_message_id: null, added_at: AT, ...extra });

describe("a chat", () => {
  const root = { id: "msg_a", thread_id: "msg_a", started_by_person: true as const, launch: { id: "lch_1" } };

  test("is a root on this computer the person started with a launched agent", () => {
    expect(chatRefusal(root, true)).toBeNull();
  });

  test("a thread the person started to a running session, and an agent's own thread, with their agent: a chat", () => {
    expect(chatRefusal({ ...root, launch: undefined }, true)).toBeNull();
    expect(chatRefusal({ id: "msg_a", thread_id: "msg_a" }, true)).toBeNull();
  });

  test("not on this computer, or not a thread's root: thread_not_found", () => {
    expect(chatRefusal(null, true)?.code).toBe("thread_not_found");
    expect(chatRefusal({ ...root, id: "msg_b" }, true)?.code).toBe("thread_not_found");
  });

  test("no agent in it, a routine's run, a ghost thread: not_a_chat, each saying why", () => {
    expect(chatRefusal({ id: "msg_a", thread_id: "msg_a" }, false)).toMatchObject({ code: "not_a_chat", message: "Only a thread with an agent in it can be one." });
    expect(chatRefusal({ ...root, scheduled_run: { run: 1 } }, true)).toMatchObject({ code: "not_a_chat", message: "A routine's run or a Swarm copy of a thread can't be one." });
    expect(chatRefusal({ ...root, ghost_of: "msg_x" }, true)?.code).toBe("not_a_chat");
  });
});

describe("one coordinator per thread", () => {
  const all = [coordinator("coo_1", "chat_1", [held("t_live"), held("t_done", { done_at: AT }), held("t_gone", { released_at: AT })]), coordinator("coo_old", "chat_old", [held("t_old")], true)];

  test("a chat with a coordinator that has not ended takes no second one; an ended one's chat may have a new one", () => {
    expect(makeRefusal(all, "chat_1")).toMatchObject({ code: "already_coordinator", coordinator_id: "coo_1" });
    expect(makeRefusal(all, "chat_old")).toBeNull();
  });

  test("a thread held live is no chat and no other coordinator's; done, released or held by an ended one is free", () => {
    expect(makeRefusal(all, "t_live")).toMatchObject({ code: "thread_held", coordinator_id: "coo_1" });
    const two = [...all, coordinator("coo_2", "chat_2")];
    expect(addRefusal(two, "coo_2", "t_live")).toMatchObject({ code: "thread_held", coordinator_id: "coo_1" });
    for (const free of ["t_done", "t_gone", "t_old"]) expect(addRefusal(two, "coo_2", free)).toBeNull();
    expect(coordinatorHolding(two, "t_old")).toBeNull();
  });

  test("a session that is a live coordinator's agent is no second one's: its other thread is refused as held; another session's, or an ended one's, is free", () => {
    const agents: Record<string, string> = { chat_1: "ses_one", chat_old: "ses_old" };
    const of = (c: { thread_id: string }) => agents[c.thread_id];
    expect(makeRefusal(all, "t_new", { session: "ses_one", of })).toMatchObject({ code: "thread_held", coordinator_id: "coo_1" });
    expect(makeRefusal(all, "t_new", { session: "ses_two", of })).toBeNull();
    expect(makeRefusal(all, "t_new", { session: "ses_old", of })).toBeNull();
    expect(makeRefusal(all, "t_new", { session: null, of })).toBeNull();
  });

  test("a live chat is never held; its own coordinator may hold a thread again; an ended or unknown coordinator holds nothing", () => {
    const two = [...all, coordinator("coo_2", "chat_2")];
    expect(addRefusal(two, "coo_2", "chat_1")).toMatchObject({ code: "already_coordinator", coordinator_id: "coo_1" });
    expect(addRefusal(two, "coo_1", "t_live")).toBeNull();
    expect(addRefusal(two, "coo_old", "t_new")?.code).toBe("coordinator_ended");
    expect(addRefusal(two, "coo_nope", "t_new")?.code).toBe("coordinator_not_found");
  });
});

describe("a held thread's state", () => {
  const now = Date.parse(AT) + 10 * GRID_STALE_MS;
  const row = (extra: Partial<InboxCoordinator["managed"][number]> = {}, open = 0, moved: number | null = now) => ({ entry: held("t", extra), open_questions: open, moved_at: moved });

  test("the record's end first, then the agent, then the person, then how long nothing moved", () => {
    expect(coordinatorStateOf(row({ released_at: AT }, 2), { live: false, failed: true }, now)).toBe("released");
    expect(coordinatorStateOf(row({ done_at: AT }, 2), { live: false }, now)).toBe("done");
    expect(coordinatorStateOf(row({}, 2), { live: false, failed: true }, now)).toBe("failed");
    expect(coordinatorStateOf(row({}, 2), { live: false }, now)).toBe("ended");
    expect(coordinatorStateOf(row({}, 1, now - 2 * GRID_STALE_MS), { live: true }, now)).toBe("needs_you");
    expect(coordinatorStateOf(row({}, 0, now - GRID_STALE_MS), { live: true }, now)).toBe("stale");
    expect(coordinatorStateOf(row({}, 0, now - GRID_QUIET_MS), null, now)).toBe("quiet");
    expect(coordinatorStateOf(row({}, 0, now - GRID_QUIET_MS + 1), { live: null }, now)).toBe("moving");
  });

  test("nothing moved yet: counted from when it was added", () => {
    expect(coordinatorStateOf(row({}, 0, null), { live: true }, Date.parse(AT) + GRID_QUIET_MS)).toBe("quiet");
    expect(coordinatorStateOf(row({}, 0, null), { live: true }, Date.parse(AT))).toBe("moving");
  });
});

describe("the switch", () => {
  test("is an experimental feature, off by default, turned by PLANNOTATOR_EXPERIMENTAL or config.json", () => {
    expect(Object.keys(EXPERIMENTAL_FEATURES)).toContain("coordinator");
    expect(resolveExperimental({}, "coordinator", {})).toBe(false);
    expect(resolveExperimental({}, "coordinator", { PLANNOTATOR_EXPERIMENTAL: "grid, Coordinator" })).toBe(true);
    expect(resolveExperimental({ experimental: { coordinator: true } }, "coordinator", {})).toBe(true);
    expect(resolveExperimental({ experimental: { coordinator: true } }, "coordinator", { PLANNOTATOR_EXPERIMENTAL: "-coordinator" })).toBe(false);
    // Another feature's switch leaves it off.
    expect(resolveExperimental({ experimental: { grid: true, swarm: true } }, "coordinator", { PLANNOTATOR_EXPERIMENTAL: "grid,swarm" })).toBe(false);
  });

  test("is this computer's own: not shared with linked computers, not turned by an older one's window, not offered to agents", () => {
    expect(INBOX_CAPABILITY_SET_KEYS as readonly string[]).not.toContain("coordinator");
    expect(INBOX_CAPABILITY_SWITCH_KEYS).not.toContain("coordinator");
    expect(INBOX_CAPABILITY_AGENT_IDS as readonly string[]).not.toContain("coordinator");
  });
});
