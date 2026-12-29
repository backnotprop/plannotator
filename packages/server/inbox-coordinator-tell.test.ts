/**
 * Whom a coordinator's `tell`, `show`, `answer`, `restart` and `close` mean by a thread's agent (inbox-thread-agent.ts), on
 * two real Inboxes linked both ways: the agent the thread was started for, or was handed to, whoever wrote last.
 *
 * What regresses: the three ways it went wrong on 2026-12-15 (a reviewer's findings in an author's thread, an author's
 * "ready for your second look" in a reader's, the coordinator's own send_message in either), each answered "Told" while
 * another agent read the words; words for another agent in the thread with no way to send them; the same on a thread
 * whose agent runs on the other computer, and after the person gave the thread to another agent.
 *
 * Starts Inboxes: CI runs it.
 */
import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH } from "@plannotator/shared/inbox/connection";
import { joinSwarm, startSwarm } from "@plannotator/shared/inbox/swarm";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "./inbox";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });

interface Machine {
  name: string;
  id: string;
  folder: string;
  server: InboxServer;
  ended: number[];
}

const COORD = "ses-coord";
const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
const window = (m: Machine) => ({ Origin: at(m), "Sec-Fetch-Site": "same-origin" });
const post = async (m: Machine, path: string, body: Json, headers: Record<string, string> = {}) => {
  const res = await fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Json };
};
/** One poll of a session's connection: the words that reached it, taken. */
async function poll(m: Machine, session: string, host = "claude-code"): Promise<string> {
  const token = { Authorization: `Bearer ${m.server.token}` };
  const { json } = await post(m, INBOX_BRIDGE_POLL_PATH, { session, host, project_path: m.folder, waitMs: 0, tags: true, busy: false }, token);
  for (const { id } of json.commands as { id: string }[]) await post(m, INBOX_BRIDGE_EVENT_PATH, { session, host, type: "delivered", id }, token);
  return JSON.stringify(json.commands);
}

