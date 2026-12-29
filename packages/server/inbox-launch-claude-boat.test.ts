/**
 * Claude Code on boat (inbox-launch-claude-boat.ts) through the real launch engine and the boat wake, against the
 * stream-json fake (tests/helpers/fake-claude-stream.ts) on the fake boat. Where today's Claude Code host can play the
 * same part with its own fake (tests/helpers/fake-claude), both run and their words are compared; the whole
 * conversation's comparison is in inbox-launch-boat.test.ts.
 */
import { afterEach, expect, test } from "bun:test";
import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { INBOX_PERMISSION_DENY, inboxPermissionDenyMessage } from "@plannotator/core/inbox-permission";
import { answerCard, claudeWorld, pressStop, threadOf, until, type ClaudeWorld } from "../../tests/helpers/fake-claude-stream";
import { FAKE_BOAT_KEY, loseInput } from "../../tests/helpers/fake-boat";
import { joinSwarm, saySwarm, startSwarm } from "@plannotator/shared/inbox/swarm";
import { boatCall } from "./inbox-boat-machine";
import type { LaunchBoatWork } from "./inbox-launch-boat";
import { claudeBoatArgv, claudeStreamSteps } from "./inbox-launch-claude-boat";
import { createRunSteps } from "./inbox-run-steps";
import { createRunStepFeeds } from "./inbox-run-steps-feed";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});
const push = (undo: () => void | Promise<void>) => void cleanup.push(undo);

const BASH = { tool_name: "Bash", tool_input: { command: "npm test", description: "Run the tests" }, permission_suggestions: [{ type: "addRules", behavior: "allow", destination: "session", rules: [{ toolName: "Bash", ruleContent: "npm test" }] }] };

const runOf = (w: ClaudeWorld, rootId: string) => w.launch.runOf(rootId);
const idle = (w: ClaudeWorld, rootId: string) => until("idle", async () => (w.look(), (await runOf(w, rootId)) === null));
const answered = (w: ClaudeWorld, rootId: string, count: number) => until(`${count} answers`, () => (w.look(), threadOf(w, rootId).filter((m) => m.body.startsWith("Done:")).length >= count));
/** The first turn runs and its message is delivered: the line reads "working" from the moment the words go. */
const atWork = (w: ClaudeWorld, rootId: string) => until("at work", async () => (w.look(), (await runOf(w, rootId))?.state === "working" && !!w.store.message(rootId)!.delivery));
let replies = 0;
const reply = (w: ClaudeWorld, rootId: string, words: string) => {
  w.store.sendReply(rootId, { idempotency_key: `reply-${++replies}`, words });
  w.look();
};
const sessionOf = (w: ClaudeWorld, rootId: string) => w.store.message(rootId)!.launch!.session_ref!;
const startsOn = (w: ClaudeWorld, flag: "--session-id" | "--resume") => w.stream.starts().filter((s) => s.argv.includes(flag)).map((s) => s.argv[s.argv.indexOf(flag) + 1]);

/** The agent has answered, its machine is up and it is idle. */
const idleAgent = async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  const first = w.begin();
  await answered(w, first.id, 1);
  await idle(w, first.id);
  return { w, first, machine: [...w.boat.machines.keys()][0]! };
};
const delivered = (w: ClaudeWorld, rootId: string, words: string) => w.store.threadMessageIds(rootId).map((id) => w.store.message(id)!).find((m) => m.body === words)!.delivery ?? null;
const timesTold = (w: ClaudeWorld, words: string) => w.stream.turns().filter((t) => t.text.includes(words)).length;

test("a reply sent while a turn runs goes in after it, as here: both answered, in order, the same words", async () => {
  const play = async (w: ClaudeWorld) => {
    w.set({ hold: true });
    const first = w.begin("Begin the work.");
    await until("working", async () => (w.look(), (await runOf(w, first.id))?.state === "working"));
    reply(w, first.id, "And this too.");
    await Bun.sleep(400);
    // Still the first turn: the reply waits for it.
    expect(threadOf(w, first.id).filter((m) => m.body.startsWith("Done:"))).toHaveLength(0);
    w.set({});
    await answered(w, first.id, 2);
    await idle(w, first.id);
    return { first, thread: threadOf(w, first.id).map((m) => m.body.replaceAll(first.launch!.id, "LAUNCH").replaceAll(/msg_\w+/g, "MSG")) };
  };
  const here = await play(await claudeWorld({ onBoat: false, cleanup: push }));
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  const there = await play(w);
  expect(there.thread).toEqual(here.thread);
  expect(there.thread.filter((body) => body.startsWith("Done:"))).toEqual(["Done: Begin the work. (LAUNCH)", "Done: And this too. (LAUNCH)"]);
  // One process took both, one turn after the other.
  expect(w.stream.starts()).toHaveLength(1);
  expect(w.stream.turns()).toHaveLength(2);
}, 60_000);

test("the model and effort chosen are the ones it runs with, as here", async () => {
  const choice = { model: "opus", effort: "high" };
  const here = await claudeWorld({ onBoat: false, cleanup: push, choice });
  here.begin();
  const bg = await until("the --bg start", () => here.local.starts()[0]);
  const there = await claudeWorld({ onBoat: true, cleanup: push, choice });
  const first = there.begin();
  await answered(there, first.id, 1);
  const argv = there.stream.starts()[0]!.argv;
  const flags = (list: readonly string[]) => ["--model", "--effort"].map((flag) => list[list.indexOf(flag) + 1] ?? null);
  expect(flags(argv)).toEqual(["opus", "high"]);
  expect(flags(argv)).toEqual(flags(bg.argv));
  expect(there.store.message(first.id)!.launch).toMatchObject({ model: "opus", effort: "high" });
  // The model the session says it runs (`system`/`init`) is the one asked for.
  expect(argv.slice(0, 12)).toEqual(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--replay-user-messages", "--permission-prompt-tool", "stdio", "--session-id", sessionOf(there, first.id), "--model"]);
}, 60_000);

test("Stop interrupts the running turn, and a reply after it goes on in the same session", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ hold: true });
  const first = w.begin();
  await atWork(w, first.id);
  await pressStop(w, first.launch!.id);
  await until("stopped", async () => (w.look(), (await runOf(w, first.id))?.state === "stopped"));
  expect(w.stream.inputs().some((line) => line.type === "control_request" && line.request?.subtype === "interrupt")).toBe(true);
  // Stopped by the person: no failure of its own.
  expect(threadOf(w, first.id).some((m) => m.body.includes("ended with an error"))).toBe(false);
  w.set({});
  reply(w, first.id, "Go on.");
  await answered(w, first.id, 1);
  expect(startsOn(w, "--session-id")).toEqual([sessionOf(w, first.id)]);
  expect(startsOn(w, "--resume")).toEqual([sessionOf(w, first.id)]);
  expect(threadOf(w, first.id).find((m) => m.body.startsWith("Done:"))!.body).toStartWith("Done: Go on.");
}, 60_000);

test("Deny and Allow for this session answer the request as the hook's decision would", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ prompts: [BASH] });
  const first = w.begin();
  await answerCard(w, first.id, INBOX_PERMISSION_DENY);
  await answered(w, first.id, 1);
  expect(threadOf(w, first.id).at(-1)!.body).toEndWith("[Bash denied]");
  await idle(w, first.id);
  reply(w, first.id, "Try once more.");
  await answerCard(w, first.id, "Allow `npm test` for this session");
  await answered(w, first.id, 2);
  const responses = w.stream.inputs().filter((line) => line.type === "control_response").map((line) => line.response.response);
  expect(responses).toEqual([
    { behavior: "deny", message: inboxPermissionDenyMessage(null) },
    { behavior: "allow", updatedInput: BASH.tool_input, updatedPermissions: [BASH.permission_suggestions[0]] },
  ]);
}, 60_000);

test("its machine stays up while it works and its turns come back after; beforeTurn's words go before every turn", async () => {
  const did: string[] = [];
  let note: string | null = null;
  const work: LaunchBoatWork = {
    send: async () => (await Bun.sleep(100), did.push("send"), note),
    bring: async () => void did.push("bring"),
  };
  const w = await claudeWorld({ onBoat: true, cleanup: push, work });
  w.set({ hold: true });
  const first = w.begin();
  const machine = await until("a machine", () => [...w.boat.machines.keys()][0]);
  await until("kept up", () => w.boat.machines.get(machine)!.ttlSeconds === 7200);
  w.set({});
  await answered(w, first.id, 1);
  await idle(w, first.id);
  await until("left to sleep", () => w.boat.machines.get(machine)!.ttlSeconds === 600);
  await until("brought back", () => did.at(-1) === "bring");
  // The seat's send, then the one awaited before the turn, then the work back after it.
  expect(did).toEqual(["send", "send", "bring"]);
  note = "The person changed a.ts too.";
  reply(w, first.id, "Go on.");
  await answered(w, first.id, 2);
  expect(did.slice(3, 4)).toEqual(["send"]);
  expect(w.stream.turns().at(-1)!.text).toStartWith("The person changed a.ts too.\n\nPlannotator Inbox: ");
  expect(w.stream.turns()[0]!.text).toStartWith("Plannotator Inbox: ");
}, 60_000);

