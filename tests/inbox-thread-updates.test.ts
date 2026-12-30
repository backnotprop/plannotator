import { THREAD_KEEP } from "../packages/inbox/data/client";
import { expect, test } from "bun:test";
import type { ThreadModel } from "../packages/core/inbox-wire-models";
import { createThreadReader } from "../packages/inbox/threadUpdates";
import { createThreadUpdates } from "../packages/server/inbox-thread-updates";

function chat(length = 972): ThreadModel {
  return {
    serverSession: "first",
    cursor: 23,
    thread: {
      thread_id: "desk",
      messages: Array.from({ length }, (_, i) => ({ id: String(i), seq: i, body: "Report " + i + " .".repeat(length > 1_000 ? 1 : 800) })),
    },
  } as ThreadModel;
}

for (const path of ["/threads/desk", "/m/other/threads/desk"]) {
  test(`only changed messages travel, with fresh run and cursor, on ${path}`, async () => {
    const read = createThreadReader();
    let answer = createThreadUpdates();
    const current = chat();
    const sizes: number[] = [];
    const get = async (url: string) => {
      const result = answer(current, new URL(url, "http://local").searchParams.get("known_messages"));
      sizes.push(result.thread.messages.length);
      return JSON.parse(JSON.stringify(result));
    };
    expect(await read(path, get)).toEqual(current);
    current.cursor++;
    current.run = null;
    expect(await read(path, get)).toEqual(current);
    // The original seq stays the same when a field on an old message changes.
    current.thread.messages[2]!.sent_annotations = 3;
    current.thread.messages.push({ ...current.thread.messages[4]!, id: "new", body: "Next" });
    expect(await read(path, get)).toEqual(current);
    current.thread.messages.pop();
    expect(await read(path, get)).toEqual(current);
    current.thread.messages.splice(970, 1);
    expect(await read(path, get)).toEqual(current);
    current.serverSession = "second";
    answer = createThreadUpdates();
    expect(await read(path, get)).toEqual(current);
    expect(sizes).toEqual([972, 0, 2, 0, 1, 971]);
    expect(answer(current, null).thread.messages).toHaveLength(971);
  });
}

test("going back to a long thread after others brings only what changed there, not the whole thread", async () => {
  const read = createThreadReader();
  const answer = createThreadUpdates();
  const chats = new Map(["desk", ...Array.from({ length: THREAD_KEEP }, (_, i) => "other" + i)].map((id) => {
    const model = chat(40);
    model.thread.thread_id = id;
    return ["/threads/" + id, model] as const;
  }));
  let sent = 0;
  const get = async (url: string) => {
    const { pathname, searchParams } = new URL(url, "http://local");
    const result = answer(chats.get(pathname)!, searchParams.get("known_messages"));
    sent = result.thread.messages.length;
    return JSON.parse(JSON.stringify(result));
  };
  const [desk, ...others] = [...chats.keys()];
  const current = chats.get(desk!)!;
  await read(desk!, get);
  for (const path of others.slice(0, THREAD_KEEP - 1)) await read(path, get);
  current.thread.messages.push({ ...current.thread.messages[0]!, id: "new", body: "Next" });
  expect(await read(desk!, get)).toEqual(current);
  expect(sent).toBe(1);
  // One more than is kept: the thread comes whole again, and right.
  for (const path of others) await read(path, get);
  expect(await read(desk!, get)).toEqual(current);
  expect(sent).toBe(41);
});

test("a late read uses its own base even if another change landed first", async () => {
  const path = "/threads/desk";
  const read = createThreadReader();
  const answer = createThreadUpdates();
  const current = chat(40);
  const get = async (url: string) => JSON.parse(JSON.stringify(answer(current, new URL(url, "http://local").searchParams.get("known_messages"))));
  await read(path, get);
  const before = structuredClone(current);
  let release!: () => void;
  const hold = new Promise<void>((done) => { release = done; });
  const late = read(path, async (url) => {
    const held = await get(url);
    await hold;
    return held;
  });
  current.thread.messages[0]!.body = "New answer";
  expect(await read(path, get)).toEqual(current);
  release();
  expect(await late).toEqual(before);
  expect(await read(path, get)).toEqual(current);
});

test("a cold lookup learns the linked route, and a broken patch is retried in full on that route", async () => {
  const read = createThreadReader();
  const current = chat(40);
  const owner = "/m/other/threads/desk";
  await read("/threads/desk?machines=1", async () => ({ ...current, message_stamp: "base" }), () => owner);
  const paths: string[] = [];
  const result = await read(owner, async (url) => {
    paths.push(url);
    if (url === owner) return current;
    return {
      ...current,
      message_patch: { from: "base", length: 42, positions: [41] },
      thread: { ...current.thread, messages: [current.thread.messages[0]!] },
    };
  });
  expect(paths).toEqual([owner + "?known_messages=base", owner]);
  expect(result).toEqual(current);
});

test("a server without patch support can still answer even when the window has a stamp", async () => {
  const read = createThreadReader();
  const path = "/threads/desk";
  await read(path, async () => ({ ...chat(40), message_stamp: "previous" }));
  const current = chat(41);
  expect(await read(path, async () => current)).toEqual(current);
});

test("the server forgets the longest-unread threads once they hold too many messages, and answers whole", () => {
  const answer = createThreadUpdates();
  const read = (id: string, known: string | null) => {
    const model = chat(20_000);
    model.thread.thread_id = id;
    return answer(model, known) as ThreadModel & { message_stamp: string; message_patch?: object };
  };
  const stamps = Object.fromEntries(["a", "b", "a", "c"].map((id) => [id, read(id, null).message_stamp]));
  expect(read("a", stamps.a!).message_patch).toBeDefined();
  expect(read("b", stamps.b!).message_patch).toBeUndefined();
});
