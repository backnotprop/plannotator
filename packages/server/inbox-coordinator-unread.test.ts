import { expect, test } from "bun:test";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { createCoordinatorUnread } from "./inbox-coordinator-unread";

test("done never leaves out that a message can still arrive when the thread's computer does not say", async () => {
  const c = { id: "coo_1", thread_id: "chat", managed: [] } as unknown as InboxCoordinator;
  let answer: () => Record<string, unknown> = () => ({});
  const unread = createCoordinatorUnread({
    store: { message: () => null, takeBackAsCoordinator: () => { throw new Error("not asked"); }, coordinatorWaiting: () => [] },
    coordinator: () => c,
    ask: async () => answer(),
    awayOf: () => null,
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