// boat keeps what runs through a stop; should it ever not, the conversation goes on all the same.
for (const kept of [true, false]) {
  test(`asleep between turns it reads as an idle agent, and the next reply goes on in the same conversation (${kept ? "kept" : "lost"} in its sleep)`, async () => {
    const { w, first, machine } = await idleAgent();
    const before = threadOf(w, first.id);
    if (kept) w.boat.sleep(machine);
    else w.boat.sleepLost(machine);
    await Bun.sleep(300);
    w.look();
    expect(await runOf(w, first.id)).toBeNull();
    expect(threadOf(w, first.id)).toEqual(before);
    reply(w, first.id, "Are you there?");
    await answered(w, first.id, 2);
    await idle(w, first.id);
    expect([...w.boat.machines.keys()]).toEqual([machine]);
    expect(startsOn(w, "--resume")).toEqual(kept ? [] : [sessionOf(w, first.id)]);
    expect(startsOn(w, "--session-id")).toHaveLength(1);
    expect(timesTold(w, "Are you there?")).toBe(1);
  }, 60_000);
}

test("its input file gone from the machine: the next reply goes on in the same conversation, once", async () => {
  const { w, first, machine } = await idleAgent();
  const before = threadOf(w, first.id);
  loseInput(w.boat.machines.get(machine)!.home);
  reply(w, first.id, "Are you there?");
  await answered(w, first.id, 2);
  await idle(w, first.id);
  // On Linux the same process still hears it.
  expect(startsOn(w, "--resume")).toEqual(process.platform === "linux" ? [] : [sessionOf(w, first.id)]);
  expect(startsOn(w, "--session-id")).toHaveLength(1);
  expect(timesTold(w, "Are you there?")).toBe(1);
  // The person reads their reply and its answer, nothing else.
  expect(threadOf(w, first.id)).toHaveLength(before.length + 2);
}, 60_000);

test.skipIf(process.platform !== "linux")("its input file gone while a permission is asked: the answer arrives and the turn goes on", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ prompts: [BASH] });
  const first = w.begin("Fix the build.");
  await until("the card", () => (w.look(), w.store.threadMessageIds(first.id).some((id) => w.store.questionsOf(id).length > 0)));
  loseInput(w.boat.machines.get([...w.boat.machines.keys()][0]!)!.home);
  await answerCard(w, first.id);
  await answered(w, first.id, 1);
  await idle(w, first.id);
  expect(threadOf(w, first.id).find((m) => m.body.startsWith("Done:"))!.body).toEndWith("[Bash ran]");
  expect(w.stream.starts()).toHaveLength(1);
  expect(timesTold(w, "Fix the build.")).toBe(1);
}, 60_000);

test("this computer was off and boat put the agent to sleep in the middle of its turn: back, the turn goes on", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ workMs: 1_500 });
  const first = w.begin();
  await atWork(w, first.id);
  const machine = [...w.boat.machines.keys()][0]!;
  w.boat.line(false);
  w.boat.sleep(machine, 0);
  await Bun.sleep(100);
  w.boat.drop();
  await Bun.sleep(200);
  w.boat.line(true);
  await answered(w, first.id, 1);
  await idle(w, first.id);
  expect(w.stream.starts()).toHaveLength(1);
  expect(w.stream.turns()).toHaveLength(1);
}, 60_000);

test("asleep during a turn, that turn is lost as when a process here is killed: stopped, not by the person; a reply goes on", async () => {
  let ahead = 0;
  const w = await claudeWorld({ onBoat: true, cleanup: push, now: () => Date.now() + ahead });
  w.set({ hold: true });
  const first = w.begin();
  await atWork(w, first.id);
  w.boat.sleepLost([...w.boat.machines.keys()][0]!);
  // Past the start's grace (within it, any agent here that ended reads "starting").
  ahead = 2 * 60_000;
  const run = await until("stopped", async () => (w.look(), (await runOf(w, first.id))?.state === "stopped" && (await runOf(w, first.id))));
  expect(run.stopped_by_person).toBe(false);
  w.set({});
  reply(w, first.id, "Again, please.");
  await answered(w, first.id, 1);
  expect(startsOn(w, "--resume")).toEqual([sessionOf(w, first.id)]);
  await idle(w, first.id);
}, 60_000);

// 2026-12-16, bx_wtenugm3: the agent's turn ended with a background job still running, the Inbox gave its machine ten
// minutes, and boat put it to sleep under that work.
test("background work keeps its machine up after the turn; the agent's own turn at its end is work too; then it may sleep", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ background: { ms: 1_500 } });
  const first = w.begin();
  const machine = await until("a machine", () => [...w.boat.machines.keys()][0]);
  await answered(w, first.id, 1);
  await idle(w, first.id);
  // The turn is over, its background job is not: no ten minutes for it.
  await Bun.sleep(500);
  expect(w.stream.ownTurns()).toHaveLength(0);
  expect(w.boat.machines.get(machine)!.ttlSeconds).toBe(7200);
  w.set({});
  // The job's end starts the agent's own turn: the line reads working, and the machine stays up for it.
  await until("its own turn", async () => (w.look(), (await runOf(w, first.id))?.state === "working"));
  expect(w.stream.ownTurns()).toHaveLength(1);
  expect(w.boat.machines.get(machine)!.ttlSeconds).toBe(7200);
  await idle(w, first.id);
  await until("left to sleep", () => w.boat.machines.get(machine)!.ttlSeconds === 600);
  // Nothing went in from the Inbox for that turn.
  expect(w.stream.turns()).toHaveLength(1);
}, 60_000);

test("its machine asleep under background work: the line reads stopped at once, and a reply goes on in the same conversation", async () => {
  let ahead = 0;
  const w = await claudeWorld({ onBoat: true, cleanup: push, now: () => Date.now() + ahead });
  w.set({ background: { ms: 60_000 } });
  const first = w.begin();
  await answered(w, first.id, 1);
  await idle(w, first.id);
  w.boat.sleepLost([...w.boat.machines.keys()][0]!);
  ahead = 2 * 60_000;
  const run = await until("stopped", async () => (w.look(), (await runOf(w, first.id))?.state === "stopped" && (await runOf(w, first.id))));
  expect(run.stopped_by_person).toBe(false);
  w.set({});
  reply(w, first.id, "Did the tests pass?");
  await answered(w, first.id, 2);
  expect(startsOn(w, "--resume")).toEqual([sessionOf(w, first.id)]);
}, 60_000);

test("boat renewed its Claude sign-in under a running agent: the turn goes on in a new process, its message told once, nothing said", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ hold: true });
  const first = w.begin("Fix the build.");
  await atWork(w, first.id);
  // The sign-in the running process holds is revoked now (and its turn ends); one started from here on has the new one.
  await Bun.sleep(5);
  w.set({ revokedBefore: Date.now() });
  await answered(w, first.id, 1);
  await idle(w, first.id);
  expect(threadOf(w, first.id).find((m) => m.body.startsWith("Done:"))!.body).toStartWith("Done: Fix the build.");
  expect(startsOn(w, "--resume")).toEqual([sessionOf(w, first.id)]);
  expect(timesTold(w, "Fix the build.")).toBe(1);
  // No failure: no note, no failed line.
  expect(threadOf(w, first.id).some((m) => m.body.includes("OAuth"))).toBe(false);
  expect(await runOf(w, first.id)).toBeNull();
}, 60_000);

test("a turn of the agent's own refused for the sign-in: the process starts again and nothing of the person's goes again", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ background: { ms: 1_000 }, hold: false });
  const first = w.begin("Push the branch.");
  await answered(w, first.id, 1);
  await idle(w, first.id);
  // Revoked while it idles with its job; the job's end starts its own turn, which is refused.
  w.set({ background: null, revokedBefore: Date.now() });
  await until("started again", () => startsOn(w, "--resume").length === 1);
  await idle(w, first.id);
  await Bun.sleep(500);
  expect(timesTold(w, "Push the branch.")).toBe(1);
  expect(threadOf(w, first.id).some((m) => m.body.includes("OAuth"))).toBe(false);
  // The next reply goes to the new process, signed in.
  reply(w, first.id, "Now open the PR.");
  await answered(w, first.id, 2);
  expect(timesTold(w, "Push the branch.")).toBe(1);
}, 60_000);

test("a background agent's line between turns is no turn: the agent stays idle and the next reply goes in", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ subAgentAfter: true });
  const first = w.begin();
  await answered(w, first.id, 1);
  await Bun.sleep(400);
  w.look();
  expect(await runOf(w, first.id)).toBeNull();
  reply(w, first.id, "And one more thing.");
  await answered(w, first.id, 2);
}, 60_000);

