/**
 * Thread steps for agents (approval "inbox-thread-steps", 2026-11-03) on a
 * real Inbox, config.json as the person left it.
 *
 * The checklist is on for everybody (the owner, 2026-12-04): every agent is
 * offered `steps` and told about it, whatever the person's Checklist switch
 * says. The switch (config.json `inboxSteps`) only shows or hides the
 * checklist in the window. What regresses: an agent of a person who never
 * touched the switch, or who turned it off, getting other words than the
 * approved ones (every host's tool text is the one built from the bundled
 * default list, INBOX_DEFAULT_TOOLS, which carries steps), a hidden checklist
 * refusing or dropping a list, or the wake, compaction and read_thread lines
 * going missing while it is hidden. While code review only no agent gets steps.
 *
 * The approved text word for word (pinned on purpose: the owner approved it
 * exactly), the action and the field write the session's list, read_thread
 * shows it, the compaction list says "steps 2/5", a reply's wake carries the
 * approved line, and the entry stays within 5% of the size the window states.
 */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_TOOL_COST, type InboxAuthor } from "@plannotator/core/inbox-types";
import {
  INBOX_BRIDGE_POLL_PATH,
  INBOX_STEPS_START_WAKE_LINE,
  INBOX_ARCHIVE_TOOL_DESCRIPTION,
  INBOX_DONE_WAKE_LINE,
  INBOX_WAKE_CLOSING_LINE,
  inboxAgentTool,
  inboxSessionThreadsText,
  inboxToolsWithoutStyle,
  inboxWakeText,
  parseInboxBridgeCommands,
  parseInboxToolList,
} from "@plannotator/shared/inbox/connection";
import { inboxAgentTool as modAgentTool } from "../../apps/hook/hooks/mod/inbox-contract";
import { INBOX_DEFAULT_TOOLS } from "../../apps/hook/hooks/mod/inbox-default-tools";
import { startInboxServer, type InboxServer } from "./inbox";
import { INBOX_MCP_INSTRUCTIONS } from "./inbox-mcp";

/** The approved agent text, exact (approval "inbox-thread-steps", item 7, amended 2026-11-07 and 2026-11-09). Pinned on purpose. */
const APPROVED =
  "steps: The person's checklist for this thread, only for multi-step work you're both aligned on. Start one when the person gives the go-ahead on work with several steps. High-level steps, a few plain words each; never your own to-do list. The whole list each call. status: todo, doing, done, waiting (on the person), dropped (say why in note). Update each step as it starts and ends; notifies no one.";
/** The action's line in the agent tool (the owner, 2026-11-07), so the description stays under Claude Code's 2,048. */
const ACTION_LINE = "steps: person's checklist for multi-step work you're aligned on (see the steps field).";
const APPROVED_WAKE = "Your checklist here: 2 of 5 done; doing: Replay the failures in staging. If you're still working on this, keep it current.";

/** The word as an agent would read it: `steps` alone, not inside `diff_steps`. */
const STEPS_WORD = /(?<![A-Za-z_])steps(?![A-Za-z_])/i;

const roots: string[] = [];
const servers: InboxServer[] = [];
const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
});

const PLAN = [
  { step: "Classify failed charges", status: "done" },
  { step: "Retry worker on pg-boss", status: "done" },
  { step: "Replay the failures in staging", status: "doing", note: "38 of 40 recovered" },
  { step: "Ship it behind a flag", status: "waiting" },
  { step: "Admin retry view", status: "todo" },
  { step: "Retry Stripe 409s", status: "dropped", note: "Stripe settles them" },
];

type ToolResult = { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: Record<string, any> };

/** config.json as the person left it: nothing (never touched the switch), the checklist hidden, or code review only. */
const HIDDEN = { inboxSteps: false };
const REVIEW_ONLY = { inboxReviewOnly: true, inboxCodeReview: true };