describe("a coordinator's words reach the thread's own agent", () => {
  const dirs: string[] = [];
  const saved = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, relay: process.env.PLANNOTATOR_RELAY_URL };
  let machines: [Machine, Machine];
  let n = 0;

  beforeAll(async () => {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
    process.env.PLANNOTATOR_RELAY_URL = "http://127.0.0.1:9";
    const made: Machine[] = [];
    for (const name of ["Studio", "Laptop"]) {
      const root = realpathSync(mkdtempSync(join(tmpdir(), `plannotator-tell-${name.toLowerCase()}-`)));
      dirs.push(root);
      const folder = join(root, "ledger");
      mkdirSync(folder);
      const m = { name, folder, ended: [] } as unknown as Machine;
      m.server = await startInboxServer({
        dataDir: join(root, "data"), binaryPath: null, phones: false, coordinator: true, tailscale, readProjectRepo: async () => null, launchHosts: () => [],
        agentClose: { listing: async () => "", endProcess: (pid) => (m.ended.push(pid), true), typedAt: async () => null, sleep: async () => {} },
      });
      m.id = ((await (await fetch(`${at(m)}/api/inbox/health`)).json()) as Json).inbox_id;
      made.push(m);
    }
    machines = made as [Machine, Machine];
    const [studio, laptop] = machines;
    const offered = (await post(laptop, "/api/inbox/machines/offer", {})).json;
    expect((await post(studio, "/api/inbox/machines/link", { link: offered.link, address: at(laptop), back: at(studio) })).status).toBe(201);
    for (const m of machines) {
      await poll(m, COORD + m.name);
      const project = m.server.store.ensureProject({ name: "ledger", root: m.folder });
      const chat = m.server.store.startPersonThread({ project_id: project.id, body: "Keep the release moving.", to: { host: "claude-code", session: COORD + m.name }, idempotency_key: "chat" }).message;
      await poll(m, COORD + m.name);
      await post(m, "/api/inbox/coordinators", { serverSession: m.server.serverSession, thread_id: chat.id, name: "Release week" }, window(m));
      await poll(m, COORD + m.name);
    }
  }, 120_000);

  afterAll(() => {
    for (const m of machines ?? []) m.server.stop();
    for (const [name, value] of [["PLANNOTATOR_TEST_SANDBOX", saved.sandbox], ["PLANNOTATOR_RELAY_URL", saved.relay]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  const command = (m: Machine, body: Json) => post(m, "/api/inbox/coordinator", { by: { host: "claude-code", session: COORD + m.name }, ...body });
  const says = (m: Machine, session: string, name: string, body: string, extra: Json = {}) =>
    m.server.store.sendMessage({ project_id: m.server.store.ensureProject({ name: "ledger", root: m.folder }).id, author: { kind: "agent", host: name === "Codex" ? "codex" : "claude-code", session, name, ...extra.by }, body, wakes: true, ...(extra.reply_to ? { reply_to: extra.reply_to } : {}) }).message.id;

  /** An author's thread and a reviewer, both running here, the thread held by the coordinator. */
  const authored = async (m: Machine) => {
    const [author, reviewer] = [`ses-author-${++n}`, `ses-reviewer-${n}`];
    await poll(m, author);
    await poll(m, reviewer);
    const thread = says(m, author, "Author", "The PR is up.");
    expect((await command(m, { verb: "adopt", thread })).status).toBe(200);
    return { author, reviewer, thread };
  };

  /** The thread's open question as `show` lists it. */
  const questionOf = async (m: Machine, thread: string) => (await command(m, { verb: "show", thread })).json.json.questions[0].id as string;

  test("a reviewer's findings in an author's thread: tell still reaches the author, and says so; show names the author", async () => {
    const [m] = machines;
    const { author, reviewer, thread } = await authored(m);
    says(m, reviewer, "Reviewer", "Two findings.", { reply_to: thread });
    const told = await command(m, { verb: "tell", thread, text: "Fix both findings." });
    expect([await poll(m, author), await poll(m, reviewer)]).toEqual([expect.stringContaining("Fix both findings."), "[]"]);
    expect(told.json.text).toContain("Author");
    expect((await command(m, { verb: "show", thread })).json.json.agent.name).toBe("Author");
  }, 30_000);

  test("an author's \"ready for your second look\" in a reader's thread: tell still reaches the reader", async () => {
    const [m] = machines;
    const [reader, author] = [`ses-reader-${++n}`, `ses-author-${n}`];
    await poll(m, reader);
    await poll(m, author);
    const { store } = m.server;
    const project = store.ensureProject({ name: "ledger", root: m.folder });
    // The thread was started for the reader, as `start` and `send` start one: the reader has not written in it yet.
    const thread = store.startPersonThread({ project_id: project.id, body: "Read the PR.", to: { host: "claude-code", session: reader }, idempotency_key: reader }).message.id;
    await command(m, { verb: "adopt", thread });
    await poll(m, reader);
    says(m, author, "Author", "Ready for your second look.", { reply_to: thread });
    await command(m, { verb: "tell", thread, text: "Look at the PR again." });
    expect([await poll(m, reader), await poll(m, author)]).toEqual([expect.stringContaining("Look at the PR again."), "[]"]);
  }, 30_000);

  test("the coordinator's own send_message in a thread: its next tell never comes back to it", async () => {
    const [m] = machines;
    const { author, thread } = await authored(m);
    says(m, COORD + m.name, "Claude Code", "The other PR merged.", { reply_to: thread });
    await command(m, { verb: "tell", thread, text: "Merge main in." });
    expect([await poll(m, author), await poll(m, COORD + m.name)]).toEqual([expect.stringContaining("Merge main in."), "[]"]);
  }, 30_000);

  test("--to names another agent in the thread; a name not there, or the coordinator's own, sends nothing and lists who is there", async () => {
    const [m] = machines;
    const { author, reviewer, thread } = await authored(m);
    says(m, reviewer, "Reviewer", "Two findings.", { reply_to: thread });
    says(m, COORD + m.name, "Claude Code", "Thanks.", { reply_to: thread });
    expect((await command(m, { verb: "show", thread })).json.text).toContain('also in it: "Reviewer" (tell --to)');
    const told = await command(m, { verb: "tell", thread, text: "Is the second one real?", to: "reviewer" });
    expect(told.json.json.to).toEqual({ name: "Reviewer", session: reviewer });
    expect([await poll(m, reviewer), await poll(m, author)]).toEqual([expect.stringContaining("Is the second one real?"), "[]"]);
    // The thread's own agent is unchanged by words to another.
    expect((await command(m, { verb: "tell", thread, text: "Go on." })).json.json.to.name).toBe("Author");
    for (const to of ["Nobody", "Claude Code"]) {
      const refused = await command(m, { verb: "tell", thread, text: "Lost words.", to });
      expect([refused.status, refused.json.code]).toEqual([404, "agent_not_in_thread"]);
      expect(refused.json.error).toContain('"Author", "Reviewer"');
    }
    for (const session of [author, reviewer, COORD + m.name]) expect(await poll(m, session)).not.toContain("Lost words.");
  }, 30_000);

  test("--to means the names the thread shows: one it had before too; a name two agents had sends nothing and lists both", async () => {
    const [m] = machines;
    const [first, a, b] = [`ses-first-${++n}`, `ses-a-${n}`, `ses-b-${n}`];
    for (const session of [first, a, b]) await poll(m, session);
    const thread = says(m, first, "Claude Code", "The PR is up.");
    await command(m, { verb: "adopt", thread });
    const { store } = m.server;
    // Two agents the person brought in, and the second writes first.
    store.sendReply(thread, { words: "Both of you.", questions: [], idempotency_key: `both-${n}`, to: { host: "claude-code", session: first }, tags: [a, b].map((session) => ({ host: "claude-code", session, wakes: true })) } as never);
    for (const session of [b, a]) says(m, session, "Claude Code", "Here.", { reply_to: thread });
    for (const session of [first, a, b]) await poll(m, session);
    const shown = Object.fromEntries(store.windowThread(thread)!.messages[0]!.agent_names!.map((one) => [one.name, one.session]));
    expect(shown).toEqual({ "Claude Code": first, "Claude Code 2": a, "Claude Code 3": b });
    startSwarm(store, thread);
    joinSwarm(store, thread, { session: a, host: "claude-code", name: null }, { as: "Reviewer" });
    for (const [to, session, name] of [["Reviewer", a, "Reviewer"], ["Claude Code 2", a, "Reviewer"], ["claude code 3", b, "Claude Code 3"]] as const)
      expect((await command(m, { verb: "tell", thread, to, text: `For ${to}.` })).json.json.to).toEqual({ name, session });
    const [toA, toB] = [await poll(m, a), await poll(m, b)];
    expect([toA.includes("For Reviewer."), toA.includes("For Claude Code 2."), toA.includes("For claude code 3."), toB.includes("For claude code 3.")]).toEqual([true, true, false, true]);
    store.writeAgentNames(thread, store.agentNames(thread)!.map((one) => (one.session === first ? one : { ...one, was: [...(one.was ?? []), "Scribe"] })));
    const refused = await command(m, { verb: "tell", thread, to: "Scribe", text: "Lost words." });
    expect([refused.status, refused.json.code]).toEqual([409, "agent_ambiguous"]);
    expect(refused.json.error).toContain('"Reviewer", "Claude Code 3"');
    for (const session of [first, a, b]) expect(await poll(m, session)).not.toContain("Lost words.");
  }, 30_000);

  test("--to a name a branched conversation shares with the one it came from, both live: nothing is sent, and either is reached by its session", async () => {
    const [m] = machines;
    const [first, second, branch] = [`ses-from-${++n}`, `ses-beside-${n}`, `ses-branch-${n}`];
    const thread = says(m, first, "Claude Code", "The PR is up.");
    await command(m, { verb: "adopt", thread });
    for (const session of [second, branch, first]) says(m, session, "Claude Code", "Here.", { reply_to: thread });
    // As the thread keeps it when the branch wrote while the first was closed.
    m.server.store.writeAgentNames(thread, [{ session: first, name: "Claude Code" }, { session: second, name: "Claude Code 2" }, { session: branch, name: "Claude Code" }]);
    for (const session of [first, second, branch]) await poll(m, session);
    const refused = await command(m, { verb: "tell", thread, to: "Claude Code", text: "Lost words." });
    expect([refused.status, refused.json.code]).toEqual([409, "agent_ambiguous"]);
    for (const session of [first, branch]) expect(refused.json.error).toContain(session);
    for (const session of [first, second, branch]) expect(await poll(m, session)).not.toContain("Lost words.");
    expect((await command(m, { verb: "tell", thread, to: first, text: "For the first." })).json.json.to.session).toBe(first);
    expect([(await poll(m, first)).includes("For the first."), (await poll(m, branch)).includes("For the first.")]).toEqual([true, false]);
  }, 30_000);

  test("a thread the coordinator itself started: tell is refused and names who else is there, never sent back to it", async () => {
    const [m] = machines;
    const { reviewer } = await authored(m);
    const thread = says(m, COORD + m.name, "Claude Code", "Release notes are ready.");
    await command(m, { verb: "adopt", thread });
    says(m, reviewer, "Reviewer", "Read them.", { reply_to: thread });
    const refused = await command(m, { verb: "tell", thread, text: "Fix the date." });
    expect([refused.json.code, refused.json.error]).toEqual(["own_session", expect.stringContaining('"Reviewer"')]);
    expect([await poll(m, reviewer), await poll(m, COORD + m.name)]).toEqual(["[]", "[]"]);
  }, 30_000);

  test("after the person gives the thread to another agent, tell, show and an answer to the first one's question go to the new one, whoever writes then; restart and stop leave the first alone", async () => {
    const [m] = machines;
    const { author, reviewer, thread } = await authored(m);
    const asked = says(m, author, "Author", "Two ways.\n\n:::question\nRound half up?\n\n- [ ] Yes\n- [ ] No\n:::", { reply_to: thread });
    const question = await questionOf(m, thread);
    const given = await post(m, `/api/inbox/messages/${asked}/reply`, { serverSession: m.server.serverSession, idempotency_key: `give-${n}`, words: "Take this over.", questions: [], tags: [{ host: "claude-code", session: reviewer, mode: "handoff" }] }, window(m));
    expect(given.status).toBeLessThan(300);
    await waitFor("the new agent has the thread", async () => (await poll(m, reviewer)).includes("Take this over."), 30_000);
    await poll(m, author);
    says(m, author, "Author", "I had one more thought.", { reply_to: thread });
    expect((await command(m, { verb: "tell", thread, text: "It is yours now." })).json.json.to.session).toBe(reviewer);
    const answered = await command(m, { verb: "answer", question, pick: ["Yes"] });
    expect(answered.json.error).toBeUndefined();
    const read = await poll(m, reviewer);
    expect([read.includes("It is yours now."), read.includes("Round half up?")]).toEqual([true, true]);
    expect(await poll(m, author)).toBe("[]");
  }, 60_000);

  test("a question another agent asked in the thread is answered to that agent, by its name", async () => {
    const [m] = machines;
    const { author, reviewer, thread } = await authored(m);
    says(m, reviewer, "Reviewer", "One thing.\n\n:::question\nBlock on it?\n\n- [ ] Yes\n- [ ] No\n:::", { reply_to: thread });
    says(m, author, "Author", "Fixed.", { reply_to: thread });
    const answered = await command(m, { verb: "answer", question: await questionOf(m, thread), pick: ["No"] });
    expect(answered.json.text).toContain("Reviewer");
    expect([await poll(m, reviewer), await poll(m, author)]).toEqual([expect.stringContaining("Block on it?"), "[]"]);
  }, 30_000);

  test("close ends the thread's own agent, never the one that wrote there last", async () => {
    const [m] = machines;
    const { reviewer, thread } = await authored(m);
    says(m, reviewer, "Reviewer", "Looks right.", { reply_to: thread });
    await command(m, { verb: "done", thread });
    says(m, reviewer, "Reviewer", "My own work.\n\n:::question\nGo?\n\n- [ ] Yes\n- [ ] No\n:::");
    // The reviewer waits on the person, which would hold back a close of it.
    expect((await command(m, { verb: "close", thread })).json.code).not.toBe("agent_waits_on_person");
  }, 30_000);

  test("a thread whose agent runs on the other computer, both ways: tell reaches it there, whoever wrote last here", async () => {
    for (const [here, there] of [machines, [machines[1], machines[0]]] as const) {
      const [author, reviewer] = [`ses-far-author-${++n}`, `ses-far-reviewer-${n}`];
      await poll(there, author);
      await poll(here, reviewer);
      const thread = says(here, author, "Author", "The PR is up.", { by: { machine: there.id, machine_name: there.name } });
      await command(here, { verb: "adopt", thread });
      says(here, reviewer, "Reviewer", "One finding.", { reply_to: thread });
      const told = await command(here, { verb: "tell", thread, text: "Fix the finding." });
      expect(told.json.json).toMatchObject({ to: { name: "Author", session: author } });
      expect(told.json.json.ended).toBeUndefined();
      await waitFor(`the author on ${there.name} is told`, async () => (await poll(there, author)).includes("Fix the finding."), 30_000);
      expect(await poll(here, reviewer)).toBe("[]");
      // And --to from the other side: the thread's agent is here, the one named is there.
      const { author: own, thread: mine } = await authored(here);
      says(here, author, "Far reader", "A question on this.", { reply_to: mine, by: { machine: there.id, machine_name: there.name } });
      await command(here, { verb: "tell", thread: mine, to: "Far reader", text: "Ask it here." });
      await waitFor(`the reader on ${there.name} is told`, async () => (await poll(there, author)).includes("Ask it here."), 30_000);
      expect(await poll(here, own)).toBe("[]");
    }
  }, 120_000);

  const answer = (m: Machine, message: string, words: string) =>
    post(m, `/api/inbox/messages/${message}/reply`, { serverSession: m.server.serverSession, idempotency_key: `r-${++n}`, words, questions: [] }, window(m));

  test("words not had yet: a tell is taken back, on a done thread too; one its agent has is not; the person's reply stays", async () => {
    const [m] = machines;
    const { author, thread } = await authored(m);
    const told = async (text: string) => (await command(m, { verb: "tell", thread, text })).json.json.message as string;
    const back = (item: string) => command(m, { verb: "take-back", item });
    const [first, second] = [await told("Rename the flag."), await told("Bump the version.")];
    expect((await back(first)).json.json.taken_back).toEqual([first]);
    expect((await back(first)).status).toBe(200);
    expect((await back(thread)).status).toBeGreaterThanOrEqual(400);
    await answer(m, thread, "Thank you.");
    // Another agent reads the thread between the tell and done.
    m.server.store.markAgentChecked(thread, Number.POSITIVE_INFINITY, undefined, "ses-reader");
    const done = await command(m, { verb: "done", thread });
    expect(done.json.json.waiting).toEqual([{ id: second, at: m.server.store.message(second)!.created_at }]);
    expect(done.json.text).toContain(`${second} (written `);
    expect((await back(second)).status).toBe(200);
    const read = await poll(m, author);
    expect([read.includes("Rename the flag."), read.includes("Bump the version."), read.includes("Thank you.")]).toEqual([false, false, true]);

    await command(m, { verb: "adopt", thread });
    const third = await told("What the person said: merge main in.");
    expect((await command(m, { verb: "done", thread })).json.json.waiting).toHaveLength(1);
    // Done ends nothing.
    expect(await poll(m, author)).toContain("merge main in.");
    const refused = await back(third);
    expect(refused.json.code).toBe("agent_has_it");
  }, 30_000);

  test("the agent runs on the other computer: words it has not had are named by done, and taken back there", async () => {
    for (const [here, there] of [machines, [machines[1], machines[0]]] as const) {
      const author = `ses-unread-author-${++n}`;
      await poll(there, author);
      const thread = says(here, author, "Author", "The PR is up.", { by: { machine: there.id, machine_name: there.name } });
      await command(here, { verb: "adopt", thread });
      const told = async (text: string) => (await command(here, { verb: "tell", thread, text })).json.json.message as string;
      const first = await told("Rename the flag.");
      await told("Bump the version.");
      await Bun.sleep(1_000);
      // Online, and all the same not known here until that computer says so.
      const back = await command(here, { verb: "take-back", item: first });
      expect([back.status, back.json.json.may_have_it]).toEqual([200, true]);
      await waitFor("the other computer confirms it", async () => !(await command(here, { verb: "take-back", item: first })).json.json.may_have_it, 20_000);
      const waiting = (await command(here, { verb: "done", thread })).json.json.waiting as { id: string }[];
      expect(waiting).toHaveLength(1);
      expect((await command(here, { verb: "take-back", item: waiting[0]!.id })).status).toBe(200);
      await answer(here, thread, "Thank you.");
      let read = "";
      await waitFor("the person's reply there", async () => (read += await poll(there, author)).includes("Thank you."), 30_000);
      expect([read.includes("Rename the flag."), read.includes("Bump the version.")]).toEqual([false, false]);
    }
  }, 120_000);

  test("words that waited for hours say when they were written, on this computer and for an agent on the other", async () => {
    const [here, there] = machines;
    const { author, thread } = await authored(here);
    const far = `ses-late-far-${n}`;
    await poll(there, far);
    const theirs = says(here, far, "Far author", "The PR is up.", { by: { machine: there.id, machine_name: there.name } });
    await answer(here, thread, "Go on, here.");
    await answer(here, theirs, "Go on, there.");
    await Bun.sleep(1_000);
    setSystemTime(new Date(Date.now() + 5 * 60 * 60_000));
    try {
      for (const [m, session] of [[here, author], [there, far]] as const) {
        const read = await poll(m, session);
        expect(read).toContain("Go on,");
        expect(read).toContain("written 5 hours ago");
      }
      // Sent once more to the agent that had it (a usage limit over): it is not late.
      const had = here.server.store.threadMessageIds(thread).map((id) => here.server.store.message(id)!).find((message) => message.body.includes("Go on, here."))!;
      here.server.store.sendAgain(had.id, author);
      const again = await poll(here, author);
      expect([again.includes("Go on, here."), again.includes("hours ago")]).toEqual([true, false]);
    } finally {
      setSystemTime();
    }
    await answer(here, thread, "And now.");
    expect(await poll(here, author)).not.toContain("hours ago");
  }, 60_000);

  test("the person's own reply keeps its rule: it goes to the agent whose message they answer", async () => {
    const [m] = machines;
    const { author, reviewer, thread } = await authored(m);
    const last = says(m, reviewer, "Reviewer", "Two findings.", { reply_to: thread });
    expect(m.server.store.threadOwner(thread)?.session).toBe(reviewer);
    await post(m, `/api/inbox/messages/${last}/reply`, { serverSession: m.server.serverSession, idempotency_key: `own-${n}`, words: "Thanks.", questions: [] }, window(m));
    expect([await poll(m, reviewer), await poll(m, author)]).toEqual([expect.stringContaining("Thanks."), "[]"]);
  }, 30_000);

  test("the agent's computer is away: a take-back says the agent may already have it", async () => {
    const [here, there] = machines;
    const author = `ses-away-author-${++n}`;
    await poll(there, author);
    const thread = says(here, author, "Author", "The PR is up.", { by: { machine: there.id, machine_name: there.name } });
    await command(here, { verb: "adopt", thread });
    there.server.stop();
    const online = async () => (((await (await fetch(`${at(here)}/api/inbox/machines`)).json()) as Json).machines as Json[]).find((m) => m.id === there.id)?.state === "online";
    await waitFor("away", async () => !(await online()), 60_000);
    const message = (await command(here, { verb: "tell", thread, text: "Rename the flag." })).json.json.message as string;
    const done = await command(here, { verb: "done", thread });
    expect([done.json.json.waiting.length, done.json.json.may_have_it]).toEqual([1, true]);
    const back = await command(here, { verb: "take-back", item: message });
    expect(back.json.json).toMatchObject({ taken_back: [message], may_have_it: true });
    expect(back.json.text).toContain("may already have it");
  }, 90_000);
});
