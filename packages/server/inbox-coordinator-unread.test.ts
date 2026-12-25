import { expect, test } from "bun:test";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { createCoordinatorUnread } from "./inbox-coordinator-unread";

function world(managed: object[], waiting: Record<string, { ended: string[]; going: string[] }> = {}) {
  const c = { id: "coo_1", thread_id: "chat", managed } as unknown as InboxCoordinator;
  const w = { c, waiting, online: false, error: null as InboxError | null, asked: [] as string[], told: [] as string[] };
  const unread = createCoordinatorUnread({
    store: {
      message: () => null,
      takeBackAsCoordinator: () => { throw new Error("not asked"); },
      endCoordinatorTells: (thread) => {
        const said = waiting[thread] ?? { ended: [], going: [] };
        if (said.ended.length) waiting[thread] = { ended: [], going: [] };
        return said;
      },
    },
    list: () => [c],
    owe: (_id, thread, owed) => void Object.assign(c.managed.find((m) => m.thread_id === thread)!, { tells_owed: owed || undefined }),
    ask: async (_machine, _c, body) => {
      w.asked.push(body.thread!);
      if (w.error) throw w.error;
      return { json: { ended: ["msg_far"], going: [] } };
    },
    online: () => w.online,
    nameOf: () => "Mini",
    tell: (_c, body) => void w.told.push(body),
  });
  return { w, unread };
}

test("a hand-over that fails after its thread was done ends then, and the coordinator is told once", async () => {
  const entry = { thread_id: "t1", done_at: "2026-12-25T00:00:00Z" };
  const { w, unread } = world([entry], { t1: { ended: [], going: ["msg_1"] } });
  expect((await unread.done(w.c, entry)).json).toEqual({});
  unread.sweep();
  expect(w.told).toEqual([]);
  w.waiting.t1 = { ended: ["msg_1"], going: [] };
  unread.sweep();
  unread.sweep();
  expect(w.told).toHaveLength(1);
  expect(w.told[0]).toContain("msg_1");
});

test("what waited in done threads before this Inbox started ends at its first look; a thread taken on again keeps its words", () => {
  const done = (thread_id: string) => ({ thread_id, done_at: "2026-12-25T00:00:00Z" });
  const { w, unread } = world([done("t1"), done("t2"), { thread_id: "t2" }], { t1: { ended: ["msg_1"], going: [] }, t2: { ended: ["msg_2"], going: [] } });
  unread.sweep();
  expect(w.told).toHaveLength(1);
  expect(w.waiting.t2!.ended).toEqual(["msg_2"]);
});

test("a computer that was away is asked once it is back, and once only", async () => {
  const entry = { thread_id: "t1", machine: "ibx_mini", done_at: "2026-12-25T00:00:00Z" };
  const { w, unread } = world([entry]);
  w.error = new InboxError("machine_offline", "away");
  expect((await unread.done(w.c, entry)).text).toContain("Mini is away");
  unread.sweep();
  expect(w.asked).toHaveLength(1);
  w.online = true;
  w.error = null;
  for (let i = 0; i < 3; i++) unread.sweep(), await Bun.sleep(1);
  expect(w.asked).toHaveLength(2);
  expect(w.told[0]).toContain("msg_far");
});