async function world(config: Record<string, unknown> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-checklist-agent-")));
  roots.push(root);
  const dataDir = join(root, "data");
  const project = join(root, "app");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(project, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify(config));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  const server = await startInboxServer({ dataDir, phones: false });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  let id = 0;
  const rpc = async (method: string, params: Record<string, unknown>) => {
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    });
    const text = await response.text();
    const data = text.split("\n").find((line) => line.startsWith("data:"));
    return JSON.parse(data ? data.slice(5) : text) as { result: any };
  };
  const tools = async () => parseInboxToolList((await rpc("tools/list", {})).result);
  const call = async (name: string, args: Record<string, unknown>) => (await rpc("tools/call", { name, arguments: args })).result as ToolResult;
  const agent = { agent_session: "ses_a", agent_host: "claude-code", agent_name: "Claude Code" };
  const sent = await call("send_message", { ...agent, project_path: project, body: "Retry worker plan.", subject: "Retry worker" });
  const thread = sent.structuredContent!.thread_id as string;
  const firstMessage = sent.structuredContent!.message_id as string;
  const author: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };
  const poll = async () => {
    const response = await fetch(`${base}${INBOX_BRIDGE_POLL_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
      body: JSON.stringify({ session: "ses_a", host: "claude-code", project_path: project, waitMs: 0 }),
    });
    return parseInboxBridgeCommands(await response.text());
  };
  const personReplies = (body: string) =>
    fetch(`${base}/api/inbox/messages/${firstMessage}/reply`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: `k-${body}`, words: body }) });
  const list = async () => (await call("read_thread", { agent_session: "ses_a", project_path: project, limit: 5 })) as ToolResult;
  /** The window's read of the thread's steps: `on` is the person's switch. */
  const windowSteps = async () => (await (await fetch(`${base}/api/inbox/threads/${thread}/steps`)).json()) as { on: boolean; steps: unknown[] };
  return { server, base, project, thread, author, rpc, tools, call, agent, poll, personReplies, list, windowSteps };
}

/** Every host's tool text built from a served list: the mod's builder and the shared one (with and without the wake). */
function hostTexts(served: ReturnType<typeof parseInboxToolList>) {
  return Object.fromEntries(
    Object.entries({
      "claude-code (mod)": modAgentTool(served),
      "pi, opencode 2, dsh": inboxAgentTool(served),
      "opencode 1 (no wake)": inboxAgentTool(served, { wakes: false }),
    }).map(([host, tool]) => [host, JSON.stringify({ description: tool!.description, schema: tool!.inputSchema })]),
  );
}

describe("every agent, whatever the person's Checklist switch says", () => {
  test("never touched, or turned off: the bundled default list with steps, and every host's text the same with the approved words", async () => {
    // One at a time: every Inbox in this process reads the config.json of the latest world (PLANNOTATOR_DATA_DIR).
    for (const config of [{}, HIDDEN]) {
      const w = await world(config);
      // The switch decides only the window: on for one who never touched it, off for one who turned it off.
      expect((await w.windowSteps()).on).toBe(config !== HIDDEN);
      // The writing style (on by default) taken out: the bundled list is its off words.
      const served = inboxToolsWithoutStyle(await w.tools()).map((tool) => (tool.name === "resolve_message" ? { ...tool, description: INBOX_ARCHIVE_TOOL_DESCRIPTION } : tool));
      expect(JSON.parse(JSON.stringify(served))).toEqual(JSON.parse(JSON.stringify(INBOX_DEFAULT_TOOLS)));
      expect(`steps: ${served.find((tool) => tool.name === "steps")!.description}`).toBe(APPROVED);
      expect(hostTexts(served)).toEqual(hostTexts(INBOX_DEFAULT_TOOLS));
      // A raw MCP client (Codex, Cursor, any stdio client): the server's instructions are the same whatever the switch says.
      const init = (await w.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } })).result;
      expect(init.instructions).toBe(INBOX_MCP_INSTRUCTIONS);
    }
  });

  test("hidden in the window: the action and the field still write the list, and the wake, compaction and read_thread lines still come", async () => {
    const w = await world(HIDDEN);
    const saved = await w.call("steps", { ...w.agent, thread_id: w.thread, steps: PLAN });
    expect(saved.isError).toBeFalsy();
    expect(w.server.store.stepsOf(w.thread, "ses_a")!.steps).toHaveLength(6);
    // The window shows nothing of it while hidden; the store keeps it.
    expect(await w.windowSteps()).toMatchObject({ on: false, steps: [] });
    const read = await w.call("read_thread", { agent_session: "ses_a", thread_id: w.thread });
    expect(read.content[0]!.text).toContain("Your steps (2 of 5 done; doing: Replay the failures in staging;");
    expect(inboxSessionThreadsText(await w.list())).toContain("steps 2/5");
    expect((await w.personReplies("Ship it.")).status).toBe(200);
    const [command] = await w.poll();
    expect(command!.steps).toEqual({ done: 2, total: 5, doing: "Replay the failures in staging" });
    expect(inboxWakeText(command!).endsWith(`\n\n${APPROVED_WAKE}\n\n${INBOX_DONE_WAKE_LINE}\n\n${INBOX_WAKE_CLOSING_LINE}`)).toBe(true);
    const next = PLAN.map((s) => (s.status === "doing" ? { step: s.step, status: "done" } : s));
    const sent = await w.call("send_message", { ...w.agent, project_path: w.project, reply_to: w.thread, body: "Replay done.", steps: next });
    expect(sent.isError).toBeFalsy();
    expect(w.server.store.stepsOf(w.thread, "ses_a")!.steps[2]!.status).toBe("done");
  });

  test("a stale list: the wake names its open steps and their age, a fresh one keeps the short line; the same list sent again is fresh", async () => {
    const w = await world();
    await w.call("steps", { ...w.agent, thread_id: w.thread, steps: PLAN });
    const list = () => w.server.store.stepsOf(w.thread, "ses_a")!;
    const written = Date.parse(list().updated_at);
    const DAY = 24 * 60 * 60_000;
    try {
      setSystemTime(new Date(written + DAY - 60_000));
      await w.personReplies("One.");
      const fresh = (await w.poll()).at(-1)!;
      expect(inboxWakeText(fresh)).toContain(APPROVED_WAKE);

      setSystemTime(new Date(written + 3 * DAY - 60_000));
      await w.personReplies("Waiting.");
      const early = inboxWakeText((await w.poll()).at(-1)!);
      for (const part of ["2 days", '"Replay the failures in staging" (doing)', '"Admin retry view" (todo)']) expect(early).toContain(part);
      expect(early).not.toContain("Ship it behind a flag");

      setSystemTime(new Date(written + 4 * DAY + 60_000));
      await w.personReplies("Two.");
      const stale = inboxWakeText((await w.poll()).at(-1)!);
      expect(stale).not.toContain(APPROVED_WAKE);
      for (const part of ["4 days", '"Replay the failures in staging" (doing)', '"Ship it behind a flag" (waiting)', '"Admin retry view" (todo)']) expect(stale).toContain(part);
      for (const settled of ["Classify failed charges", "Retry Stripe 409s"]) expect(stale).not.toContain(settled);

      await w.call("steps", { ...w.agent, thread_id: w.thread, steps: PLAN });
      expect(Date.parse(list().updated_at)).toBe(written);
      await w.personReplies("Three.");
      expect(inboxWakeText((await w.poll()).at(-1)!)).toContain(APPROVED_WAKE);
    } finally {
      setSystemTime();
    }
  });

  test("a list whose open steps all wait on the person is stale after 3 days, and the same list sent again starts that anew", async () => {
    const w = await world();
    const steps = [{ step: "Build it", status: "done" }, { step: "Pick a name", status: "waiting" }];
    const send = () => w.call("steps", { ...w.agent, thread_id: w.thread, steps });
    await send();
    const DAY = 24 * 60 * 60_000;
    const written = Date.parse(w.server.store.stepsOf(w.thread, "ses_a")!.updated_at);
    const openAt = async (at: number) => {
      setSystemTime(new Date(at));
      await w.personReplies(`At ${at}.`);
      return (await w.poll()).at(-1)!.steps?.stale?.open ?? null;
    };
    try {
      expect(await openAt(written + 3 * DAY - 60_000)).toBeNull();
      expect(await openAt(written + 3 * DAY)).toEqual([{ step: "Pick a name", status: "waiting" }]);
      setSystemTime(new Date(written + 4 * DAY));
      await send();
      setSystemTime(new Date(written + 6 * DAY));
      await send();
      expect(await openAt(written + 9 * DAY - 60_000)).toBeNull();
      expect(await openAt(written + 9 * DAY + 60_000)).toEqual([{ step: "Pick a name", status: "waiting" }]);
    } finally {
      setSystemTime();
    }
  });

  test("code review only: no steps action or field, a steps call writes nothing, and a send that carries steps still goes", async () => {
    const w = await world(REVIEW_ONLY);
    const served = await w.tools();
    expect(served.map((tool) => tool.name)).not.toContain("steps");
    expect(Object.keys((served.find((tool) => tool.name === "send_message")!.inputSchema as { properties: Record<string, unknown> }).properties)).not.toContain("steps");
    const refused = await w.call("steps", { ...w.agent, thread_id: w.thread, steps: PLAN });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toStartWith("steps_off: ");
    const sent = await w.call("send_message", { ...w.agent, project_path: w.project, reply_to: w.thread, body: "Replay done.", steps: PLAN });
    expect(sent.isError).toBeFalsy();
    expect(w.server.store.threadSteps(w.thread)).toEqual([]);
  });

  test("code review only: an answer adds no line to start a list, and a list already in the store adds no wake, compaction or read_thread line", async () => {
    const w = await world(REVIEW_ONLY);
    // The wake for the person's latest message in the thread (found by id, whatever else the poll still holds).
    const newest = async () => {
      const latest = [...w.server.store.threadMessageIds(w.thread)].reverse().find((id) => w.server.store.message(id)?.author.kind === "person")!;
      const command = (await w.poll()).find((one) => one.id === latest);
      expect(command).toBeDefined();
      return command!;
    };
    const asked = await w.call("send_message", { ...w.agent, project_path: w.project, reply_to: w.thread, idempotency_key: "k-ask", body: "The cursor fix is in.\n\n:::question\nHow far back should the backfill go?\n\n- [ ] Last 7 days\n- [ ] Since the October release\n:::" });
    const askedId = asked.structuredContent!.message_id as string;
    const q = w.server.store.questionsOf(askedId)[0]!;
    const answered = await fetch(`${w.base}/api/inbox/messages/${askedId}/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: w.server.serverSession, idempotency_key: "k-answer", questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["Last 7 days"] } }] }),
    });
    expect(answered.status).toBe(200);
    const answerWake = await newest();
    expect(answerWake.steps_start).toBeUndefined();
    expect(inboxWakeText(answerWake)).not.toContain(INBOX_STEPS_START_WAKE_LINE);

    w.server.store.setThreadSteps({ thread_id: w.thread, agent: w.author, steps: PLAN });
    expect((await w.personReplies("Go ahead.")).status).toBe(200);
    const command = await newest();
    expect(command.steps).toBeUndefined();
    expect(STEPS_WORD.test(inboxWakeText(command))).toBe(false);
    const listed = await w.list();
    expect(STEPS_WORD.test(inboxSessionThreadsText(listed) ?? "")).toBe(false);
    expect(STEPS_WORD.test(JSON.stringify(listed))).toBe(false);
    const read = await w.call("read_thread", { agent_session: "ses_a", thread_id: w.thread });
    expect(STEPS_WORD.test(read.content[0]!.text)).toBe(false);
    expect(read.structuredContent!.steps).toBeUndefined();
  });
});

