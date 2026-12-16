/**
 * Which item a coordinator's choice belongs to as the thread goes on (joinLooks in inbox-looks.ts).
 *
 * What regresses if this fails: work held for the person's yes falls off their list, because its agent started to mark
 * it, gave it a name, or took another draft's place; or a choice jumps to a different thing of the same thread.
 */
import { expect, test } from "bun:test";
import { inboxLooksOf, type InboxLookItem, type InboxLookMessage } from "@plannotator/core/inbox-looks";
import { joinLooks } from "./inbox-looks";

const at = (id: string) => new Date(1_800_000_000_000 + Number(id.slice(5)) * 1000).toISOString();
const view = (label: string, side: "before" | "after" | null) => ({ attachment_id: `att_${label}`, sent_sha256: label, kind: "image" as const, label, side, width: null, height: null });
const shown = (n: number, name?: string | null, word: "new" | "redone" | "different" = "new"): InboxLookMessage => ({
  id: `msg_0${n}`, at: at(`msg_0${n}`), by: "agent", looked: null, acked: null, answers: null, words: null,
  views: [view("before", "before"), view("after", "after")],
  mark: name === undefined ? null : { word, name },
});
const items = (messages: InboxLookMessage[]) =>
  inboxLooksOf("msg_t", messages, false).map((l) => ({ id: l.newest.id, key: l.key, state: l.state, at: l.newest.at, earlier: l.earlier.map((e) => ({ id: e.message.id, at: e.message.at })), thread: { id: "msg_t" } }) as unknown as InboxLookItem);
/** The item that has the choice said about `version` when the thread was `before`, once it is `after`. */
const listed = (before: InboxLookMessage[], version: string, after: InboxLookMessage[], choice: "show" | "leave" = "show") => {
  const item = items(before).find((i) => i.id === version)!.key;
  const list = { items: items(after), goals: [], listed: [{ item, version, choice, why: "Asked.", at: at("msg_09"), coordinator: "coo" }] };
  return joinLooks([list], null, true).filter((i) => i.list).map((i) => i.id);
};

test("a hold stays with its thing when the agent marks it, names it, or sends it again", () => {
  const draft = shown(1);
  expect(listed([draft], "msg_01", [draft, shown(2, "The list")])).toEqual(["msg_02"]);
  expect(listed([draft], "msg_01", [draft, shown(2, "The list"), shown(3, "The menu")])).toEqual(["msg_02"]);
  // A second draft, after a named thing: the next named one took its place.
  const second = [shown(1, "The list"), shown(2)];
  expect(listed(second, "msg_02", [...second, shown(3, "The menu")])).toEqual(["msg_03"]);
  // A redo without a name, and one more after it, are still the thing it was held on.
  const list = [draft, shown(2, "The list")];
  expect(listed(list, "msg_02", [...list, shown(3, null, "redone"), shown(4, null, "different")])).toEqual(["msg_04"]);
});

test("another thing of the thread never takes a choice, and what was left out is asked about again when it changes", () => {
  const two = [shown(1, "The list"), shown(2, "The menu")];
  expect(listed(two, "msg_01", two)).toEqual(["msg_01"]);
  expect(listed(two, "msg_01", [...two, shown(3, "The menu")])).toEqual(["msg_01"]);
  expect(listed(two, "msg_01", two, "leave")).toEqual(["msg_01"]);
  expect(listed(two, "msg_01", [...two, shown(3, "The list")], "leave")).toEqual([]);
});