/** Tries this often for a renewed sign-in, for about `ms`. */
const triesFor = (ms: number) => [0, ...Array.from({ length: Math.ceil(ms / 200) }, () => 200)];
const pressTryAgain = (w: ClaudeWorld, launchId: string) =>
  w.launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${launchId}/retry`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), `/api/inbox/launch/${launchId}/retry`, "local");
const saysSignIn = (w: ClaudeWorld, rootId: string) => threadOf(w, rootId).filter((m) => /OAuth|setup-token|sign-in/.test(m.body));
/** Refused, and refused again by the first check: it waits for the new sign-in. */
const waitsForSignIn = (w: ClaudeWorld) => until("the sign-in checked", () => (w.look(), w.stream.probes().some((p) => p.refused)));

test("a renewed sign-in that reaches the machine late: the turn waits, reads working, and goes on by itself, each message told once", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push, signInTries: triesFor(20_000) });
  w.set({ revokedBefore: Date.now() + 4_000 });
  const first = w.begin("Fix the build.");
  await waitsForSignIn(w);
  expect((await runOf(w, first.id))?.state).toBe("working");
  // Written while it waits: it goes in after the turn that waits.
  reply(w, first.id, "And the lint.");
  await answered(w, first.id, 2);
  await idle(w, first.id);
  expect(threadOf(w, first.id).filter((m) => m.body.startsWith("Done:")).map((m) => m.body.split(" (")[0])).toEqual(["Done: Fix the build.", "Done: And the lint."]);
  expect(timesTold(w, "Fix the build.")).toBe(1);
  expect(timesTold(w, "And the lint.")).toBe(1);
  expect(saysSignIn(w, first.id)).toEqual([]);
}, 60_000);

for (const answers of [0, 1]) {
  test(`a message refused for the sign-in and not kept in the conversation (${answers ? "a later" : "the first"} one): told again once signed in, then the one after it, each once`, async () => {
    const w = await claudeWorld({ onBoat: true, cleanup: push, signInTries: triesFor(20_000) });
    const refuse = () => w.set({ revokedBefore: Date.now() + 4_000, revokedKeeps: false });
    if (!answers) refuse();
    const first = w.begin("Fix the build.");
    if (answers) {
      await answered(w, first.id, 1);
      await idle(w, first.id);
      refuse();
      reply(w, first.id, "And the docs.");
    }
    await waitsForSignIn(w);
    reply(w, first.id, "And the lint.");
    const words = [...(answers ? ["And the docs."] : ["Fix the build."]), "And the lint."];
    await until("both in", () => (w.look(), words.every((one) => inConversation(w, first.id, one) === 1)), 40_000);
    await idle(w, first.id);
    // Both wait then, and go in with one turn: the refused one first.
    const told = w.stream.turns().map((t) => t.text).join("\n");
    expect(told.lastIndexOf(words[0]!)).toBeLessThan(told.lastIndexOf(words[1]!));
    expect(threadOf(w, first.id).some((m) => m.body.startsWith(`Done: ${words[0]}`))).toBe(true);
    expect(inConversation(w, first.id, "Go on where you left off.")).toBe(0);
    expect(saysSignIn(w, first.id)).toEqual([]);
  }, 60_000);
}

test("a message taken into a running turn, then refused for the sign-in: Claude Code kept it as a queued one, and it is not told again", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push, signInTries: triesFor(20_000) });
  const first = w.begin("Fix the build.");
  await answered(w, first.id, 1);
  await idle(w, first.id);
  w.set({ revokedBefore: Date.now() + 4_000, revokedKeeps: "queued" });
  reply(w, first.id, "And the docs.");
  await waitsForSignIn(w);
  await answered(w, first.id, 2);
  await idle(w, first.id);
  expect(timesTold(w, "And the docs.")).toBe(1);
  expect(inConversation(w, first.id, "Go on where you left off.")).toBe(1);
}, 60_000);

test("a sign-in refused to the end of the tries: said once, with nothing for the person to run, and Try again works", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push, signInTries: [0, 100, 100] });
  w.set({ revokedBefore: Date.now() + 10 * 60_000 });
  const first = w.begin("Fix the build.");
  await until("failed", async () => (w.look(), (await runOf(w, first.id))?.state === "failed"));
  await Bun.sleep(500);
  w.look();
  expect(w.stream.probes()).toHaveLength(3);
  expect(timesTold(w, "Fix the build.")).toBe(1);
  expect(saysSignIn(w, first.id)).toHaveLength(1);
  expect(saysSignIn(w, first.id)[0]!.body).not.toMatch(/OAuth|setup-token/);
  w.set({});
  await pressTryAgain(w, first.launch!.id);
  await answered(w, first.id, 1);
  await idle(w, first.id);
  expect(timesTold(w, "Fix the build.")).toBe(1);
}, 60_000);

test("a message long after the sign-in was given up reaches a process started afresh, on the same conversation", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push, signInTries: [0, 100] });
  w.set({ revokedBefore: Date.now() + 10 * 60_000 });
  const first = w.begin("Fix the build.");
  await until("failed", async () => (w.look(), (await runOf(w, first.id))?.state === "failed"));
  // The refused process is gone; one started from here on has the new sign-in, an older one never gets it.
  expect(w.stream.starts().filter((s) => w.stream.alive(s.pid))).toHaveLength(0);
  w.set({ revokedBefore: Date.now() });
  reply(w, first.id, "Are you there?");
  await answered(w, first.id, 1);
  await idle(w, first.id);
  expect(startsOn(w, "--resume")).toEqual([sessionOf(w, first.id)]);
  expect(timesTold(w, "Are you there?")).toBe(1);
  expect(saysSignIn(w, first.id)).toHaveLength(1);
}, 60_000);

test("a permission answered after the sign-in was renewed counts: its tool runs once, it is not asked again, and the turn goes on in a new process", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push, signInTries: triesFor(20_000) });
  w.set({ prompts: [BASH] });
  const first = w.begin("Fix the build.");
  const cards = () => w.store.threadMessageIds(first.id).flatMap((id) => w.store.questionsOf(id));
  await until("the card", () => (w.look(), cards().length === 1));
  w.set({ prompts: [BASH], revokedBefore: Date.now() });
  await Bun.sleep(400);
  w.look();
  expect(cards().map((q) => q.state)).toEqual(["open"]);
  expect(startsOn(w, "--resume")).toEqual([]);
  await answerCard(w, first.id);
  await answered(w, first.id, 1);
  await idle(w, first.id);
  expect(threadOf(w, first.id).find((m) => m.body.startsWith("Done:"))!.body).toEndWith("[Bash ran]");
  expect(cards()).toHaveLength(1);
  expect(startsOn(w, "--resume")).toEqual([sessionOf(w, first.id)]);
  expect(timesTold(w, "Fix the build.")).toBe(1);
}, 60_000);

test("a machine that slept through the renewal wakes with the old process: the next message is answered in a new one, told once", async () => {
  const { w, first, machine } = await idleAgent();
  w.boat.sleep(machine);
  await until("asleep", () => w.boat.machines.get(machine)!.state === "archived");
  w.set({ revokedBefore: Date.now() });
  reply(w, first.id, "Are you there?");
  await answered(w, first.id, 2);
  await idle(w, first.id);
  expect(startsOn(w, "--resume")).toEqual([sessionOf(w, first.id)]);
  expect(timesTold(w, "Are you there?")).toBe(1);
  expect(saysSignIn(w, first.id)).toEqual([]);
}, 60_000);

test("the process with the old sign-in is gone: the next message resumes the same conversation in a new one, told once", async () => {
  let later = 0;
  const w = await claudeWorld({ onBoat: true, cleanup: push, now: () => Date.now() + later });
  const first = w.begin();
  await answered(w, first.id, 1);
  await idle(w, first.id);
  // Past the minute a start has to connect.
  later = 5 * 60_000;
  w.set({ revokedBefore: Date.now() });
  process.kill(w.stream.starts()[0]!.pid, "SIGKILL"); // inbox-guard: own child (the fake claude)
  await until("gone", () => !w.stream.alive(w.stream.starts()[0]!.pid));
  await Bun.sleep(300);
  reply(w, first.id, "Did the tests pass?");
  await answered(w, first.id, 2);
  await idle(w, first.id);
  expect(startsOn(w, "--resume")).toEqual([sessionOf(w, first.id)]);
  expect(new Set(w.stream.turns().map((t) => t.session)).size).toBe(1);
  expect(timesTold(w, "Did the tests pass?")).toBe(1);
  expect(saysSignIn(w, first.id)).toEqual([]);
}, 60_000);

test("Stop while it waits for the sign-in ends the wait: nothing starts after it, and the next reply does", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push, signInTries: triesFor(20_000) });
  w.set({ revokedBefore: Date.now() + 10 * 60_000 });
  const first = w.begin("Fix the build.");
  await waitsForSignIn(w);
  await pressStop(w, first.launch!.id);
  await until("stopped", async () => (w.look(), (await runOf(w, first.id))?.state === "stopped"));
  const checks = w.stream.probes().length;
  w.set({});
  await Bun.sleep(800);
  w.look();
  expect(w.stream.probes()).toHaveLength(checks);
  expect(w.stream.starts().filter((s) => w.stream.alive(s.pid))).toHaveLength(0);
  expect(timesTold(w, "Fix the build.")).toBe(1);
  reply(w, first.id, "Do it now.");
  await answered(w, first.id, 1);
  expect(threadOf(w, first.id).find((m) => m.body.startsWith("Done:"))!.body).toStartWith("Done: Do it now.");
  expect(timesTold(w, "Fix the build.")).toBe(1);
}, 60_000);

test("the Inbox stops while it waits for the sign-in: the next one goes on with the wait, and the message is told once", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push, signInTries: triesFor(20_000) });
  w.set({ revokedBefore: Date.now() + 10 * 60_000 });
  const first = w.begin("Fix the build.");
  await waitsForSignIn(w);
  const next = w.stopInbox();
  await Bun.sleep(300);
  next.start();
  w.look();
  expect((await runOf(w, first.id))?.state).toBe("working");
  w.set({});
  await answered(w, first.id, 1);
  await idle(w, first.id);
  await Bun.sleep(500);
  expect(timesTold(w, "Fix the build.")).toBe(1);
  expect(saysSignIn(w, first.id)).toEqual([]);
}, 60_000);

const LIMIT = "You've hit your session limit · resets 3pm";
const refusedByLimit = (w: ClaudeWorld, rootId: string) => until("waits for its limit", async () => (w.look(), (await runOf(w, rootId))?.state === "waiting_limit" && (await runOf(w, rootId))));
const inConversation = (w: ClaudeWorld, rootId: string, words: string) => w.stream.inConversation([...w.boat.machines.values()][0]!.home, sessionOf(w, rootId), words);

// What a real refusal leaves in the conversation is not known: with the message in it, and without.
for (const keeps of [true, false]) {
  test(`its login's limit refuses a turn: it waits with its machine asleep, goes on once at the reset, and has the message once (${keeps ? "kept" : "not kept"} by the refusal)`, async () => {
    let ahead = 0;
    const w = await claudeWorld({ onBoat: true, cleanup: push, now: () => Date.now() + ahead });
    const resetsAt = Math.ceil(Date.now() / 1000) + 3_600;
    w.set({ limit: { text: LIMIT, resetsAt, keeps } });
    const first = w.begin("Fix the build.");
    const run = await refusedByLimit(w, first.id);
    expect(run).toMatchObject({ usage_limit_boat: true, limit_wait: { resets_at: new Date(resetsAt * 1000).toISOString() } });
    // A window from before `usage_limit_boat` never reads it as its own computer's login.
    expect(run.usage_limit).toBeUndefined();
    await until("left to sleep", () => [...w.boat.machines.values()][0]!.ttlSeconds === 600);
    w.set({});
    ahead = 50 * 60_000;
    for (let i = 0; i < 10; i++) (w.look(), await Bun.sleep(50));
    expect(w.stream.turns()).toHaveLength(1);
    ahead = 61 * 60_000;
    await answered(w, first.id, 1);
    await idle(w, first.id);
    expect(threadOf(w, first.id).filter((m) => m.body.startsWith("Done:")).map((m) => m.body.split(" (")[0])).toEqual(["Done: Fix the build."]);
    expect(inConversation(w, first.id, "Fix the build.")).toBe(1);
    // Not kept, there is no conversation: Claude Code says so to the first try, and it begins.
    expect(w.stream.starts()).toHaveLength(keeps ? 2 : 3);
    expect(threadOf(w, first.id).some((m) => m.body.includes("limit"))).toBe(false);
  }, 60_000);
}

