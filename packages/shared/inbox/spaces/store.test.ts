/**
 * Local spaces fold exactly as hosted Spaces does: the store records `Recorded` lines and the state is the
 * contract's `apply` over them. Guards the log's rules (seq, refusals, idempotency), its crash and two-writer safety,
 * the cache's rebuild, the id formats, actors and the thread link.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Recorded } from "@plannotator/contract/events";
import { apply, type PlanState } from "@plannotator/contract/state";
import { InboxError } from "../schema";
import { SpaceStore, spaceRequestHash, type Event } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function world() {
  const root = mkdtempSync(join(tmpdir(), "plannotator-spaces-"));
  roots.push(root);
  let t = Date.parse("2026-12-14T10:00:00.000Z");
  const store = new SpaceStore(join(root, "spaces"), () => new Date((t += 1000)));
  const agent = await store.actor({ kind: "agent", host: "claude-code", session: "ses-1", name: "Claude Code" });
  const person = await store.actor({ kind: "person", name: "Ada Novak" });
  return { root, store, agent, person };
}

const refusal = async (run: () => unknown): Promise<string> => {
  try {
    await run();
  } catch (error) {
    if (error instanceof InboxError) return `${error.code}: ${error.message}`;
    throw error;
  }
  return "accepted";
};

const version = (n: number): Event => ({
  type: "version.sent",
  version: n,
  title: "Passkeys for sign-in",
  summary: "Replace email codes with passkeys.",
  phases: [{ name: "Build", steps: [{ id: "s1", title: "Add the passkey table" }, { id: "s2", title: "Offer a passkey" }] }],
  decisions: [],
});

describe("a local space", () => {
  test("a scripted space folds to the state hosted's reducer gives for the same log", async () => {
    const { store, agent, person } = await world();
    const { id } = await store.create({ by: agent, title: "Passkeys", summary: "Replace email codes." });
    const script: [typeof agent, Event][] = [
      [agent, version(1)],
      [person, { type: "plan.started", version: 1, agent, comments: [] }],
      [agent, { type: "step.updated", stepId: "s1", status: "doing" }],
      [agent, { type: "message.posted", text: "Table is in." }],
      [agent, { type: "question.asked", questionId: "reask", prompt: "When should it ask again?", choices: [{ id: "week", label: "After a week" }] }],
      [person, { type: "question.answered", questionId: "reask", choiceId: "week" }],
      [agent, { type: "step.updated", stepId: "s1", status: "done" }],
      [agent, { type: "step.updated", stepId: "s2", status: "dropped" }],
      [agent, { type: "plan.done" }],
    ];
    for (const [by, event] of script) await store.append(id, { by, event });

    // The log on disk is the truth: each line a Recorded, seq 1…10, folded by the contract alone.
    const lines = readFileSync(join(store.root, id, "events.jsonl"), "utf8").trim().split("\n").map((l) => Recorded.parse(JSON.parse(l)));
    expect(lines.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    let folded: PlanState | undefined;
    for (const r of lines) {
      const applied = apply(folded, r);
      if (!applied.ok) throw new Error(applied.reason);
      folded = applied.state;
    }
    expect(store.state(id)).toEqual(folded!);
    expect([folded!.stage, folded!.version, folded!.agent?.id, folded!.questions.reask?.answer?.choiceId]).toEqual(["done", 1, agent.id, "week"]);
    expect(folded!.steps.map((s) => s.status)).toEqual(["done", "dropped"]);
    expect(Object.keys(folded!.people).sort()).toEqual([agent.id, person.id].sort());
  });

  test("the reducer's refusals reach the caller and write nothing: wrong_version, wrong_stage", async () => {
    const { store, agent } = await world();
    const { id } = await store.create({ by: agent, title: "Passkeys", summary: "" });
    expect(await refusal(() => store.append(id, { by: agent, event: version(2) }))).toBe("invalid_transition: wrong_version");
    expect(await refusal(() => store.append(id, { by: agent, event: { type: "plan.done" } }))).toBe("invalid_transition: wrong_stage");
    expect(store.events(id).length).toBe(1);
  });

  test("a whole line the reducer refuses mid-log damages the space: reads stop before it, writes are refused, nothing is appended", async () => {
    const { store, agent } = await world();
    const { id } = await store.create({ by: agent, title: "Passkeys", summary: "" });
    await store.append(id, { by: agent, event: version(1) });
    const file = join(store.root, id, "events.jsonl");
    // A seq taken twice, then a line that would have been fine after it.
    appendFileSync(file, `${JSON.stringify({ seq: 2, at: "2026-12-14T11:00:00.000Z", by: agent, event: { type: "message.posted", text: "stray" } })}\n`);
    appendFileSync(file, `${JSON.stringify({ seq: 3, at: "2026-12-14T11:00:01.000Z", by: agent, event: { type: "message.posted", text: "after" } })}\n`);
    const before = readFileSync(file, "utf8");
    expect(store.read(id)).toMatchObject({ state: { seq: 2 }, damaged: { seq: 2, reason: "out_of_order" } });
    expect(store.events(id).map((r) => r.seq)).toEqual([1, 2]);
    expect(await refusal(() => store.append(id, { by: agent, event: { type: "message.posted", text: "next" } }))).toStartWith("space_damaged: ");
    expect(readFileSync(file, "utf8")).toBe(before);
    // A whole line that is not an event at all damages it the same way.
    const other = await store.create({ by: agent, title: "Other", summary: "" });
    appendFileSync(join(store.root, other.id, "events.jsonl"), `${JSON.stringify({ seq: 2, event: { type: "nope" } })}\n`);
    expect(new SpaceStore(store.root).read(other.id).damaged).toEqual({ seq: 2, reason: "invalid_event" });
  });

  test("the cache follows the log's content, not only its size", async () => {
    const { store, agent } = await world();
    const { id } = await store.create({ by: agent, title: "Passkeys", summary: "" });
    await store.append(id, { by: agent, event: version(1) });
    expect(store.state(id).title).toBe("Passkeys for sign-in");
    // The log rewritten to the same size (a restored copy): the cache must not answer for it.
    const file = join(store.root, id, "events.jsonl");
    writeFileSync(file, readFileSync(file, "utf8").replace("Passkeys for sign-in", "Passkeys for sign-up"));
    expect(store.state(id).title).toBe("Passkeys for sign-up");
  });

  test("the same key and request replay the first result; the same key with another request is refused", async () => {
    const { store, agent } = await world();
    const create = { title: "Passkeys", summary: "Replace email codes." };
    const key = (k: string, request: unknown) => ({ key: k, request: spaceRequestHash(request) });
    const first = await store.create({ by: agent, ...create, idempotency: key("mcp-1", create) });
    const again = await store.create({ by: agent, ...create, idempotency: key("mcp-1", create) });
    expect([again.id, again.replayed]).toEqual([first.id, true]);
    expect(await refusal(() => store.create({ by: agent, title: "Other", summary: "", idempotency: key("mcp-1", { title: "Other" }) }))).toBe("idempotency_conflict: That idempotency key was used for a different request.");
    expect(store.list().length).toBe(1);

    const v1 = version(1);
    const sent = await store.append(first.id, { by: agent, event: v1, idempotency: key("v1", v1) });
    const replay = await store.append(first.id, { by: agent, event: v1, idempotency: key("v1", v1) });
    expect([replay.result, replay.replayed]).toEqual([sent.result, true]);
    expect(await refusal(() => store.append(first.id, { by: agent, event: version(2), idempotency: key("v1", version(2)) }))).toStartWith("idempotency_conflict");
    expect(store.events(first.id).map((r) => r.seq)).toEqual([1, 2]);
  });

  test("a key whose event a crash cut off is no key: the retry records the write once", async () => {
    const { store, agent } = await world();
    const { id } = await store.create({ by: agent, title: "Passkeys", summary: "" });
    const v1 = version(1);
    const idem = { key: "v1", request: spaceRequestHash(v1) };
    // The key line was written, the event never was.
    appendFileSync(join(store.root, id, "keys.jsonl"), `${JSON.stringify({ ...idem, seq: 2, line: "0".repeat(64), result: { seq: 2, stage: "waiting" } })}\n`);
    const sent = await store.append(id, { by: agent, event: v1, idempotency: idem });
    expect([sent.replayed, store.events(id).length]).toEqual([false, 2]);
    expect((await store.append(id, { by: agent, event: v1, idempotency: idem })).replayed).toBe(true);
  });

  test("a thread link is part of the keyed write: a crash after the event and before the link is mended by the retry", async () => {
    const { store, agent } = await world();
    const create = { title: "Passkeys", summary: "" };
    const idem = { key: "mcp-1", request: spaceRequestHash(create) };
    const { id } = await store.create({ by: agent, ...create, idempotency: idem, threadId: "msg_thread1" });
    const links = join(store.root, id, "links.jsonl");
    // The crash: the event is on disk, the link is not.
    writeFileSync(links, "");
    expect(store.originOf(id)).toBeNull();
    expect((await store.create({ by: agent, ...create, idempotency: idem, threadId: "msg_thread1" })).replayed).toBe(true);
    expect(store.originOf(id)).toBe("msg_thread1");

    const message: Event = { type: "message.posted", text: "Linked from another thread." };
    const keyed = { key: "m1", request: spaceRequestHash(message) };
    await store.append(id, { by: agent, event: message, idempotency: keyed, link: "msg_thread2" });
    writeFileSync(links, readFileSync(links, "utf8").split("\n")[0] + "\n");
    expect(store.spacesOfThread("msg_thread2")).toEqual([]);
    expect((await store.append(id, { by: agent, event: message, idempotency: keyed, link: "msg_thread2" })).replayed).toBe(true);
    expect(store.spacesOfThread("msg_thread2")).toEqual([id]);
    expect(store.events(id).length).toBe(2);
  });

  test("a last line cut short by a crash is not read, and the next write starts on a new line", async () => {
    const { store, agent } = await world();
    const { id } = await store.create({ by: agent, title: "Passkeys", summary: "" });
    const file = join(store.root, id, "events.jsonl");
    appendFileSync(file, '{"seq":2,"at":"2026-12-14T11:00:00.000Z","by":{"kind":"agent"');
    const reopened = new SpaceStore(store.root);
    expect(reopened.state(id).seq).toBe(1);
    expect((await reopened.append(id, { by: agent, event: version(1) })).result).toEqual({ seq: 2, stage: "waiting" });
    expect(reopened.events(id).map((r) => r.event.type)).toEqual(["plan.created", "version.sent"]);
  });

  test("a cached state from another stateVersion is rebuilt from the log", async () => {
    const { store, agent } = await world();
    const { id } = await store.create({ by: agent, title: "Passkeys", summary: "" });
    await store.append(id, { by: agent, event: version(1) });
    const cacheFile = join(store.root, id, "state.json");
    const cache = JSON.parse(readFileSync(cacheFile, "utf8"));
    const truth = store.state(id);
    writeFileSync(cacheFile, JSON.stringify({ ...cache, stateVersion: cache.stateVersion - 1, state: { ...cache.state, title: "stale" } }));
    expect(store.state(id)).toEqual(truth);
    expect(JSON.parse(readFileSync(cacheFile, "utf8")).stateVersion).toBe(cache.stateVersion);
  });

  test("two processes appending at once: every write lands, seq 1…n with no gap or repeat", async () => {
    const { root, store, agent } = await world();
    const { id } = await store.create({ by: agent, title: "Passkeys", summary: "" });
    const script = join(root, "writer.ts");
    writeFileSync(
      script,
      `import { SpaceStore } from ${JSON.stringify(join(import.meta.dir, "store.ts"))};
const [root, id, who] = process.argv.slice(2);
const store = new SpaceStore(root);
const by = { kind: "agent", id: "agt_" + who.repeat(32), name: "Writer" };
for (let i = 0; i < 25; i++) await store.append(id, { by, event: { type: "message.posted", text: who + " " + i } });
`,
    );
    const writers = ["a", "b"].map((who) => Bun.spawn([process.execPath, script, store.root, id, who], { stdout: "ignore", stderr: "pipe" }));
    const codes = await Promise.all(writers.map((w) => w.exited));
    expect(codes).toEqual([0, 0]);
    const seqs = store.events(id).map((r) => r.seq);
    expect(seqs).toEqual(Array.from({ length: 51 }, (_, i) => i + 1));
    expect(store.state(id).seq).toBe(51);
  });

  test("a holder stalled past the lock's 60 s, its lock taken over meanwhile, appends nothing: space_busy, one seq each", async () => {
    const { root, store, agent } = await world();
    const { id } = await store.create({ by: agent, title: "Passkeys", summary: "" });
    const marks = join(root, "marks");
    mkdirSync(marks);
    const script = join(root, "stalled.ts");
    writeFileSync(
      script,
      `import { existsSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SpaceStore } from ${JSON.stringify(join(import.meta.dir, "store.ts"))};
const [root, id, marks] = process.argv.slice(2);
const pause = new Int32Array(new SharedArrayBuffer(4));
// Called inside the write, the lock held: the lock grows old (a holder stalled past 60 s), then waits for the test.
const store = new SpaceStore(root, () => {
  const old = new Date(Date.now() - 120_000);
  utimesSync(join(root, id, ".lock"), old, old);
  writeFileSync(join(marks, "paused"), "");
  while (!existsSync(join(marks, "go"))) Atomics.wait(pause, 0, 0, 10);
  return new Date();
});
const by = { kind: "agent", id: "agt_" + "a".repeat(32), name: "Stalled" };
try {
  await store.append(id, { by, event: { type: "message.posted", text: "stalled" }, idempotency: { key: "k", request: "r" } });
  console.log("appended");
} catch (error) {
  console.log(error.code);
}
`,
    );
    const stalled = Bun.spawn([process.execPath, script, store.root, id, marks], { stdout: "pipe", stderr: "pipe" });
    for (let i = 0; i < 1000 && !existsSync(join(marks, "paused")); i++) await Bun.sleep(10);
    // Another process (this one) judges the old lock dead, takes it over and writes seq 2.
    await store.append(id, { by: agent, event: { type: "message.posted", text: "took over" } });
    writeFileSync(join(marks, "go"), "");
    expect((await new Response(stalled.stdout).text()).trim()).toBe("space_busy");
    expect(await stalled.exited).toBe(0);
    expect(store.read(id).damaged).toBeNull();
    expect(store.events(id).map((r) => [r.seq, r.event.type === "message.posted" ? r.event.text : r.event.type])).toEqual([[1, "plan.created"], [2, "took over"]]);
    expect(existsSync(join(store.root, id, "keys.jsonl"))).toBe(false);
  });

  test("ids are hosted's format; actors are minted once and kept; a thread links without touching the log", async () => {
    const { store, agent, person } = await world();
    const { id } = await store.create({ by: agent, title: "Passkeys", summary: "", threadId: "msg_thread1" });
    expect(id).toMatch(/^pln_[0-9a-f]{32}$/);
    expect(agent.id).toMatch(/^agt_[0-9a-f]{32}$/);
    expect(person.id).toMatch(/^usr_[0-9a-f]{32}$/);
    const reopened = new SpaceStore(store.root);
    expect((await reopened.actor({ kind: "agent", host: "claude-code", session: "ses-1", name: "Claude" })).id).toBe(agent.id);
    expect((await reopened.actor({ kind: "person", name: "Ada" })).id).toBe(person.id);
    expect((await reopened.actor({ kind: "agent", host: "claude-code", session: "ses-2", name: "Claude Code" })).id).not.toBe(agent.id);

    await reopened.link(id, "msg_thread2");
    await reopened.link(id, "msg_thread2");
    expect(reopened.originOf(id)).toBe("msg_thread1");
    expect([reopened.spacesOfThread("msg_thread1"), reopened.spacesOfThread("msg_thread2")]).toEqual([[id], [id]]);
    // The log holds only the space's own events.
    expect(reopened.events(id).map((r) => r.event.type)).toEqual(["plan.created"]);
    expect(await refusal(() => reopened.state("pln_../../etc"))).toBe("not_found: No such space.");
  });

  test("the windows hear each event that lands, once; a replay or a refusal says nothing, and a failing listener refuses nothing", async () => {
    const { store, agent } = await world();
    const heard: [string, number][] = [];
    store.listen(() => {
      throw new Error("a closed stream");
    });
    const off = store.listen((id, seq) => heard.push([id, seq]));
    const { id } = await store.create({ by: agent, title: "Passkeys", summary: "" });
    const key = { key: "msg-1", request: spaceRequestHash({ text: "hi" }) };
    await store.append(id, { by: agent, event: { type: "message.posted", text: "hi" }, idempotency: key });
    await store.append(id, { by: agent, event: { type: "message.posted", text: "hi" }, idempotency: key });
    expect(await refusal(() => store.append(id, { by: agent, event: version(3) }))).toStartWith("invalid_transition");
    off();
    await store.append(id, { by: agent, event: { type: "message.posted", text: "after" } });
    expect(heard).toEqual([
      [id, 1],
      [id, 2],
    ]);
    expect(store.state(id).seq).toBe(3);
  });
});