describe("the action and the field", () => {
  test("the field carries the approved text, the action its short line, and the action and the field each write the session's list", async () => {
    const w = await world();
    const served = await w.tools();
    expect(served.map((tool) => tool.name)).toContain("steps");
    expect(`steps: ${served.find((tool) => tool.name === "steps")!.description}`).toBe(APPROVED);
    for (const tool of [inboxAgentTool(served)!, modAgentTool(served)!]) {
      expect(tool.description.split("\n")).toContain(`- ${ACTION_LINE}`);
      const field = (tool.inputSchema.properties as Record<string, { description: string }>).steps!.description;
      expect(field).toBe(`(send_message, steps) ${APPROVED} No thread yet: send it with the send_message that starts one.`);
    }

    const saved = await w.call("steps", { ...w.agent, thread_id: w.thread, steps: PLAN });
    expect(saved.isError).toBeFalsy();
    expect(saved.content[0]!.text).toContain("2 of 5 done; doing: Replay the failures in staging");
    expect(w.server.store.stepsOf(w.thread, "ses_a")!.steps).toHaveLength(6);

    const next = PLAN.map((s) => (s.status === "doing" ? { step: s.step, status: "done" } : s));
    const sent = await w.call("send_message", { ...w.agent, project_path: w.project, reply_to: w.thread, body: "Replay done.", steps: next });
    expect(sent.content[0]!.text).toContain("Steps saved: 3 of 5 done.");
    expect(w.server.store.stepsOf(w.thread, "ses_a")!.steps[2]!.status).toBe("done");
  });

  test("a step set to waiting with nothing asked is answered with how to reach the person; with a question, an action item or a plan open, it is not", async () => {
    const line = "Only a question or an action item reaches the person. Send one, or set this step to todo and say in its note what it waits on.";
    const waiting = [{ step: "Owner approves the film", status: "waiting" }];
    const w = await world();
    const alone = await w.call("steps", { ...w.agent, thread_id: w.thread, steps: waiting });
    expect(alone.content[0]!.text).toEndWith(line);
    expect((await w.call("steps", { ...w.agent, thread_id: w.thread, steps: [{ step: "Owner approves the film", status: "doing" }] })).content[0]!.text).not.toContain(line);
    const send = async (body: string) => (await w.call("send_message", { ...w.agent, project_path: w.project, body, subject: body.slice(0, 20), steps: waiting })).content[0]!.text;
    expect(await send("Here is the film.")).toContain(line);
    expect(await send(":::question\nShip this film?\n\n- [ ] Yes\n- [ ] No\n:::")).not.toContain(line);
    expect(await send(":::action\nSign in to the store\n\nOnly you can.\n:::")).not.toContain(line);
    expect(await send(":::plan\nMove the film to the new page.\n\n1. Cut the film\n2. Put it on the page\n3. Check it on a phone\n:::")).not.toContain(line);
  });

  test("a status written as in_progress, pending, completed or skipped is saved as doing, todo, done, dropped; blocked is refused", async () => {
    const w = await world();
    const saved = await w.call("steps", { ...w.agent, thread_id: w.thread, steps: [{ step: "a", status: "completed" }, { step: "b", status: "In Progress" }, { step: "c", status: "pending" }, { step: "d", status: "skipped" }] });
    expect(saved.isError).toBeFalsy();
    expect(w.server.store.stepsOf(w.thread, "ses_a")!.steps.map((s) => s.status)).toEqual(["done", "doing", "todo", "dropped"]);
    const blocked = await w.call("steps", { ...w.agent, thread_id: w.thread, steps: [{ step: "a", status: "blocked" }] });
    expect(blocked.isError).toBe(true);
  });

  test("a waiting step's question, \"<message id>/<key>\", is saved and shown by read_thread; any other shape is refused and nothing is written", async () => {
    const w = await world();
    const ref = `${w.thread}/q-1a2b3c4d`;
    const saved = await w.call("steps", { ...w.agent, thread_id: w.thread, steps: [{ step: "Pick the retry window", status: "waiting", question: ` ${ref} ` }, { step: "Ship", status: "todo", question: "" }] });
    expect(saved.isError).toBeFalsy();
    const steps = w.server.store.stepsOf(w.thread, "ses_a")!.steps;
    expect(steps[0]!.question).toBe(ref);
    expect("question" in steps[1]!).toBe(false);
    const read = await w.call("read_thread", { agent_session: "ses_a", thread_id: w.thread });
    expect(read.content[0]!.text).toContain(`- waiting: Pick the retry window (on ${ref})`);
    const before = w.server.store.cursor();
    for (const question of ["q-1a2b3c4d", w.thread, `${w.thread}/x-1a2b3c4d`, 7]) {
      const bad = await w.call("steps", { ...w.agent, thread_id: w.thread, steps: [{ step: "Pick the retry window", status: "waiting", question }] });
      expect(bad.isError).toBe(true);
    }
    expect(w.server.store.cursor()).toBe(before);
  });

  test("past the limits nothing is sent and nothing is written", async () => {
    const w = await world();
    const before = w.server.store.cursor();
    const long = await w.call("send_message", { ...w.agent, project_path: w.project, reply_to: w.thread, body: "x", steps: [{ step: "s".repeat(81), status: "todo" }] });
    expect(long.isError).toBe(true);
    const many = await w.call("steps", { ...w.agent, thread_id: w.thread, steps: Array.from({ length: 13 }, (_, i) => ({ step: `s${i}`, status: "todo" })) });
    expect(many.isError).toBe(true);
    expect(w.server.store.cursor()).toBe(before);
  });

  // Review of #2567, finding 1: the store refuses a list with no agent session; that is checked before the send.
  test("a send_message with steps and no session is refused, and no message is stored", async () => {
    const w = await world();
    const before = w.server.store.cursor();
    const messages = w.server.store.threadMessageIds(w.thread).length;
    const nobody = await w.call("send_message", { project_path: w.project, reply_to: w.thread, body: "Replay done.", steps: PLAN });
    expect(nobody.isError).toBe(true);
    expect(nobody.content[0]!.text).toContain("agent_session");
    expect(w.server.store.threadMessageIds(w.thread)).toHaveLength(messages);
    expect(w.server.store.cursor()).toBe(before);
  });

  // Review of #2567, finding 3: a replay answers the first send and never puts back the list it carried.
  test("a replayed send_message leaves the list the session sent since", async () => {
    const w = await world();
    const send = { ...w.agent, project_path: w.project, reply_to: w.thread, body: "Replay done.", steps: PLAN, idempotency_key: "k-replay" };
    expect((await w.call("send_message", send)).isError).toBeFalsy();
    const later = PLAN.map((step) => ({ ...step, status: step.status === "doing" ? "done" : step.status }));
    expect((await w.call("steps", { ...w.agent, thread_id: w.thread, steps: later })).isError).toBeFalsy();
    const replay = await w.call("send_message", send);
    expect(replay.isError).toBeFalsy();
    expect(w.server.store.stepsOf(w.thread, "ses_a")!.steps.map((step) => step.status)).toEqual(later.map((step) => step.status));
  });

  test("read_thread shows the list; the compaction list says steps 2/5; a reply's wake carries the approved line", async () => {
    const w = await world();
    await w.call("steps", { ...w.agent, thread_id: w.thread, steps: PLAN });
    const read = await w.call("read_thread", { agent_session: "ses_a", thread_id: w.thread });
    expect(read.content[0]!.text).toContain("Your steps (2 of 5 done; doing: Replay the failures in staging;");
    expect(read.content[0]!.text).toContain("- dropped: Retry Stripe 409s · Stripe settles them");
    expect(inboxSessionThreadsText(await w.list())).toContain("steps 2/5");

    expect((await w.personReplies("Ship it.")).status).toBe(200);
    const [command] = await w.poll();
    expect(command!.steps).toEqual({ done: 2, total: 5, doing: "Replay the failures in staging" });
    const wake = inboxWakeText(command!);
    expect(wake.endsWith(`\n\n${APPROVED_WAKE}\n\n${INBOX_DONE_WAKE_LINE}\n\n${INBOX_WAKE_CLOSING_LINE}`)).toBe(true);
  });

  // The owner, 2026-11-09: when the person answers the session's questions in a thread where it keeps no checklist,
  // the wake says when to start one. What regresses: the line on a plain reply, missing while the checklist is hidden
  // in the window, or still there once the session keeps a list.
  test("a reply that answers the session's questions, with no list of its own there: the wake says when to start one, the checklist hidden or not", async () => {
    const w = await world(HIDDEN);
    // Each ask its own question: the same one again in the thread is answered from the thread, not posted (#5914).
    const ask = async (key: string) => {
      const sent = await w.call("send_message", { ...w.agent, project_path: w.project, reply_to: w.thread, idempotency_key: key, body: `The cursor fix is in.\n\n:::question\nHow far back should the ${key} backfill go?\n\n- [ ] Last 7 days\n- [ ] Since the October release\n:::` });
      return sent.structuredContent!.message_id as string;
    };
    const answer = async (messageId: string, key: string) => {
      const q = w.server.store.questionsOf(messageId)[0]!;
      const response = await fetch(`${w.base}/api/inbox/messages/${messageId}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serverSession: w.server.serverSession, idempotency_key: key, questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["Last 7 days"] } }] }),
      });
      expect(response.status).toBe(200);
      return newest();
    };
    // The wake for the person's latest message in the thread (found by id, whatever else the poll still holds).
    const newest = async () => {
      const ids = w.server.store.threadMessageIds(w.thread);
      const latest = [...ids].reverse().find((id) => w.server.store.message(id)?.author.kind === "person")!;
      const command = (await w.poll()).find((one) => one.id === latest);
      expect(command).toBeDefined();
      return command!;
    };
    // Hidden in the window, answers: the line, before the closing line.
    let command = await answer(await ask("k-ask-hidden"), "k-answer-hidden");
    expect(command.steps_start).toBe(true);
    expect(inboxWakeText(command).endsWith(`\n\n${INBOX_STEPS_START_WAKE_LINE}\n\n${INBOX_DONE_WAKE_LINE}\n\n${INBOX_WAKE_CLOSING_LINE}`)).toBe(true);
    // A plain reply: nothing.
    expect((await w.personReplies("Thanks.")).status).toBe(200);
    const plain = await newest();
    expect(plain.steps_start).toBeUndefined();
    expect(inboxWakeText(plain)).not.toContain(INBOX_STEPS_START_WAKE_LINE);
    // The session keeps a list there: its own line, never this one, even once it clears the list.
    await w.call("steps", { ...w.agent, thread_id: w.thread, steps: PLAN });
    command = await answer(await ask("k-ask-list"), "k-answer-list");
    expect(command.steps_start).toBeUndefined();
    expect(inboxWakeText(command)).toContain(APPROVED_WAKE);
    await w.call("steps", { ...w.agent, thread_id: w.thread, steps: [] });
    command = await answer(await ask("k-ask-cleared"), "k-answer-cleared");
    expect(command.steps_start).toBeUndefined();
    expect(inboxWakeText(command)).not.toContain(INBOX_STEPS_START_WAKE_LINE);
  });

  test("the entry, steps in it, stays within 5% of the size the window states", async () => {
    const w = await world();
    const tool = inboxAgentTool(await w.tools())!;
    const bytes = Buffer.byteLength(JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.inputSchema }));
    expect(Math.abs(bytes - INBOX_TOOL_COST.pi.bytes) / INBOX_TOOL_COST.pi.bytes).toBeLessThanOrEqual(0.05);
  });

  // What regresses: Claude Code cuts a tool description at 2,048 characters, which would drop the wake note and the
  // help pointer at its end. Steps in, with the Board off and on, both builders (the mod's copy and the shared one).
  test("the description stays under Claude Code's 2,048 characters, the Board off or on", async () => {
    const w = await world();
    for (const board of [false, true]) {
      if (board) await fetch(`${w.base}/api/inbox/settings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ board: { on: true } }) });
      const served = await w.tools();
      expect(served.some((tool) => tool.name === "card")).toBe(board);
      expect(served.some((tool) => tool.name === "steps")).toBe(true);
      for (const tool of [inboxAgentTool(served)!, modAgentTool(served)!]) {
        expect(tool.description.length).toBeLessThan(2_048);
        expect(tool.description).toEndWith("Every field and question syntax: `plannotator inbox --help`.");
      }
    }
  });
});