test("Try again on a login's limit: a new process on the same conversation, so a login changed on boat is used, and the message is there once", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ hold: true });
  const first = w.begin("Fix the build.");
  await atWork(w, first.id);
  w.set({});
  await answered(w, first.id, 1);
  await idle(w, first.id);
  // No time in it that is boat's own: none is said, and none is waited for.
  w.set({ limit: { text: LIMIT, keeps: true, startedBefore: Date.now() } });
  reply(w, first.id, "And the lint.");
  const run = await refusedByLimit(w, first.id);
  expect(run.limit_wait!.resets_at).toBeNull();
  expect(startsOn(w, "--resume")).toEqual([]);
  await pressTryAgain(w, first.launch!.id);
  await answered(w, first.id, 2);
  await idle(w, first.id);
  expect(startsOn(w, "--resume")).toEqual([sessionOf(w, first.id)]);
  expect(timesTold(w, "And the lint.")).toBe(1);
  expect(inConversation(w, first.id, "And the lint.")).toBe(1);
}, 60_000);

test("the Inbox stops while its login's limit is waited for: the next one waits on, goes on at the reset, and the message is told once", async () => {
  let ahead = 0;
  const w = await claudeWorld({ onBoat: true, cleanup: push, now: () => Date.now() + ahead });
  w.set({ limit: { text: LIMIT, resetsAt: Math.ceil(Date.now() / 1000) + 3_600, keeps: true } });
  const first = w.begin("Fix the build.");
  await refusedByLimit(w, first.id);
  w.stopInbox().start();
  w.set({});
  for (let i = 0; i < 10; i++) (w.look(), await Bun.sleep(50));
  expect((await runOf(w, first.id))?.state).toBe("waiting_limit");
  expect(w.stream.turns()).toHaveLength(1);
  ahead = 61 * 60_000;
  await answered(w, first.id, 1);
  await idle(w, first.id);
  expect(timesTold(w, "Fix the build.")).toBe(1);
  expect(threadOf(w, first.id).filter((m) => m.body.startsWith("Done:"))).toHaveLength(1);
}, 60_000);

test("a message written while Try again starts the process after a limit: both in one turn, the refused one not told again", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ limit: { text: LIMIT, keeps: true } });
  const first = w.begin("Fix the build.");
  await refusedByLimit(w, first.id);
  w.set({});
  await pressTryAgain(w, first.launch!.id);
  reply(w, first.id, "And the lint.");
  await until("both taken", () => (w.look(), timesTold(w, "And the lint.") === 1));
  await idle(w, first.id);
  expect(w.stream.turns()).toHaveLength(2);
  expect(inConversation(w, first.id, "Fix the build.")).toBe(1);
  expect(inConversation(w, first.id, "And the lint.")).toBe(1);
}, 60_000);

for (const answers of [1, 0]) {
  test(`the conversation is not where it is looked for after a limit (${answers} answered): the agent goes on in it all the same`, async () => {
    const w = await claudeWorld({ onBoat: true, cleanup: push });
    if (answers === 0) w.set({ limit: { text: LIMIT, keeps: true } });
    const first = w.begin("Fix the build.");
    if (answers === 1) {
      await answered(w, first.id, 1);
      await idle(w, first.id);
      w.set({ limit: { text: LIMIT, keeps: true } });
      reply(w, first.id, "And the lint.");
    }
    await refusedByLimit(w, first.id);
    const kept = join([...w.boat.machines.values()][0]!.home, ".claude/projects");
    renameSync(kept, `${kept}-elsewhere`);
    w.set({});
    await pressTryAgain(w, first.launch!.id);
    await answered(w, first.id, answers + 1);
    await idle(w, first.id);
    expect(timesTold(w, answers ? "And the lint." : "Fix the build.")).toBe(1);
    // Resumed, never begun as a new one.
    expect(startsOn(w, "--session-id")).toHaveLength(1);
  }, 60_000);
}

test("a message its login's limit refused was not kept, and the conversation is not where it is looked for: the message is told again", async () => {
  const { w, first } = await idleAgent();
  w.set({ limit: { text: LIMIT, keeps: false } });
  reply(w, first.id, "And the lint.");
  await refusedByLimit(w, first.id);
  const projects = join([...w.boat.machines.values()][0]!.home, ".claude/projects");
  renameSync(projects, `${projects}-elsewhere`);
  w.set({});
  await pressTryAgain(w, first.launch!.id);
  await answered(w, first.id, 2);
  await idle(w, first.id);
  expect(inConversation(w, first.id, "And the lint.")).toBe(1);
  expect(startsOn(w, "--session-id")).toHaveLength(1);
}, 60_000);

for (const back of [true, false]) {
  test(`a limit refused a message and the conversation is not found, in a home that may not be filled yet: ${back ? "there at the next try, it goes on" : "a new one begins only at the second try, and is told the message"}`, async () => {
    let ahead = 0;
    const w = await claudeWorld({ onBoat: true, cleanup: push, now: () => Date.now() + ahead });
    const [first, session] = await (async () => {
      const root = w.begin("Fix the build.");
      await answered(w, root.id, 1);
      await idle(w, root.id);
      w.set({ limit: { text: LIMIT, keeps: true } });
      reply(w, root.id, "And the lint.");
      await refusedByLimit(w, root.id);
      return [root, sessionOf(w, root.id)] as const;
    })();
    w.set({});
    const [id, machine] = [...w.boat.machines][0]!;
    Object.defineProperty(machine, "hydrated", { get: () => undefined, set: () => {} });
    const kept = join(machine.home, ".fake-claude", session);
    w.boat.sleepLost(id);
    renameSync(kept, `${kept}.away`);
    await Bun.sleep(300);
    ahead += 5 * 60_000;
    await pressTryAgain(w, first.launch!.id);
    await until("the failure", async () => (w.look(), (await runOf(w, first.id))?.state === "failed"));
    expect(startsOn(w, "--session-id")).toEqual([session]);
    if (back) renameSync(`${kept}.away`, kept);
    ahead += 5 * 60_000;
    // The words themselves are the store's and the bridge's: whether the new one is told to read the thread first.
    const told: boolean[] = [];
    const lint = () => w.store.threadMessageIds(first.id).map((id) => w.store.message(id)!).find((m) => m.body === "And the lint." && m.to?.session !== session);
    w.store.subscribe(() => void (told.length === 0 && lint() && told.push(w.store.continuesThread(lint()!))));
    await pressTryAgain(w, first.launch!.id).catch(() => {});
    await until("the answer", () => (w.look(), threadOf(w, first.id).filter((m) => m.body.startsWith("Done:")).length >= 2), 40_000);
    await idle(w, first.id);
    const now = sessionOf(w, first.id);
    expect(startsOn(w, "--session-id")).toEqual(back ? [session] : [session, now]);
    expect(w.store.message(first.id)!.launch!.lost_sessions).toEqual(back ? undefined : [session]);
    expect(timesTold(w, "And the lint.")).toBe(back ? 1 : 2);
    if (back) expect(now).toBe(session);
    else expect(told).toEqual([true]);
  }, 90_000);
}

test("a new message while its login's limit is waited for goes in at once, on a new process, and a refused one that was not kept with it", async () => {
  for (const keeps of [true, false]) {
    const w = await claudeWorld({ onBoat: true, cleanup: push });
    w.set({ limit: { text: LIMIT, resetsAt: Math.ceil(Date.now() / 1000) + 3_600, keeps, startedBefore: Date.now() + 60_000 } });
    const first = w.begin("Fix the build.");
    await refusedByLimit(w, first.id);
    w.set({});
    reply(w, first.id, "And the lint.");
    await until("taken", () => (w.look(), timesTold(w, "And the lint.") === 1));
    await idle(w, first.id);
    expect(inConversation(w, first.id, "Fix the build.")).toBe(1);
    expect(inConversation(w, first.id, "And the lint.")).toBe(1);
  }
}, 60_000);

