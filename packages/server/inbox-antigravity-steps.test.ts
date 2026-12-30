/**
 * An Antigravity conversation the Inbox did not start, given a coordinator's chat (inbox-antigravity-steps.ts over
 * inbox-outside-steps.ts and the real step record). What regresses:
 *  - a conversation nobody looks at asked for its steps (its file there), or its file left once the window closed;
 *  - a hook from a conversation no window wants opening a turn, or one heard while unwanted counting later;
 *  - the line not opening on its hooks, its tool not in it, or a turn left working after Stop said nothing runs;
 *  - a turn still running past Stop when a subagent or background work goes on (`fullyIdle: false`) ending early;
 *  - a subagent's hook taken as its root's;
 *  - a held question's alert waiting out its minute because its turn's end is not said, or let go while work still runs;
 *  - an agy CLI conversation that never handed over showing no line, or one whose agy is gone still working.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { antigravityHookFact, type InboxAntigravityHookEvent } from "@plannotator/core/inbox-types";
import { createAntigravitySteps } from "./inbox-antigravity-steps";
import { createOutsideSteps } from "./inbox-outside-steps";
import { createRunStepFeeds } from "./inbox-run-steps-feed";
import { createRunSteps } from "./inbox-run-steps";

const CONV = "0b5e7a52-1f0c-4c55-9d7e-2a4f1c3b9e10";
const CHAT = "msg_chat";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function world() {
  const dir = join(mkdtempSync(join(tmpdir(), "agy-steps-")), "steps");
  dirs.push(dir);
  const w = { clock: 1_000, watched: [] as string[], live: true, running: false };
  const steps = createRunSteps({ now: () => w.clock, frameMs: 0 });
  const outside = createOutsideSteps({
    steps,
    feeds: createRunStepFeeds(steps),
    watched: () => w.watched,
    agentOf: (thread) => (thread === CHAT ? CONV : null),
    state: (session) => agy.state(session),
    // A coordinator's own chat: its line shows even while the session works in other threads.
    belongs: () => true,
    quiet: () => false,
    now: () => w.clock,
  });
  const agy = createAntigravitySteps({ dir, now: () => w.clock, live: () => w.live, running: () => w.running, moved: () => outside.sync(), take: (c, events) => outside.take(c, events), ended: () => {} });
  const look = () => {
    agy.want(outside.wantedSessions());
    outside.watchChanged();
  };
  const hook = (event: InboxAntigravityHookEvent, payload: object, pid?: number) => {
    w.clock += 100;
    const fact = antigravityHookFact(event, { conversationId: CONV, ...payload });
    if (fact) agy.take(pid ? { ...fact, pid } : fact);
  };
  return { w, dir, look, hook, steps, read: () => steps.read(CHAT) };
}

test("the chat's line opens on its hooks only while a window shows it, shows its tool, and ends at Stop", () => {
  const { w, dir, look, hook, read, steps } = world();
  hook("PreInvocation", {});
  look();
  expect(existsSync(join(dir, CONV))).toBe(false);
  expect(read()).toBeNull();

  w.watched = [CHAT];
  look();
  expect(existsSync(join(dir, CONV))).toBe(true);
  expect(read()).toBeNull();
  hook("PreInvocation", { invocationNum: 3 });
  hook("PreToolUse", { toolCall: { id: "call-1", name: "run_command", args: { CommandLine: "bun test upload", Cwd: "/w" } }, stepIdx: 7 });
  const open = read()!;
  expect(open.ended_at).toBeUndefined();
  expect(open.steps.map((step) => step.label)).toEqual(["Ran bun test upload"]);
  hook("PostToolUse", { toolCall: { id: "call-1", name: "run_command", args: {} }, stepIdx: 7, result: "12 pass\n0 fail", error: "" });
  expect(read()!.steps[0]!.end).toBeDefined();
  expect(read()!.steps[0]!.detail).toBe("0 fail");
  expect(steps.read(CHAT, true)!.steps[0]!.output).toBe("12 pass\n0 fail");

  // A subagent's hook is not the chat's; a Stop while background work runs ends nothing.
  hook("PreToolUse", { rootConversationId: "9d1c4f0e-0000-4000-8000-000000000000", toolCall: { id: "sub", name: "view_file", args: { AbsolutePath: "/w/a.ts" } } });
  hook("Stop", { fullyIdle: false });
  expect(read()!.ended_at).toBeUndefined();
  expect(read()!.steps).toHaveLength(1);
  hook("Stop", { fullyIdle: true, terminationReason: "NO_TOOL_CALL" });
  expect(read()!.ended_at).toBeDefined();

  // The window closes: the file goes and what it heard is forgotten; back, nothing shows until its next hook.
  w.watched = [];
  look();
  expect(existsSync(join(dir, CONV))).toBe(false);
  hook("PreInvocation", {});
  w.watched = [CHAT];
  look();
  expect(read()).toBeNull();
  hook("PreToolUse", { toolCall: { id: "call-2", name: "view_file", args: { AbsolutePath: "/w/retry.ts" } } });
  expect(read()!.steps.map((step) => step.label)).toEqual(["Read retry.ts"]);
});

test("an agy conversation the Inbox cannot reach (no hand-over) has its line while the agy its hooks named runs", () => {
  const { w, look, hook, read } = world();
  w.live = false;
  w.watched = [CHAT];
  look();
  hook("PreToolUse", { toolCall: { id: "c", name: "view_file", args: { AbsolutePath: "/w/a.ts" } } });
  expect(read()).toBeNull();
  w.running = true;
  hook("PreInvocation", {}, 4242);
  hook("PreToolUse", { toolCall: { id: "d", name: "view_file", args: { AbsolutePath: "/w/b.ts" } } });
  expect(read()!.steps.map((step) => step.label)).toEqual(["Read b.ts"]);
  // Its agy is gone without a Stop: the line ends at the next look.
  w.running = false;
  look();
  expect(read()!.ended_at).toBeDefined();
});

test("a conversation that is no longer live has no turn, and files an Inbox before this one left are cleared", () => {
  const root = mkdtempSync(join(tmpdir(), "agy-steps-"));
  dirs.push(root);
  mkdirSync(join(root, "steps"));
  writeFileSync(join(root, "steps", CONV), "");
  const agy = createAntigravitySteps({ dir: join(root, "steps"), now: () => 1, live: () => false, running: () => false, moved: () => {}, take: () => {}, ended: () => {} });
  expect(existsSync(join(root, "steps", CONV))).toBe(false);
  agy.want([CONV]);
  agy.take({ event: "PreInvocation", conversation: CONV });
  expect(agy.state(CONV)).toBeNull();
});

test("a conversation wanted only since its turn's last call says its end once nothing of it runs", () => {
  const root = mkdtempSync(join(tmpdir(), "agy-steps-"));
  dirs.push(root);
  const ended: string[] = [];
  const agy = createAntigravitySteps({ dir: join(root, "steps"), now: () => 1, live: () => true, running: () => false, moved: () => {}, take: () => {}, ended: (conversation) => ended.push(conversation) });
  agy.want([CONV]);
  agy.take({ event: "Stop", conversation: CONV, idle: false });
  expect(ended).toEqual([]);
  agy.take({ event: "Stop", conversation: CONV, idle: true });
  expect(ended).toEqual([CONV]);
});
