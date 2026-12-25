import { expect, test } from "bun:test";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { createCoordinatorUnread, type UnreadTell } from "./inbox-coordinator-unread";

test("done never leaves out that a message can still arrive when the thread's computer does not say", async () => {
  const c = { id: "coo_1", thread_id: "chat", managed: [] } as unknown as InboxCoordinator;
  let answer: () => Record<string, unknown> = () => ({});
  const unread = createCoordinatorUnread({
    store: { message: () => null, takeBackAsCoordinator: () => { throw new Error("not asked"); }, coordinatorWaiting: () => [] },
    coordinator: () => c,
    ask: async () => answer(),
    farOf: () => null,
    nameOf: () => "Mini",
    tell: () => {},
  });
  const said = async (next: () => Record<string, unknown>) => ((answer = next), (await unread.done(c, { thread_id: "t1", machine: "ibx_mini" })).text);
  const refuse = (code: string) => () => { throw new InboxError(code, "no"); };
  for (const next of [refuse("machine_offline"), refuse("machine_needs_update"), refuse("thread_not_managed"), () => ({})]) {
    const text = await said(next);
    expect(text).toContain("Mini");
    expect(text).toContain("can still arrive");
  }
  expect(await said(() => ({ json: { waiting: [{ id: "msg_1", at: "2026-12-23T06:07:19.000Z" }] } }))).toContain("msg_1 (written 2026-12-23 06:07 UTC)");
  expect(await said(() => ({ json: { waiting: [] } }))).toBe("");
});

test("an agent on another computer may have a message until that computer confirms the take-back, online or not; done names each computer", async () => {
  const c = { id: "coo_1", thread_id: "chat", managed: [] } as unknown as InboxCoordinator;
  const far: Record<string, { computer: string; away: boolean; withdrawn: boolean } | null> = {
    msg_a: { computer: "Mini", away: false, withdrawn: false },
    msg_b: { computer: "Laptop", away: true, withdrawn: false },
    msg_c: null,
  };
  let known: InboxCoordinator | null = c;
  const back = new Set<string>();
  const message = (id: string) => ({ id, thread_id: "t1", ...(back.has(id) ? { taken_back_at: "2026-12-25T00:00:00.000Z" } : {}) }) as InboxMessage;
  const waiting: UnreadTell[] = Object.keys(far).map((id) => ({ id, at: "2026-12-23T06:07:19.000Z", ...(id === "msg_c" ? { stays: true as const } : {}) }));
  const unread = createCoordinatorUnread({
    store: { message, takeBackAsCoordinator: (id) => (back.add(id), message(id)), coordinatorWaiting: () => waiting },
    coordinator: () => known,
    ask: async () => ({}),
    farOf: (m) => far[m.id]!,
    nameOf: () => "",
    tell: () => {},
  });
  const done = await unread.done(c, { thread_id: "t1" });
  expect(done.text).toMatch(/msg_a \([^)]*Mini may already have it\), msg_b \([^)]*Laptop, which is away, may already have it\), msg_c \([^)]*can't be taken back\)/);
  const first = unread.takeBack("msg_a", "coo_1");
  expect(first.json.may_have_it).toBe(true);
  expect(first.text).toContain("Until Mini confirms it, the agent may already have it. If it does, you are told.");
  expect(unread.takeBack("msg_a", "coo_1").json.may_have_it).toBe(true);
  far.msg_a!.withdrawn = true;
  expect(unread.takeBack("msg_a", "coo_1").json.may_have_it).toBeUndefined();
  // The coordinator lives on another computer than the thread: nothing here can reach it later.
  known = null;
  expect(unread.takeBack("msg_b", "coo_1").text).toContain("Nothing tells you");
});