test("a limit refuses the first message before its delivery is recorded: it waits with no error in the thread, and a new message goes in at once", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ limit: { text: LIMIT, resetsAt: Math.ceil(Date.now() / 1000) + 3_600, keeps: false } });
  const { deliver } = w.launch;
  let early = 0;
  w.launch.deliver = async (...given) => {
    const result = await deliver(...given);
    if (result === "delivered" && early === 0) {
      for (; early < 10; early++) (w.launch.sweep(true), await Bun.sleep(30));
      expect(w.store.message(first.id)!.delivery).toBeUndefined();
    }
    return result;
  };
  const first = w.begin("Fix the build.");
  await refusedByLimit(w, first.id);
  expect(early).toBe(10);
  expect(threadOf(w, first.id).map((m) => m.body)).toEqual(["Fix the build."]);
  w.set({});
  reply(w, first.id, "And the lint.");
  await until("taken", () => (w.look(), timesTold(w, "And the lint.") === 1));
  await idle(w, first.id);
  expect(inConversation(w, first.id, "Fix the build.")).toBe(1);
  expect(inConversation(w, first.id, "And the lint.")).toBe(1);
  expect(w.store.message(first.id)!.launch!.lost_sessions).toBeUndefined();
}, 60_000);

for (const from of ["the person's tag", "a swarm's words", "a linked computer's tag"]) {
  test(`a limit refuses a turn that ${from} began, in a thread whose owner has not taken the message: it says so at once`, async () => {
    const { w, first } = await idleAgent();
    const session = sessionOf(w, first.id);
    const me = { host: "claude-code", session };
    const owner = { host: "pi", session: "ses_owner" };
    const other = w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", ...owner, name: "Pi" }, body: "The plan.", subject: "Plan" }).message.id;
    w.set({ limit: { text: LIMIT, resetsAt: Math.ceil(Date.now() / 1000) + 3_600, keeps: true } });
    let said: string | null = null;
    if (from === "the person's tag") said = w.store.sendReply(other, { idempotency_key: "tag", words: "Check the lint.", tags: [{ ...me, wakes: true }] }).reply!.id;
    else if (from === "a swarm's words") {
      startSwarm(w.store, other);
      for (const member of [owner, me]) joinSwarm(w.store, other, { ...member, name: null });
      said = saySwarm(w.store, other, { ...owner, name: null }, "Check the lint.").message.id;
    } else expect(await w.launch.deliver("claude-code", session, () => ({ text: "Check the lint.", item: "msg_there", items: ["msg_there"], without: () => "" }), "msg_there")).toBe("delivered");
    await until("failed", async () => (w.look(), (await runOf(w, first.id))?.state === "failed"));
    expect(threadOf(w, first.id).filter((m) => m.body.includes(LIMIT))).toHaveLength(1);
    expect(timesTold(w, "Check the lint.")).toBe(1);
    if (!said) return;
    expect(w.store.message(said)!.delivery).toBeUndefined();
    expect(w.store.message(said)!.tags!.find((t) => t.session === session)!.delivery?.state).toBe("delivered");
  }, 60_000);
}

for (const [when, sendMs, again] of [["with the words on their way to it", 0, "a new message"], ["before the words go", 900, "a new message"], ["with the words on their way to it", 0, "Try again"]] as const) {
  test(`a refused first message was not kept, and Claude Code says so late, ${when} (${again}): the conversation begins at once, each message in it once`, async () => {
    const work: LaunchBoatWork = { send: async () => (await Bun.sleep(sendMs), null), bring: async () => {} };
    const w = await claudeWorld({ onBoat: true, cleanup: push, work });
    w.set({ limit: { text: LIMIT, resetsAt: Math.ceil(Date.now() / 1000) + 3_600, keeps: false } });
    const first = w.begin("Fix the build.");
    await refusedByLimit(w, first.id);
    w.set({ noConversationMs: 700 });
    if (again === "Try again") await pressTryAgain(w, first.launch!.id);
    else reply(w, first.id, "And the lint.");
    await until("taken", () => (w.look(), w.stream.turns().length === 2));
    await idle(w, first.id);
    expect(w.stream.turns()).toHaveLength(2);
    expect(inConversation(w, first.id, "Fix the build.")).toBe(1);
    expect(inConversation(w, first.id, "And the lint.")).toBe(again === "Try again" ? 0 : 1);
    const session = sessionOf(w, first.id);
    expect(startsOn(w, "--session-id")).toEqual([session, session]);
    expect(startsOn(w, "--resume")).toEqual([session]);
  }, 60_000);
}

test("its process ends while its login's limit is waited for: it waits on, and Try again starts it", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ limit: { text: LIMIT, keeps: true } });
  const first = w.begin("Fix the build.");
  await refusedByLimit(w, first.id);
  process.kill(w.stream.starts()[0]!.pid, "SIGKILL"); // inbox-guard: own child (the fake claude)
  await until("its process ended", () => !w.stream.alive(w.stream.starts()[0]!.pid));
  for (let i = 0; i < 20; i++) (w.look(), await Bun.sleep(50));
  expect((await runOf(w, first.id))?.state).toBe("waiting_limit");
  w.set({});
  await pressTryAgain(w, first.launch!.id);
  await answered(w, first.id, 1);
  expect(timesTold(w, "Fix the build.")).toBe(1);
}, 60_000);

test("refused seconds after its login's own reset time: that time stays, and it goes on moments later, not the next day", async () => {
  let ahead = 0;
  const w = await claudeWorld({ onBoat: true, cleanup: push, now: () => Date.now() + ahead });
  const hour = new Date().getUTCHours();
  const resetsAt = Math.floor(Date.now() / 1000) - 5;
  w.set({ limit: { text: `You've hit your session limit · resets ${hour % 12 || 12}${hour < 12 ? "am" : "pm"} (UTC)`, resetsAt, keeps: true } });
  const first = w.begin("Fix the build.");
  expect((await refusedByLimit(w, first.id)).limit_wait!.resets_at).toBe(new Date(resetsAt * 1000).toISOString());
  w.set({});
  ahead = 40_000;
  await answered(w, first.id, 1);
  expect(timesTold(w, "Fix the build.")).toBe(1);
}, 60_000);

test("refused again after an Inbox restart, and its process ends: it goes on at the second reset too", async () => {
  let ahead = 0;
  const w = await claudeWorld({ onBoat: true, cleanup: push, now: () => Date.now() + ahead });
  const inHours = (hours: number) => Math.ceil(Date.now() / 1000) + hours * 3_600;
  w.set({ limit: { text: LIMIT, resetsAt: inHours(1), keeps: true } });
  const first = w.begin("Fix the build.");
  await refusedByLimit(w, first.id);
  w.stopInbox().start();
  const second = inHours(2);
  w.set({ limit: { text: LIMIT, resetsAt: second, keeps: true } });
  ahead = 61 * 60_000;
  await until("refused again", async () => (w.look(), (await runOf(w, first.id))?.limit_wait?.resets_at === new Date(second * 1000).toISOString()));
  process.kill(w.stream.starts().at(-1)!.pid, "SIGKILL"); // inbox-guard: own child (the fake claude)
  await until("its process ended", () => !w.stream.alive(w.stream.starts().at(-1)!.pid));
  for (let i = 0; i < 10; i++) (w.look(), await Bun.sleep(50));
  expect((await runOf(w, first.id))?.state).toBe("waiting_limit");
  w.set({});
  ahead = 122 * 60_000;
  await answered(w, first.id, 1);
  await idle(w, first.id);
  expect(timesTold(w, "Fix the build.")).toBe(1);
}, 60_000);

test("Try again on a login's limit with background work open: its process is left alone", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ background: { ms: 60_000 } });
  const first = w.begin("Run the long tests.");
  await answered(w, first.id, 1);
  await idle(w, first.id);
  w.set({ limit: { text: LIMIT, keeps: true } });
  reply(w, first.id, "And the lint.");
  await refusedByLimit(w, first.id);
  w.set({});
  await pressTryAgain(w, first.launch!.id);
  await answered(w, first.id, 2);
  expect(w.stream.starts()).toHaveLength(1);
  expect(timesTold(w, "And the lint.")).toBe(1);
}, 60_000);

test("nothing of this computer goes over: not the login shell's variables, not its folders, not the person's settings", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  const first = w.begin();
  await answered(w, first.id, 1);
  reply(w, first.id, "Once more.");
  await answered(w, first.id, 2);
  const home = realpathSync(w.boat.machines.get([...w.boat.machines.keys()][0]!)!.home);
  for (const start of w.stream.starts()) {
    expect(realpathSync(start.cwd)).toBe(`${home}/project`);
    const all = JSON.stringify(start);
    for (const here of [w.home, w.dataDir, w.folder, "stays-here", "PERSONS_SETTING"]) expect(all.replaceAll(`${home}/project`, "")).not.toContain(here);
    expect(start.env.HOME).toBe(w.boat.machines.get([...w.boat.machines.keys()][0]!)!.home);
  }
  // The turn's words name the person's folder as the machine's.
  expect(w.stream.turns().every((t) => !t.text.includes(w.folder))).toBe(true);
}, 60_000);

