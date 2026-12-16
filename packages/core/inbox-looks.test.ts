/**
 * What counts as one thing the person looks at in Review, and where it stands (inbox-looks.ts).
 *
 * What regresses if this fails: a finished picture nobody sees because its agent forgot the word; every version of one
 * thing shown as its own; a draft beside the real thing; something the person sent back that never comes back to them.
 */
import { expect, test } from "bun:test";
import { inboxLookSide, inboxLooksOf, readInboxLook, type InboxLookMessage, type InboxLookWord } from "./inbox-looks";

let tick = 0;
const view = (label: string) => ({ attachment_id: `att_${label}`, sent_sha256: label, kind: "image" as const, label, side: inboxLookSide(label, ""), width: null, height: null });
const base = () => ({ at: new Date(1_800_000_000_000 + ++tick * 1000).toISOString(), views: [], mark: null, looked: null, acked: null, answers: null, words: null });
const shows = (id: string, labels: string[], word?: InboxLookWord, name: string | null = null): InboxLookMessage => ({ ...base(), id, by: "agent", views: labels.map(view), mark: word ? { word, name } : null });
const says = (id: string, answers: string, words: string): InboxLookMessage => ({ ...base(), id, by: "person", answers, words });
const read = (messages: InboxLookMessage[], merged = false) =>
  inboxLooksOf("t", messages, merged).map((l) => ({ id: l.newest.id, state: l.state, earlier: l.earlier.map((e) => [e.message.id, e.said]), back: l.sentBack?.text ?? null }));

test("what they sent back waits for them once it is there again, with their words; a first showing never waits", () => {
  const first = [shows("a", ["list"], "new"), says("r", "a", "Too dense.")];
  expect(read(first.slice(0, 1))).toEqual([{ id: "a", state: "finished", earlier: [], back: null }]);
  expect(read(first)).toEqual([{ id: "a", state: "sent_back", earlier: [], back: null }]);
  expect(read([...first, shows("b", ["list"], "new")])).toEqual([{ id: "b", state: "waiting", earlier: [["a", "Too dense."]], back: "Too dense." }]);
  // Said elsewhere (to a coordinator): the agent's word is enough.
  expect(read([shows("a", ["list"], "redone")])[0]!.state).toBe("waiting");
  // Their thumb on a later version ends it.
  expect(read([...first, { ...shows("b", ["list"], "redone"), acked: base().at }])[0]!.state).toBe("good");
  // Words after Looks good take it back; a mark on the picture with no words is an answer too.
  const good = { ...shows("c", ["list"], "new"), looked: { at: base().at } };
  expect(read([good])[0]!.state).toBe("good");
  expect(read([good, says("r2", "c", "")])[0]!.state).toBe("sent_back");
});

test("two named things in one thread are two items, and a name is the same in any case", () => {
  expect(read([shows("a", ["x"], "new", "The list"), shows("b", ["x"], "picked", "The menu"), shows("c", ["x"], "new", "the list")])).toEqual([
    { id: "c", state: "finished", earlier: [["a", null]], back: null },
    { id: "b", state: "picked", earlier: [], back: null },
  ]);
});

test("a redo under another name is the next version of what they sent back, never a second item", () => {
  expect(read([shows("a", ["x"], "new", "The list"), shows("b", ["x"], "new", "The menu"), says("r", "a", "Too dense."), shows("c", ["x"], "redone", "B, roomier")])).toEqual([
    { id: "c", state: "waiting", earlier: [["a", "Too dense."]], back: "Too dense." },
    { id: "b", state: "finished", earlier: [], back: null },
  ]);
  // Words on another item after it do not move it, and its new name is that item's from then on.
  const sent = [shows("a", ["x"], "new", "The list"), shows("b", ["x"], "new", "The menu"), says("r1", "b", "Wrong colour."), says("r2", "a", "Too dense."), shows("c", ["x"], "redone", "List B"), says("r3", "b", "Still wrong.")];
  expect(read(sent).map((l) => [l.id, l.state])).toEqual([["c", "waiting"], ["b", "sent_back"]]);
  expect(read([...sent, shows("d", ["x"], "new", "List B")]).map((l) => l.id)).toEqual(["d", "b"]);
  // Nothing sent back here, and two it could be: its own item, so neither is hidden.
  expect(read([...sent.slice(0, 2), shows("c", ["x"], "redone", "List B")]).map((l) => l.id)).toEqual(["a", "b", "c"]);
});

test("a picture's side comes from what it is called, else from its file's name", () => {
  expect([inboxLookSide("The list today", "1.png"), inboxLookSide("The orange bag", "after.png"), inboxLookSide("Before and after", "after.png"), inboxLookSide("The bag", "bag.png")]).toEqual(["before", "after", null, null]);
});

test("a forgotten word loses no picture: before and after, or the last one of merged work", () => {
  expect(read([shows("a", ["sketch"])])).toEqual([]);
  expect(read([shows("a", ["sketch"]), shows("b", ["List before", "List after"])]).map((l) => l.id)).toEqual(["b"]);
  expect(read([shows("a", ["sketch"]), shows("b", ["done"])], true).map((l) => l.id)).toEqual(["b"]);
  // A marked one takes the place of what came before it unmarked.
  expect(read([shows("a", ["before", "after"]), shows("b", ["x"], "new", "The list")], true).map((l) => l.id)).toEqual(["b"]);
});

test("an agent's word is read, or refused with the field it got wrong", () => {
  expect(readInboxLook("new", "  The   list ")).toEqual({ ok: true, mark: { word: "new", name: "The list" } });
  expect(readInboxLook(undefined, undefined)).toEqual({ ok: true, mark: null });
  expect(readInboxLook("done", undefined)).toMatchObject({ ok: false, field: "look" });
  expect(readInboxLook(undefined, "The list")).toMatchObject({ ok: false, field: "look_name" });
});

test("a marked version of an unmarked thing keeps its key, whatever its name: a coordinator's hold on it stays", () => {
  const key = (messages: InboxLookMessage[]) => inboxLooksOf("t", messages, false).map((l) => l.key);
  const draft = shows("a", ["Before", "After"]);
  expect(key([draft])).toEqual(["t/"]);
  const named = [draft, shows("b", ["x"], "new", "The list")];
  expect(key(named)).toEqual(["t/"]);
  const two = [...named, shows("c", ["x"], "new", "The menu"), shows("d", ["x"], "new", "the list")];
  expect(key(two).sort()).toEqual(["t/", "t/the menu"]);
  // An unnamed one after it is its own thing, never mixed into the named one.
  expect(new Set(key([...two, shows("e", ["x"], "new")])).size).toBe(3);
});