test("a working turn with nothing said for ten minutes reads silent; one waiting on the person never does", async () => {
  let ahead = 0;
  const w = await claudeWorld({ onBoat: true, cleanup: push, now: () => Date.now() + ahead });
  w.set({ hold: true, prompts: [BASH] });
  const first = w.begin();
  await until("the card", () => (w.look(), w.store.threadMessageIds(first.id).some((id) => w.store.questionsOf(id).length > 0)));
  ahead = 11 * 60_000;
  w.look();
  expect((await runOf(w, first.id))?.silent).toBeUndefined();
  ahead = 0;
  await answerCard(w, first.id);
  await until("the tool ran", () => (w.look(), w.stream.inputs().some((line) => line.type === "control_response")));
  await Bun.sleep(300);
  ahead = 11 * 60_000;
  w.look();
  const run = await runOf(w, first.id);
  expect(run).toMatchObject({ state: "working", silent: true });
}, 60_000);

test("its steps are the plugin's: the same lines as the mod's events give", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ prompts: [BASH] });
  const first = w.begin();
  await answerCard(w, first.id);
  await answered(w, first.id, 1);
  await idle(w, first.id);
  // The mod's events for the same turn (apps/hook/hooks/mod/run-steps.ts), fed as its bridge feeds them here.
  const mod = createRunSteps();
  const feed = createRunStepFeeds(mod);
  const id = first.launch!.id;
  feed.claude(id, [{ kind: "turn_start" }, { kind: "words", as: "thinking", text: "Reading the request." }, { kind: "tool", id: "a", name: "Bash", input: BASH.tool_input }, { kind: "tool_end", id: "a", failed: false, detail: "finished" }]);
  const body = threadOf(w, first.id).at(-1)!.body;
  feed.claude(id, [{ kind: "tool", id: "b", name: "mcp__plannotator__send_message", input: { body, reply_to: "x" } }, { kind: "tool_end", id: "b", failed: false }, { kind: "words", as: "writing", text: body }, { kind: "turn_end" }]);
  const lines = (read: unknown) => JSON.stringify(read).replaceAll(/"(key|id)":"[^"]*"/g, "").replaceAll(/"(at|since|started_at|ended_at|end|turn_at|heard_at)":\d+/g, "").replaceAll(/msg_\w+/g, "MSG");
  expect(lines(w.runSteps.read(id))).toBe(lines(mod.read(id)));
  expect(JSON.stringify(w.runSteps.read(id))).toContain("npm test");
}, 60_000);

test("a stream message's steps: a sub-agent's are not the turn's, and a failed tool ends with its last line", () => {
  const tools = new Map<string, string>();
  expect(claudeStreamSteps({ type: "assistant", parent_tool_use_id: "t", message: { content: [{ type: "text", text: "inner" }] } }, tools)).toEqual([]);
  expect(claudeStreamSteps({ type: "assistant", message: { content: [{ type: "tool_use", id: "x", name: "Edit", input: { file_path: "a.ts", old_string: "a" } }] } }, tools)).toEqual([{ kind: "tool", id: "x", name: "Edit", input: { file_path: "a.ts", old_string: "a" } }]);
  expect(claudeStreamSteps({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "x", is_error: true, content: "boom\nno such file" }] } }, tools)).toEqual([{ kind: "tool_end", id: "x", failed: true, detail: "no such file" }]);
  const edit = { type: "user", tool_use_result: { structuredPatch: [{ lines: ["+a", "+b", "-c", " d"] }] }, message: { content: [{ type: "tool_result", tool_use_id: "y", content: "ok" }] } };
  expect(claudeStreamSteps(edit, new Map([["y", "Edit"]]))).toEqual([{ kind: "tool_end", id: "y", failed: false, detail: "+2 −1" }]);
});

test("the argv: a launch with full permissions starts in bypass mode; one in the person's own mode names none", () => {
  const launch = { id: "lch_x", agent: "claude-code", folder: "/p", started_at: "", scratch: false } as never;
  expect(claudeBoatArgv({ ...(launch as object), full_permissions: true } as never, "s", false, null)).toContain("bypassPermissions");
  const own = claudeBoatArgv({ ...(launch as object), own_mode: true } as never, "s", true, null);
  expect(own).not.toContain("--permission-mode");
  expect(own.slice(10, 12)).toEqual(["--resume", "s"]);
  expect(claudeBoatArgv(launch, "s", false, { inbox: { command: "plannotator", args: ["inbox", "mcp"], env: { K: "v" } } }).at(-1)).toBe(JSON.stringify({ mcpServers: { plannotator: { type: "stdio", command: "plannotator", args: ["inbox", "mcp"], env: { K: "v" } } } }));
});

test("a process started again on the session asks its own card, though its request ids start over", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ prompts: [BASH] });
  const first = w.begin();
  await answerCard(w, first.id);
  await answered(w, first.id, 1);
  await idle(w, first.id);
  await pressStop(w, first.launch!.id);
  reply(w, first.id, "Run them again.");
  await answerCard(w, first.id);
  await answered(w, first.id, 2);
  const cards = threadOf(w, first.id).filter((m) => m.questions.length > 0);
  expect(cards.map((m) => m.questions[0]!.state)).toEqual(["sent", "sent"]);
  expect(threadOf(w, first.id).at(-1)!.body).toEndWith("[Bash ran]");
}, 60_000);

test("its own question and plan dialogs, which no one can open there, send it to the Inbox at once; its Inbox tools never ask", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ prompts: [{ tool_name: "AskUserQuestion", tool_input: { questions: [] } }, { tool_name: "ExitPlanMode", tool_input: { plan: "1. Tidy" } }] });
  const first = w.begin();
  await answered(w, first.id, 1);
  expect(threadOf(w, first.id).at(-1)!.body).toEndWith("[AskUserQuestion denied, ExitPlanMode denied]");
  const said = w.stream.inputs().filter((line) => line.type === "control_response").map((line) => line.response.response.message);
  expect(said).toHaveLength(2);
  for (const message of said) expect(message).toContain("send_message");
  const argv = w.stream.starts()[0]!.argv;
  expect(JSON.parse(argv[argv.indexOf("--settings") + 1]!).permissions.allow).toContain("mcp__plannotator");
}, 60_000);

test("an Inbox that stops in the middle of a turn: the turn goes on, its card waits, and the next Inbox has all of it once", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ prompts: [BASH] });
  const first = w.begin();
  const cards = () => w.store.threadMessageIds(first.id).filter((id) => w.store.questionsOf(id).length > 0);
  const card = await until("the card", () => (w.look(), cards()[0]));
  w.stopInbox().start();
  for (let i = 0; i < 8; i++) w.look(), await Bun.sleep(50);
  expect(cards()).toEqual([card]);
  expect(w.store.questionsOf(card)[0]!.state).toBe("open");
  await answerCard(w, first.id);
  await answered(w, first.id, 1);
  expect(threadOf(w, first.id).at(-1)!.body).toEndWith("[Bash ran]");
  await idle(w, first.id);

  // It fails while no Inbox runs: the note is there after the next start, once, and the line says so.
  w.set({ prompts: [], apiError: { error: "overloaded_error", text: "API Error: Overloaded" }, workMs: 1_000 });
  reply(w, first.id, "Go on.");
  await until("working", async () => (w.look(), (await runOf(w, first.id))?.state === "working"));
  const stopped = w.stopInbox();
  await Bun.sleep(1_500);
  stopped.start();
  const notes = () => threadOf(w, first.id).filter((m) => m.body.includes("Overloaded"));
  await until("its note", () => (w.look(), notes().length > 0));
  for (let i = 0; i < 8; i++) w.look(), await Bun.sleep(50);
  expect(notes()).toHaveLength(1);

  // With nothing running, a stop and a start ask nothing of boat; the next reply goes on in the same session.
  const quiet = w.stopInbox();
  const calls = w.boat.calls.length;
  quiet.start();
  for (let i = 0; i < 8; i++) w.look(), await Bun.sleep(50);
  expect(w.boat.calls.length).toBe(calls);
  w.set({});
  reply(w, first.id, "And now?");
  await answered(w, first.id, 2);
  expect(startsOn(w, "--resume")).toEqual([sessionOf(w, first.id)]);
  expect(startsOn(w, "--session-id")).toHaveLength(1);
}, 60_000);

test("a reply sent as its machine falls asleep is not delivered by that, and reaches the agent once it is awake again, once", async () => {
  const { w, first, machine } = await idleAgent();
  // It answers no wake until it sleeps.
  w.boat.sleep(machine, 600);
  reply(w, first.id, "Are you there?");
  await Bun.sleep(300);
  expect(delivered(w, first.id, "Are you there?")).toBeNull();
  await answered(w, first.id, 2);
  await idle(w, first.id);
  expect(delivered(w, first.id, "Are you there?")).not.toBeNull();
  expect(timesTold(w, "Are you there?")).toBe(1);
  expect(w.stream.starts()).toHaveLength(1);
}, 60_000);

test("a reply its machine took and lost with the agent, asleep before Claude Code had it, is sent again", async () => {
  const { w, first, machine } = await idleAgent();
  // boat still takes commands, and the agent reads nothing any more.
  w.boat.sleep(machine);
  w.boat.machines.get(machine)!.state = "ready";
  reply(w, first.id, "Are you there?");
  await Bun.sleep(500);
  expect(delivered(w, first.id, "Are you there?")).toBeNull();
  expect(timesTold(w, "Are you there?")).toBe(0);
  w.boat.machines.get(machine)!.state = "archived";
  await answered(w, first.id, 2);
  expect(timesTold(w, "Are you there?")).toBe(1);
}, 60_000);

test("an answer on a card while the line to boat is down reaches the agent when it is back", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ prompts: [BASH] });
  const first = w.begin();
  await until("the card", () => (w.look(), w.store.threadMessageIds(first.id).some((id) => w.store.questionsOf(id).length > 0)));
  w.boat.line(false);
  await answerCard(w, first.id);
  // Longer than any number of tries that gives up.
  await Bun.sleep(400);
  expect(w.stream.inputs()).toHaveLength(0);
  w.boat.line(true);
  await answered(w, first.id, 1);
  expect(threadOf(w, first.id).at(-1)!.body).toEndWith("[Bash ran]");
}, 60_000);

test("Stop pressed while the line to boat is down ends the agent there when it is back", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ hold: true });
  const first = w.begin();
  await atWork(w, first.id);
  const { pid } = w.stream.starts()[0]!;
  w.boat.line(false);
  await pressStop(w, first.launch!.id);
  expect(w.stream.alive(pid)).toBe(true);
  w.boat.line(true);
  await until("ended there", () => !w.stream.alive(pid));
}, 60_000);

test("the Inbox quits before Claude Code said that it has the words: the next one gives them to it, once", async () => {
  const { w, first, machine } = await idleAgent();
  const { pid } = w.stream.starts()[0]!;
  // Claude Code is slow to read: it is held still, so nothing is said back.
  process.kill(pid, "SIGSTOP"); // inbox-guard: own child (the fake claude)
  reply(w, first.id, "Are you there?");
  await until("written", () => w.boat.calls.some((c) => c.path === `/sandboxes/${machine}/commands` && String(c.body?.stdin).includes("Are you there?")));
  await Bun.sleep(200);
  w.stopInbox().start();
  process.kill(pid, "SIGCONT"); // inbox-guard: own child (the fake claude)
  await answered(w, first.id, 2);
  await idle(w, first.id);
  expect(delivered(w, first.id, "Are you there?")).not.toBeNull();
  expect(timesTold(w, "Are you there?")).toBe(1);
  expect(w.stream.starts()).toHaveLength(1);
}, 60_000);

for (const [when, replay] of [["before Claude Code took the words", null], ["once it took them, and it never says so", "never"], ["once it took them, and it says so as it ends", "late"], ["once it said so", undefined]] as const) {
  for (const restart of [false, true]) {
    test(`Stop ${when}${restart ? ", then an Inbox restart" : ""}: the agent has the message once, and the next one with it`, async () => {
      const { w, first, machine } = await idleAgent();
      const { pid } = w.stream.starts()[0]!;
      w.set({ hold: true, ...(replay ? { replay } : {}) });
      if (replay === null) process.kill(pid, "SIGSTOP"); // inbox-guard: own child (the fake claude)
      reply(w, first.id, "Fix the lint.");
      if (replay === null) await until("written", () => w.boat.calls.some((c) => c.path === `/sandboxes/${machine}/commands` && String(c.body?.stdin).includes("Fix the lint.")));
      else await until("taken", () => timesTold(w, "Fix the lint.") === 1);
      if (replay === undefined) await until("confirmed", () => !!delivered(w, first.id, "Fix the lint."));
      else expect(delivered(w, first.id, "Fix the lint.")).toBeNull();
      await pressStop(w, first.launch!.id);
      await until("ended there", () => !w.stream.alive(pid));
      if (replay === null) expect(timesTold(w, "Fix the lint.")).toBe(0);
      if (replay === "late") await until("recorded", () => !!delivered(w, first.id, "Fix the lint."));
      if (restart) w.stopInbox().start();
      w.set({});
      reply(w, first.id, "And the docs.");
      await until("both", () => (w.look(), !!delivered(w, first.id, "Fix the lint.") && !!delivered(w, first.id, "And the docs.")), 40_000);
      await idle(w, first.id);
      for (const words of ["Fix the lint.", "And the docs."]) {
        expect(timesTold(w, words)).toBe(1);
        expect(inConversation(w, first.id, words)).toBe(1);
      }
      expect(startsOn(w, "--session-id")).toHaveLength(1);
    }, 90_000);
  }
}

test("boat loses the agent once it took the words and before it said so: it goes on, and has them once", async () => {
  const { w, first, machine } = await idleAgent();
  w.set({ hold: true, replay: "never" });
  reply(w, first.id, "Fix the lint.");
  await until("taken", () => timesTold(w, "Fix the lint.") === 1);
  w.boat.sleepLost(machine);
  w.set({});
  await until("delivered", () => (w.look(), !!delivered(w, first.id, "Fix the lint.")), 40_000);
  await idle(w, first.id);
  expect(timesTold(w, "Fix the lint.")).toBe(1);
  expect(inConversation(w, first.id, "Go on where you left off.")).toBe(1);
}, 60_000);

test("Stop on a turn whose machine is falling asleep: stopped, and the agent does not go on when the machine wakes", async () => {
  // What it did is asked for after Stop, as always: that wakes the machine.
  const work: LaunchBoatWork = {
    send: async () => null,
    bring: async (place) => void (await boatCall(w.boat.fetch, FAKE_BOAT_KEY, "POST", `/sandboxes/${place.machine}/commands`, { command: "true" })),
  };
  const w: ClaudeWorld = await claudeWorld({ onBoat: true, cleanup: push, work });
  w.set({ hold: true });
  const first = w.begin();
  await atWork(w, first.id);
  const machine = [...w.boat.machines.keys()][0]!;
  const { pid } = w.stream.starts()[0]!;
  w.boat.sleep(machine, 8_000);
  await pressStop(w, first.launch!.id);
  expect((await runOf(w, first.id))?.state).toBe("stopped");
  await until("awake again for its work", () => w.boat.machines.get(machine)!.state === "ready");
  await until("ended there", () => !w.stream.alive(pid));
  await Bun.sleep(500);
  expect((await runOf(w, first.id))?.state).toBe("stopped");
}, 60_000);

test("the Inbox quits before the confirmation and boat loses the agent: the next Inbox sends the words to a new one, once", async () => {
  const { w, first, machine } = await idleAgent();
  const { pid } = w.stream.starts()[0]!;
  process.kill(pid, "SIGSTOP"); // inbox-guard: own child (the fake claude)
  reply(w, first.id, "Are you there?");
  await until("written", () => w.boat.calls.some((c) => String(c.body?.stdin).includes("Are you there?")));
  const off = w.stopInbox();
  process.kill(pid, "SIGKILL"); // inbox-guard: own child (the fake claude)
  w.boat.sleepLost(machine);
  off.start();
  await answered(w, first.id, 2);
  await idle(w, first.id);
  expect(delivered(w, first.id, "Are you there?")).not.toBeNull();
  expect(timesTold(w, "Are you there?")).toBe(1);
}, 60_000);

test("boat lost the agent but its machine is up and its output says nothing of it: the next reply starts it again", async () => {
  const { w, first, machine } = await idleAgent();
  const m = w.boat.machines.get(machine)!;
  for (const p of m.procs.values()) p.heard.clear();
  m.procs.clear();
  process.kill(w.stream.starts()[0]!.pid, "SIGKILL"); // inbox-guard: own child (the fake claude)
  reply(w, first.id, "Are you there?");
  await answered(w, first.id, 2);
  expect(timesTold(w, "Are you there?")).toBe(1);
  expect(w.stream.starts()).toHaveLength(2);
}, 60_000);

/** An idle agent whose machine lost it, and a line on which no machine wakes until `up`. */
const lostAgent = async () => {
  let ahead = 0;
  const w = await claudeWorld({ onBoat: true, cleanup: push, now: () => Date.now() + ahead });
  const first = w.begin();
  await answered(w, first.id, 1);
  await idle(w, first.id);
  let up = false;
  let resumes = 0;
  const called = w.boat.calls.push.bind(w.boat.calls);
  w.boat.calls.push = (...all) => {
    if (all.some((c) => c.path.endsWith("/resume"))) {
      resumes++;
      if (!up) throw new Error("connection lost");
    }
    return called(...all);
  };
  w.boat.sleepLost([...w.boat.machines.keys()][0]!);
  await Bun.sleep(300);
  ahead = 5 * 60_000;
  const failed = (text: string) => until(text, async () => (w.look(), (await runOf(w, first.id))?.state === "failed"));
  const looks = async () => {
    for (let i = 0; i < 20; i++) w.look(), await Bun.sleep(50);
  };
  return { w, first, failed, looks, resumes: () => resumes, later: (ms: number) => void (ahead += ms), wakes: () => void (up = true) };
};

test("a start that fails twice and then works: what waits goes in by itself, in order, each once", async () => {
  const { w, first, failed, looks, resumes, later, wakes } = await lostAgent();
  reply(w, first.id, "First words.");
  await failed("the first failure");
  const once = resumes();
  expect(once).toBeGreaterThan(0);
  await looks();
  expect(resumes()).toBe(once);
  later(3 * 60_000);
  await until("the second try", () => (w.look(), resumes() > once));
  await failed("the second failure");
  await looks();
  const twice = resumes();
  await looks();
  expect(resumes()).toBe(twice);
  w.store.sendReply(first.id, { idempotency_key: `reply-${++replies}`, words: "Second words." });
  wakes();
  later(5 * 60_000);
  await until("both", () => (w.look(), !!delivered(w, first.id, "First words.") && !!delivered(w, first.id, "Second words.")));
  await looks();
  expect([timesTold(w, "First words."), timesTold(w, "Second words.")]).toEqual([1, 1]);
  const told = w.stream.turns().map((t) => t.text).join("\n");
  expect(told.indexOf("First words.")).toBeLessThan(told.indexOf("Second words."));
  expect(startsOn(w, "--resume")).toEqual([sessionOf(w, first.id)]);
}, 90_000);

test("one message alone goes in once its machine wakes, with no new message, and after an Inbox restart its line still says why", async () => {
  const { w, first, failed, later, wakes } = await lostAgent();
  reply(w, first.id, "Are you there?");
  await failed("the failure");
  w.stopInbox().start();
  await failed("the same line");
  wakes();
  later(5 * 60_000);
  await until("delivered", () => (w.look(), !!delivered(w, first.id, "Are you there?")));
  expect(timesTold(w, "Are you there?")).toBe(1);
}, 90_000);

test("an archived thread's agent is not tried by the clock; unarchived, it goes on", async () => {
  const { w, first, failed, looks, resumes, later, wakes } = await lostAgent();
  reply(w, first.id, "Are you there?");
  await failed("the failure");
  w.store.resolveThread(first.id, true);
  wakes();
  const before = resumes();
  for (let i = 0; i < 3; i++) later(2 * 60 * 60_000), await looks();
  expect(resumes()).toBe(before);
  w.store.resolveThread(first.id, false);
  await until("delivered", () => (w.look(), !!delivered(w, first.id, "Are you there?")));
  expect(timesTold(w, "Are you there?")).toBe(1);
}, 90_000);

/** An idle agent whose machine fell asleep and has its conversation no more; `filled`: boat says the machine's home was filled. */
const goneConversation = async (filled: boolean) => {
  let ahead = 0;
  const w = await claudeWorld({ onBoat: true, cleanup: push, now: () => Date.now() + ahead });
  const first = w.begin();
  await answered(w, first.id, 1);
  await idle(w, first.id);
  const [id, machine] = [...w.boat.machines][0]!;
  if (!filled) Object.defineProperty(machine, "hydrated", { get: () => undefined, set: () => {} });
  const old = sessionOf(w, first.id);
  const kept = join(machine.home, ".fake-claude", old);
  w.boat.sleepLost(id);
  renameSync(kept, `${kept}.away`);
  await Bun.sleep(300);
  ahead += 5 * 60_000;
  return { w, first, old, back: () => renameSync(`${kept}.away`, kept), later: (ms: number) => void (ahead += ms) };
};

for (const filled of [true, false]) {
  test(`the conversation is gone from its machine (${filled ? "boat filled its home" : "believed at the second try"}): a new one takes the thread, and what waits goes in once, in order`, async () => {
    const { w, first, old, later } = await goneConversation(filled);
    reply(w, first.id, "First words.");
    if (!filled) {
      await until("the first failure", async () => (w.look(), (await runOf(w, first.id))?.state === "failed"));
      expect(sessionOf(w, first.id)).toBe(old);
    }
    w.store.sendReply(first.id, { idempotency_key: `reply-${++replies}`, words: "Second words." });
    later(5 * 60_000);
    await until("both", () => (w.look(), !!delivered(w, first.id, "First words.") && !!delivered(w, first.id, "Second words.")));
    await idle(w, first.id);
    const now = sessionOf(w, first.id);
    expect(now).not.toBe(old);
    expect(w.store.message(first.id)!.launch!.lost_sessions).toEqual([old]);
    expect(startsOn(w, "--session-id")).toEqual([old, now]);
    expect(w.boat.machines.size).toBe(1);
    // An answer to what the old one wrote reaches the new one.
    const wrote = w.store.threadMessageIds(first.id).map((id) => w.store.message(id)!).find((m) => m.author.kind === "agent" && m.author.session === old)!;
    reply(w, wrote.id, "Third words.");
    await until("the third", () => (w.look(), timesTold(w, "Third words.") > 0));
    await idle(w, first.id);
    expect(["First words.", "Second words.", "Third words."].map((words) => timesTold(w, words))).toEqual([1, 1, 1]);
    const told = w.stream.turns().map((t) => t.text).join("\n");
    expect(told.indexOf("First words.")).toBeLessThan(told.indexOf("Second words."));
    expect(w.stream.turns().filter((t) => /(First|Second|Third) words/.test(t.text)).every((t) => t.session === now)).toBe(true);
  }, 90_000);
}

test("a conversation not found once and there at the next try is kept: the same one goes on", async () => {
  const { w, first, old, back, later } = await goneConversation(false);
  reply(w, first.id, "Are you there?");
  await until("the failure", async () => (w.look(), (await runOf(w, first.id))?.state === "failed"));
  back();
  later(5 * 60_000);
  // A start after one that found none waits 15 seconds for the same answer.
  await until("it went in", () => (w.look(), !!delivered(w, first.id, "Are you there?")), 40_000);
  expect(sessionOf(w, first.id)).toBe(old);
  expect(startsOn(w, "--session-id")).toEqual([old]);
  expect(timesTold(w, "Are you there?")).toBe(1);
}, 90_000);

test("two messages within a minute while the home still fills: the conversation is kept, and both go in once", async () => {
  const { w, first, old, back, later } = await goneConversation(false);
  const failed = (text: string) => until(text, async () => (w.look(), (await runOf(w, first.id))?.state === "failed"), 40_000);
  reply(w, first.id, "First words.");
  await failed("the first failure");
  const tries = startsOn(w, "--resume").length;
  later(20_000);
  w.store.sendReply(first.id, { idempotency_key: `reply-${++replies}`, words: "Second words." });
  await until("the second try", () => (w.look(), startsOn(w, "--resume").length > tries), 40_000);
  await failed("the second failure");
  expect(startsOn(w, "--session-id")).toEqual([old]);
  back();
  later(10 * 60_000);
  await until("both", () => (w.look(), !!delivered(w, first.id, "First words.") && !!delivered(w, first.id, "Second words.")), 40_000);
  expect(sessionOf(w, first.id)).toBe(old);
  expect(startsOn(w, "--session-id")).toEqual([old]);
  expect([timesTold(w, "First words."), timesTold(w, "Second words.")]).toEqual([1, 1]);
}, 150_000);

test("the person's Stop holds an agent whose start failed: it is not tried again", async () => {
  const { w, first, failed, looks, resumes, later, wakes } = await lostAgent();
  reply(w, first.id, "Are you there?");
  await failed("the failure");
  await pressStop(w, first.launch!.id);
  wakes();
  const before = resumes();
  for (let i = 0; i < 3; i++) later(2 * 60 * 60_000), await looks();
  expect(resumes()).toBe(before);
  expect(delivered(w, first.id, "Are you there?")).toBeNull();
}, 90_000);

test("an agent that never lasts is not started without end: it reads stopped, and is tried again only after a pause, or for the next reply", async () => {
  let ahead = 0;
  const w = await claudeWorld({ onBoat: true, cleanup: push, now: () => Date.now() + ahead });
  const first = w.begin();
  await answered(w, first.id, 1);
  await idle(w, first.id);
  const machine = [...w.boat.machines.keys()][0]!;
  let lasts = false;
  // boat loses it each time a message is on its way to it.
  const called = w.boat.calls.push.bind(w.boat.calls);
  w.boat.calls.push = (...all) => {
    if (!lasts && all.some((c) => String(c.body?.stdin).includes("Are you there?"))) w.boat.sleepLost(machine);
    return called(...all);
  };
  reply(w, first.id, "Are you there?");
  const resumes = () => w.boat.calls.filter((c) => c.path.endsWith("/resume")).length;
  await until("the last of its tries", () => resumes() === 3);
  // Past the start's grace the reply starts the session once more, as one here that ended does; then it pauses.
  ahead = 2 * 60_000;
  await until("the last tries", () => (w.look(), resumes() === 6));
  ahead += 75_000;
  await until("stopped", async () => (w.look(), (await runOf(w, first.id))?.state === "stopped"));
  for (let i = 0; i < 40; i++) w.look(), await Bun.sleep(100);
  expect(resumes()).toBe(6);
  expect(delivered(w, first.id, "Are you there?")).toBeNull();
  lasts = true;
  reply(w, first.id, "And now?");
  await until("both", () => (w.look(), timesTold(w, "And now?") === 1));
  expect(w.stream.turns().some((t) => t.text.includes("Are you there?"))).toBe(true);
}, 90_000);

test("Stop with the line to boat down, then the Inbox quits: the next one ends the agent and does not take its turn up", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ hold: true });
  const first = w.begin();
  await atWork(w, first.id);
  const { pid } = w.stream.starts()[0]!;
  w.boat.line(false);
  await pressStop(w, first.launch!.id);
  const off = w.stopInbox();
  w.boat.line(true);
  off.start();
  await until("ended there", () => !w.stream.alive(pid));
  for (let i = 0; i < 10; i++) w.look(), await Bun.sleep(50);
  expect((await runOf(w, first.id))?.state).toBe("stopped");
}, 60_000);

test("a turn an Inbox of an earlier build left running is taken up", async () => {
  const w = await claudeWorld({ onBoat: true, cleanup: push });
  w.set({ workMs: 2_500 });
  const first = w.begin();
  await atWork(w, first.id);
  await Bun.sleep(200);
  const off = w.stopInbox();
  const file = join(w.dataDir, "inbox", "launch", first.launch!.id, "boat-process.json");
  const left = JSON.parse(readFileSync(file, "utf8"));
  delete left.state.items;
  delete left.state.sending;
  writeFileSync(file, JSON.stringify(left));
  off.start();
  await answered(w, first.id, 1);
  expect(w.stream.turns()).toHaveLength(1);
}, 60_000);
